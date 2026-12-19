import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';

const title = '甲公司   2026   年第三季度报告';
const changes = [
  '[PDF 第 3 页]',
  title,
  '3   /   12',
  '（三） 主要会计数据、财务指标发生变动的情况、原因',
  '项目名称   变动比例（%）   主要原因',
  '营业收入_本报告期   38.39   主要系销售增长',
  '营业收入_年初至报告期',
  '末   35.45',
  '利润总额_本报告期   283.95   主要系营业收入稳健增长',
  '[PDF 第 3 页]',
  '经营活动产生的现金流量',
  '净额_年初至报告期末   123.82',
  '上年同期增加采购，比较基数较低。',
].join('\n');
const cash = [
  '[PDF 第 11 页]',
  title,
  '11   /   12',
  '合并现金流量表',
  '2026   年   1—9   月',
  '编制单位：甲公司',
  '单位：元 币种：人民币 审计类型：未经审计',
  '项目   2026   年前三季度',
  '（1-9   月）',
  '2025   年前三季度',
  '（1-9   月）',
  '一、经营活动产生的现金流量：',
  '购买商品、接受劳务支付的现金   1,412,448,148.64   1,090,520,139.98',
  '[PDF 第 11 页]',
  '经营活动产生的现金流量净额   616,196,460.71   275,311,764.95',
  '二、投资活动产生的现金流量：',
].join('\n');
const source = (content, metadata = {}) => ({
  content,
  metadata: { title, evidenceType: 'excerpt', ...metadata },
});
const filing = source(changes + '\n' + cash);
const audit = createNumberAudit([filing], '比较前三季度营业收入和回款', true);
const cite = (text, page) => text + ' [1]（PDF 第 ' + page + ' 页）。';
const growth =
  '2026年前三季度营业收入同比增长35.45%，经营现金流同比增长123.82%';
const amounts =
  '2026年前三季度经营活动现金流量净额为616,196,460.71元，上年同期为275,311,764.95元';

test('dated change and cash flow panels keep the physical passage, year and period', () => {
  assert.deepEqual(
    financialCells(filing, 'audit').map((c) => [
      c.partIndex,
      c.value,
      c.period,
      c.unit,
    ]),
    [
      [0, '38.39', '2026-7-9月', '%'],
      [0, '35.45', '2026-1-9月', '%'],
      [1, '123.82', '2026-1-9月', '%'],
      [3, '616,196,460.71', '2026-1-9月', '元'],
      [3, '275,311,764.95', '2025-1-9月', '元'],
    ],
  );
  assert.deepEqual(audit(cite(growth, 3) + cite(amounts, 11)), []);
  assert.deepEqual(audit(cite('2026年第三季度营业收入同比增长38.39%', 3)), []);
  assert.deepEqual(
    audit(cite('2025年前三季度经营现金流为275311764.95元', 11)),
    [],
  );
});

test('a growth explanation cannot lend its direction, metric, quarter, year or page', () => {
  for (const line of [
    growth.replace('营业收入', '经营现金流'),
    growth.replace('增长', '下降'),
    growth.replace('前三季度', '第三季度'),
    growth.replace('35.45%', '38.39%'),
    growth.replace('2026年', '2025年'),
    growth.replace('123.82%', '35.45%'),
  ])
    assert.ok(audit(cite(line, 3)).length, line);
  assert.ok(audit(cite(growth, 11)).length);
  const negative = source(changes.replace('123.82', '-123.82'));
  const check = createNumberAudit([negative], '分析', true);
  assert.deepEqual(
    check(cite('2026年前三季度经营现金流同比下降123.82%', 3)),
    [],
  );
  assert.ok(check(cite(growth, 3)).length);
});

test('cash flow requires the original operating metric, date columns and yuan scale', () => {
  for (const line of [
    amounts.replace('2026年', '2025年'),
    amounts.replace('前三季度', '第三季度'),
    amounts.replace('616,196,460.71元', '616,196,460.71万元'),
    amounts.replace('经营活动现金流量净额', '营业收入'),
    amounts.replace('275,311,764.95', '616,196,460.71'),
    amounts.replace('616,196,460.71', '275,311,764.95'),
  ])
    assert.ok(audit(cite(line, 11)).length, line);
  assert.ok(audit(cite(amounts, 3)).length);
});

test('damaged headers, broken page continuity or untrusted extraction cannot supply these observations', () => {
  for (const content of [
    changes.replace('变动比例（%）', '变动金额'),
    changes.replace(title, ''),
    changes.replace('甲公司', ''),
    changes.replace('主要原因', '变动比例'),
    cash.replace('单位：元 ', ''),
    cash.replace('人民币', '美元'),
    cash.replace('合并现金流量表', '母公司现金流量表'),
    cash.replace('编制单位：甲公司', '编制单位：乙公司'),
    cash.replace('2025   年前三季度', '2024   年前三季度'),
    cash.replace('（1-9   月）', '（7-9   月）'),
    cash.replace('   275,311,764.95', ''),
    cash.replace('275,311,764.95', '275,311,764.95   52.00'),
    cash.replace('现金流量净额', '现金流入小计'),
    cash.replace('\n[PDF 第 11 页]', '\n[PDF 第 12 页]'),
    cash.replace('\n[PDF 第 11 页]', '\n[PDF 第 11 页]\n[OCR 待核]'),
    cash.replace(title, ''),
  ])
    assert.deepEqual(financialCells(source(content), 'audit'), [], content);
  for (const overrides of [
    { method: 'ocr' },
    { method: 'vision' },
    { unverified: true },
    { evidenceType: 'snippet' },
  ]) {
    const record = source(filing.content, overrides);
    assert.deepEqual(financialCells(record, 'audit'), []);
    const check = createNumberAudit([record], '分析', true);
    assert.ok(check(cite(growth, 3)).length);
    assert.ok(check(cite(amounts, 11)).length);
  }
});
