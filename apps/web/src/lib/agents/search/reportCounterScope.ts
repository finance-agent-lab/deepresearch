import { z } from 'zod';
import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { eligibleObservation, quoteKey } from './evidence.ts';
import { logicEvidenceId, manuscriptId } from './reportLogicScope.ts';
import type { auditProse } from './reportProse.ts';
import { retainedContext } from './sourceWindows.ts';

type Prose = ReturnType<typeof auditProse>;
const relation = {
  contradicts: 'accepted',
  reduces_confidence: 'weakened',
  not_contrary: 'excluded',
  indeterminate: 'unresolved',
} as const;

const finding = z.strictObject({
  id: z.number(),
  verdict: z.enum(['supported', 'unsupported']),
  relation: z.enum(['contradicts', 'reduces_confidence', 'not_contrary', 'indeterminate']),
  fault: z.enum(['none', 'observation', 'reason', 'effect']),
  basis: z.string(),
});
type Finding = z.infer<typeof finding>;
export const counterReviewSchema = z.strictObject({ reviews: z.array(finding) });
const recorded = z.strictObject({
  digest: z.string(),
  reviews: z.array(finding),
});

// Keep the source in context. An excerpt within a denial, conditional or
// correction cannot be judged by the quoted substring alone.
export function counterTargets(prose: Prose, sources: Chunk[]) {
  if (prose.status !== 'verified') throw new Error('Report verification failed');
  const context = retainedContext(sources);
  const sourceIds = new Map(sources.map((source, i) => [source, i + 1] as const));
  const originals = new Map<number, ReturnType<typeof evidencePassages>>();
  return prose.counterEvidence.map((p, i) => {
    const { decision, sourceIndex, page, reasonLine, effectLine } = p;
    const source = sources[sourceIndex - 1];
    if (!Number.isSafeInteger(sourceIndex) || !source || !decision || !reasonLine || !effectLine ||
        decision.counterIndex !== p.counterIndex || !quoteKey(p.quote))
      throw new Error('Report verification failed');
    if (!originals.has(sourceIndex)) {
      if (!eligibleObservation(source)) throw new Error('Report verification failed');
      originals.set(sourceIndex, evidencePassages(source));
    }
    const records = originals.get(sourceIndex)!.filter((part) =>
      !part.needsReview && (part.page ?? source.metadata.page) === page &&
      quoteKey(part.text).includes(quoteKey(p.quote)),
    );
    if (!records.length) throw new Error('Report verification failed');
    const related = new Set<Chunk>();
    const gaps = context([{ source, page, quote: p.quote, required: true }], undefined, related);
    if (gaps.length) throw new Error('Incomplete original coverage');
    const neighbors = [...related].sort((a, b) => a.metadata.start - b.metadata.start)
      .flatMap((part) => {
        const m = part.metadata;
        if (!eligibleObservation(part)) throw new Error('Report verification failed');
        const passages = evidencePassages(part).filter((r) =>
          !r.needsReview && (r.page ?? m.page) === page);
        if (!passages.length && part.content.trim()) throw new Error('Incomplete original coverage');
        return passages.map((r) => ({
          sourceIndex: sourceIds.get(part)!, page, text: r.text,
          position: m.start < source.metadata.start ? 'before' : 'after',
        }));
      });
    const id = i + 1;
    const { disposition, line, observation, reason, effect, quote } = decision;
    return {
      id,
      disposition,
      records: records.map((r) => r.text),
      neighbors,
      item: {
        id, section: p.section, sectionIndex: p.sectionIndex, counterIndex: p.counterIndex,
        challenge: p.challenge && {
          question: p.challenge.question, scope: p.challenge.scope,
          proposition: p.challenge.proposition, historical: p.challenge.historical,
        },
        sourceIndex, page, original: p.quote, selectedQuote: quote,
        observation: { line, text: observation },
        reason: { line: reasonLine, text: reason },
        effect: { line: effectLine, text: effect },
      },
    };
  });
}
export type CounterTarget = ReturnType<typeof counterTargets>[number];

export function counterReviewIssue(batch: CounterTarget[], rows: Finding[]) {
  if (rows.length !== batch.length || rows.some((r, i) =>
    r.id !== batch[i].id || !r.basis.trim() ||
    (r.basis.trim().length < 4 && !counterDisagreement(batch[i], r)) ||
    (r.verdict === 'supported' && r.fault !== 'none')))
    return 'Check every objection in order, with its own id and specific basis. A supported mapping requires fault=none.';
}

export function counterDisagreement(t: CounterTarget, row: Finding) {
  return row.verdict === 'unsupported' || relation[row.relation] !== t.disposition;
}

export function counterBindings(
  report: string, sources: Chunk[], targets: CounterTarget[], rows: Finding[],
) {
  if (counterReviewIssue(targets, rows)) throw new Error('Report verification failed');
  const findings = targets.flatMap((t, i) => {
    const r = rows[i];
    if (!counterDisagreement(t, r)) return [];
    const location = r.fault === 'none' ? undefined : t.item[r.fault];
    const reason = '反证原文、所针对的命题与正文处置不一致。' +
      JSON.stringify({ ...t.item, disposition: t.disposition, relation: r.relation, basis: r.basis });
    return [{
      issue: location ? '第' + location.line + '行，' + reason : reason,
      disputed: location && { line: location.line, claim: location.text },
    }];
  });
  const reviews = recorded.shape.reviews.parse(rows);
  const digest = manuscriptId(JSON.stringify([
    manuscriptId(report), logicEvidenceId(sources),
    targets.map(({ item, disposition }) => [item, disposition]), reviews,
  ]));
  return {
    record: { digest, reviews },
    issues: findings.map((f) => f.issue),
    disputedClauses: findings.flatMap((f) => f.disputed ? [f.disputed] : []),
    unlocated: findings.some((f) => !f.disputed),
  };
}

// Replay against the published text, original pointers and terminal editor
// decisions. No reclassification or new model call is allowed in replay.
export function replayCounters(
  report: string, sources: Chunk[], prose: Prose, saved: unknown,
) {
  const parsed = recorded.safeParse(saved);
  if (!parsed.success) return '缺少反证原文与正文处置的独立复核记录。';
  try {
    const targets = counterTargets(prose, sources);
    const result = counterBindings(report, sources, targets, parsed.data.reviews);
    if (result.record.digest !== parsed.data.digest)
      return '反证复核记录与当前稿件、命题或原文不符。';
    return result.issues[0];
  } catch {
    return '反证复核的原文、正文位置或编号未完整对应。';
  }
}
