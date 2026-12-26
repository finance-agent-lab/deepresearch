import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewCitations } from '../src/lib/agents/search/reportCitationBatches.ts';
import { citationReview } from '../src/lib/agents/search/reportGrounding.ts';

const excerpt = (content) => ({ content, metadata: { evidenceType: 'excerpt' } });
const east = '研究显示东站持续升温[1]。';
const west = '西站也在持续升温[1]。';
const south = '南站样本来自高海拔地区';
const sources = [
  excerpt('东站仅在复测当天高于基期。西站尚未完成复测。'),
  excerpt(south + '。'),
];
const southernCheck = {
  id: 2,
  line: 3,
  verdict: 'supported',
  claim: south,
  quote: sources[1].content,
  basis: '原文明确列出了采样范围。',
};
const reject = (line, claim, basis) => ({
  id: 1,
  line,
  claim,
  basis,
  verdict: 'unsupported',
  quote: '',
});

async function read(text, responses) {
  const grounding = citationReview(text, sources);
  let calls = 0;
  const result = await reviewCitations(
    {
      modelId: 'gpt-4o',
      generateObject() {
        assert.ok(calls < responses.length);
        return { reviews: responses[calls++] };
      },
    },
    '核实各站相对于基期的观测结果。',
    text,
    sources,
    [],
    grounding,
    '',
  );
  assert.equal(calls, responses.length);
  assert.deepEqual(result.checks, []);
  return result;
}

test('a literal objection on the focus line selects its own cited observation', async () => {
  const text = east + west;
  const audit = citationReview(text, sources);
  assert.equal(audit.targets.length, 1);
  assert.equal(audit.focusedText(1), east);
  assert.equal(audit.disputedText(1, 1, '@c'), east);
  assert.equal(audit.disputedText(1, 1, '西站也在持续升温'), west);
  const result = await read(text, [
    [reject(1, '西站也在持续升温', '西站尚未完成复测。')],
  ]);
  assert.equal(result.unlocated, false);
  assert.deepEqual(result.disputedClauses, [{ line: 1, claim: west }]);
});

test('an ambiguous, absent or conflicting selection cannot authorize a neighboring edit', async () => {
  const text = east + west;
  const audit = citationReview(text, sources);
  for (const claim of ['持续升温', '不存在的站点', '', undefined])
    assert.equal(audit.disputedText(1, 1, claim), undefined);
  const two = citationReview(east + '报告显示西站持续升温[1]。', sources);
  assert.equal(two.targets.length, 2);
  assert.equal(two.disputedText(1, 1, '报告显示西站'), undefined);
  assert.equal(two.disputedText(2, 1, '@c'), '报告显示西站持续升温[1]。');
  const result = await read(text, [
    [reject(1, '持续升温', '摘录中没有连续观测。')],
  ]);
  assert.equal(result.unlocated, true);
  assert.equal(result.issues.length, 1);
  assert.deepEqual(result.disputedClauses, []);
});

test('a repaired response changing the disputed line of one page id keeps both objections', async () => {
  const text = [east, west, south + '[2]。'].join('\n');
  assert.equal(citationReview(text, sources).disputedText(1, 2, '@c'), undefined);
  const first = reject(2, '西站也在持续升温', '西站未完成复测。');
  const next = reject(1, '@c', '东站只有单日结果。');
  const result = await read(text, [[first], [next, southernCheck]]);
  assert.equal(result.unlocated, false);
  assert.equal(result.issues.length, 2);
  assert.ok(result.issues.some((s) => s.includes(first.basis)));
  assert.ok(result.issues.some((s) => s.includes(next.basis)));
  assert.deepEqual(
    result.disputedClauses.toSorted((a, b) => a.line - b.line),
    [
      { line: 1, claim: east },
      { line: 2, claim: west },
    ],
  );
});

test('a malformed first response cannot lose a different disputed clause on the same line', async () => {
  const first = reject(1, '西站也在持续升温', '西站没有复测。');
  const next = reject(1, '@c', '东站没有连续记录。');
  const partial = { ...first };
  delete partial.quote;
  const result = await read(east + west, [[partial], [next]]);
  assert.equal(result.unlocated, false);
  assert.equal(result.issues.length, 2);
  assert.deepEqual(
    new Set(result.disputedClauses.map((c) => c.claim)),
    new Set([east, west]),
  );
});

test('repeated selections of one clause do not duplicate its correction or leak to a new draft', async () => {
  const issue = reject(1, '西站也在持续升温', '西站没有复测。');
  const partial = { ...issue };
  delete partial.quote;
  const result = await read(east + west, [
    [partial],
    [{ ...issue, claim: '西站也在' }],
  ]);
  assert.equal(result.issues.length, 1);
  assert.deepEqual(result.disputedClauses, [{ line: 1, claim: west }]);
  const revised = await read(east, [[reject(1, '@c', '东站只有单日结果。')]]);
  assert.deepEqual(revised.disputedClauses, [{ line: 1, claim: east }]);
});
