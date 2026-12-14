import {
  isResearchReport,
  reportInstructions,
} from '@/lib/prompts/search/report';
import { getWriterPrompt } from '@/lib/prompts/search/writer';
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
  const evidence = sources
    .map(
      (source, index) =>
        `<result index="${index + 1}" title=${JSON.stringify(source.metadata.title)}>${source.content}</result>`,
    )
    .join('\n');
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
  const report = isResearchReport(input.followUp);
  const answerStream = input.config.llm.streamText({
    messages: [
      {
        role: 'system',
        content: report ? prompt + reportInstructions(input.followUp) : prompt,
      },
      ...input.chatHistory,
      { role: 'user', content: input.followUp },
    ],
  });
  return { sources, answerStream };
}
