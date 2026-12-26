import test from 'node:test';
import assert from 'node:assert/strict';
import { inferenceScope } from '../src/lib/agents/search/reportInferenceScope.ts';
import { logicReviewer } from '../src/lib/agents/search/reportLogic.ts';
import {
  challengePairs, challengeTargets, logicEvidenceId, logicIssues,
  manuscriptId, mergeReadings, strictPairs, targetAssessment, verifyLogic,
} from '../src/lib/agents/search/reportLogicScope.ts';

const text = '一个测点读数正常不能反驳全系统正常。';
const line = (id, force, premise = '一个测点正常') => ({
  id, kind: 'argument',
  links: [{ premise, proposition: '所有测点正常', force, changeFrom: null }],
});
const judgment = (id, direction) => ({
  id, direction, evidence: [], necessary: false, basis: '还要区分其他测点的状态。',
});
const possible = (id, extra = {}) => ({
  id, together: true, premiseAlone: true, propositionAlone: false,
  basis: '其余测点可以正常也可以异常。', ...extra,
});
const receipt = (report, relations, judgments, possibilities) => ({
  relations, judgments, possibilities,
  manuscript: manuscriptId(report), evidence: logicEvidenceId([]),
});
const inspect = (generate) => logicReviewer({
  modelId: 'gpt-4o',
  generateObject({ messages, schema }) {
    return generate(JSON.parse(messages[1].content), schema.shape);
  },
}, [], [], { question: '核对各个推断。', sections: [], analysis: '' });

test('each denial and compatibility claim needs its own isolated possibility check', () => {
  for (const force of ['does_not_prove', 'does_not_refute', 'compatible']) {
    const row = line(1, force);
    const audit = receipt(text, [row], [judgment(1, 'open')], [possible(1)]);
    assert.equal(strictPairs(audit.relations, audit.judgments).length, 1);
    assert.equal(verifyLogic(text, [], [], audit), undefined);
    assert.ok(verifyLogic(text, [], [], { ...audit, possibilities: [] }));
    const denied = force === 'does_not_prove' ? { premiseAlone: false } : { together: false };
    assert.ok(verifyLogic(text, [], [], { ...audit, possibilities: [possible(1, denied)] }));
  }
});

test('a weak statement cannot make a contradictory pair of independent judgments consistent', () => {
  for (const [force, direction, necessary, state] of [
    ['does_not_refute', 'entails', false, { premiseAlone: true }],
    ['does_not_prove', 'excludes', false, { together: true }],
    ['proves', 'entails', true, { premiseAlone: false, propositionAlone: true }],
    ['compatible', 'open', false, { premiseAlone: false }],
  ]) {
    const audit = receipt(text, [line(1, force)], [
      { ...judgment(1, direction), necessary },
    ], [possible(1, state)]);
    assert.ok(verifyLogic(text, [], [], audit));
  }
});

test('a judgment first rejected on a repaired response survives cache reuse and offline replay', async () => {
  const report = text + '\n此处只作记录。';
  const rows = [line(1, 'does_not_refute'), line(2, 'supports', '两个测点正常')];
  let calls = 0;
  const review = inspect((body, schema) => {
    if (schema.relations) return { relations: rows };
    if (schema.possibilities) return { possibilities: [possible(body.id)] };
    calls++;
    return { judgments: calls === 1
      ? [judgment(1, 'open'), { id: 2 }]
      : [judgment(1, 'excludes'), judgment(2, 'favors')] };
  });
  const first = await review(report);
  const replay = await review(report);
  assert.equal(calls, 2);
  assert.equal(replay.batches, 0);
  for (const { record, findings } of [first, replay]) {
    assert.deepEqual(record.otherJudgments, [judgment(1, 'excludes')]);
    assert.deepEqual(findings.map((f) => f.pair), [1]);
    assert.ok(verifyLogic(report, [], [], record));
    const clean = { ...record, otherJudgments: [] };
    assert.equal(verifyLogic(report, [], [], clean), undefined);
    assert.ok(verifyLogic(report, [], [], {
      ...clean, otherJudgments: [{ ...judgment(1, 'open'), evidence: ['9.1'] }],
    }));
  }
});

test('an isolated contradiction cannot be lost when an extra field is removed', async () => {
  let isolations = 0;
  const review = inspect((body, schema) => {
    if (schema.relations) return { relations: [line(1, 'does_not_refute')] };
    if (schema.judgments) return { judgments: [judgment(1, 'favors')] };
    assert.deepEqual(Object.keys(body).sort(), ['id', 'premise', 'proposition']);
    if (!isolations++) return { possibilities: [possible(1)], unexpected: true };
    return { possibilities: [possible(1, { together: false })] };
  });
  const result = await review(text);
  assert.equal(isolations, 2);
  assert.equal(result.record.otherPossibilities[0].together, false);
  assert.deepEqual(result.findings.map((f) => f.pair), [1]);
  assert.ok(verifyLogic(text, [], [], result.record));
});

test('a new pair does not inherit the wrong changeFrom index from a partial reading', () => {
  const first = line(1, 'compatible');
  const before = line(1, 'refutes', '干预前一个测点异常').links[0];
  const after = { ...before, premise: '干预后一个测点正常', force: 'does_not_refute', changeFrom: 1 };
  const alternative = { ...first, links: [before, after] };
  const merged = mergeReadings([first], [alternative, alternative]);
  assert.deepEqual(merged[0].links, [
    first.links[0], before, { ...after, changeFrom: 2 },
  ]);
  assert.equal(first.links.length, 1);
});

test('a newly noticed relationship goes to the blind judge, including the last repaired clause', async () => {
  const report = text + '\n第二条为操作说明。';
  const first = line(1, 'supports');
  const late = line(1, 'refutes', '另一个测点也正常').links[0];
  let reads = 0;
  const review = inspect((body, schema) => {
    if (schema.relations) return { relations: !reads++ ? [first] : [
      { ...first, links: [...first.links, late] },
      { id: 2, kind: 'statement', links: [] },
    ] };
    assert.deepEqual(body.pairs.map((p) => p.premise), ['一个测点正常', late.premise]);
    return { judgments: [judgment(1, 'favors'), judgment(2, 'open')] };
  });
  const { record, findings } = await review(report);
  assert.equal(reads, 2);
  assert.equal(record.relations[0].links.length, 2);
  assert.deepEqual(findings.map((f) => f.pair), [2]);
});

test('identical inputs cannot favor and disfavor the same claim or lend a selective judgment to a challenge', () => {
  const report = text + '\n' + text;
  const targets = inferenceScope([], []).select(report, true);
  const rows = [line(1, 'does_not_prove'), line(2, 'does_not_prove')];
  const audit = receipt(report, rows, [judgment(1, 'favors'), judgment(2, 'disfavors')],
    [possible(1), possible(2)]);
  assert.deepEqual(logicIssues(targets, audit).map((f) => f.pair), [1, 2]);
  assert.ok(verifyLogic(report, [], [], audit));
  const [item] = challengeTargets(report, [
    { wording: '是否支持该判断', target: '所有测点正常', interpretations: [] },
  ], [{
    requestIndex: 1, resolution: 'explicit',
    answers: [{ line: 1, quote: '一个测点读数正常', pair: 1 }],
  }], challengePairs(targets, rows), audit);
  const result = targetAssessment(audit)(item, {
    id: 1, verdict: 'matched', readings: [{ pair: 1, force: 'supports' }], basis: '有利于全体正常。',
  });
  assert.equal(result[0].disputed.line, 1);
  const separate = targets.map((t) => ({ ...t, evidence: [t.id + '.1'] }));
  assert.deepEqual(logicIssues(separate, audit), []);
});
