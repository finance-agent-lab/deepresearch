import z from 'zod';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import type { Chunk } from '../../types';
import { originalVersion } from './sourceWindows.ts';
import { eligibleObservation, quoteKey } from './evidence.ts';
import { isFormatSection, type ResearchDesign } from './reportDesign.ts';
import { challengeInstructions, type RequestScope } from './requestScope.ts';
import type { SectionPassage } from './types';

// A missing field in an old selection is only resolvable if its passage
// is unambiguous. An explicit zero/null cannot stand in for a PDF page.
export const observationPage = z.number().nullable().optional().describe(
  'Physical PDF page as supplied with the record. Use 0 for unpaged evidence or no observation.',
);
type Pointer = { sourceIndex: number; quote: string; page?: number | null };
type Row = Pointer & { sectionIndex: number; gap: string };

// A source index is local to a single selection, not a durable observation ID.
export function locateQuote(
  row: Pointer,
  sources: Chunk[],
): SectionPassage | undefined {
  const source = sources[row.sourceIndex - 1];
  if (
    !Number.isSafeInteger(row.sourceIndex) ||
    (row.page != null && (!Number.isSafeInteger(row.page) || row.page < 0)) ||
    source?.metadata.evidenceType !== 'excerpt'
  )
    return;
  const quote = quoteKey(row.quote);
  if (quote.length < 8 || quote.length > 180) return;
  const m = source.metadata;
  const matches = evidencePassages(source).filter(
    (p) =>
      (row.page === undefined || (p.page ?? m.page ?? 0) === (row.page ?? 0)) &&
      quoteKey(p.text).includes(quote),
  );
  const [passage] = matches;
  // Repeated notices and column labels can appear on many pages. Require
  // a physical address or a more specific excerpt instead of taking page one.
  if (
    !passage ||
    matches.some((p) => p.page !== passage.page || p.needsReview !== passage.needsReview)
  )
    return;
  return {
    sourceIndex: row.sourceIndex,
    quote: row.quote.trim(),
    page: passage.page ?? m.page,
    needsReview: passage.needsReview || !eligibleObservation(source),
  };
}

// Containment is not identity. A longer excerpt may negate or qualify
// the shorter one, even on the same page under the same proposition.
export function samePassage(p: SectionPassage, next: SectionPassage) {
  if (
    p.sourceIndex !== next.sourceIndex ||
    p.page !== next.page ||
    !!p.needsReview !== !!next.needsReview
  )
    return false;
  return quoteKey(p.quote) === quoteKey(next.quote);
}

export function addObjection(items: SectionPassage[], next: SectionPassage) {
  const index = items.findIndex((p) => {
    if (!samePassage(p, next)) return false;
    const a = p.challenge, b = next.challenge;
    if (!a || !b) return true;
    // One editorial disposition cannot stand for two interpretations.
    return (
      a.question === b.question &&
      a.scope === b.scope &&
      a.proposition === b.proposition
    );
  });
  if (index === -1) {
    items.push(next);
    return;
  }
  const old = items[index];
  const challenge = old.challenge && !old.challenge.historical
    ? old.challenge
    : next.challenge ?? old.challenge;
  items[index] = challenge ? { ...old, challenge } : old;
}

export function historicalPassage(p: SectionPassage): SectionPassage {
  return p.challenge
    ? { ...p, challenge: { ...p.challenge, historical: true } }
    : p;
}

// Older saved observations have no proposition. Keep them as unclassified
// leads. Never infer what they refute from a status or source label.
export const counterTarget = z.string().nullable().optional().describe(
  'The exact proposition tested by this objection, including quantifier, comparison basis and period. No verdict. Null for an ordinary observation.',
);

const testSchema = z.strictObject({
  sectionIndex: z.number(),
  status: z.enum([
    'verified',
    'partial',
    'conflict',
    'missing',
    'incomparable',
  ]),
  scope: z.string(),
  primary: z.boolean(),
  rival: z
    .enum(['weakened', 'supported', 'indistinguishable', 'untested'])
    .describe(
      'Classification code only, never the rival hypothesis itself. Rate the contrast against the chapter alternative. Use untested without a usable contrast.',
    ),
  contrast: z
    .strictObject({ sourceIndex: z.number(), page: observationPage, quote: z.string() })
    .nullable(),
  counter: z.boolean().describe('True only if contrast limits the main claim.'),
  counterTo: counterTarget,
  impact: z.string(),
  priority: z.enum(['decisive', 'secondary']),
  next: z.enum(['original', 'comparison', 'counter', 'unavailable', 'none']),
});
// Repeated or contradictory labels are protocol errors. The model must
// submit one complete decision, with the direction on the parent test.
export const testsSchema = z.array(testSchema);
type Test = z.infer<typeof testSchema>;
export type QuestionState = Omit<Test, 'contrast' | 'counter' | 'counterTo'> & {
  question: string;
  alternative: string;
  missing: string;
  support?: SectionPassage;
  contrast?: SectionPassage;
  comparisonLead?: SectionPassage;
  counter: SectionPassage[];
};

function questionIds(sections: string[], scope?: RequestScope) {
  return sections.flatMap((s, i) => (isFormatSection(s, scope) ? [] : [i + 1]));
}

// A malformed sibling field can force a complete new gap audit. Preserve
// independently grounded objections from the decoded response only. Never
// import its conclusion, stop decision, calculations, or a partial JSON prefix.
export function gapObjections(
  design: ResearchDesign,
  sections: string[],
  sources: Chunk[],
  scope?: RequestScope,
) {
  const ids = new Set(questionIds(sections, scope));
  const retained = new Map<number, SectionPassage[]>();
  const originals = new Map<number, { version: string; text: string }>();
  // A wrong enum elsewhere (even in this row) cannot change whether
  // these fields identify a passage and a proposition. Do not coerce
  // malformed flags, unofficial nested fields, or an invented locator.
  const candidate = z.object({
    sectionIndex: testSchema.shape.sectionIndex,
    scope: testSchema.shape.scope,
    contrast: testSchema.shape.contrast,
    counter: z.literal(true),
    counterTo: z.string(),
  });
  return {
    rejectedGap(draft: unknown) {
      const rows = z.object({ tests: z.array(z.unknown()) }).safeParse(draft);
      if (!rows.success) return;
      for (const row of rows.data.tests) {
        const parsed = candidate.safeParse(row);
        if (!parsed.success) continue;
        const test = parsed.data;
        const id = test.sectionIndex;
        if (!ids.has(id) || !test.counterTo.trim() ||
            !test.scope.trim() || !test.contrast) continue;
        const hit = locateQuote(test.contrast, sources);
        if (!hit || hit.needsReview) continue;
        if (!originals.has(hit.sourceIndex)) {
          const source = sources[hit.sourceIndex - 1];
          originals.set(hit.sourceIndex, { version: originalVersion(source), text: source.content });
        }
        const pointers = retained.get(id) ?? [];
        addObjection(pointers, {
          ...hit,
          challenge: {
            question: design.chapters[id - 1].question,
            scope: test.scope,
            proposition: test.counterTo.trim(),
            historical: true,
          },
        });
        retained.set(id, pointers);
      }
    },
    restore(questions: QuestionState[]) {
      let restored = 0;
      for (const [index, snapshot] of originals) {
        const source = sources[index - 1];
        if (!source || snapshot.text !== source.content || snapshot.version !== originalVersion(source))
          throw new Error('Incomplete original coverage');
      }
      for (const [id, pointers] of retained) {
        const current = questions.find((q) => q.sectionIndex === id);
        if (!current) throw new Error('Invalid research plan');
        const previous = current.counter.length;
        for (const p of pointers) {
          const hit = locateQuote({ ...p, page: p.page ?? 0 }, sources);
          if (!hit || hit.needsReview) throw new Error('Incomplete original coverage');
          addObjection(current.counter, p);
        }
        restored += current.counter.length - previous;
      }
      return restored;
    },
  };
}

export function testInstructions(sections: string[], scope?: RequestScope) {
  const ids = questionIds(sections, scope);
  return (
    (scope?.challenges.length ? challengeInstructions + ' ' : '') +
    'For this outline return exactly ' +
    ids.length +
    ' tests with sectionIndex values ' +
    JSON.stringify(ids) +
    ' in that order. Audit all subjects and alternatives, then consolidate each section into ONE test. Never add test rows for separate companies, metrics or subquestions. Retain material gaps and counterevidence in that section. ' +
    'Complete every test including the last one. Always supply priority and next after impact. In JSON strings escape internal double quotes. Keep these protocol labels in English. ' +
    (['status', 'rival', 'priority', 'next'] as const)
      .map(
        (key) =>
          key +
          ' must be one of ' +
          testSchema.shape[key].options.join(', ') +
          '. ',
      )
      .join('') +
    'Each tests[].rival is a single English classification code, never a description of a competing explanation. The competing explanation is already specified in design.chapters[].alternative. Use rival=weakened when the comparison weakens the alternative, supported when it favors the alternative, indistinguishable when it fits both, and untested without a usable contrast. contrast is null or contains only sourceIndex, page and quote. Supply the physical PDF page, or 0 for unpaged text. Never substitute the printed page number. Place the boolean counter alongside contrast on the test, never inside it. ' +
    'In scope name the observed subject, period and denominator. primary is true only if the coverage quote is the original observation, not a secondary report or a document about the measure. In contrast supply a DIFFERENT exact 8–180 character observation testing the comparator or strongest rival, with its current numbered source, or null. A different passage from the same original is allowed. A provisional or incomplete reading is not a verified objection. Identify its limits in gap and use counter=false. Set counter=true only if this observation actually weakens or limits the leading claim. Name that precise proposition, preserving quantifiers, negations, baseline and measurement scope, and describe the effect in impact. A rival can be weakened without the leading claim being established. Keep those directions separate. Never invent contrary evidence. Assess the rival relative to those observations. A keyword, manual, proposal, repeated account or a missing measurement cannot test a rival. ' +
    'For counter=true supply counterTo as the exact declarative proposition under challenge. For counter=false use null. Conflict between two reports alone does not determine which proposition is weakened. Re-evaluate earlier leads under their own definitions. ' +
    'Use verified only when the original and contrast settle the stated question, including its rival. Distinguish conflicting results, incomparable definitions, partial support and missing data. A bounded descriptive answer may survive unresolved causality. Put the missing observation in coverage.gap and the resulting narrower conclusion or reversal condition in impact. Mark priority decisive if an answer could change the central judgment. Use next=unavailable only with a specific reason further retrieval cannot resolve it, none only for resolved or immaterial matters. Otherwise identify the needed original, comparison or counter-test. Reassess earlier conflicts, even after a change in source ordering.'
  );
}

export function testIssue(
  tests: Test[],
  sections: string[],
  sources: Chunk[],
  scope?: RequestScope,
) {
  const ids = questionIds(sections, scope);
  if (
    tests.length !== ids.length ||
    tests.some(
      (t, i) =>
        t.sectionIndex !== ids[i] || !t.impact.trim() || !t.scope.trim(),
    )
  )
    return (
      'Give one test with scope and impact for each substantive section in order: ' +
      ids.join(', ') +
      '. Received ' +
      JSON.stringify(tests.map((t) => t.sectionIndex)) +
      '. Consolidate all subquestions by section. Each contrast must be null or exactly {"sourceIndex":number,"page":number,"quote":string}. Put counter only on the parent test.'
    );
  for (const t of tests) {
    if (t.counter ? !t.counterTo?.trim() : t.counterTo != null)
      return 'For each counter give the proposition under test in counterTo, otherwise use null.';
    const contrast = t.contrast && locateQuote(t.contrast, sources);
    if ((t.counter && !t.contrast) || (t.contrast && !contrast))
      return (
        'Locate the contrast verbatim using its physical page (0 for unpaged evidence) for section ' +
        t.sectionIndex +
        ' or use null and counter=false.'
      );
    if (t.counter && contrast?.needsReview)
      return 'Section ' + t.sectionIndex +
        ' uses a provisional observation as verified contrary evidence. Locate a verified observation or keep the uncertainty in the gap and set counter=false.';
  }
}

export function assessQuestions(
  design: ResearchDesign,
  sections: string[],
  coverage: Row[],
  tests: Test[],
  sources: Chunk[],
  previous: QuestionState[],
  previousSources: Chunk[],
  chinese: boolean,
  scope?: RequestScope,
) {
  const states: QuestionState[] = [];
  const comparisons = new Set<string>();
  const versions = new Map<Chunk, string>();
  function version(source: Chunk) {
    if (!versions.has(source)) versions.set(source, originalVersion(source));
    return versions.get(source);
  }
  const anchors = new Set<string>();
  for (const row of coverage) {
    const id = row.sectionIndex;
    if (isFormatSection(sections[id - 1], scope)) continue;
    const chapter = design.chapters[id - 1];
    const test = tests.find((t) => t.sectionIndex === id);
    if (!test || (test.counter && !test.counterTo?.trim()))
      throw new Error('Invalid research plan');
    const located = locateQuote(row, sources);
    const support = located?.needsReview ? undefined : located;
    const independent = !!support && !anchors.has(quoteKey(support.quote));
    if (support) anchors.add(quoteKey(support.quote));
    const other = test.contrast && locateQuote(test.contrast, sources);
    const overlaps =
      other &&
      support &&
      (quoteKey(other.quote).includes(quoteKey(support.quote)) ||
        quoteKey(support.quote).includes(quoteKey(other.quote)));
    // Independence and relevance are different questions. A quotation
    // can contain the first one verbatim while explicitly denying it.
    // Never promote that overlap into an independent resolving test, but
    // carry the complete objection to review under its original target.
    const observation = other && !other.needsReview ? other : undefined;
    const contrast = overlaps ? undefined : observation;
    // The same row under different table headings can carry different
    // meanings. Keep both addresses for reading without certifying the
    // comparison or awarding progress for a second copy of one finding.
    const comparisonLead =
      overlaps && support && observation && !test.counter && !samePassage(support, observation)
        ? observation
        : undefined;
    const counter: SectionPassage[] = [];
    if (test.counter && observation)
      counter.push({
        ...observation,
        challenge: {
          question: chapter.question,
          scope: test.scope,
          proposition: test.counterTo?.trim() || undefined,
        },
      });
    // Rebind objections after re-ranking, even when the reviewer chose
    // another contrast. A displaced passage must never keep its old ID.
    const prior = previous.find((q) => q.sectionIndex === id);
    let lost = false;
    for (const old of prior?.counter ?? []) {
      const previousRecord = previousSources[old.sourceIndex - 1];
      const url = previousRecord?.metadata.url;
      const current =
        url &&
        sources.flatMap((s, i) => {
          if (
            s.metadata.url !== url ||
            version(s) !== version(previousRecord) ||
            (previousRecord.metadata.revision &&
              (s.metadata.start !== previousRecord.metadata.start ||
                s.metadata.end !== previousRecord.metadata.end))
          )
            return [];
          const p = locateQuote(
            { sourceIndex: i + 1, quote: old.quote, page: old.page ?? 0 },
            sources,
          );
          return p && !p.needsReview && p.page === old.page ? [p] : [];
        })[0];
      if (!current) {
        lost = true;
        continue;
      }
      addObjection(
        counter,
        historicalPassage({
          ...current,
          challenge: old.challenge ?? {
            question: prior!.question,
            scope: prior!.scope,
          },
        }),
      );
    }
    const pair =
      support && contrast
        ? JSON.stringify(
            [quoteKey(support.quote), quoteKey(contrast.quote)].sort(),
          )
        : undefined;
    const reused = !!pair && comparisons.has(pair);
    if (pair) comparisons.add(pair);
    const rival = contrast ? test.rival : 'untested';
    const primary = !!support && !!test.primary;
    const verified =
      primary &&
      independent &&
      !reused &&
      !lost &&
      !!contrast &&
      test.status === 'verified' &&
      ['weakened', 'supported'].includes(rival) &&
      !row.gap.trim();
    const status = !support
      ? 'missing'
      : verified
        ? 'verified'
        : test.status === 'incomparable'
          ? 'incomparable'
          : test.status === 'conflict' && contrast
            ? 'conflict'
            : 'partial';
    const hasGap = !!row.gap.trim();
    // A failed verification has a specific, inspectable cause. Do not
    // manufacture a claim about what the publication contains, or about
    // a mechanism the user may never have asked us to identify.
    const checks: string[] = [];
    if (!support)
      checks.push(chinese ? '主引文未通过核验' : 'unverified main observation');
    else if (!independent)
      checks.push(chinese ? '主引文已用于另一问题' : 'reused main observation');
    else if (!primary)
      checks.push(chinese ? '原始出处未确认' : 'primary origin unconfirmed');
    if (lost)
      checks.push(chinese ? '原反证未能重新定位' : 'prior objection no longer located');
    if (!contrast)
      checks.push(chinese ? '缺少可核验的独立对照' : 'no verified distinct contrast');
    else if (reused)
      checks.push(chinese ? '对照组合已用于另一问题' : 'reused comparison');
    else if (rival === 'untested' || rival === 'indistinguishable')
      checks.push(chinese ? '尚未区分竞争解释' : 'rival explanations unresolved');
    if (status !== 'verified' && !hasGap) {
      // Keep the planner's actual proposed test as an open task, never a
      // generated substitute for an observed outcome.
      const pending = (chinese ? '待核对' : 'To verify ') + chapter.evidence;
      row.gap = [...checks, pending].join(chinese ? '。' : '. ');
    }
    const next = verified
      ? 'none'
      : test.next === 'unavailable' && hasGap && !lost
        ? 'unavailable'
        : test.next === 'none' && test.priority === 'secondary'
          ? 'none'
          : ['original', 'counter', 'comparison'].includes(test.next)
            ? test.next
            : !primary
              ? 'original'
              : 'comparison';
    states.push({
      sectionIndex: id,
      question: chapter.question,
      alternative: chapter.alternative,
      scope: test.scope,
      status,
      primary,
      rival,
      support,
      contrast,
      ...(comparisonLead && { comparisonLead }),
      counter,
      missing: row.gap.trim(),
      impact: test.impact,
      priority: test.priority,
      next,
    });
  }
  return states;
}

// Count each evidence milestone once per question. Rotating quotes, URLs,
// wordings, or recovering a previous status cannot reset a stall.
export function recordProgress(states: QuestionState[], reached: Set<string>) {
  const before = reached.size;
  for (const q of states) {
    const key = q.sectionIndex + '/';
    if (q.support) reached.add(key + 'observation');
    if (q.primary) reached.add(key + 'original');
    if (q.contrast) reached.add(key + 'contrast');
    if (q.counter.some((c) => !c.challenge?.historical))
      reached.add(key + 'counter');
    if (q.status === 'verified') reached.add(key + 'resolved');
  }
  return reached.size - before;
}

export function pendingQuestions(states: QuestionState[]) {
  const weight = (s: QuestionState) =>
    (s.priority === 'decisive' ? 8 : 0) +
    (s.status === 'conflict' ? 4 : 0) +
    (!s.support ? 2 : 0) +
    (!s.primary ? 1 : 0);
  return states
    .filter((s) => s.next !== 'none' && s.next !== 'unavailable')
    .sort((a, b) => weight(b) - weight(a));
}
