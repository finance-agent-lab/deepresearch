import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Chunk } from '../../types';
import { maskNonProse } from '../../utils/citations.ts';
import { reportDigest } from '../../utils/reportIntegrity.ts';
import type { RequestScope } from './requestScope.ts';
import { inferenceScope, type Target } from './reportInferenceScope.ts';

// The reader describes the author's operator, not whether it is warranted.
// One clause may contain multiple propositions with different quantifiers.
const link = z.strictObject({
  premise: z.string(),
  proposition: z.string(),
  changeFrom: z.number().nullable().describe(
    'When the text claims a change of evidential force against the same proposition, the 1-based earlier link in THIS unit. Otherwise null.',
  ),
  force: z.enum([
    'supports',
    'weakens',
    'proves',
    'refutes',
    'compatible',
    'does_not_prove',
    'does_not_refute',
    'necessary',
    'ambiguous',
  ]),
});
export const readingSchema = z.strictObject({
  relations: z.array(
    z.strictObject({
      id: z.number(),
      kind: z.enum(['statement', 'argument']),
      links: z.array(link),
    }),
  ),
});
export const judgmentSchema = z.strictObject({
  judgments: z.array(
    z.strictObject({
      id: z.number(),
      direction: z.enum([
        'entails',
        'favors',
        'open',
        'disfavors',
        'excludes',
        'invalid',
      ]),
      necessary: z.boolean(),
      evidence: z.array(z.string()),
      basis: z.string(),
    }),
  ),
});
type Reading = z.infer<typeof readingSchema>['relations'][number];
type Judgment = z.infer<typeof judgmentSchema>['judgments'][number];

// A repaired response can discover another implication in a clause that
// was valid in the first response. Keep its own changeFrom references
// when folding the two ordered sets into one independently checked list.
export function mergeReadings(rows: Reading[], alternatives: { id: number }[]) {
  if (!alternatives.length) return rows;
  const result = rows.map((row) => ({ ...row, links: [...row.links] }));
  const byId = new Map(result.map((row) => [row.id, row]));
  for (const value of alternatives) {
    const row = readingSchema.shape.relations.element.parse(value);
    const current = byId.get(row.id);
    if (!current || row.kind !== 'argument') throw new Error('Report verification failed');
    const positions: number[] = [];
    for (const item of row.links) {
      const earlier = item.changeFrom == null ? null : positions[item.changeFrom - 1];
      if (earlier === undefined) throw new Error('Report verification failed');
      const same = current.links.findIndex((link) =>
        link.premise.trim() === item.premise.trim() &&
        link.proposition.trim() === item.proposition.trim() &&
        link.force === item.force && link.changeFrom === earlier);
      positions.push(same >= 0 ? same + 1 :
        current.links.push({ ...item, changeFrom: earlier }));
    }
  }
  return result;
}

export function readingIssue(targets: Target[], rows: Reading[]) {
  if (
    rows.length !== targets.length ||
    rows.some((r, i) => r.id !== targets[i].id)
  )
    return 'Return one reading for every supplied id in order, including statements and every branch.';
  const bad = rows.filter(
    (r) =>
      (r.kind === 'argument') !== !!r.links.length ||
      r.links.some(
        (l) =>
          !l.premise.trim() ||
          !l.proposition.trim() ||
          l.premise.trim() === l.proposition.trim(),
      ),
  );
  if (bad.length)
    return (
      'For ids ' +
      bad.map((b) => b.id).join(',') +
      ' give one or more distinct premise/proposition pairs per argument. Only statements take links=[]. Do not omit disputed links.'
    );
  for (const row of rows) {
    for (const [i, item] of row.links.entries()) {
      const n = item.changeFrom;
      if (n == null) continue;
      const earlier = row.links[n - 1];
      if (
        !Number.isSafeInteger(n) || n < 1 || n > i || !earlier ||
        earlier.proposition.trim() !== item.proposition.trim() ||
        earlier.premise.trim() === item.premise.trim()
      )
        return (
          'In unit ' + row.id +
          ' link both observations explicitly. changeFrom points to an earlier link in this unit, starting at 1. Use distinct state-specific premises and repeat the same proposition exactly. A genuinely different target requires its own independent link.'
        );
    }
  }
}

// The judge sees no wording, role labels, verdicts or proposed direction.
// Only the original passage IDs available to THIS clause can be used.
export function blindPairs(targets: Target[], rows: Reading[]) {
  let next = 0;
  return rows.flatMap((r, i) =>
    r.links.map(({ premise, proposition }) => ({
      id: ++next,
      premise,
      proposition,
      evidence: targets[i].evidence,
    })),
  );
}
type Pair = ReturnType<typeof blindPairs>[number];
export function judgmentIssue(pairs: Pair[], results: Judgment[]) {
  if (
    results.length !== pairs.length ||
    results.some((v, i) => v.id !== pairs[i].id)
  )
    return 'Return one judgment for every pair id in order. Never renumber or skip pairs.';
  const bad = results.filter(
    (v, i) =>
      v.basis.trim().length < 4 ||
      v.evidence.some((id) => !pairs[i].evidence.includes(id)),
  );
  if (bad.length)
    return (
      'For ids ' +
      bad.map((v) => v.id).join(',') +
      ' explain the actual contrast or counterexample in basis. Cite only that pair’s passage ids, or [] for pure logic.'
    );
}

// Distinguish incompatibility from missing support. In particular, an
// observation compatible with a universal statement is not a counterexample.
export function follows(
  force: z.infer<typeof link>['force'],
  result: Pick<Judgment, 'direction' | 'necessary'>,
) {
  const { direction: d } = result;
  if (d === 'invalid') return false;
  switch (force) {
    case 'proves':
      return d === 'entails';
    case 'refutes':
      return d === 'excludes';
    case 'supports':
      return d === 'entails' || d === 'favors';
    case 'weakens':
      return d === 'excludes' || d === 'disfavors';
    case 'compatible':
      return d !== 'excludes';
    case 'does_not_prove':
      return d !== 'entails';
    case 'does_not_refute':
      return d !== 'excludes';
    case 'necessary':
      // Do not approve a prerequisite the judge says would actually
      // exclude the outcome, even if it also checked "necessary".
      return result.necessary && d !== 'excludes';
    case 'ambiguous':
      return false;
  }
}

// A true counterexample cannot coexist with the proposition. Test the
// three relevant truth assignments without neighboring facts. The initial
// judge can otherwise cite a *different* counterexample on the same page.
export const possibilitySchema = z.strictObject({
  possibilities: z.array(
    z.strictObject({
      id: z.number(),
      together: z.boolean(),
      premiseAlone: z.boolean(),
      propositionAlone: z.boolean(),
      basis: z.string(),
    }),
  ),
});
type Possibility = z.infer<typeof possibilitySchema>['possibilities'][number];
export function strictPairs(relations: Reading[], judgments: Judgment[]) {
  let i = 0;
  return relations.flatMap(({ links }) => {
    const related = new Set(links.map((l) => l.changeFrom));
    return links.flatMap(({ force, premise, proposition, changeFrom }, j) => {
      const verdict = judgments[i++];
      // Test both sides of a claimed change, including negative operators.
      // E.g. "no longer refutes H" needs a possible world with E AND H.
      const strict = changeFrom != null || related.has(j + 1) ||
        ['proves', 'refutes', 'necessary', 'compatible', 'does_not_prove', 'does_not_refute'].includes(force);
      return strict && follows(force, verdict)
        ? [{ id: verdict.id, premise, proposition }]
        : [];
    });
  });
}
export function possibilityIssue(
  pairs: ReturnType<typeof strictPairs>,
  rows: Possibility[],
) {
  if (
    rows.length !== pairs.length ||
    rows.some((v, i) => v.id !== pairs[i].id || v.basis.trim().length < 4)
  )
    return 'Check each supplied id exactly once in order with a specific basis for the possibilities.';
}
function consistent(force: z.infer<typeof link>['force'], v?: Possibility) {
  switch (force) {
    case 'proves':
      return !!v?.together && !v.premiseAlone;
    case 'refutes':
      return !!v?.premiseAlone && !v.together;
    case 'necessary':
      return !!v?.together && !v.propositionAlone;
    case 'does_not_refute':
    case 'compatible':
      return !!v?.together;
    case 'supports':
      return !v || v.together;
    case 'does_not_prove':
      return !!v?.premiseAlone;
    case 'weakens':
      return !v || v.premiseAlone;
    default:
      return true;
  }
}
// Compare the two independent assessments with each other as well as with
// the written operator. A weaker wording can fit two incompatible verdicts.
function agrees(j: Judgment, v: Possibility) {
  if (j.necessary && (!v.together || v.propositionAlone)) return false;
  switch (j.direction) {
    case 'entails': return v.together && !v.premiseAlone;
    case 'excludes': return v.premiseAlone && !v.together;
    case 'open': return v.together && v.premiseAlone;
    case 'favors': return v.together;
    case 'disfavors': return v.premiseAlone;
    case 'invalid': return false;
  }
}
const auditSchema = readingSchema
  .merge(judgmentSchema)
  .merge(possibilitySchema)
  .extend({
    manuscript: z.string(),
    evidence: z.string(),
    otherJudgments: judgmentSchema.shape.judgments.optional(),
    otherPossibilities: possibilitySchema.shape.possibilities.optional(),
  });
type Audit = z.infer<typeof auditSchema>;

// Group only identical blind inputs. The same words accompanied by
// different allowed records may legitimately yield different decisions.
function identicalPairs(targets: Target[], rows: Reading[]) {
  const groups = new Map<string, number[]>();
  return blindPairs(targets, rows).map(({ id, premise, proposition, evidence }) => {
    const key = JSON.stringify([premise.trim(), proposition.trim(), [...evidence].sort()]);
    const ids = groups.get(key) ?? [];
    groups.set(key, ids);
    ids.push(id);
    return ids;
  });
}

function indexed<T extends { id: number }>(rows: T[]) {
  const result = new Map<number, T[]>();
  for (const row of rows) {
    const list = result.get(row.id) ?? [];
    list.push(row);
    result.set(row.id, list);
  }
  return result;
}

function assessmentConflicts(record: Audit) {
  const judgments = indexed([...record.judgments, ...(record.otherJudgments ?? [])]);
  const witnesses = indexed([...record.possibilities, ...(record.otherPossibilities ?? [])]);
  // Only the signed verdict, necessity and truth assignments affect the
  // decision. Keep one real example of each combination per shared input.
  const seen = new WeakMap<number[], { all: Judgment[]; tests: Possibility[] }>();
  function decisions(ids: number[]) {
    const existing = seen.get(ids);
    if (existing) return existing;
    const readings = new Map<string, Judgment>();
    const tests = new Map<string, Possibility>();
    for (const id of ids) {
      for (const row of judgments.get(id) ?? [])
        readings.set(row.direction + '/' + row.necessary, row);
      for (const row of witnesses.get(id) ?? [])
        tests.set([row.together, row.premiseAlone, row.propositionAlone].join('/'), row);
    }
    const summary = { all: [...readings.values()], tests: [...tests.values()] };
    seen.set(ids, summary);
    return summary;
  }
  const orientation = (j: Judgment) => {
    if (j.direction === 'entails' || j.direction === 'favors') return 1;
    if (j.direction === 'excludes' || j.direction === 'disfavors') return -1;
    return 0;
  };
  return (id: number, force: z.infer<typeof link>['force'], peers = [id]) => {
    const primary = record.judgments[id - 1];
    if (!primary || !follows(force, primary)) return { judgment: primary };
    if (!witnesses.has(id) && !consistent(force)) return { missingIsolation: id };
    const { all, tests } = decisions(peers);
    const contrary = all.find((r) =>
      !follows(force, r) || orientation(r) !== orientation(primary));
    if (contrary) return { judgment: contrary };
    for (const v of tests) {
      if (!consistent(force, v)) return { isolated: v };
      const mismatch = all.find((r) => !agrees(r, v));
      if (mismatch) return { judgment: mismatch, isolated: v };
    }
  };
}
export const manuscriptId = (text: string) =>
  createHash('sha256').update(text).digest('hex');
// A passage number alone is not a version. The same printed page can
// have a different transcription or refer to another source after a lookup.
export const logicEvidenceId = (sources: Chunk[]) => reportDigest('', sources, '');

// Directional consistency alone cannot detect a perfectly sound argument
// against the wrong proposition. Bind the user's objection to the final
// manuscript and to the exact relationship read by the independent reader.
export const challengeChecks = z.array(
  z.strictObject({
    requestIndex: z.number(),
    resolution: z.enum(['explicit', 'conditional', 'unspecified']),
    answers: z.array(
      z.strictObject({ line: z.number(), quote: z.string(), pair: z.number() }),
    ),
  }),
);

export function challengePairs(targets: Target[], rows: Reading[]) {
  const groups = identicalPairs(targets, rows);
  let id = 0;
  return rows.flatMap((r, i) =>
    r.links.map(({ premise, proposition }) => ({
      pair: ++id,
      ...(groups[id - 1].length > 1 && { group: groups[id - 1][0] }),
      line: targets[i].line,
      claim: targets[i].claim,
      premise,
      proposition,
    })),
  );
}

export function challengeIssue(
  report: string,
  requests: RequestScope['challenges'],
  pairs: ReturnType<typeof challengePairs>,
  value: unknown,
  protectedText: string[],
) {
  if (!requests.length) return;
  const parsed = challengeChecks.safeParse(value);
  if (!parsed.success || parsed.data.length !== requests.length)
    return 'Return one challengeChecks entry for every requested challenge in order.';
  const lines = report.split('\n');
  const prose = maskNonProse(report).split('\n');
  const excluded = new Set(protectedText.flatMap((s) => s.split('\n')));
  const assigned = new Set<number>();
  for (const [i, check] of parsed.data.entries()) {
    const { answers, resolution } = check;
    if (
      check.requestIndex !== i + 1 ||
      !answers.length ||
      (resolution === 'explicit') !== (requests[i].target !== null)
    )
      return 'Keep the requested target and its explicit or unstated status. Identify its answer in the manuscript.';
    const seen = new Set<number>();
    for (const { line, quote, pair } of answers) {
      if (pair > 0 && assigned.has(pair))
        return 'Pair ' + pair + ' already answers another challenge. Distinct observations or interpretations need distinct premise/proposition links, even on the same line. Correct or block a missing answer.';
      const raw = lines[line - 1];
      if (
        !Number.isSafeInteger(line) ||
        !raw ||
        excluded.has(raw) ||
        /^\s*#/.test(raw) ||
        quote.trim().length < 4 ||
        !raw.includes(quote) ||
        !prose[line - 1]?.includes(quote) ||
        !Number.isSafeInteger(pair) ||
        seen.has(pair) ||
        (resolution === 'unspecified'
          ? pair !== 0
          : pairs[pair - 1]?.line !== line ||
            !pairs[pair - 1].claim.includes(quote))
      )
        return 'Quote the answer verbatim from the specific clause of the matching independent pair on that prose line. Use 0 only for an explicitly unresolved target.';
      seen.add(pair);
      if (pair > 0) assigned.add(pair);
    }
  }
}

// The editor locates answers. A different request checks the proposed
// bindings without seeing the first reader's operators or the judges'
// conclusions. A single clause can contain several independent arguments.
const targetReview = z.strictObject({
  id: z.number(),
  verdict: z.enum(['matched', 'unsupported']),
  basis: z.string(),
  readings: z.array(z.strictObject({
    pair: z.number(),
    force: link.shape.force.nullable(),
  })),
});
export const targetReviewSchema = z.strictObject({
  reviews: z.array(targetReview),
});
type TargetReview = z.infer<typeof targetReview>;
const recordedChallenges = z.array(
  challengeChecks.element.extend({
    verification: targetReview.extend({ digest: z.string() }),
  }),
);
export function challengeTargets(
  report: string,
  requests: RequestScope['challenges'],
  checks: z.infer<typeof challengeChecks>,
  pairs: ReturnType<typeof challengePairs>,
  record: Audit,
) {
  const lines = maskNonProse(report).split('\n');
  const groups = new Map<number, number[]>();
  for (const { pair, group } of pairs) {
    if (!group) continue;
    const members = groups.get(group) ?? [];
    members.push(pair);
    groups.set(group, members);
  }
  return checks.map(({ requestIndex, resolution, answers }, i) => {
    const { wording, target, interpretations } = requests[i];
    return {
      id: requestIndex,
      request: { wording, target, interpretations },
      resolution,
      answers: answers.map(({ line, quote, pair }) => {
        const binding = pairs[pair - 1];
        return {
          line, quote, pair, paragraph: lines[line - 1],
          ...(binding?.group && { peers: groups.get(binding.group) }),
          ...(binding && {
            clause: binding.claim,
            premise: binding.premise,
            proposition: binding.proposition,
            passageIds: record.judgments[pair - 1].evidence,
          }),
        };
      }),
    };
  });
}
type ChallengeTarget = ReturnType<typeof challengeTargets>[number];

// Validate the protocol independently of whether a mapping is sound.
// A genuine concern must reach the correction stage, never a new vote.
export function targetReviewIssue(items: ChallengeTarget[], rows: TargetReview[]) {
  if (
    items.length !== rows.length ||
    rows.some((r, i) => r.id !== items[i].id || !r.basis.trim() ||
      (r.verdict === 'matched' && r.basis.trim().length < 4))
  )
    return 'Return every supplied id in order with a specific basis.';
  for (const [i, row] of rows.entries()) {
    // A rejected binding authorizes no reading, so a stray pair cannot
    // invalidate that rejection and turn the next protocol retry into a vote.
    if (row.verdict === 'unsupported') continue;
    if (
      row.readings.length !== items[i].answers.length ||
      row.readings.some((r, j) =>
        r.pair !== items[i].answers[j].pair || (r.force === null) !== (r.pair === 0))
    )
      return 'For a match read each answer in order with its original pair number. Only pair 0 takes force=null. For an unsupported mapping identify only the affected pairs with force=null, or [] if unlocated.';
  }
}

type TargetFinding = {
  issue: string;
  disputed?: { line: number; claim: string };
};

export function targetAssessment(record: Audit) {
  const conflict = assessmentConflicts(record);
  return (item: ChallengeTarget, row: TargetReview): TargetFinding[] => {
    if (row.verdict === 'unsupported') {
      const reason = '用户质疑与正文回答不对应。' + row.basis;
      // Keep a rejection even if its locator is malformed. Never assign an
      // unlocated multi-answer objection to the first paragraph by default.
      const cited = new Set(row.readings.map((r) => r.pair));
      const selected = item.answers.filter((a) => cited.has(a.pair));
      const affected = !row.readings.length && item.answers.length === 1
        ? item.answers
        : selected;
      if (!affected.length || selected.length !== row.readings.length ||
          row.readings.some((r) => r.force !== null))
        return [{ issue: reason }];
      return affected.map(({ line, quote, clause, pair }) => ({
        issue: '第' + line + '行，' + reason + JSON.stringify({ request: item.request, pair, quote }),
        disputed: { line, claim: clause ?? quote },
      }));
    }
    const findings: TargetFinding[] = [];
    for (const [j, { pair, force }] of row.readings.entries()) {
      if (force === null) continue;
      const judgment = record.judgments[pair - 1];
      const problem = conflict(pair, force, item.answers[j].peers);
      if (problem)
        findings.push({
          disputed: {
            line: item.answers[j].line,
            claim: item.answers[j].clause ?? item.answers[j].quote,
          },
          issue: '第' + item.answers[j].line + '行，质疑的实际推论与独立核验不一致。' +
          JSON.stringify({
            request: item.request,
            quote: item.answers[j].quote,
            premise: item.answers[j].premise,
            proposition: item.answers[j].proposition,
            force,
            direction: judgment.direction,
            basis: judgment.basis,
            conflict: problem,
          }),
        });
    }
    return findings;
  };
}

export function verifyTargetBindings(
  targets: ChallengeTarget[],
  checks: z.infer<typeof challengeChecks>,
  rows: TargetReview[],
  record: Audit,
) {
  // Bind each answer to the same complete set of independently checked
  // operations and judgments, including both sides of a change of force.
  const auditId = manuscriptId(JSON.stringify(auditSchema.parse(record)));
  const assess = targetAssessment(record);
  const findings = targets.flatMap((item, i) => assess(item, rows[i]));
  const verified = targets.map((item, i) => {
    const row = rows[i];
    return {
      ...checks[i],
      verification: {
        ...row,
        digest: manuscriptId(JSON.stringify([auditId, item, targetReview.parse(row)])),
      },
    };
  });
  return {
    verified,
    issues: findings.map((f) => f.issue),
    disputedClauses: findings.flatMap((f) => f.disputed ? [f.disputed] : []),
    unlocated: findings.some((f) => !f.disputed),
  };
}

export function replayChallenges(
  report: string,
  sources: Chunk[],
  protectedText: string[],
  requests: RequestScope['challenges'],
  saved: unknown,
  checks: unknown,
) {
  if (!requests.length) return;
  const problem = verifyLogic(report, sources, protectedText, saved);
  if (problem) return problem;
  const record = auditSchema.parse(saved);
  const parsed = recordedChallenges.safeParse(checks);
  if (!parsed.success) return '缺少独立的用户质疑与正文命题核对记录。';
  const selections = parsed.data.map(({ verification, ...selection }) => selection);
  const targets = inferenceScope(sources, protectedText).select(report, true);
  const pairs = challengePairs(targets, record.relations);
  const issue = challengeIssue(report, requests, pairs, selections, protectedText);
  if (issue) return issue;
  const items = challengeTargets(report, requests, selections, pairs, record);
  const rows = parsed.data.map(({ verification: { id, verdict, basis, readings } }) =>
    ({ id, verdict, basis, readings }));
  const invalid = targetReviewIssue(items, rows);
  if (invalid) return invalid;
  const { issues, verified } = verifyTargetBindings(items, selections, rows, record);
  if (verified.some((r, i) => r.verification.digest !== parsed.data[i].verification.digest))
    return '用户质疑、稿件分句或对应命题的复核记录已变化。';
  return issues[0];
}

export function logicIssues(targets: Target[], audit: Audit) {
  const check = assessmentConflicts(audit);
  const groups = identicalPairs(targets, audit.relations);
  let index = 0;
  return audit.relations.flatMap((row, i) =>
    row.links.flatMap((link) => {
      const peers = groups[index];
      const current = audit.judgments[index++];
      const conflict = check(current.id, link.force, peers);
      if (!conflict) return [];
      return [{
        line: targets[i].line,
        clause: row.id,
        pair: current.id,
        claim: targets[i].claim,
        reason: JSON.stringify({
          ...link,
          direction: current.direction,
          necessary: current.necessary,
          basis: current.basis,
          conflict,
        }),
      }];
    }),
  );
}

// Never trust a cached "pass". Reconstruct coverage, order and per-clause
// permissions, then apply the comparison again to the final manuscript.
export function verifyLogic(
  report: string,
  sources: Chunk[],
  protectedText: string[],
  saved: unknown,
) {
  const audit = auditSchema.safeParse(saved);
  if (
    !audit.success ||
    audit.data.manuscript !== manuscriptId(report) ||
    audit.data.evidence !== logicEvidenceId(sources)
  )
    return '命题复核记录缺失或与当前稿件、原始证据不符。';
  const targets = inferenceScope(sources, protectedText).select(report, true);
  const { relations, judgments, otherJudgments, otherPossibilities } = audit.data;
  if (readingIssue(targets, relations)) return '分句、命题或原文范围未完整对应。';
  const pairs = blindPairs(targets, relations);
  if (judgmentIssue(pairs, judgments) || otherJudgments?.some((r) => {
    const pair = pairs[r.id - 1];
    return !pair || !!judgmentIssue([pair], [r]);
  })) return '分句、命题或原文范围未完整对应。';
  const isolated = strictPairs(relations, judgments);
  const byId = new Map(isolated.map((p) => [p.id, p]));
  if (possibilityIssue(isolated, audit.data.possibilities) ||
      otherPossibilities?.some((r) => {
        const pair = byId.get(r.id);
        return !pair || !!possibilityIssue([pair], [r]);
      })) return '分句、命题或原文范围未完整对应。';
  if (logicIssues(targets, audit.data).length)
    return '仍有与原文或命题方向不符的推论。';
}
