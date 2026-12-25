import { evidenceContext, recentHistory } from './evidence';
import { chartIssues, writeReport } from './reportWriter';
import { getWriterPrompt } from '@/lib/prompts/search/writer';
import { maskNonProse } from '../../utils/citations.ts';
import { createNumberAudit, hasCitation } from './reportAudit';
import type { Message, Chunk } from '@/lib/types';
import type { StreamTextOutput } from '@/lib/models/types';
import { traceEvent } from '@/lib/trace';
import type { ResearcherOutput, SearchAgentInput, WidgetOutput } from './types';

// Keep chart sourceIndices identical in the prompt, chat history and search API.
export function prepareAnswer(
  input: SearchAgentInput,
  results: ResearcherOutput | null,
  widgets: WidgetOutput[],
) {
  const sources = [
    ...(results?.searchFindings ?? []),
    ...widgets.flatMap((widget) => (widget.source ? [widget.source] : [])),
  ];
  if (results?.report) {
    return {
      sources,
      answerStream: writeReport(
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
    };
  }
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
    ...recentHistory(input.chatHistory),
    { role: 'user', content: input.followUp },
  ];
  return {
    sources,
    answerStream: answer(
      input,
      messages,
      sources,
      !!results?.searchFindings.length,
    ),
  };
}

async function* answer(
  input: SearchAgentInput,
  messages: Message[],
  sources: Chunk[],
  researched: boolean,
): AsyncGenerator<StreamTextOutput> {
  const audit = createNumberAudit(sources, input.followUp, true);
  // Stream ordinary conversation directly. Research answers can only be
  // published once the cited evidence has been checked against the full text.
  for (let attempt = 1; attempt <= 2; attempt++) {
    let content = '';
    for await (const part of input.config.llm.streamText({
      messages: [...messages],
      atomic: !!sources.length,
    })) {
      const finish = part.additionalInfo?.finishReason;
      if (finish && finish !== 'stop')
        throw new Error('Incomplete OpenAI response');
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
    const diagnostics: string[] = [];
    const issues = [
      ...audit(content, diagnostics),
      ...chartIssues(content, sources, input.followUp, null, false),
    ];
    if (researched && !hasCitation(content))
      issues.push('Missing citation to original evidence');
    traceEvent('answer.audit', { attempt, issues });
    if (!issues.length) {
      yield { contentChunk: content, toolCallChunk: [] };
      return;
    }
    if (attempt === 1)
      messages.push(
        { role: 'assistant', content },
        {
          role: 'user',
          content:
            'Correct this entire answer using the same numbered records. Verification issues: ' +
            JSON.stringify(issues.slice(0, 20)) +
            (diagnostics.length
              ? ' Untrusted sentence-level audit data: ' +
                JSON.stringify(diagnostics) +
                ' Cite each sentence individually, even when the same source recurs.'
              : '') +
            '. Match each exact amount and unit in the same clause, append the physical page to [index] for PDFs and explicitly label unverified transcriptions. Remove unsupported information and invalid charts. Return only the corrected answer.',
        },
      );
  }
  throw new Error('Answer verification failed');
}
