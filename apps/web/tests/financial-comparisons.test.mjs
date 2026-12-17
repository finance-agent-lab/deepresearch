import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';

// Synthetic native PDF. Period, issuer, values and source numbers differ
// from the observed filing. The line wraps reproduce the extracted layout.
const report = '甲公司 2024 年半年度报告';
const accounting = [
  '[PDF 第 3 页]',
  report,
  '单位：元 币种：人民币',
  '主要会计数据   本报告期',
  '（1－6月）   上年同期',
  '本报告期比上',
  '年同期增减',
  '(%)',
  '利润总额   -2,503.78   -3,000.00   不适用',
  '归属于上市公司股东的净利润   1,210.45   950.00   27.42',
  '经营活动产生的现金流量净额   2,290.00   1,000.00   129.0',
].join('\n');
const ratios = [
  '[PDF 第 4 页]',
  report,
  '主要财务指标   本报告期   上年同期   本报告期比上年',
  '同期增减(%)',
  '毛利率(%)   31.7   29.0   增加2.7个百分点',
  '净利率（%）   12.9   16.8   减少3.9个百分点',
].join('\n');
const prose =
  '[PDF 第 5 页]\n经营性现金净流入   35.2   亿\n元，同比增长   6.7%。';
const source = (content) => ({
  content,
  metadata: { evidenceType: 'excerpt' },
});
const build = (content) => {
  const run = createNumberAudit([source(content)], '分析经营情况', true);
  return (line, page) => run(line + ' [1]（PDF 第 ' + page + ' 页）。');
};
const check = build([accounting, ratios, prose].join('\n'));

test('reported, prior and change cells retain period, metric, source and denomination', () => {
  for (const [line, page] of [
    ['同期毛利率为31.7%，上年同期为29.0%', 4],
    ['2024年上半年毛利率为31.7%，上年同期为29%', 4],
    ['2024年上半年毛利率由上年同期的29.0%升至31.7%', 4],
    ['净利率从上年同期16.8%下降至12.9%', 4],
    ['2023年上半年净利率为16.8%', 4],
    ['本期毛利率同比增加2.7个百分点', 4],
    ['净利率同比下降3.9个百分点', 4],
    ['甲公司同期归属于上市公司股东的净利润为1,210.45元', 3],
    ['同期合并利润总额为-2,503.78元，币种为人民币', 3],
    ['上半年经营活动产生的现金流量净额同比增长129.0%', 3],
    ['经营性现金净流入35.2亿元，同比增长6.7%', 5],
  ])
    assert.deepEqual(check(line, page), [], line);

  for (const [line, page] of [
    ['同期毛利率为29%，上年同期为31.7%', 4],
    ['本期毛利率为31.7%，上年同期为16.8%', 4],
    ['毛利率由上年同期的29.0%升至12.9%', 4],
    ['毛利率由上年同期的16.8%升至31.7%', 4],
    ['本期毛利率为31.7%，同比减少3.9个百分点', 4],
    ['上年同期毛利率为31.7%', 4],
    ['本期净利率为31.7%', 4],
    ['本期毛利率同比增长31.7%', 4],
    ['净利率同比上升3.9个百分点', 4],
    ['毛利率同比增加2.7%', 4],
    ['乙公司归母净利润为1,210.45元', 3],
    ['甲公司归母净利润为-2,503.78元', 3],
    ['合并利润总额为1,210.45元', 3],
    ['利润总额为2,503.78元', 3],
    ['归母净利润为1,210.45千元', 3],
    ['经营现金流同比增长129.0个百分点', 3],
    ['营业收入同比增长129.0%', 3],
    ['2024年下半年经营现金流同比增长129.0%', 3],
    ['经营性现金净流入35.2亿元', 4],
    ['经营性现金净流入35.2万元', 5],
    ['经营性现金净流入35.3亿元', 5],
  ])
    assert.ok(check(line, page).length, line);
});

test('restating a table unit beside a number does not bypass comparison checks', () => {
  const explicit = accounting
    .replace('1,210.45', '1,210.45元')
    .replace('-2,503.78', '-2,503.78元')
    .replace('129.0', '129.0%');
  const run = build(
    explicit + '\n' + ratios.replace('31.7   29.0', '31.7%   29.0%'),
  );
  assert.deepEqual(run('同期毛利率为31.7%，上年同期为29.0%', 4), []);
  assert.equal(run('同期毛利率为29%，上年同期为31.7%', 4).length, 2);
  assert.deepEqual(run('合并利润总额为-2,503.78元', 3), []);
  assert.ok(run('归母净利润为-2,503.78元', 3).length);
  assert.ok(run('合并利润总额为1,210.45元', 3).length);
});

test('table and prose units cannot pass through contradictory or unrelated text', () => {
  for (const changed of [
    accounting.replace('半年度报告', '年度报告'),
    accounting.replace('1－6月', '1－9月'),
    accounting.replace('年同期增减', '年同期变动额'),
    accounting.replace('上\n年', '上\n[PDF 第 4 页]\n年'),
    accounting.replace('上\n年', '上\n说明\n年'),
    accounting.replace('人民币', '港币'),
    accounting.replace(report, ''),
  ])
    assert.deepEqual(financialCells(source(changed)), []);
  assert.ok(
    build(accounting.replace('(%)', ''))('经营现金流同比增长129%', 3).length,
  );
  assert.ok(
    build(ratios.replace('毛利率(%)', '毛利率'))('毛利率为31.7%', 4).length,
  );
  for (const changed of [
    prose.replace('亿\n元', '亿\n[PDF 第 6 页]\n元'),
    prose.replace('亿\n元', '亿\n[视觉识别 待核]\n元'),
    prose.replace('亿\n元', '亿\n\n元'),
    prose.replace('亿\n元', '亿\n美元'),
    prose.replace('亿\n元', '亿\n元旦'),
  ])
    assert.ok(build(changed)('经营性现金净流入35.2亿元', 5).length);
});

test('reconstructed quantity rows bind footnoted units, metric and the base quarter of a year-on-year comparison', () => {
  const raw = [
    '[PDF 第 9 页]',
    '甲公司 2024 年第四季度报告',
    '表格 | 销售产品数量(1)（件） | 2024年第四季度（10-12 月）：8,010 | 2024年第三季度（7-9月）：7,020 | 2023年第四季度（10-12月）：6,030',
    '表格 | 月产能(2)（件） | 2024年第四季度（10-12 月）：3,123 | 2024年第三季度（7-9月）：3,456 | 2023年第四季度（10-12月）：3,789',
  ].join('\n');
  const run = build(raw);
  const text =
    '甲公司2024年第四季度销售产品8,010件，高于第三季度的7,020件及上年同期的6,030件';
  assert.deepEqual(run(text, 9), []);
  assert.deepEqual(run('甲公司2023年第四季度月产能3,789件', 9), []);
  for (const line of [
    text.replace('甲公司', '乙公司'),
    text.replace('8,010件', '8,010片'),
    text.replace('8,010件', '3,123件'),
    text.replace('7,020件', '8,010件'),
    text.replace('6,030件', '7,020件'),
    text.replace('6,030件', '3,789件'),
    '2024年第四季度月产能8,010件',
    '2024年第三季度销售产品8,010件',
    '2023年第三季度月产能3,789件',
  ])
    assert.ok(run(line, 9).length, line);
  for (const changed of [
    raw.replace('10-12 月', '7-9月'),
    raw.replace('2023年第四季度', '2024年第四季度'),
    raw.replace('（件）', ''),
    raw.replace('表格', '[视觉识别 待核]\n表格'),
  ])
    assert.ok(build(changed)(text, 9).length);
});

test('a wrapped product volume panel binds sales, production and inventory to distinct units and change columns', () => {
  const raw = [
    '[PDF 第 6 页]',
    '乙公司2023 年年度报告',
    '单位：千元   币种：人民币',
    '(三) 产销量情况分析表',
    '√适用 □不适用',
    '主要产品   单位   生产量   销售量   库存量',
    '生产量比',
    '上年增减',
    '（%）',
    '销售量比',
    '上年增减',
    '（%）',
    '库存量比',
    '上年增减',
    '（%）',
    '产品甲   件   1,240   985   410   12.4   18.1   -2.6',
    '产品乙   套   300   295   15   2.4   8.1   不适用',
  ].join('\n');
  const run = build(raw);
  for (const right of [
    '2023年产品甲销量同比增长18.1%',
    '产品甲销售量为985件',
    '产品甲生产量为1,240件，同比增长12.4%',
    '产品甲库存量为410件，同比下降2.6%',
    '产品乙销量同比增长8.1%',
    '产品乙销售量为295套',
  ])
    assert.deepEqual(run(right, 6), [], right);
  for (const wrong of [
    '2022年产品甲销量同比增长18.1%',
    '2023年上半年产品甲销量同比增长18.1%',
    '产品乙销量同比增长18.1%',
    '产品甲库存同比增长18.1%',
    '产品甲销量同比增长12.4%',
    '产品甲产量为985件',
    '产品甲销售量为985千元',
    '产品甲销售量为985套',
    '产品甲库存量同比增长2.6%',
    '产品乙销售量为8.1套',
  ])
    assert.ok(run(wrong, 6).length, wrong);
  for (const altered of [
    raw.replace('销售量比', '库存量比'),
    raw.replace('上年增减', '上期增减'),
    raw.replace('（%）', ''),
    raw.replace('销售量比', '[PDF 第 7 页]\n销售量比'),
    raw.replace('年度报告', '半年度报告'),
    raw.replace('   985', ''),
  ])
    assert.ok(build(altered)('产品甲销量同比增长18.1%', 6).length);
  const interim = raw
    .replace('年度报告', '半年度报告')
    .replaceAll('上年增减', '上年同期增减');
  assert.deepEqual(
    build(interim)('2023年上半年产品甲销量同比增长18.1%', 6),
    [],
  );
  assert.ok(build(interim)('2023年下半年产品甲销量同比增长18.1%', 6).length);
});
