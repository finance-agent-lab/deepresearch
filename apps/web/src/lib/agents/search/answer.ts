import { quantityRevision } from './researcher/structured.ts';
import { streamApprovedReport } from './reportBlocks.ts';
import { evidenceContext } from './evidence';
import { chartIssues, writeReport } from './reportWriter';
import { getWriterPrompt } from '@/lib/prompts/search/writer';
import {
  maskNonProse,
  normalizeCitationPosition,
} from '../../utils/citations.ts';
import {
  analysisContext,
  citationIssues,
  verifyQuantities,
  comparisonIssues,
  planAnswer,
} from './semanticCalculations.ts';
import {
  reportContext,
  quantityQuestion,
  reportQuestion,
} from './reportContext.ts';
import { hasCitation } from './reportAudit';
import type { Message, Chunk } from '@/lib/types';
import type { StreamTextOutput } from '@/lib/models/types';
import { traceEvent } from '@/lib/trace';
import type { ResearcherOutput, SearchAgentInput, WidgetOutput } from './types';

// Keep chart sourceIndices identical in the prompt, chat history and search API.
export function prepareAnswer(
  input: SearchAgentInput,
  results: ResearcherOutput | null,
  widgets: WidgetOutput[],
  intent: import('./reportIntent').ResearchIntent,
) {
  const sources = [
    ...(results?.searchFindings ?? []),
    ...widgets.flatMap((widget) => (widget.source ? [widget.source] : [])),
  ];
  if (results?.report) {
    return {
      sources,
      answerStream: streamApprovedReport(
        writeReport(
          {
            ...input,
            onReportSources(next) {
              // Keep a technical-retry checkpoint aligned with the latest IDs.
              results.searchFindings = [...next];
              input.onReportSources?.(next);
            },
          },
          sources,
          results.report,
        ),
      ),
    };
  }
  input = { ...input, chatHistory: reportContext(input, intent).history };
  const evidence = evidenceContext(sources);
  const context = `<search_results>
${evidence || 'No numbered results available.'}
</search_results>
<widgets_result note="Already displayed. Do not cite this section.">
${widgets.map((widget) => widget.llmContext).join('\n')}
</widgets_result>`;
  const prompt = getWriterPrompt(
    context,
    input.config.systemInstructions,
    input.config.mode,
  );
  const messages: Message[] = [
    { role: 'system', content: prompt },
    ...input.chatHistory,
    { role: 'user', content: input.followUp },
  ];
  return {
    sources,
    answerStream: answer(
      input,
      messages,
      sources,
      !!results?.searchFindings.length,
      intent,
    ),
  };
}

async function* answer(
  input: SearchAgentInput,
  messages: Message[],
  sources: Chunk[],
  researched: boolean,
  intent: import('./reportIntent').ResearchIntent,
): AsyncGenerator<StreamTextOutput> {
  const question = reportQuestion(input);
  const analysis = researched
    ? await planAnswer(
        input.config.llm,
        question,
        sources,
        intent.allowCalculation,
      )
    : undefined;
  if (analysis) messages[0].content += analysisContext(analysis);
  // Stream ordinary conversation directly. Research answers can only be
  // published once the cited evidence has been checked against the full text.
  let failedAudit: { text: string; error: unknown } | undefined;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let content = '';
    for await (const part of input.config.llm.streamText({
      messages: [...messages],
      atomic: !!sources.length,
    })) {
      const finish = part.additionalInfo?.finishReason;
      if (finish && finish !== 'stop')
        throw Object.assign(new Error('Incomplete OpenAI response'), {
          finishReason: finish,
        });
      content += part.contentChunk || '';
      if (!sources.length) yield part;
    }
    if (!content.trim()) throw new Error('Empty model response');
    if (!sources.length) {
      // Reject invented footnotes in prose while leaving code and indexed
      // expressions such as arr[0] and user-provided references untouched.
      const prose = maskNonProse(content);
      if (
        !hasCitation(input.followUp) &&
        /(?:[\u3400-\u9fff。，.]|\p{L} )\[\d+(?:[,，、 ]+\d+)*\](?=[\s，。,.!?]|$)/u.test(
          prose,
        )
      )
        throw new Error('Answer verification failed');
      return;
    }
    content = normalizeCitationPosition(content);
    const issues = [
      ...citationIssues(content, sources),
      ...chartIssues(content, sources, intent.textOnly, null, false),
    ];
    if (researched && !hasCitation(content))
      issues.push('Missing citation to original evidence');
    if (content.trim() === failedAudit?.text) throw failedAudit.error;
    if (!issues.length && analysis) {
      try {
        issues.push(
          ...(await verifyQuantities(
            input.config.llm,
            quantityQuestion(input),
            content,
            sources,
            analysis,
            undefined,
            (r) => issues.push(...comparisonIssues(analysis, r)),
          )),
        );
      } catch (error) {
        if (attempt > 1) throw error;
        issues.push(quantityRevision(error));
        failedAudit = { text: content.trim(), error };
      }
    }
    traceEvent('answer.audit', { attempt, issues });
    if (!issues.length) {
      yield { contentChunk: content, toolCallChunk: [] };
      return;
    }
    if (attempt === 1) {
      failedAudit ??= {
        text: content.trim(),
        error: new Error('Answer verification failed'),
      };
      messages.push(
        { role: 'assistant', content },
        {
          role: 'user',
          content:
            'Correct this entire answer using the same numbered records. Verification issues: ' +
            JSON.stringify(issues.slice(0, 20)) +
            '. Match each exact amount and unit in the same clause, append the physical page to [index] for PDFs and explicitly label unverified transcriptions. Remove unsupported information and invalid charts. Return only the corrected answer.',
        },
      );
    }
  }
  throw new Error('Answer verification failed');
}
