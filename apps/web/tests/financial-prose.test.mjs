import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';

const source = (body, metadata = {}) => ({
  content: '[PDF 第 6 页]\n' + body,
  metadata: {
    title: '某公司2025年年度报告',
    evidenceType: 'excerpt',
    url: 'https://example.org/annual.pdf',
    ...metadata,
  },
});
const check = (item) =>
  createNumberAudit([item], '比较三项指标及同比增速', true);
const cite = (statement) => '2025年' + statement + ' [1]（PDF 第 6 页）。';

test('native prose preserves year, metric, amount and signed change over a soft wrap', () => {
  const cases = [
    [
      '2025年公司实现营业收入   284.62   亿元，同比增加   6.07%；实现归属于上市公司股东的净\n利润   11.45   亿元，同比减少   3.15% 。',
      [
        ['营业收入', '284.62', '增长6.07'],
        ['归母净利润', '11.45', '下降3.15'],
      ],
    ],
    [
      '2025 年，本集团实现营业收入人民币   162.39   亿元，比上年同期上升   15.21% ；实现归属于上市\n公司股东的净利润人民币   3.46   亿元，比上年同期下降   1.08%。报告期内，本集团的经营活动所得\n现金流量净额为人民币   40.35   亿元，较上年同期上升   30.79% 。',
      [
        ['营业收入', '162.39', '增长15.21'],
        ['归母净利润', '3.46', '下降1.08'],
        ['经营现金流', '40.35', '增长30.79'],
      ],
    ],
    [
      '2025 年，公司实现营业收入   55.62   亿元，同比增长   22.82% ；归属于上市公司股东的净利润\n15.01   亿元，\n同比增长   46.57% 。',
      [
        ['营业收入', '55.62', '增长22.82'],
        ['归母净利润', '15.01', '增长46.57'],
      ],
    ],
  ];
  for (const [body, items] of cases) {
    const raw = source(body);
    const audit = check(raw);
    for (const [metric, value, change] of items) {
      for (const [label] of items) {
        for (const token of [value + '亿元', '同比' + change + '%']) {
          const sentence = cite(label + token);
          if (label === metric) assert.deepEqual(audit(sentence), [], sentence);
          else assert.ok(audit(sentence).length, sentence);
        }
      }
      assert.ok(audit(cite(metric + value + '万元')).length);
    }
    assert.equal(raw.content, '[PDF 第 6 页]\n' + body);
  }
});

test('amount classification never joins through a blank, hard stop, table, page or transcription', () => {
  const valid = '归属于上市\n公司股东的净利润为 3.15 亿元。';
  const statement = cite('归母净利润为3.15亿元');
  assert.deepEqual(check(source(valid))(statement), []);
  for (const boundary of [
    '\n\n',
    '。\n',
    ' |\n',
    '\n[PDF 第 6 页]\n',
    '\n[PDF 第 7 页]\n',
    '\n[OCR 待核]\n',
  ]) {
    const item = source(valid.replace('\n', boundary));
    assert.ok(check(item)(statement).length, JSON.stringify(boundary));
  }
  assert.ok(check(source(valid, { method: 'ocr' }))(statement).length);
  assert.ok(check(source(valid, { method: 'vision' }))(statement).length);
});

test('metric aliases never appear in exact quotations and cannot add a missing amount', () => {
  const text =
    '2025年集团经营活动所得\n现金流量净额为人民币 9.71 亿元，同比增加 1.31%。';
  const audit = check(source(text));
  assert.deepEqual(audit(cite('经营现金流9.71亿元')), []);
  assert.ok(audit(cite('经营现金流9.17亿元')).length);
  const invented =
    '原文称“2025年集团经营活动现金流量净额为人民币9.71亿元” [1]（PDF 第 6 页）。';
  assert.ok(audit(invented).some((reason) => /引文未匹配/.test(reason)));
});
