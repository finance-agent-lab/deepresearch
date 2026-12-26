import { z } from 'zod';
import type { Chunk } from '../../types';
import { maskNonProse, maskReferences } from '../../utils/citations.ts';
import { sentenceRanges } from './reportProse.ts';
import { hasCitation, titleKey } from './reportAudit.ts';
import { locateQuote, type QuestionState } from './reportQuestions.ts';
import { isFormatSection, type RequestScope } from './requestScope.ts';

// The user can request several separate results inside a single paragraph
// or chapter. An observation for the first one cannot close all the others.
export type RequestedTask = RequestScope['tasks'][number] & {
  taskIndex: number;
  sectionIndex: number;
  childIndex?: number;
};

// Tasks and challenges have separate indices, but the same contract for
// assigning each request to a substantive chapter and optional child.
export function assignedLocations(
  scope: RequestScope,
  sections: string[],
  count: number,
  assignment?: number[],
  children?: number[],
): { sectionIndex: number; childIndex?: number }[] {
  const nested = count > 0 && scope.headings.some((h) => h.children.length);
  if (
    nested
      ? !Array.isArray(children) || children.length !== count
      : children !== undefined
  )
    throw new Error('Invalid research plan');
  if (!count && assignment === undefined) return [];
  if (!Array.isArray(assignment) || assignment.length !== count)
    throw new Error('Invalid research plan');
  return Array.from({ length: count }, (_, i) => {
    const sectionIndex = assignment[i];
    const section = sections[sectionIndex - 1];
    if (!Number.isSafeInteger(sectionIndex) || !section || isFormatSection(section, scope))
      throw new Error('Invalid research plan');
    if (!children) return { sectionIndex };
    const childIndex = children[i];
    const heading = scope.headings.find((h) => h.text === section);
    if (!Number.isSafeInteger(childIndex) || childIndex < 0 ||
        childIndex > (heading?.children.length ?? 0))
      throw new Error('Invalid research plan');
    return { sectionIndex, childIndex };
  });
}

export function assignedTasks(
  scope: RequestScope,
  sections: string[],
  assignment: number[] | undefined,
  children?: number[],
): RequestedTask[] {
  const locations = assignedLocations(
    scope, sections, scope.tasks.length, assignment, children,
  );
  return scope.tasks.map((task, i) => {
    const { sectionIndex, childIndex } = locations[i];
    const assigned = { ...task, sectionIndex, taskIndex: i + 1 };
    return childIndex === undefined ? assigned : { ...assigned, childIndex };
  });
}

export const taskEvidenceSchema = z.array(
  z.strictObject({
    taskIndex: z.number(),
    sourceIndex: z.number(),
    page: z.number(),
    quote: z.string(),
    gap: z.string(),
  }),
);
export type TaskEvidence = z.infer<typeof taskEvidenceSchema>[number];

export const taskReviewInstructions =
  'For requestedTasks separately return taskEvidence, one row per taskIndex in order. Recheck each subject, metric, basis and period against the CURRENT originals. ' +
  'Give a relevant exact contiguous 8–180 character quote with its sourceIndex and physical PDF page. Use page=0 for unpaged records. For no support give sourceIndex=0, page=0 and quote="". Never substitute the first subject or the overall figure for the rest. ' +
  'If incomplete, unverified or unsupported, use gap to specify the missing observation and the inference it prevents. A partial answer still needs its gap. Mark the parent test unresolved and pursue material gaps within the allowed sources. Use gap="" only if the question is answered.';

export function taskEvidenceIssue(
  tasks: RequestedTask[],
  value: unknown,
  sources: Chunk[],
  tests?: Pick<QuestionState, 'sectionIndex' | 'status' | 'next'>[],
  kind: 'task' | 'challenge' = 'task',
) {
  if (!tasks.length) return;
  const label = kind === 'task' ? 'Task ' : 'Challenge ';
  const index = kind === 'task' ? 'taskIndex' : 'requestIndex';
  const parsed = taskEvidenceSchema.safeParse(value);
  if (!parsed.success || parsed.data.length !== tasks.length)
    return 'Return one ' + kind + 'Evidence entry for every requested ' + kind + ', in order.';
  for (const [i, row] of parsed.data.entries()) {
    if (row.taskIndex !== tasks[i].taskIndex)
      return 'Keep every original ' + index + ' in order, starting at 1.';
    if (tests && row.gap.trim()) {
      const parent = tests.find((t) => t.sectionIndex === tasks[i].sectionIndex);
      if (!parent || parent.status === 'verified' || parent.next === 'none')
        return label + row.taskIndex + ' is unresolved. Keep section ' +
          tasks[i].sectionIndex +
          ' open and name the needed test. Use unavailable only with a specific reason.';
    }
    if (row.sourceIndex === 0 && row.page === 0 && row.quote === '' && row.gap.trim()) continue;
    const hit = locateQuote(row, sources);
    if (!hit || (hit.needsReview && !row.gap.trim()))
      return label + row.taskIndex +
        ' needs a locatable observation with the right physical page or a specific gap. Unverified observations cannot settle it.';
  }
}

// Persist the same gap all the way through editorial review and replay.
export function taskRecordIssue(
  tasks: RequestedTask[],
  rows: TaskEvidence[] | undefined,
  sources: Chunk[],
  questions: QuestionState[] = [],
  kind: 'task' | 'challenge' = 'task',
) {
  const issue = taskEvidenceIssue(tasks, rows, sources, questions, kind);
  if (issue || !tasks.length) return issue;
  if (rows?.some(({ gap }, i) => gap.trim() &&
      !questions.find((q) => q.sectionIndex === tasks[i].sectionIndex)
        ?.missing?.includes(gap.trim())))
    return 'A requested ' + kind + ' lost its evidence limitation during chapter review.';
}

// Rebuild locators every round. Only the reviewed text may supply a gap.
export function applyTaskEvidence(
  tasks: RequestedTask[],
  rows: TaskEvidence[] | undefined,
  coverage: { gap: string }[],
  sources: Chunk[],
) {
  if (!tasks.length) return [];
  if (!rows || taskEvidenceIssue(tasks, rows, sources))
    throw new Error('Invalid research plan');
  return rows.flatMap((row, i) => {
    const { sectionIndex } = tasks[i];
    const chapter = coverage[sectionIndex - 1];
    const gap = row.gap.trim();
    if (gap && !chapter.gap.includes(gap))
      chapter.gap = [chapter.gap.trim(), gap].filter(Boolean).join(' ');
    const passage = locateQuote(row, sources);
    return passage ? [{ ...passage, sectionIndex }] : [];
  });
}

const location = z.strictObject({ line: z.number(), quote: z.string() });
export const taskAnswers = z.array(
  z.strictObject({
    taskIndex: z.number(),
    outcome: z.enum(['answered', 'limited']),
    answer: location,
    basis: location,
  }),
);

export const taskAnswerInstructions =
  'For requestedTasks compare the actual manuscript with the original user wording. Require a separate result for every requested subject and comparison in its assigned chapter. ' +
  'For childIndex > 0 locate the answer under that required child heading, counting only the user’s required children in that chapter from 1. Additional lower-level headings may develop that answer. A zero or absent childIndex applies to the whole chapter. The basis may appear elsewhere in the same chapter. ' +
  'Return taskAnswers in order. Recheck each recorded gap against the actual originals and approved calculations. For answered, locate the direct answer and an exact passage from a single cited sentence giving its basis, including the evidence resolving any earlier gap. For limited, locate the exact narrower conclusion and the specific missing observation that prevents a stronger answer. ' +
  'Use answer and basis with the actual manuscript line number and verbatim text, never a locator token. Select enough words to locate each excerpt uniquely on its line. Give each task its own non-overlapping answer excerpt including its subject or metric, even on a shared line. Distinct findings may share evidence. For limited, the missing observation and narrower answer must also be separate, non-overlapping excerpts. ' +
  'A heading, a restatement of the question, a promise to investigate, or conclusions in reviewer notes alone do not count. Edit or block missing answers. With edits or blockers return taskAnswers=[]. ';

type Span = { line: number; start: number; end: number; key: string };

const overlaps = (a: Span, b: Span) =>
  a.line === b.line && a.start < b.end && b.start < a.end;

// Keep one entry per original line, even where a protected insertion,
// heading or Markdown literal cannot supply an answer.
export function manuscriptLocations(
  text: string,
  sections: string[],
  protectedText: string[],
  requestScope?: RequestScope,
) {
  const lines = text.split('\n');
  const excluded = new Set(protectedText.flatMap((s) => s.split('\n')));
  let current = 0;
  let children: string[] = [];
  let matched = 0;
  const active: { depth: number; childIndex: number }[] = [];
  const entries = maskNonProse(text).split('\n').map((line, i) => {
    if (!line.trim()) return;
    // Read structure outside literals, preserving markup in a required name.
    // A sibling ends the current heading even when it is not in the outline.
    const depth = /^ {0,3}(#{1,6})(?:[ \t]|\r?$)/.exec(line)?.[1].length;
    if (depth) {
      const name = titleKey(lines[i]);
      while (active.length && active[active.length - 1].depth >= depth) active.pop();
      if (depth <= 2) {
        current = depth === 2 ? sections.findIndex((s) => titleKey(s) === name) + 1 : 0;
        children = requestScope?.headings.find((h) =>
          h.text === sections[current - 1])?.children ?? [];
        matched = 0;
      } else if (current && matched < children.length && titleKey(children[matched]) === name) {
        active.push({ depth, childIndex: ++matched });
      }
      return;
    }
    if (!current || excluded.has(lines[i])) return;
    return { sectionIndex: current, childIndex: active.at(-1)?.childIndex, line };
  });
  return { lines, entries };
}

export function taskAnswerIssue(
  text: string,
  sections: string[],
  tasks: RequestedTask[],
  value: unknown,
  protectedText: string[],
  requestScope?: RequestScope,
) {
  if (!tasks.length) return;
  const parsed = taskAnswers.safeParse(value);
  if (!parsed.success || parsed.data.length !== tasks.length)
    return 'Locate each requested answer exactly once in taskAnswers.';
  const { lines, entries } = manuscriptLocations(
    text, sections, protectedText, requestScope,
  );
  const prose = new Map<number, string>();
  function locate(
    { line, quote }: z.infer<typeof location>,
    sectionIndex: number,
  ): Span | undefined {
    const entry = entries[line - 1];
    if (!Number.isSafeInteger(line) || !entry || entry.sectionIndex !== sectionIndex)
      return;
    const offset = entry.line.indexOf(quote);
    if (
      offset < 0 ||
      !lines[line - 1].startsWith(quote, offset) ||
      entry.line.indexOf(quote, offset + 1) !== -1
    )
      return;
    if (!prose.has(line)) prose.set(line, maskReferences(entry.line));
    const phrase = prose.get(line)!.slice(offset, offset + quote.length);
    if (!/[\p{L}\p{N}]/u.test(phrase)) return;
    return {
      line,
      start: offset + phrase.length - phrase.trimStart().length,
      end: offset + phrase.trimEnd().length,
      key: phrase.trim().normalize('NFC').replace(/\s+/gu, ' '),
    };
  }

  const used = new Set<string>();
  const claimed = new Map<number, Span[]>();
  for (const [i, row] of parsed.data.entries()) {
    const { sectionIndex, taskIndex, childIndex } = tasks[i];
    if (row.taskIndex !== taskIndex) return 'Preserve taskIndex order in taskAnswers.';
    const answer = locate(row.answer, sectionIndex);
    const basis = locate(row.basis, sectionIndex);
    if (!answer || !basis)
      return 'Task ' + taskIndex + ' requires a uniquely locatable verbatim answer and basis in section ' +
        sectionIndex + '. Include enough surrounding words. Exclude headings and citation labels.';
    if (childIndex && entries[answer.line - 1]?.childIndex !== childIndex)
      return 'Locate the answer for task ' + taskIndex + ' under required child heading ' +
        childIndex + ' in section ' + sectionIndex + '. Edit or block a misplaced answer.';
    const prior = claimed.get(answer.line) ?? [];
    if (used.has(answer.key) || prior.some((span) => overlaps(span, answer)))
      return 'Task ' + taskIndex + ' reuses another answer. Locate distinct, non-overlapping findings even on a shared line.';
    used.add(answer.key);
    prior.push(answer);
    claimed.set(answer.line, prior);
    // A shorter, trimmed substring may recur in another cited sentence.
    // Check the already located occurrence, not another search by text.
    if (row.outcome === 'answered' &&
      !sentenceRanges(entries[basis.line - 1]!.line).some(({ start, end, text }) =>
        start <= basis.start && basis.end <= end && hasCitation(text)))
      return 'Point to the cited basis for task ' + taskIndex + ' or identify the precise limitation.';
    if (row.outcome === 'limited' && (overlaps(answer, basis) || answer.key === basis.key))
      return 'Locate the narrower answer and the missing observation separately for task ' + taskIndex + '.';
  }
}
