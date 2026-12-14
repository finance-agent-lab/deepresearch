import assert from 'node:assert/strict';
import { test } from 'node:test';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';
import { selectReportFigures } from '../src/lib/agents/search/reportFigures.ts';

const source = (content) => ({
  content,
  metadata: { evidenceType: 'excerpt' },
});
const pt = (label, value, passageIndex = 1) => ({
  label,
  value,
  passageIndex,
  sourceIndex: 1,
});
const run = (text, ...figures) =>
  selectReportFigures({ figures }, [source(text)], 1);
const revenue = {
  title: '2023—2025年营业收入',
  metric: '营业收入（元）',
  unit: '元',
  type: 'line',
  groupIndex: 1,
  points: [pt('2023年', 90), pt('2024年', 100), pt('2025年', 120)],
};

test('separated year suffixes keep their columns and verified units appear once', () => {
  const text = [
    '[PDF 第 9 页]',
    '甲公司 2025   年年度报告全文',
    '2025   年   2024   年   本年比上年增减   2023   年',
    '营业收入（元）   120   100   20.00%   90',
    '2025   年   2024   年   2023   年',
    '研发投入金额（万元）   120   100   90',
  ].join('\n');
  const research = {
    ...revenue,
    title: '2023—2025年研发投入金额',
    metric: '研发投入金额 (万元)',
    unit: '万元',
  };
  const { accepted, rejected } = run(text, revenue, research);
  assert.deepEqual(rejected, []);
  assert.deepEqual(
    accepted.map((f) => f.data.series[0].name),
    ['营业收入', '研发投入金额'],
  );
  assert.equal(accepted[0].caption, '营业收入（元）[1]（PDF 第 9 页）');
  for (const bad of [
    { metric: '营业收入（万元）' },
    { unit: '万元' },
    { metric: '营业收入（元）（元）' },
    { points: [pt('2023年', 20), ...revenue.points.slice(1)] },
  ])
    assert.equal(run(text, { ...revenue, ...bad }).accepted.length, 0);
  for (const changed of [
    text.replace('营业收入（元）', '营业收入'),
    text.replace('2024   年', '2024 | 年'),
    text.replace('20.00%   ', ''),
    text.replace('2024   年', '2025   年'),
  ])
    assert.equal(run(changed, revenue).accepted.length, 0);
});

test('only complete wrapped change headings preserve the balance-to-income panel unit', () => {
  const text = [
    '[PDF 第 3 页]',
    '单位：元',
    '2025 年末   2024 年末',
    '本年末比',
    '上年末增',
    '减',
    '2023 年末',
    '总资产   550   500   10%   400',
    '2025 年   2024 年   本年比上',
    '年增减   2023 年',
    '营业收入   120   100   20%   90',
  ].join('\n');
  assert.equal(run(text, revenue).accepted.length, 1);
  for (const changed of [
    text.replace('上年末增', '上年增'),
    text.replace('年增减   2023', '年增长   2023'),
    text.replace('2023 年末', '2022 年末'),
    text.replace('本年比上\n', '本年比上\n[PDF 第 4 页]\n'),
    text.replace('单位：元', '单位：美元'),
  ])
    assert.equal(run(changed, revenue).accepted.length, 0);
});

test('semiannual current and prior columns bind to their actual page and period', () => {
  const text = [
    '[PDF 第 2 页]',
    '乙公司 2026   年半年度报告摘要',
    '本报告期   上年同期   本报告期比上年同期',
    '增减',
    '[PDF 第 2 页]',
    '归属于上市公司股东的扣除非经常性损益的净',
    '利润（元）   15   12   25%',
    '经营活动产生的现金流量净额（元）   -125   -100   -25%',
  ].join('\n');
  const cash = {
    ...revenue,
    type: 'bar',
    title: '乙公司2026年上半年经营现金流及上年同期对比',
    metric: '经营活动产生的现金流量净额（元）',
    points: [pt('上年同期', -100, 2), pt('本报告期', -125, 2)],
  };
  const full = text
    .replace('摘要', '全文')
    .replace('同期\n增减', '同期增减')
    .replace('损益的净\n利润', '\n损益的净利润');
  for (const raw of [text, full]) {
    const result = run(raw, cash);
    assert.deepEqual(result.rejected, []);
    assert.deepEqual(result.accepted[0].data.series[0].data, [-100, -125]);
    const cells = financialCells(source(raw)).filter(
      (c) => c.metric.includes('扣除非') && c.unit === '元',
    );
    assert.deepEqual(
      cells.map((c) => [c.year, c.period]),
      [
        ['2026', '2026-1-6月'],
        ['2025', '2025-1-6月'],
      ],
    );
  }
  for (const period of [
    '2026年',
    '2026年下半年',
    '2025年上半年',
    '2026年第一季度',
  ])
    assert.equal(
      run(text, { ...cash, title: period + '经营现金流' }).accepted.length,
      0,
    );
  for (const changed of [
    text.replace('半年度报告', '年度报告'),
    text.replace('2026   年半年度报告摘要', ''),
    text.replace('同期\n增减', '同期\n说明\n增减'),
    text.replace('净\n利润', '净\n其他利润'),
    text.replace('净额（元）', '净额'),
    text.replace('上年同期   ', '上年同期数   '),
    text.replace('[PDF 第 2 页]', '[PDF 第 1 页]'),
    text.replace('-125   -100', '-100   -125'),
  ])
    assert.equal(run(changed, cash).accepted.length, 0);
});

test('wrapped quarterly metrics require an exact name and a complete value row', () => {
  const text = [
    '[PDF 第 8 页]',
    '单位：元',
    '第一季度   第二季度   第三季度   第四季度',
    '归属于上市公司股东',
    '的扣除非经常性损益',
    '的净利润',
    '10   -4   20   9',
    '经营活动产生的现金',
    '流量净额   30   -7   40   12',
  ].join('\n');
  assert.deepEqual(
    financialCells(source(text)).map((c) => c.value),
    ['10', '-4', '20', '9', '30', '-7', '40', '12'],
  );
  assert.deepEqual(financialCells(source(text.replace('10   -4', '10'))), []);
  assert.deepEqual(
    financialCells(source(text.replace('常性损益', '常性费用'))),
    [],
  );
});

test('a product comparison cannot relabel growth as a level or use an adjacent rate column', () => {
  const text = [
    '[PDF 第 11 页]',
    '乙公司 2026 年半年度报告全文',
    '单位：元',
    '营业收入   营业成本   毛利率   营业收入比上年同期增减   营业成本比上年同期增减   毛利率比上年同期增减',
    '分产品',
    '产品甲   120   90   25%   20%   12.5%   -5%',
    '产品乙   80   40   50%   -20%   -50%   30%',
  ].join('\n');
  const growth = {
    ...revenue,
    type: 'bar',
    title: '乙公司2026年上半年各产品营收同比增长率',
    metric: '营业收入同比增长',
    unit: '%',
    points: [pt('产品甲', 20), pt('产品乙', -20)],
  };
  const level = {
    ...growth,
    title: '乙公司2026年上半年分产品营业收入',
    metric: '营业收入',
    unit: '元',
    points: [pt('产品甲', 120), pt('产品乙', 80)],
  };
  assert.deepEqual(run(text, growth, level).rejected, []);
  for (const bad of [
    { ...growth, title: level.title },
    { ...level, title: growth.title },
    { ...growth, title: '2026年上半年分产品营收同比增加额' },
    { ...growth, title: '2026年上半年分产品营业成本同比增长' },
    { ...growth, unit: '元' },
    { ...growth, metric: '营业收入' },
    { ...growth, points: [pt('产品甲', 12.5), pt('产品乙', -50)] },
    { ...growth, points: [pt('产品甲', 25), pt('产品乙', 50)] },
  ])
    assert.equal(run(text, bad).accepted.length, 0);
});
