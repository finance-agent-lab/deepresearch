import { z } from 'zod';
import type { ChatTurnMessage } from '../types';

const model = z.strictObject({
  providerId: z.string().min(1),
  key: z.string().min(1),
});
const history = z
  .array(z.tuple([z.enum(['user', 'assistant']), z.string()]))
  .transform((turns): ChatTurnMessage[] =>
    turns.map(([role, content]) => ({ role, content })),
  );

// Validate content without modifying leading indentation or line endings.
// A question must survive persistence and retry with identical wording.
export const researchQuestion = z
  .string()
  .refine((text) => text.trim().length > 0, 'Message content is required');

export const researchRequest = z.strictObject({
  chatModel: model,
  history: history.default([]),
  sources: z.array(z.enum(['web', 'academic', 'discussions'])),
  deepResearch: z.boolean().optional(),
  optimizationMode: z.enum(['speed', 'balanced', 'quality']).optional(),
  systemInstructions: z.string().nullish(),
});

export const suggestionRequest = z.strictObject({
  chatModel: model,
  chatHistory: history,
});
export const mediaRequest = suggestionRequest.extend({
  query: z.string().trim().min(1),
});
