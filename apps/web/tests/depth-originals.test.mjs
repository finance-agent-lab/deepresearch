import test from 'node:test';
import assert from 'node:assert/strict';
import {
  depthIndicators,
  located,
  locatedCounter,
  resolvedQuestions,
} from '../../../scripts/research-depth.mjs';

const lead = '本季样本门店客流上升';
const other = '当期已付款订单量减少';
const third = '本季实际营业日数缩短';
const fourth = '同期新开门店数量稳定';
const source = (content, metadata = {}) => ({
  content,
  metadata: { evidenceType: 'excerpt', url: 'https://example.org/log', ...metadata },
});
const part = (content, start, metadata) => source(content, {
  plainBody: true, revision: 'reading', start, end: start + content.length, ...metadata,
});
const ref = (sourceIndex, quote, page) => ({ sourceIndex, quote, page });
const question = (sectionIndex, support, contrast) => ({
  sectionIndex, support, contrast, counter: [], primary: true,
  missing: '', status: 'verified', rival: 'supported', next: 'none',
});
const first = question(1, ref(1, lead), ref(2, other));
const second = question(2, ref(3, third), ref(4, fourth));
const sources = [lead, other, third, fourth].map((text) => source(text));
const replay = (records, answer, brief = {}, extra = {}) => depthIndicators({
  sources: records, answer, run: { status: 'completed' },
  brief: { sections: ['客流'], questions: [first], ...brief },
  protectedText: [], ...extra,
});

test('a locatable and cited original can still lack the rest of its observation', async () => {
  const start = part(lead, 0, { continuesAfter: true });
  const middle = part('，但统计范围', lead.length, {
    continuesBefore: true, continuesAfter: true,
  });
  const end = part('仅包括工作日。', middle.metadata.end, { continuesBefore: true });
  const answer = '## 客流\n样本门店的客流有增长[1]。';
  for (const tail of [[], [middle], [end], [middle, { ...end, metadata: {
    ...end.metadata, revision: 'different-reading',
  } }]]) {
    const d = await replay([start, sources[1], ...tail], answer);
    assert.deepEqual(d.originals, { passed: 1, total: 1 });
    assert.deepEqual(d.citedOriginals, { passed: 1, total: 1 });
    assert.deepEqual(d.completeOriginalContext, { passed: 0, total: 1 });
    assert.deepEqual(d.resolved, { passed: 0, total: 1 });
  }
  const restored = await replay([start, sources[1], end, middle], answer);
  assert.equal(restored.completeOriginalContext.passed, 1);
  assert.equal(restored.resolved.passed, 1);
  const closed = await replay([
    part(lead + '。下一项另有范围', 0, { continuesAfter: true }), sources[1],
  ], answer);
  assert.equal(closed.resolved.passed, 1);
});

test('a missing table header only reopens the chapters that depend on its data', async () => {
  const header = part('分组,口径\n', 0);
  const row = part(other, header.metadata.end, {
    tableStart: 0,
    tableHeaderEnd: header.metadata.end,
    tableEnd: header.metadata.end + other.length,
  });
  const records = [sources[0], row, ...sources.slice(2)];
  const questions = [first, second];
  assert.deepEqual(resolvedQuestions(questions, records), [second]);
  assert.deepEqual(resolvedQuestions(questions, [...records, header]), questions);
  const d = await replay(records, '## 客流\n结果[1]。');
  assert.equal(d.completeOriginalContext.passed, 1);
  assert.equal(d.resolved.passed, 0);
  for (const extra of [
    { counter: [first.contrast] },
    { comparisonLead: first.contrast },
  ]) {
    assert.deepEqual(resolvedQuestions([{ ...second, ...extra }], records), []);
  }
});

test('replay maps request observations and chained operands to their original sections', () => {
  const extra = '工作日的口径发生改变';
  const suffix = part(extra, 10, { continuesBefore: true });
  const records = [...sources, suffix];
  const questions = [first, second];
  const pin = ref(5, extra, 0);
  for (const brief of [
    { taskSections: [2], taskEvidence: [{ ...pin, taskIndex: 1, gap: '' }] },
    { challengeSections: [2], challengeEvidence: [{ ...pin, requestIndex: 1, gap: '' }] },
  ]) {
    assert.deepEqual(resolvedQuestions(questions, records, brief), [first]);
    const complete = [...records, part('一二三四五六七八九十', 0, { continuesAfter: true })];
    assert.deepEqual(resolvedQuestions(questions, complete, brief), questions);
  }
  const plan = {
    inputs: [{ id: 'x', ...pin }, { id: 'y', ...ref(1, lead, 0) }],
    steps: [
      { id: 'ratio', sectionIndex: 1, left: 'x', right: 'y' },
      { id: 'change', sectionIndex: 2, left: 'ratio', right: 'y' },
    ],
  };
  assert.deepEqual(resolvedQuestions(questions, records, { analysis: { plan } }), []);
});

test('a PDF quote needs its saved physical page and an unambiguous native passage', () => {
  const paged = source('[PDF 第 2 页]\n' + lead + '\n[PDF 第 3 页]\n' + other, {
    pdfCoverage: { partialPage: 3, truncated: 'timeout' },
  });
  assert.equal(located(ref(1, lead, 2), [paged]), true);
  assert.equal(located(ref(1, lead), [paged]), false);
  assert.equal(located(ref(1, lead, 3), [paged]), false);
  assert.equal(located(ref(1, other, 3), [paged]), false);
  const mixed = source('[PDF 第 2 页]\n' + lead + '\n[OCR 待核]\n' + lead);
  assert.equal(located(ref(1, lead, 2), [mixed]), false);
  assert.equal(locatedCounter(ref(1, lead, 2), [mixed]), false);
  const long = lead.repeat(20);
  assert.equal(located(ref(1, long), [source(long)]), false);
  assert.equal(locatedCounter(ref(1, long), [source(long)]), true);
  assert.equal(locatedCounter(ref(1, long + long), [source(long + long)]), false);
});

test('the same pair cannot be reused after a duplicate main observation', () => {
  const duplicate = question(2, first.support, second.support);
  const reversed = question(3, second.support, first.support);
  assert.deepEqual(resolvedQuestions([first, duplicate, reversed], sources), [first]);
});

test('only unprotected citation lines inside the original substantive chapter count', async () => {
  const body = [
    '## 目录', '目录里的示例[1]', '## 客流', '### 参考[1]',
    '~~~', '示例[1]', '~~~', '$$', 'x[1]', '$$',
    '保留原句[1]', '本章引用错页[1]（第 6 页）', '## 其他', '另一章也有分析[1]。',
  ];
  const brief = {
    sections: ['目录', '客流', '其他'],
    questions: [{ ...first, sectionIndex: 2 }],
    intent: { requestScope: { headings: [{ text: '目录', role: 'format' }] }, writing: {} },
  };
  const options = { protectedText: ['保留原句[1]'] };
  const d = await replay(sources, body.join('\n'), brief, options);
  assert.equal(d.citedOriginals.passed, 0);
  body[11] = '客流上升[1]。';
  const fixed = await replay(sources, body.join('\n'), brief, options);
  assert.equal(fixed.citedOriginals.passed, 1);
});

test('physical PDF pages and explicit web paragraphs stay attached to the cited observation', async () => {
  const pdf = [source(lead, { page: 3 }), sources[1]];
  const brief = { questions: [{ ...first, support: ref(1, lead, 3) }] };
  const web = [source('[网页 第 2 段]\n' + other + '\n[网页 第 3 段]\n' + lead), sources[1]];
  for (const [page, expected] of [[2, 0], [3, 1]]) {
    const a = await replay(pdf, '## 客流\n结果[1]（第 ' + page + ' 页）。', brief);
    assert.equal(a.citedOriginals.passed, expected);
    const b = await replay(web, '## 客流\n结果[1]（网页第 ' + page + ' 段）。');
    assert.equal(b.citedOriginals.passed, expected);
  }
});

test('a counter decision must cite the observation at its actual chapter line', async () => {
  const answer = '## 客流\n反面记录[2]。\n## 其他\n另一章也引此来源[2]。';
  for (const [line, expected] of [[2, 1], [4, 0]]) {
    const prose = {
      status: 'verified', linkedChapters: 1,
      counterEvidence: [{ ...first.contrast, sectionIndex: 1, decision: { line } }],
    };
    const d = await replay(sources, answer, { sections: ['客流', '其他'] }, { prose });
    assert.deepEqual(d.counter, { passed: expected, total: 1 });
  }
});
