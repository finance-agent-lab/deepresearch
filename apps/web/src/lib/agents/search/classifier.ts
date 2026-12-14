import z from 'zod';
import type { ClassifierInput } from './types';
import { classifierPrompt } from '@/lib/prompts/search/classifier';
import { researchObject } from './researcher/structured';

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

export const classify = async (input: ClassifierInput) =>
  researchObject(
    input.llm,
    'classification',
    schema,
    [
      { role: 'system', content: classifierPrompt },
      {
        role: 'user',
        content: JSON.stringify({
          history: input.chatHistory,
          enabledSources: input.enabledSources,
          question: input.query,
        }),
      },
    ],
    (result) =>
      !result.standaloneFollowUp.trim()
        ? 'Provide a non-empty standalone question retaining all user constraints.'
        : undefined,
  );
