import assert from 'node:assert/strict';
import test from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';

const filing = `[PDF 第 29 页]
甲电子股份有限公司2025 年年度报告
29 / 243
产能扩建。

[PDF 第 30 页]
甲电子股份有限公司2025 年年度报告
30 / 243
(2).   产销量情况分析表
√适用 □不适用
主要产品   单位   生产量   销售量   库存量
生产量比
上年增减
（%）
销售量比
上年增减
（%）
库存量比
上年增减
（%）
300mm   半 导
体硅片   万片   773.70   641.63   182.23   62.93   27.01   221.65
200mm   及 以
下 半 导 体 硅
片（含   SOI)
万片   385.42   355.22   31.21   7.31   4.46   19.66
产销量情况说明
300mm   半导体硅片的产量随产能的提升大幅提升，销量随市场需求也同比增长   27.01% ；`;

const source = (content = filing, metadata = {}) => ({
  content,
  metadata: {
    evidenceType: 'excerpt',
    url: 'https://example.com/annual.pdf',
    ...metadata,
  },
});
const table = `| 甲电子产品，2025年 | 销量（万片） | 销量同比 | 产量同比 | 库存量同比 |
|---|---:|---:|---:|---:|
| 300毫米半导体硅片 | 641.63 | 增长27.01% | 增长62.93% | 增长221.65%[1]（PDF 第 30 页） |
| 200毫米及以下半导体硅片（含SOI） | 355.22 | 增长4.46% | 增长7.31% | 增长19.66%[1]（PDF 第 30 页） |`;
const audit = createNumberAudit([source()], '产品供需及库存', true);

test('wrapped product dimensions retain their own unit and six volume columns in a dated report', () => {
  const cells = financialCells(source(), 'audit');
  assert.equal(cells.length, 12);
  assert.deepEqual(
    cells
      .filter((x) => x.metric === '销售量')
      .map((x) => [x.segment, x.unit, x.value]),
    [
      ['300mm半导体硅片', '万片', '641.63'],
      ['300mm半导体硅片', '%', '27.01'],
      ['200mm及以下半导体硅片(含SOI)', '万片', '355.22'],
      ['200mm及以下半导体硅片(含SOI)', '%', '4.46'],
    ],
  );
  assert.deepEqual(audit(table), []);
  assert.deepEqual(
    audit(table.replaceAll('增长', '+').replaceAll('毫米', 'mm')),
    [],
  );
  assert.deepEqual(
    audit(table.replace('641.63', '641.63[1]（PDF 第 29 页）')),
    ['641.63万片', '27.01%', '62.93%'],
  );
  for (const [from, to, n] of [
    ['2025年', '2024年', 8],
    ['2025年', '2025年上半年', 8],
    ['30 页', '29 页', 4],
    ['300毫米', '200毫米', 4],
    ['（含SOI）', '', 4],
    ['万片', '亿片', 2],
    ['销量（万片）', '库存量（万片）', 2],
    ['产量同比', '销量同比', 2],
    ['增长27.01%', '增长62.93%', 1],
    ['增长62.93%', '增长27.01%', 1],
    ['增长27.01%', '下降27.01%', 1],
    ['增长19.66%', '增长221.65%', 1],
    ['641.63', '355.22', 1],
    ['641.63', '-641.63', 1],
    ['641.63', '773.70', 1],
  ])
    assert.equal(audit(table.replace(from, to)).length, n, from + ' -> ' + to);
});

test('a wrapped label cannot cross a page or repair a damaged header, denomination or amount', () => {
  for (const [from, to] of [
    ['300mm   半 导', '300mm   半 导\n[PDF 第 31 页]'],
    ['300mm   半 导', '300mm   半 导\n200mm'],
    ['300mm   半 导', '300mm   半 导\n1.2'],
    ['销售量比', '库存量比'],
    ['万片   773.70', '万元   773.70'],
    ['773.70   641.63', '641.63'],
    ['641.63', '-641.63'],
    ['年年度报告\n30', '年半年度报告\n30'],
  ])
    assert.equal(
      financialCells(source(filing.replace(from, to)), 'audit').length,
      0,
      from + ' -> ' + to,
    );
  for (const method of ['vision', 'ocr'])
    assert.ok(
      createNumberAudit([source(filing, { method })], '生产经营', true)(table)
        .length,
    );
});
