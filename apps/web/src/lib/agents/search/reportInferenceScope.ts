import { z } from 'zod';
import type { VerifiedAnalysis } from './semanticCalculations.ts';
import type { Chunk } from '../../types';
import { maskNonProse, scanCitations } from '../../utils/citations.ts';
import { citedIds, reviewPassages } from './reportPassageContext.ts';
import { containsPassageQuote } from '../../utils/pdfEvidence.ts';
import { sentences } from './reportProse.ts';

const assessmentSchema = z.strictObject({
  id: z.number(),
  verdict: z.enum([
    'noncausal',
    'identified_effect',
    'attributed_explanation',
    'bounded',
    'unsupported',
  ]),
  evidence: z.array(z.string()),
  basis: z.string(),
  alternative: z.string(),
  test: z.string(),
});
export const resultSchema = z.strictObject({
  reviews: z.array(assessmentSchema),
});
export type Review = z.infer<typeof resultSchema>['reviews'][number];
export type Target = {
  id: number;
  line: number;
  claim: string;
  paragraph: string;
  evidence: string[];
};
export function inferenceScope(sources: Chunk[], protectedText: string[]) {
  const { records, index, payload } = reviewPassages(sources);
  const excluded = new Set(protectedText.flatMap((t) => t.split('\n')));
  function select(report: string, clauses = false) {
    const targets: Target[] = [];
    const raw = report.split('\n');
    for (const [i, paragraph] of maskNonProse(report).split('\n').entries()) {
      // Review all prose, including negations and claims with no connective.
      if (
        !paragraph.trim() ||
        excluded.has(raw[i]) ||
        /^\s*[|:\s-]+$/.test(paragraph) ||
        (!clauses && /^\s*#{1,6}\s/.test(paragraph))
      )
        continue;
      // Keep the normal sentence intact for citation/causal review. An
      // additional literal reading covers each branch and substantive title.
      // Semicolons within a physical page locator must stay inside the locator.
      const parts = sentences(paragraph).flatMap((sentence) => {
        if (!clauses) return [sentence];
        const spans = scanCitations(sentence);
        const parts: string[] = [];
        let start = 0;
        for (const match of sentence.matchAll(/[;；]/gu)) {
          const i = match.index;
          if (spans.some((s) => s.index <= i && i < s.end)) continue;
          parts.push(sentence.slice(start, i + 1).trim());
          start = i + 1;
        }
        if (start < sentence.length) parts.push(sentence.slice(start).trim());
        return parts;
      });
      for (const claim of parts) {
        if (!claim.trim()) continue;
        // Never borrow a different page for a direct citation. An uncited
        // inference can only be tested against the premises in its paragraph.
        const refs =
          scanCitations(claim).length ||
          /\]\((?!\s*(?:PDF|第|p\.))/i.test(raw[i])
            ? claim
            : paragraph;
        targets.push({
          id: targets.length + 1,
          line: i + 1,
          claim,
          paragraph,
          evidence: citedIds(refs, records),
        });
      }
    }
    return targets;
  }
  return { select, index, payload };
}

// Keep authenticated measurements and operations distinct from planning
// rationale, writing instructions, chapter labels and earlier decisions.
function arithmetic(book?: VerifiedAnalysis) {
  if (!book?.results.length) return { results: [] };
  return {
    inputs: book.plan.inputs.map(
      ({
        id,
        sourceIndex,
        page,
        metric,
        unit,
        period,
        subject,
        scope,
        decimal,
      }) => ({
        id,
        sourceIndex,
        page,
        metric,
        unit,
        period,
        subject,
        scope,
        decimal,
      }),
    ),
    steps: book.plan.steps.map(({ id, operation, left, right, precision }) => ({
      id,
      operation,
      left,
      right,
      precision,
    })),
    results: book.results.map(({ id, metric, unit, value, display }) => ({
      id,
      metric,
      unit,
      value,
      display,
    })),
  };
}

export function auditMeasurements(
  index: ReturnType<typeof inferenceScope>['index'],
  book?: VerifiedAnalysis,
) {
  const approved = arithmetic(book);
  // Scope a calculation to the clause that actually cites its inputs. Two
  // observations on the same page may be used for quite different claims.
  // Preserve dependency order so an omitted input removes its descendants.
  const measures = new Map<string, string[]>();
  function measurements(target: Pick<Target, 'evidence'>) {
    if (!book || !approved.results.length) return [];
    const key = JSON.stringify(target.evidence);
    const cached = measures.get(key);
    if (cached) return cached;
    const available = new Set<string>();
    for (const input of book.plan.inputs) {
      if (
        target.evidence.some((id) => {
          const passage = index.get(id);
          return (
            passage &&
            id.startsWith(input.sourceIndex + '.') &&
            passage.page === input.page &&
            containsPassageQuote(passage.text, input.quote)
          );
        })
      )
        available.add(input.id);
    }
    for (const step of book.plan.steps) {
      if (available.has(step.left) && available.has(step.right))
        available.add(step.id);
    }
    const ids = [...available];
    measures.set(key, ids);
    return ids;
  }
  // Filter AFTER computing each target's dependency closure. Combining
  // passages first could authorize a result no single target can verify.
  function scopedArithmetic(batch: { measurementIds: string[] }[]) {
    const allowed = new Set(batch.flatMap((row) => row.measurementIds));
    if (!allowed.size) return { results: [] };
    return {
      inputs: approved.inputs?.filter((r) => allowed.has(r.id)),
      steps: approved.steps?.filter((r) => allowed.has(r.id)),
      results: approved.results.filter((r) => allowed.has(r.id)),
    };
  }
  return { measurements, scopedArithmetic };
}

export function invalidAssessment(batch: Target[], reviews: Review[]) {
  if (
    reviews.length !== batch.length ||
    reviews.some((r, i) => r.id !== batch[i].id)
  )
    return 'Check every supplied target exactly once in order, using the original id.';
  const missingBasis: number[] = [];
  const incomplete: number[] = [];
  const invalidEvidence: number[] = [];
  for (const [i, r] of reviews.entries()) {
    if (r.verdict === 'noncausal') {
      if (!r.basis.trim()) missingBasis.push(r.id);
    } else if (
      ![r.basis, r.test, r.alternative].every((s) => s.trim().length >= 4)
    ) {
      incomplete.push(r.id);
    }
    if (
      r.evidence.some((id) => !batch[i].evidence.includes(id)) ||
      (!r.evidence.length &&
        ['identified_effect', 'attributed_explanation'].includes(r.verdict))
    )
      invalidEvidence.push(r.id);
  }
  const issues = [];
  if (missingBasis.length)
    issues.push(
      'Ids ' +
        missingBasis.join(', ') +
        ': basis must be nonempty even for noncausal. State what each sentence reports and why there is no causal assertion. Only alternative and test may be empty for noncausal.',
    );
  if (incomplete.length)
    issues.push(
      'Ids ' +
        incomplete.join(', ') +
        ': state the observation in basis, a specific alternative and a distinguishing test. Each must contain at least four characters.',
    );
  if (invalidEvidence.length)
    issues.push(
      'Ids ' +
        invalidEvidence.join(', ') +
        ': cite only the evidence IDs listed for each claim. An effect or attribution needs at least one. Without support use unsupported.',
    );
  return issues.join(' ') || undefined;
}

const rebuttal = z.strictObject({
  id: z.number(),
  error: z.enum([
    'reversed_meaning',
    'invented_stronger_claim',
    'misread_attribution',
    'arithmetic_identity',
  ]),
  token: z.string(),
  reason: z.string(),
});
export const rebuttals = z.array(rebuttal);
export type Rebuttal = z.infer<typeof rebuttal>;
type Quote = { sourceIndex: number; page: number; text: string };
export function rebuttalProof(
  t: Target | undefined,
  r: Rebuttal,
  q: Quote | undefined,
  index: ReturnType<typeof inferenceScope>['index'],
) {
  if (!q || !t || t.id !== r.id || r.reason.trim().length < 16) return;
  const part = t.evidence.find((id) => {
    const p = index.get(id);
    return (
      Number(id.split('.')[0]) === q.sourceIndex &&
      p?.page === q.page &&
      p.text.includes(q.text)
    );
  });
  if (part)
    return { id: r.id, error: r.error, reason: r.reason, part, quote: q.text };
}

const savedReviews = z.array(
  assessmentSchema.extend({
    line: z.number(),
    claim: z.string(),
  }),
);
const savedProof = z.array(
  rebuttal
    .omit({ token: true })
    .extend({ part: z.string(), quote: z.string() }),
);

// Rebind verdicts and any dissent to the exact final lines and original
// passages. A matching trace verifies scope, not the truth of a judgment.
export function verifyInferences(
  report: string,
  sources: Chunk[],
  protectedText: string[],
  saved: unknown,
  proofs: unknown,
) {
  const { select, index } = inferenceScope(sources, protectedText);
  const targets = select(report);
  const reviews = savedReviews.safeParse(saved);
  const proof = savedProof.safeParse(proofs);
  if (
    !reviews.success ||
    !proof.success ||
    invalidAssessment(targets, reviews.data) ||
    reviews.data.some(
      (r, i) => r.line !== targets[i].line || r.claim !== targets[i].claim,
    )
  )
    return '推论复核记录缺失，或与正文和原文位置不符。';
  const rejected = reviews.data.filter((r) => r.verdict === 'unsupported');
  if (
    rejected.length !== proof.data.length ||
    rejected.some(
      (r) =>
        !proof.data.some(
          (p) =>
            p.id === r.id &&
            p.reason.trim().length >= 16 &&
            p.quote.trim().length >= 8 &&
            targets[r.id - 1].evidence.includes(p.part) &&
            index.get(p.part)?.text.includes(p.quote),
        ),
    )
  )
    return '终稿仍有未经解决的推论质疑。';
}
