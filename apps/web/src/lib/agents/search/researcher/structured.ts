import { z } from 'zod';
import { traceEvent } from '@/lib/trace';
import type { Message } from '@/lib/types';
import type { SearchAgentConfig } from '../types';

// A protocol error can be corrected by the same model. Never rewrite a
// provider, transport or cancellation error into a new decision.
export async function researchObject<T extends z.ZodType>(
  llm: SearchAgentConfig['llm'],
  stage: string,
  schema: T,
  messages: Message[],
  check: (value: z.output<T>) => string | undefined,
) {
  let feedback = '';
  let rejected: Message[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const value = schema.parse(
        await llm.generateObject<T>({
          schema,
          messages: feedback
            ? [...messages, ...rejected, { role: 'user', content: feedback }]
            : messages,
        }),
      );
      const issue = check(value);
      if (!issue) return value;
      feedback = issue;
      // A second editorial response must see which lines it selected and
      // why they failed. Keep this within the same private validation turn.
      if (stage === 'report.editor' || stage === 'report.editor.corrections') {
        rejected = [{ role: 'assistant', content: JSON.stringify(value) }];
        feedback +=
          '\nCorrect the invalid review entries against the original manuscript. Preserve other verified findings and every unresolved material blocker. Return the full corrected review.';
      }
    } catch (error) {
      if (!(error instanceof z.ZodError || error instanceof SyntaxError))
        throw error;
      feedback = 'Return a complete JSON object matching every required field.';
    }
    traceEvent('research.invalid_output', { stage, attempt, feedback });
  }
  throw Object.assign(new Error('Invalid research plan'), { stage });
}
