import { isResearchReport } from '@/lib/prompts/search/report';
import z from 'zod';
import { ClassifierInput } from './types';
import { classifierPrompt } from '@/lib/prompts/search/classifier';
import formatChatHistoryAsString from '@/lib/utils/formatHistory';

const schema = z.object({
  classification: z.object({
    skipSearch: z
      .boolean()
      .describe('Indicates whether to skip the search step.'),
    personalSearch: z
      .boolean()
      .describe('Indicates whether to perform a personal search.'),
    academicSearch: z
      .boolean()
      .describe('Indicates whether to perform an academic search.'),
    discussionSearch: z
      .boolean()
      .describe('Indicates whether to perform a discussion search.'),
    showWeatherWidget: z
      .boolean()
      .describe('Indicates whether to show the weather widget.'),
    showStockWidget: z
      .boolean()
      .describe('Indicates whether to show the stock widget.'),
    showCalculationWidget: z
      .boolean()
      .describe('Indicates whether to show the calculation widget.'),
  }),
  standaloneFollowUp: z
    .string()
    .describe(
      "A self-contained, context-independent reformulation of the user's question.",
    ),
});

const reportSchema = schema.extend({
  researchQueries: z
    .array(z.string())
    .describe(
      'Three distinct, short search engine queries in the language of primary sources. Cover regulation, quantitative industry data, and company disclosures. Include concrete local terms, named authorities or company names, and relevant dates. Never include instructions, roleplay, raw URLs or private information.',
    ),
});

export const classify = async (input: ClassifierInput) => {
  const report =
    input.enabledSources.includes('web') && isResearchReport(input.query);
  const output = await input.llm.generateObject<
    typeof schema | typeof reportSchema
  >({
    messages: [
      {
        role: 'system',
        content: classifierPrompt,
      },
      {
        role: 'user',
        content: `<conversation_history>\n${formatChatHistoryAsString(input.chatHistory)}\n</conversation_history>\n<user_query>\n${input.query}\n</user_query>`,
      },
    ],
    schema: report ? reportSchema : schema,
  });

  return output;
};
