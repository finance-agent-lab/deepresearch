import assert from 'node:assert/strict';
import { test } from 'node:test';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';

const title = '甲公司 2026 年半年度报告摘要';
const filing = {
  content: [
    '[PDF 第 1 页]',
    title,
    '1',
    '甲公司',
    '2026年半年度报告摘要',
    '[PDF 第 1 页]',
    '本报告期   上年同期   本报告期比上年同期',
    '增减',
    '营业收入（元）   20,161,416,890.56   16,141,546,184.74   24.90%',
    '经营活动产生的现金流量净额（元）   3,773,698,817.34   -3,191,375,954.04   218.25%',
    '[PDF 第 2 页]',
    title,
    '2',
  ].join('\n'),
  metadata: { title, evidenceType: 'excerpt' },
};
const audit = createNumberAudit([filing], '核对经营现金流', true);
const prior = '−3,191,375,954.04元';
const current = '3,773,698,817.34元';
const transition = '由上年同期的' + prior + '转为' + current;
const cite = '[1]（PDF 第 1 页）';
const table = [
  '| 企业与报告期间 | 营业收入同比 | 经营活动现金流量净额同比或变化 |',
  '|---|---:|---|',
  '| 甲公司，2026年上半年 | 增长24.90% | ' +
    transition +
    '；原表列示变动218.25%，不与正基期增速排名 ' +
    cite +
    ' |',
].join('\n');

test('a signed prior-to-current cash transition retains the issuer, column and fiscal window', () => {
  const cash = financialCells(filing, 'audit').filter((cell) =>
    cell.metric.includes('现金'),
  );
  assert.deepEqual(
    cash.map((cell) => [cell.issuer, cell.period, cell.unit]),
    [
      ['甲公司', '2026-1-6月', '元'],
      ['甲公司', '2025-1-6月', '元'],
      ['甲公司', '2026-1-6月', '%'],
    ],
  );
  assert.deepEqual(audit(table), []);
  assert.deepEqual(
    audit('甲公司2026年上半年经营现金流' + transition + cite),
    [],
  );
  assert.deepEqual(
    audit(
      table.replace('由上年同期的', '从去年同期的').replace('转为', '变为'),
    ),
    [],
  );
});

test('cash transitions reject incorrect dates, signs, units, columns and nearby values', () => {
  for (const invalid of [
    table.replace('甲公司', '乙公司'),
    table.replace('2026年', '2025年'),
    table.replace('上半年', '前三季度'),
    table.replace('第 1 页', '第 2 页'),
    table.replace('−', ''),
    table.replace(current, '−' + current),
    table.replace(prior, prior.replace('元', '万元')),
    table.replace('经营活动现金流量净额', '营业收入'),
    table.replace(prior, '16,141,546,184.74元'),
    table.replace(current, '20,161,416,890.56元'),
    table.replace(transition, '由上年同期的' + current + '转为' + prior),
    table.replace(current, prior),
    table.replace(prior, current),
    table.replace('转为', '仍为上年同期的'),
  ])
    assert.ok(audit(invalid).length, invalid);
});
