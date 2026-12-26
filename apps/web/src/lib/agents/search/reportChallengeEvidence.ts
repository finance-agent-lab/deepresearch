import { z } from 'zod';
import type { Chunk } from '../../types';
import type { QuestionState } from './reportQuestions.ts';
import type { RequestScope } from './requestScope.ts';
import {
  applyTaskEvidence,
  assignedLocations,
  manuscriptLocations,
  taskEvidenceIssue,
  taskEvidenceSchema,
  taskRecordIssue,
} from './reportTasks.ts';

// A user request to assess an objection is not a finding that the
// observation actually contradicts a proposition. Keep it out of the
// discovered-counter list until the evidence review establishes that.
export const challengeEvidenceSchema = z.array(
  taskEvidenceSchema.element.omit({ taskIndex: true }).extend({ requestIndex: z.number() }),
);
export type ChallengeEvidence = z.infer<typeof challengeEvidenceSchema>[number];
export const challengeEvidenceInstructions =
  'Return challengeEvidence in order, one per challenges[].requestIndex even for several in the same section. ' +
  'Independently locate the observation for that request, including observations compatible with a proposition. ' +
  'Give sourceIndex, page (physical PDF page, otherwise 0), exact contiguous 8–180 character quote and gap. ' +
  'If no observation is available use sourceIndex=0, page=0, quote="" and identify the missing evidence and its effect in gap. ' +
  'Keep the section unresolved when a material observation is missing or provisional. Use gap="" for sufficient evidence. ' +
  'Never presume an objection succeeds or invent a target. An unstated target alone is not a reason to seek additional facts.';

// The logic reviewer validates the full check. Project only locations here
// so the same placement check also accepts receipts with verification data.
const placements = z.array(
  z.object({
    requestIndex: z.number(),
    answers: z.array(z.object({ line: z.number() })).min(1),
  }),
);

export function challengeEvidencePlan(
  scope: RequestScope,
  sections: string[],
  assignment?: number[],
  children?: number[],
) {
  const locations = assignedLocations(
    scope, sections, scope.challenges.length, assignment, children,
  );
  const requests = scope.challenges.map((item, i) => ({
    ...item,
    requestIndex: i + 1,
    ...locations[i],
  }));
  // Share physical-location and gap validation with ordinary research
  // questions while keeping the two independent index spaces on the wire.
  const tasks = requests.map(({ requestIndex, sectionIndex, wording }) => ({
    taskIndex: requestIndex, sectionIndex, wording, question: wording,
  }));
  const observations = (rows?: ChallengeEvidence[]) =>
    challengeEvidenceSchema.safeParse(rows).data?.map(({ requestIndex, ...row }) =>
      ({ ...row, taskIndex: requestIndex }));
  return {
    requests,
    placementIssue(text: string, checks: unknown, protectedText: string[]): string | undefined {
      if (!requests.length) return;
      const parsed = placements.safeParse(checks);
      if (!parsed.success || parsed.data.length !== requests.length)
        return 'Locate every requested challenge in the manuscript.';
      const { entries } = manuscriptLocations(text, sections, protectedText, scope);
      for (const [i, check] of parsed.data.entries()) {
        const { requestIndex, sectionIndex, childIndex } = requests[i];
        if (check.requestIndex !== requestIndex)
          return 'Keep challengeChecks in requestIndex order.';
        for (const { line } of check.answers) {
          const entry = entries[line - 1];
          if (
            !Number.isSafeInteger(line) ||
            !entry ||
            entry.sectionIndex !== sectionIndex ||
            (childIndex && entry.childIndex !== childIndex)
          )
            return 'Locate every answer for challenge ' + requestIndex +
              ' in section ' + sectionIndex +
              (childIndex ? ' under required child heading ' + childIndex : '') +
              '. Line ' + line + ' is outside the assigned prose. Edit or block the misplaced answer.';
        }
      }
    },
    issue(rows: ChallengeEvidence[] | undefined, sources: Chunk[],
      tests?: Pick<QuestionState, 'sectionIndex' | 'status' | 'next'>[]) {
      return taskEvidenceIssue(tasks, observations(rows), sources, tests, 'challenge');
    },
    apply(rows: ChallengeEvidence[] | undefined, coverage: { gap: string }[], sources: Chunk[]) {
      return applyTaskEvidence(tasks, observations(rows), coverage, sources);
    },
    recordIssue(rows: ChallengeEvidence[] | undefined, sources: Chunk[], states?: QuestionState[]) {
      return taskRecordIssue(tasks, observations(rows), sources, states, 'challenge');
    },
  };
}
