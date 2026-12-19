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

test('a cash comparison in either order cannot inherit revenue from its left-hand cell', () => {
  const yuan = {
    ...filing,
    content: filing.content
      .replaceAll('甲公司', '示例设备股份有限公司')
      .replace(
        '\n1\n',
        '\n1\n证券代码：123456   证券简称：示例设备   公告编号：2026-049\n',
      ),
  };
  const wan = {
    metadata: {
      evidenceType: 'excerpt',
      title: '样本材料股份有限公司2026年半年度报告',
    },
    content: [
      '[PDF 第 7 页]',
      '样本材料股份有限公司2026年半年度报告',
      '单位：万元 币种：人民币',
      '主要会计数据   本报告期',
      '（1－6月）   上年同期   本报告期比上年',
      '同期增减（%）',
      '营业收入   231,724.48   169,743.27   36.51',
      '经营活动产生的现金流量净额   17,898.75   -46,184.96   不适用',
    ].join('\n'),
  };
  const check = createNumberAudit([yuan, wan], '现金流核验', true);
  const before = '上年同期-3,191,375,954.04元';
  const after = '本期3,773,698,817.34元';
  const beforeWan = '上年同期-46,184.96万元';
  const afterWan = '本期17,898.75万元';
  const secondCite = '[2]（PDF 第 7 页）';
  const report = [
    '| 公司（合并口径） | 比较期 | 营业收入同比 | 经营活动产生的现金流量净额 |',
    '|---|---|---:|---|',
    '| 示例设备 | 2026年1—6月对上年同期 | +24.90% ' +
      cite +
      ' | ' +
      before +
      '，' +
      after +
      ' ' +
      cite +
      '；原表列+218.25% ' +
      cite +
      ' |',
    '| 样本材料 | 2026年1—6月对上年同期 | +36.51% ' +
      secondCite +
      ' | ' +
      beforeWan +
      '，' +
      afterWan +
      '（人民币） ' +
      secondCite +
      ' |',
  ].join('\n');
  assert.deepEqual(check(report), []);
  const compact = [
    '| 公司（合并口径） | 比较期 | 营业收入同比 | 经营活动现金流量净额 |',
    '|---|---|---:|---|',
    '| 示例设备 | 2026年1—6月对上年同期 | +24.90% | 由-3,191,375,954.04元转为3,773,698,817.34元；原表列+218.25% ' +
      cite +
      ' |',
    '| 样本材料 | 2026年1—6月对上年同期 | +36.51% | 由-46,184.96万元转为17,898.75万元；原表同比列“不适用” ' +
      secondCite +
      ' |',
  ].join('\n');
  assert.deepEqual(check(compact), []);
  const mixed = [
    '| 企业与报告期（合并口径） | 营业收入同比 | 经营活动现金流量净额同比或跨零变化 | 依据 |',
    '|---|---:|---:|---|',
    '| 示例设备，2026年1—6月 | 24.90% | ' +
      before +
      '；' +
      after +
      ' | ' +
      cite +
      ' |',
    '| 样本材料，2026年1—6月 | 36.51% | ' +
      beforeWan +
      '；' +
      afterWan +
      ' | ' +
      secondCite +
      ' |',
  ].join('\n');
  assert.deepEqual(check(mixed), []);
  for (const invalid of [
    mixed.replace('上年同期', ''),
    mixed.replace('上年同期', '上期'),
    mixed.replace('上年同期', '本期'),
    mixed.replace('上年同期-46', '上年同期46'),
    mixed.replace('本期17,898.75万元', '本期17,898.75元'),
    mixed.replace('1—6月', '1—9月'),
    mixed.replace('样本材料', '示例设备'),
    mixed.replace('示例设备', '样本材料'),
    mixed.replace('经营活动现金流量净额', '营业收入'),
    mixed.replace('第 7 页', '第 1 页'),
  ])
    assert.ok(check(invalid).length, invalid);
  for (const invalid of [
    compact.replace('比较期', '其他说明'),
    compact.replaceAll('对上年同期', '对上期'),
    compact.replaceAll('1—6月', '1—9月'),
    compact.replace('由-3,191', '由3,191'),
    compact.replace('转为17,898', '转为-17,898'),
    compact.replace('17,898.75万元', '17,898.75元'),
    compact.replace(
      '由-46,184.96万元转为17,898.75万元',
      '由17,898.75万元转为-46,184.96万元',
    ),
    compact.replace('示例设备', '样本材料'),
    compact.replace('第 7 页', '第 1 页'),
  ])
    assert.ok(check(invalid).length, invalid);
  assert.deepEqual(
    check(
      report
        .replace(before + '，' + after, after + '，' + before)
        .replace(beforeWan + '，' + afterWan, afterWan + '，' + beforeWan),
    ),
    [],
  );
  for (const bad of [
    report.replace(before, '本期-3,191,375,954.04元'),
    report.replace(after, '上年同期3,773,698,817.34元'),
    report.replace(beforeWan, '上年同期46,184.96万元'),
    report.replace(afterWan, '本期-17,898.75万元'),
    report.replace(before, '上年同期16,141,546,184.74元'),
    report.replace(afterWan, '本期231,724.48万元'),
    report.replace(afterWan, '本期17,898.75元'),
    report.replace('示例设备', '样本材料'),
    report.replace('样本材料', '示例设备'),
    report.replace('2026年1—6月', '2025年1—6月'),
    report.replaceAll('第 7 页', '第 1 页'),
  ])
    assert.ok(check(bad).length, bad);
});
