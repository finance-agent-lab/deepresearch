import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createNumberAudit,
  omitUnverifiedAmounts,
} from '../src/lib/agents/search/reportAudit.ts';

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

test('the same filing and fiscal period do not allow swapping expenses, earnings and adjusted earnings', () => {
  const audit = auditFor(
    '[PDF 第 5 页]',
    '单位：元',
    '2025 年   2024 年',
    '营业收入   120   80',
    '研发费用   34   12',
    '销售费用   5   6',
    '归属于上市公司股东的净利润   11   -10',
    '归属于上市公司股东的扣除非经常性损益的净利润   8   -9',
  );
  const claim = (text) => audit('2025年' + text + '元[1]（PDF 第 5 页）。');
  for (const s of [
    '营业收入120',
    '研发费用34',
    '归母净利润11',
    '扣非归母净利润8',
  ])
    assert.deepEqual(claim(s), [], s);
  for (const s of [
    '研发费用120',
    '营业收入34',
    '销售费用34',
    '归母净利润8',
    '扣非净利润11',
  ])
    assert.ok(claim(s).length, s);
});

test('separates changes in percentage points from percent changes and respects direction', () => {
  const audit = auditFor(
    '公司功率预测产品毛利率（61.8%）同比下降7.6pct。营业收入增长8.6pct。',
  );
  assert.deepEqual(audit('产品毛利率同比下降7.6个百分点 [1]。'), []);
  assert.ok(audit('产品毛利率同比上升7.6个百分点 [1]。').length);
  assert.ok(audit('产品毛利率同比下降7.6% [1]。').length);
  assert.ok(audit('营业收入增长8.6个百分点 [1]。').length);
});

test('only an isolated, still-uncertain PDF amount may be omitted in an otherwise verified long paragraph', () => {
  const sources = [
    {
      content:
        '[PDF 第 4 页]\n营业收入   123,456.70   120,000.00\n公司提供工业软件服务，验收后计费。',
      metadata: { evidenceType: 'excerpt' },
    },
  ];
  const audit = createNumberAudit(sources, '分析公司业务', true);
  const sentence =
    '甲公司2025年集团营业收入为123,456.70元 [1]（PDF 第 4 页）。';
  const retained =
    '公司披露其工业软件业务在验收后开始计费 [1]（PDF 第 4 页）。经营层需按不同客户说明项目交付的实际节奏，单独披露存量客户续约率和净回款情况。';
  const more =
    '项目验收和合同付款之间存在时间差。一般情况下还需复核分期付款、年末交付集中度以及客户信用风险等客观因素。';
  const text = [more.repeat(8), retained + sentence].join('\n\n');
  const check = (s) => omitUnverifiedAmounts(s, audit(s), sources, audit);
  const fixed = check(text);
  assert.equal(fixed.content, text.replace(sentence, ''));
  assert.equal(fixed.notes.length, 1);
  assert.deepEqual(audit(fixed.content), []);
  for (const unsafe of [
    text.replace('123,456.70', '999'),
    text
      .replace('第 4 页）。\n', '第 5 页）。\n')
      .replace(sentence, sentence.replace('第 4 页', '第 5 页')),
    text + '因此应确认业绩。',
    text.replace(retained, ''),
    text.replace(sentence, '|' + sentence + '|'),
    text.replace(sentence, sentence.repeat(4)),
    text.replace('营业收入为', '营业收入或许是'),
    text.replace('123,456.70元', '123456.70%'),
    text.replace('123,456.70元', '123,456.70万元'),
    text.replace(sentence, '\n\n' + sentence),
    retained + sentence,
  ]) {
    assert.equal(check(unsafe), undefined);
  }
});

test('the same page cannot lend an AIDC figure to IDC or move a change into an amount', () => {
  const audit = auditFor(
    '[PDF 第 9 页]',
    '集团 2026 年半年度报告全文',
    '单位：元',
    '营业收入   营业成本   毛利率   营业收入比上年同期增减   营业成本比上年同期增减   毛利率比上年同期增减',
    '分产品或服务',
    'IDC   业务   1,200.50   600.25   50.00%   8.44%   10.89%   -1.19%',
    'AIDC   业务   1,050.00   735.00   30.00%   26.24%   58.61%   -6.59%',
  );
  const check = (s) => audit(s + ' [1]（PDF 第 9 页）。');
  assert.deepEqual(
    check('AIDC营业收入同比增长26.24%，营业成本同比增长58.61%'),
    [],
  );
  assert.deepEqual(
    check('IDC业务营业收入为1,200.50元，AIDC业务营业收入为1,050.00元'),
    [],
  );
  for (const s of [
    'AIDC营业收入为1,200.50元',
    'IDC毛利率为30%',
    'IDC营业收入同比增长26.24%',
    'AIDC营业成本同比增长26.24%',
    'AIDC毛利率为26.24%',
    'AIDC业务毛利率为50%',
  ]) {
    assert.ok(check(s).length, s);
  }
});
