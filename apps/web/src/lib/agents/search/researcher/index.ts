import { z } from 'zod';
import { checkedLinks } from '../errors.ts';
import { reportBudget } from '../reportBudget.ts';
import {
  originalReader,
  originalRecords,
  originalVersion,
} from '../sourceWindows.ts';
import { getResearcherPrompt } from '@/lib/prompts/search/researcher';
import { traceEvent } from '@/lib/trace';
import type SessionManager from '@/lib/session';
import type { Message, Chunk } from '@/lib/types';
import type { ToolCall } from '@/lib/models/types';
import type { ActionOutput, ResearcherInput, ResearcherOutput } from '../types';
import { checkedSearchOutput, evidenceContext } from '../evidence';
import { cleanQueries, queryFeedback } from '../reportQueries.ts';
import { ActionRegistry } from './actions';

function validCalls(
  calls: ToolCall[],
  enabled: Set<string>,
  urls: Set<string>,
  searched: Map<string, Set<string>>,
) {
  const accepted: ToolCall[] = [];
  const names = new Set<string>();
  const ids = new Set<string>();
  // Stage deduplication until the whole batch has been checked. One invalid
  // call must not consume the other queries when asking for a correction.
  const staged = new Map<string, Set<string>>();
  for (const call of calls) {
    if (
      !call.id ||
      ids.has(call.id) ||
      !enabled.has(call.name) ||
      names.has(call.name)
    )
      return;
    names.add(call.name);
    ids.add(call.id);
    const parsed = ActionRegistry.get(call.name)?.schema.safeParse(
      call.arguments,
    );
    if (!parsed?.success) return;
    if (call.name === 'done') {
      if (calls.length !== 1) return;
      return [call];
    }
    const seen = new Set(searched.get(call.name));
    staged.set(call.name, seen);
    if (call.name === 'scrape_url') {
      const supplied = parsed.data.urls;
      if (!Array.isArray(supplied) || supplied.some((url) => !urls.has(url)))
        return;
      const unique = [...new Set<string>(supplied)].filter(
        (url) => !seen.has(url),
      );
      if (!unique.length) return;
      unique.forEach((url) => seen.add(url));
      accepted.push({ ...call, arguments: { urls: unique } });
    } else {
      const supplied = parsed.data.queries;
      if (
        !Array.isArray(supplied) ||
        supplied.length > 3 ||
        queryFeedback(supplied)
      )
        return;
      const queries = cleanQueries(supplied, seen);
      if (!queries.length) return;
      accepted.push({ ...call, arguments: { queries } });
    }
  }
  for (const [name, keys] of staged) searched.set(name, keys);
  return accepted;
}

export default class Researcher {
  async research(
    session: SessionManager,
    input: ResearcherInput,
  ): Promise<ResearcherOutput> {
    const { config, followUp, classification } = input;
    const { mode, llm } = config;
    const limit = { speed: 2, balanced: 4, quality: 6 }[mode];
    const policy = input.policy;
    const sources = policy === 'local' ? [] : config.sources;
    const fileIds = policy === 'links' ? [] : config.fileIds;
    const urls = new Set(
      checkedLinks(input.approvedLinks, sources.includes('web'), 3),
    );
    const tools = ActionRegistry.getAvailableActionTools({
      classification,
      fileIds,
      mode,
      sources,
    }).filter((tool) =>
      tool.name === 'scrape_url'
        ? urls.size > 0
        : policy !== 'links' || tool.name === 'done',
    );
    if (!tools.some((tool) => tool.name !== 'done'))
      throw new Error('No enabled research source');
    const researchBlockId = crypto.randomUUID();
    session.emitBlock({
      id: researchBlockId,
      type: 'research',
      data: { subSteps: [] },
    });
    const actionConfig = {
      llm,
      session,
      question: followUp,
      researchBlockId,
      fileIds,
      mode,
    };
    const request: Message = {
      role: 'user',
      content: JSON.stringify({
        history: input.chatHistory,
        question: followUp,
        standalone:
          classification.standaloneFollowUp === followUp
            ? undefined
            : classification.standaloneFollowUp,
        files: fileIds.length,
        urls: [...urls],
      }),
    };
    const budget = reportBudget(llm.modelId, {
      request,
      preferences: config.systemInstructions,
    });
    const reader = originalReader(llm, budget, request.content);
    const history: Message[][] = [];
    const searched = new Map<string, Set<string>>();
    const findings: ActionOutput[] = [];
    const batches: Chunk[][] = [];
    let searchFindings: Chunk[] = [];
    let round = 0;
    let publicRounds = 0;
    let invalid = 0;
    let stalled = 0;
    let feedback = '';
    let reason = 'round_budget';
    const publicSearch = tools.some(
      (tool) => tool.name.endsWith('_search') && tool.name !== 'uploads_search',
    );
    const fileRequired =
      !!fileIds.length &&
      (policy === 'local' ||
        classification.classification.personalSearch ||
        !publicSearch);
    const publicRequired =
      (publicSearch && !fileRequired && !urls.size) ||
      (policy === 'open' && input.requirePublic);
    if (publicRequired && !publicSearch)
      throw new Error('No enabled research source');
    const pendingUrls = () =>
      [...urls].filter((url) => !searched.get('scrape_url')?.has(url));
    const linksUnavailable = () =>
      urls.size > 0 &&
      !pendingUrls().length &&
      !searchFindings.some((source) => urls.has(source.metadata.url));
    const missing = () => {
      if (
        fileRequired &&
        !searchFindings.some((source) => source.metadata.fileId)
      )
        return 'Read the selected attachments with uploads_search.';
      if (pendingUrls().length)
        return 'Read all remaining supplied links together with scrape_url.';
      if (linksUnavailable())
        return 'None of the supplied links yielded readable evidence.';
      if (
        !searchFindings.length ||
        (publicRequired &&
          !searchFindings.some((source) => !source.metadata.fileId))
      )
        return 'There is no readable evidence yet. Change search terms or target another primary source.';
      if (mode === 'quality' && publicRequired && publicRounds < 2)
        return 'Seek an independent check or counterexample using a different focused query.';
      return '';
    };
    while (round < limit) {
      const needed = missing();
      // The attachment action loads all selected originals once. Retrying
      // with a different keyword cannot reveal any more pages.
      const available = tools.filter((tool) =>
        tool.name === 'uploads_search'
          ? !searched.has(tool.name)
          : tool.name === 'scrape_url'
            ? pendingUrls().length > 0
            : tool.name !== 'done' || !needed,
      );
      if (!available.length) break;
      const context = {
        required: needed,
        correction: feedback,
        priorSearches: Object.fromEntries(
          [...searched].map(([name, keys]) => [name, [...keys]]),
        ),
        readable: searchFindings.length,
        consecutiveUnproductiveRounds: stalled,
      };
      const messages: Message[] = [
        {
          role: 'system',
          content: getResearcherPrompt(mode, round + 1, limit),
        },
        request,
        ...history.flat(),
        { role: 'user', content: JSON.stringify(context) },
      ];
      let calls: ToolCall[] | undefined;
      try {
        const output = await llm.generateText({ messages, tools: available });
        const finish = output.additionalInfo?.finishReason;
        if (finish && !['tool_calls', 'stop'].includes(finish))
          throw new Error('Incomplete research tool response');
        if (output.toolCalls?.length && output.toolCalls.length <= 4)
          calls = validCalls(
            output.toolCalls,
            new Set(available.map((tool) => tool.name)),
            urls,
            searched,
          );
      } catch (error) {
        if (!(
          error instanceof z.ZodError ||
          error instanceof SyntaxError ||
          (error instanceof Error &&
            error.message === 'Invalid research action')
        ))
          throw error;
      }
      if (!calls?.length) {
        traceEvent('research.rejected', { round: round + 1, needed, invalid });
        if (++invalid >= 2)
          throw new Error(
            round && !searchFindings.length
              ? 'No readable research evidence'
              : 'Invalid research action',
          );
        feedback =
          'The last tool batch was invalid, premature, empty, or repeated. Use an available function once, with up to three complete new single-line public queries of at most 120 characters each. Exclude private data and URLs from keywords. Call done alone only if available.';
        continue;
      }
      if (calls[0].name === 'done') {
        reason = 'model_done';
        break;
      }
      invalid = 0;
      feedback = '';
      round++;
      if (
        calls.some(
          (call) =>
            call.name.endsWith('_search') && call.name !== 'uploads_search',
        )
      )
        publicRounds++;
      traceEvent('research.round.start', { round, mode, calls });
      const results = await ActionRegistry.executeAll(calls, actionConfig);
      const turn: Message[] = [
        { role: 'assistant', content: '', tool_calls: calls },
      ];
      for (const [i, output] of results.entries()) {
        const result = checkedSearchOutput(output, calls[i].name, fileIds, [
          ...urls,
        ]);
        findings.push(result);
        batches.push(result.results);
        const excerpts = originalRecords([result.results]);
        // File passages belong to the writing stage, never to query planning.
        const preview =
          calls[i].name === 'uploads_search'
            ? JSON.stringify({ uploadedPassages: excerpts.length })
            : JSON.stringify({ records: excerpts.length });
        turn.push({
          role: 'tool',
          id: calls[i].id,
          name: calls[i].name,
          content: preview || 'No readable excerpts. Revise the query.',
        });
      }
      history.push(turn);
      const previous = new Set(searchFindings.map(originalVersion));
      const records = originalRecords(batches);
      const published = await reader.select(
        [records.filter((s) => !s.metadata.fileId)],
        [],
        [...urls],
      );
      searchFindings = [
        ...published,
        ...records.filter((s) => s.metadata.fileId),
      ];
      // Preserve the complete call/output pairs. Put every public record in
      // one tool result only, even when later searches return it again.
      const sent = new Set<Chunk>();
      const versions = new Map(published.map((s) => [s, originalVersion(s)]));
      let batch = 0;
      for (const turn of history)
        for (const item of turn) {
          if (item.role !== 'tool') continue;
          const rows = batches[batch++];
          if (item.name === 'uploads_search') continue;
          const returned = new Set(rows.map(originalVersion));
          const selected = published.filter(
            (s) => !sent.has(s) && returned.has(versions.get(s)!),
          );
          for (const source of selected) sent.add(source);
          item.content =
            evidenceContext(selected) || 'No additional original records.';
        }
      stalled = searchFindings.some((s) => !previous.has(originalVersion(s)))
        ? 0
        : stalled + 1;
      traceEvent('research.round.end', {
        round,
        readable: searchFindings.length,
        stalled,
        required: missing(),
      });
      if (!missing() && (mode === 'speed' || stalled >= 2 || !publicSearch)) {
        reason = stalled >= 2 ? 'no_new_evidence' : 'sources_read';
        break;
      }
      if (linksUnavailable()) break;
      if (stalled >= 2 && !pendingUrls().length) break;
    }
    if (missing()) {
      traceEvent('research.incomplete', {
        round,
        required: missing(),
        readable: searchFindings.length,
      });
      throw new Error('No readable research evidence');
    }
    traceEvent('research.stop', {
      round,
      reason,
      readable: searchFindings.length,
    });
    if (fileIds.length) {
      searchFindings = await reader.select(
        batches,
        [],
        [...fileIds.map((id) => 'file_id://' + id), ...urls],
      );
      if (missing()) throw new Error('No readable research evidence');
    }
    return { findings, searchFindings };
  }
}
