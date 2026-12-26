import {
  countTokens,
  defaultOutputReserve,
  modelCapacity,
} from '../../models/context.ts';

// Plan once per research run. The output allowance is headroom, never a
// max_tokens override. Leave room for schemas, passage indices, revision
// instructions, earlier prose and differences in provider token accounting.
export function reportBudget(model: string, payload: unknown) {
  const capacity = modelCapacity(model);
  const { windowTokens } = capacity;
  const promptTokens = countTokens(JSON.stringify(payload), capacity);
  const outputReserve = defaultOutputReserve(capacity);
  const reviewReserve = Math.ceil(windowTokens * 0.2);
  const totalEvidenceTokens =
    windowTokens - outputReserve - reviewReserve - promptTokens;
  if (totalEvidenceTokens <= 0) throw new Error('Report context exhausted');
  const evidenceTokens = Math.floor(totalEvidenceTokens * 0.8);
  return {
    ...capacity,
    promptTokens,
    outputReserve,
    reviewReserve,
    totalEvidenceTokens,
    evidenceTokens,
  };
}
export type ReportBudget = ReturnType<typeof reportBudget>;
