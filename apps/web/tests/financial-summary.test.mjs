import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';

const content = [
  '[PDF 第 1 页]',
  '1',
  '公司代码：654321   公司简称：示例科技',
  '示例科技股份有限公司',
  '2026 年半年度报告摘要',
  '[PDF 第 3 页]',
  '3',
  '第二节 公司基本情况',
  'A股   上交所科创板   示例科技   654321   不适用',
  '二、主要财务数据',
  '单位：千元   币种：人民币',
  '本报告期末   上年度末   本报告期末比上',
  '年度末增减(%)',
  '总资产   389,960,656   367,718,196   6.0',
  '归属于上市公司股东的净资产   171,456,605   150,823,788   13.7',
  '本报告期   上年同期   本报告期比上年',
  '同期增减(%)',
  '营业收入   38,635,115   32,348,049   19.4',
  '[PDF 第 3 页]',
  '归属于上市公司股东的扣除非经常性',
  '损益的净利润',
  '2,993,605   1,903,725   57.2',
  '经营活动产生的现金流量净额   20,759,511   5,897,793   252.0',
  '[PDF 第 3 页]',
  '表格 | 归属于上市公司股东的扣除非经常性 | 本报告期：2,993,605 | 上年同期：1,903,725 | 同期增减(%)：57.2',
].join('\n');
const header = [
  '| 企业及环节 | 对比期间 | 营业收入同比 | 扣非归母净利润 | 经营活动现金流量净额 |',
  '|---|---|---:|---|---|',
].join('\n');
const table =
  header +
  '\n| 示例科技｜代工 | 2026年上半年对上年同期 | +19.4% | 同比+57.2% | 同比+252.0% [1]（PDF 第 3 页） |';
const check = (text, metadata = {}) =>
  createNumberAudit(
    [{ content: text, metadata: { evidenceType: 'excerpt', ...metadata } }],
    '核对经营现金流',
    true,
  );

test('a stock listing ties the native half-year summary to its cover and the second panel keeps the currency', () => {
  const audit = check(content);
  assert.deepEqual(audit(table), []);
  const amount =
    '2026年上半年经营现金流为20,759,511千元，上年同期为5,897,793千元 [1]（PDF 第 3 页）。';
  assert.deepEqual(audit(amount), []);
  for (const invalid of [
    amount.replace('千元', '万元'),
    amount.replace('20,759,511', '5,897,793'),
    table.replace('示例科技', '乙公司'),
    table.replace('上半年', '前三季度'),
    table.replace('2026年', '2025年'),
    table.replace('第 3 页', '第 1 页'),
    table.replace('+252.0%', '−252.0%'),
    table.replace('+252.0%', '+57.2%'),
    table.replace('+57.2%', '+252.0%'),
    table.replace('+252.0%', '+252.0个百分点'),
  ])
    assert.ok(audit(invalid).length, invalid);
});

test('a mismatched listing, fiscal period, physical page, currency or column heading breaks the link', () => {
  for (const damaged of [
    content.replace('654321', '654322'),
    content.replace('公司简称：示例科技', '公司简称：其他科技'),
    content.replace('半年度报告摘要', '年度报告摘要'),
    content.replace('2026 年', '2025 年'),
    content.replace('人民币', '美元'),
    content.replace('单位：千元', '单位：股'),
    content.replace('同期增减(%)', '同期增减'),
    content.replace('年度末增减(%)', '年度末增减'),
    content.replace('本报告期   上年同期', '上年同期   本报告期'),
    content.replace('经营活动产生', '[PDF 第 4 页]\n经营活动产生'),
    content.replace('经营活动产生', '[OCR 待核]\n经营活动产生'),
  ])
    assert.ok(check(damaged)(table).includes('+252.0%'), damaged);
  assert.ok(check(content, { unverified: true })(table).length);
});

test('an explicit comparison column fixes the direction of a positive-to-negative cash transition', () => {
  const report = [
    '[PDF 第 1 页]',
    '甲公司2026 年半年度报告摘要',
    '本报告期   上年同期   本报告期比上年同期增减',
    '营业收入（元）   566,461,669.32   501,536,958.62   12.95%',
    '经营活动产生的现金流量净额（元）   -28,278,648.87   243,213,935.75   -111.63%',
  ].join('\n');
  const row =
    header +
    '\n| 甲公司｜EDA | 2026年上半年对上年同期 | +12.95% | 亏损扩大 | 由243,213,935.75元转为−28,278,648.87元，披露同比−111.63% [1]（PDF 第 1 页） |';
  const audit = check(report);
  assert.deepEqual(audit(row), []);
  for (const invalid of [
    row.replace('对上年同期', ''),
    row.replace('−28', '28'),
    row.replace('−111', '+111'),
    row.replace('243,213,935.75', '501,536,958.62'),
    row.replace('经营活动现金流量净额', '营业收入'),
    row.replace(
      '243,213,935.75元转为−28,278,648.87元',
      '−28,278,648.87元转为243,213,935.75元',
    ),
  ])
    assert.ok(audit(invalid).length, invalid);
});
