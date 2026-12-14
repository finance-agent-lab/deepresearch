import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';

// Synthetic native PDF text. Repeated page markers are excerpt boundaries.
const auditFor = (...lines) =>
  createNumberAudit(
    [{ content: lines.join('\n'), metadata: { evidenceType: 'excerpt' } }],
    '按年度核对样本公司的财务数据和同比变化。',
    true,
  );

const header = [
  '[PDF 第 6 页]',
  '主要会计数据和财务指标',
  '元',
  '2025 年   2024 年   本年比上年增减   2023 年',
  '营业收入   125,000.00   100,000.00   25.00%   95,000.00',
];
const income =
  '归属于上市公司股东的净利润   6,600.00   6,000.00   10.00%   5,000.00';
const cash =
  '经营活动产生的现金流量净额   8,637.00   10,000.00   -13.63%   9,000.00';

test('adjacent native excerpts on one PDF page retain the financial table unit and year columns', () => {
  const audit = auditFor(...header, '', '[PDF 第 6 页]', income, cash);
  assert.deepEqual(
    audit('2025年归母净利润为6,600.00元[1]（PDF 第 6 页）。'),
    [],
  );
  assert.deepEqual(audit('2024年归母净利润为6,000元[1]（PDF 第 6 页）。'), []);
  assert.deepEqual(
    audit('2025年经营活动现金流量净额为8,637元[1]（PDF 第 6 页）。'),
    [],
  );
});

test('the annual panel immediately following year-end balances can reuse their unit', () => {
  const audit = auditFor(
    '[PDF 第 6 页]',
    '元',
    '2025 年末   2024 年末   本年末比上年末增减   2023 年末',
    '总资产   220,000.00   200,000.00   10.00%   180,000.00',
    '[PDF 第 6 页]',
    '归属于上市公司股东的净资产   99,000.00   90,000.00   10.00%   85,000.00',
    '2025 年   2024 年   本年比上年增减   2023 年',
    income,
    cash,
  );
  assert.deepEqual(
    audit(
      '2025年经营活动现金流量净额为8,637元，同比下降13.63%[1]（PDF 第 6 页）。',
    ),
    [],
  );
});

test('a real amount on the page cannot justify a different year, metric, unit or citation', () => {
  const audit = auditFor(
    ...header,
    '[PDF 第 6 页]',
    income,
    '[PDF 第 7 页]',
    '下一节',
  );
  assert.deepEqual(audit('2025年营业收入为125,000元[1]（PDF 第 6 页）。'), []);
  for (const claim of [
    '2024年营业收入为125,000元[1]（PDF 第 6 页）。',
    '2025年营业收入为6,600元[1]（PDF 第 6 页）。',
    '2025年归母净利润为125,000元[1]（PDF 第 6 页）。',
    '2025年营业收入为125,000万元[1]（PDF 第 6 页）。',
    '2025年营业收入为125,000元[1]（PDF 第 7 页）。',
    '2025年营业收入为125,000元。年报披露了财务指标[1]（PDF 第 6 页）。',
  ])
    assert.ok(audit(claim).length, claim);
});

test('table headers stop at a different page or a pending visual transcription', () => {
  const acrossPages = auditFor(...header, '[PDF 第 7 页]', income);
  assert.ok(
    acrossPages('2025年归母净利润为6,600元[1]（PDF 第 7 页）。').length,
  );
  const acrossReview = auditFor(
    ...header,
    '[视觉识别 待核]',
    '图中数值不清晰',
    '[PDF 第 6 页]',
    income,
  );
  assert.ok(
    acrossReview('2025年归母净利润为6,600元[1]（PDF 第 6 页）。').length,
  );
  const anotherTable = auditFor(...header, '[PDF 第 6 页]', '另一张表', income);
  assert.ok(
    anotherTable('2025年归母净利润为6,600元[1]（PDF 第 6 页）。').length,
  );
});

test('a wrapped currency suffix completes a native prose amount only within its page', () => {
  const audit = auditFor(
    '[PDF 第 8 页]',
    '样本公司归母净利润为82.79',
    '亿元，同比增长8%。',
  );
  assert.deepEqual(audit('归母净利润为82.79亿元[1]（PDF 第 8 页）。'), []);
  assert.ok(audit('归母净利润为82.78亿元[1]（PDF 第 8 页）。').length);
  const split = auditFor(
    '[PDF 第 8 页]',
    '归母净利润为82.79',
    '[PDF 第 9 页]',
    '亿元。',
  );
  assert.ok(split('归母净利润为82.79亿元[1]（PDF 第 8 页）。').length);
});

test('a signed annual change supports a decline but not growth of the same magnitude', () => {
  const audit = auditFor(...header, '[PDF 第 6 页]', cash);
  const claim = (direction) =>
    '2025年经营活动现金流量净额同比' + direction + '13.63%[1]（PDF 第 6 页）。';
  assert.deepEqual(audit(claim('下降')), []);
  assert.ok(audit(claim('增长')).length);
  assert.ok(audit('2025年营业收入同比下降25%[1]（PDF 第 6 页）。').length);
});

test('the change column supplies a percent sign for bare values without turning them into yuan', () => {
  const audit = auditFor(
    '[PDF 第 10 页]',
    '利润表及现金流量表相关科目变动分析表',
    '单位：元   币种：人民币',
    '科目   本期数   上年同期数   变动比例（%）',
    '营业收入   225,000.00   200,000.00   12.50',
    '经营活动产生的现金流量净额   11,517.00   10,000.00   15.17',
  );
  assert.deepEqual(
    audit(
      '经营活动现金流量净额为11,517.00元人民币，同比增长15.17%[1]（PDF 第 10 页）。',
    ),
    [],
  );
  assert.ok(audit('经营活动现金流量净额为15.17元[1]（PDF 第 10 页）。').length);
  assert.ok(
    audit('经营活动现金流量净额同比增长15.18%[1]（PDF 第 10 页）。').length,
  );
});
