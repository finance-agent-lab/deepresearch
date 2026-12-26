import test from 'node:test';
import assert from 'node:assert/strict';
import {
  comparisonReviewer,
  replayComparisons,
} from '../src/lib/agents/search/reportComparisonReview.ts';
import { depthIndicators } from '../../../scripts/research-depth.mjs';

// Same metric, years and printed number, different operand sets. Step names,
// input values and the initial assignment must stay out of the second review.
const sites = ['西站', '东站'];
const steps = sites.map((_, i) => ({
  id: 'privateStep' + i, left: 'privateInput' + i + '1', right: 'privateInput' + i + '0',
  operation: 'growthPct', metric: '同比增幅', unit: '%', sectionIndex: 1,
}));
const book = {
  plan: {
    inputs: sites.flatMap((subject, i) => ['2024', '2025'].map((period, j) => ({
      id: 'privateInput' + i + j,
      subject, period, metric: '上车人数', scope: '全年', unit: '人',
      decimal: j ? '13860' : '12600', quote: 'private observation',
    }))),
    steps,
  },
  results: steps.map(({ id, unit }) => ({ id, unit, display: '10.00' })),
};
const target = (line, index, claim) => ({
  origin: 'calculation', line, claim, stepId: steps[index].id, decimal: '10', unit: '%',
});
const read = (id, step, change = {}) => ({
  id, verdict: 'supported', step, decimal: '10', unit: '%',
  literal: '10%', basis: '该站全年上车人数同比增幅。', ...change,
});
function reviewer(respond) {
  return comparisonReviewer({
    modelId: 'gpt-4o',
    generateObject({ messages }) {
      const wire = messages[1].content;
      assert.doesNotMatch(wire, /private|12600|13860|10\.00|stepId|sourceIndex/);
      const request = JSON.parse(wire);
      assert.deepEqual(request.operations.steps[1].right, { input: 3 });
      return { reviews: respond(request) };
    },
  }, [], book);
}

test('repeated claims about one peer cannot cover a different peer with the same value', async () => {
  const check = reviewer(({ amounts }) => amounts.map(({ id, claim }) =>
    read(id, claim.includes('西站') ? 1 : 2)));
  const text = '## 客流\n西站增长10%[1]。\n西站增长10%[1]。';
  const review = { quantities: [target(2, 0, '西站增长10%'), target(3, 1, '西站增长10%')] };
  const wrong = await check(text, review);
  assert.deepEqual(wrong.findings.map((f) => f.line), [3]);
  assert.ok(replayComparisons(text, [], book, review, wrong.record));
  const fixed = '## 客流\n西站增长10%[1]。\n东站增长10%[1]。';
  review.quantities[1].claim = '东站增长10%';
  const ok = await check(fixed, review);
  assert.deepEqual(ok.findings, []);
  assert.equal(replayComparisons(fixed, [], book, review, ok.record), undefined);
  assert.ok(replayComparisons(fixed, [], book, review, undefined));
  const moved = structuredClone(book);
  moved.plan.inputs[0].page = 9;
  assert.ok(replayComparisons(fixed, [], moved, review, ok.record));
  assert.ok(replayComparisons(fixed + '\n附注', [], book, review, ok.record));
  review.quantities[1].stepId = steps[0].id;
  assert.ok(replayComparisons(fixed, [], book, review, ok.record));
  // The cached reading still has to agree with the changed assignment.
  assert.equal((await check(fixed, review)).findings.length, 1);
});

test('original column headers and active headings accompany every numeric review batch', async () => {
  const header = '|站点|上车人数同比|';
  const claims = Array.from({ length: 17 }, () => '|西站|10%[1]|');
  const text = ['## 客流', '### 全年', header, '|---|---|', ...claims].join('\n');
  const review = { quantities: claims.map((_, i) => target(5 + i, 0, '10%')) };
  const seen = [];
  const check = reviewer(({ amounts }) => amounts.map(({ id, headings, header: title }) => {
    seen.push(id);
    assert.equal(headings, '## 客流\n### 全年');
    assert.equal(title, header);
    return read(id, id === 17 ? 2 : 1);
  }));
  const result = await check(text, review);
  assert.deepEqual(seen.sort((a, b) => a - b), claims.map((_, i) => i + 1));
  assert.deepEqual(result.findings.map((f) => f.line), [21]);
});

test('a reference, a partial digit sequence or a misread literal cannot stand for a number', async () => {
  for (const [claim, literal, change] of [
    ['增长[10]', '10'], ['增长[1]（PDF 第 10 页）', '10'],
    ['增长[1]（网页第 10 段）', '10'], ['增长110%', '10%'],
    ['增长1,010%', '10%'], ['增长1,010%', '1,010%'],
    ['变动 - 10%', '10%'], ['增长', '增长'],
    ['增长12%', '12%'], ['增长10%', '10%', { decimal: '-10' }],
    ['增长10%', '10%', { unit: '个百分点' }], ['下降−10%', '−10%'],
  ]) {
    const check = reviewer(() => [read(1, 1, { literal, ...change })]);
    const result = await check(claim, { quantities: [target(1, 0, claim)] });
    assert.equal(result.findings.length, 1, claim);
  }
});

test('an explicit objection survives a retry missing unrelated placeholder fields', async () => {
  let calls = 0;
  const check = reviewer(() => ++calls === 1
    ? [{ id: 1, verdict: 'unsupported', basis: '原文没有说明统计期间。' }]
    : [read(1, 1)]);
  const result = await check('西站增长10%', { quantities: [target(1, 0, '西站增长10%')] });
  assert.deepEqual(result.findings.map((f) => f.reason), ['原文没有说明统计期间。']);
});

test('a malformed sibling cannot erase a prior objection to the same claim', async () => {
  let calls = 0;
  const check = reviewer(() => ++calls === 1
    ? [read(1, 2)]
    : [read(1, 1), read(2, 2)]);
  const result = await check('东站增长10%\n东站增长10%', {
    quantities: [target(1, 0, '东站增长10%'), target(2, 1, '东站增长10%')],
  });
  assert.deepEqual(result.findings.map((f) => f.line), [1]);
});

test('depth scores distinguish inapplicable integration from missing integration and contrast', async () => {
  const score = (sections, concise, linkedChapters) => depthIndicators({
    answer: sections.map((h) => '## ' + h + '\n' + h + '上车人数增加[1]。\n这会改变运力需求。').join('\n'),
    sources: [], run: { status: 'completed' }, protectedText: [],
    brief: { sections, intent: { writing: { concise } } },
    prose: { status: 'verified', analyzed: 1, linkedChapters },
  });
  assert.equal((await score(['西站'], false, 0)).synthesis, null);
  assert.equal((await score(sites, true, 0)).synthesis, null);
  const missing = await score(sites, false, 0);
  assert.deepEqual(missing.causalTest, { passed: 0, total: 1 });
  assert.deepEqual(missing.synthesis, { passed: 0, total: 1 });
  assert.equal((await score(sites, false, 1)).synthesis.passed, 0);
  assert.equal((await score(sites, false, 2)).synthesis.passed, 1);
});
