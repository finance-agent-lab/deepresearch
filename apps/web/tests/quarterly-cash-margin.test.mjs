import { test } from 'node:test';
import assert from 'node:assert/strict';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { selectExcerpt } from '../src/lib/agents/search/researcher/actions/search/evidence.ts';

const title = '示例科技股份有限公司   2026   年第三季度报告';
const filing = [
  '[PDF 第 1 页]',
  title,
  '1   /   12',
  '示例科技股份有限公司',
  '2026年第三季度报告',
  '单位：元 币种：人民币',
  '项目   本报告期',
  '本报告期比',
  '上年同期增',
  '减变动幅度',
  '(%)',
  '年初至报告期末',
  '年初至报告期',
  '末比上年同期',
  '增减变动幅度',
  '(%)',
  '营业收入   11,425,106,255.72   13.53   30,952,329,578.85   7.96',
  '归属于上市公司股东的',
  '扣除非经常性损益的净',
  '利润',
  '752,550,804.84   117.43   1,560,885,001.00   99.17',
  '[PDF 第 2 页]',
  title,
  '2   /   12',
  '经营活动产生的现金流',
  '量净额   不适用   不适用   4,299,927,196.79   16.44',
  '[PDF 第 3 页]',
  title,
  '3   /   12',
  '项目名称   变动比例（%）   主要原因',
  '利润总额_本报告期   38.86   主要系销售增长',
  '前三季度，公司毛利率同比提升   2.3   个',
  '百分点。',
].join('\n');
const source = (content, metadata = {}) => ({
  content,
  metadata: { evidenceType: 'excerpt', title, ...metadata },
});
const claim = (value, page) => value + ' [1]（PDF 第 ' + page + ' 页）。';
const check = (content, metadata) =>
  createNumberAudit([source(content, metadata)], title, true);
const cash = claim('2026年1—9月合并经营现金流同比增长16.44%', 2);
const margin = claim('2026年1—9月合并毛利率同比提升2.3个百分点', 3);
const table = [
  '| 公司及比较期间 | 合并营业收入同比 | 合并经营活动产生的现金流量净额同比 |',
  '|---|---:|---:|',
  '| 示例科技，2026年1—9月对上年同期 | 增长7.96%[1]（PDF 第 1 页） | 增长16.44%[1]（PDF 第 2 页） |',
].join('\n');

test('a quarterly filing with two unavailable columns keeps only the cumulative cash amount and change', () => {
  const excerpt = selectExcerpt(filing, title, 4000);
  for (const text of [filing, excerpt, selectExcerpt(excerpt, title, 800)]) {
    const audit = check(text);
    assert.deepEqual(audit(cash), []);
    assert.deepEqual(audit(table), []);
    const amount = claim('2026年前三季度经营现金流为4,299,927,196.79元', 2);
    assert.deepEqual(audit(amount), []);
    for (const invalid of [
      amount.replace('元', '万元'),
      amount.replace('前三季度', '第三季度'),
      cash.replace('1—9月', '第三季度'),
      cash.replace('1—9月', '1—6月'),
      cash.replace('2026', '2025'),
      cash.replace('增长', '下降'),
      cash.replace('经营现金流', '营业收入'),
      cash.replace('第 2 页', '第 1 页'),
      table.replace('经营活动产生的现金流量净额', '营业收入'),
    ])
      assert.ok(audit(invalid).length, invalid);
  }
  for (const damaged of [
    filing.replace('人民币', '美元'),
    filing.replace('末比上年同期', '末较上年同期'),
    filing.replace('不适用   不适用', '不适用'),
    filing.replace('不适用', '10.00'),
    filing.replace('16.44', '16.44   19.21'),
    filing.replace('经营活动', '投资活动'),
    filing.replace('2   /   12', '2   /   14'),
    filing.replace('示例科技', '其他科技'),
    filing.replace('2026年第三季度报告', '2025年第三季度报告'),
    filing.replace('经营活动', '[OCR 待核]\n经营活动'),
  ])
    assert.ok(check(damaged)(cash).length, damaged);
});

test('a split percentage-point unit requires the original same-passage period, issuer, metric and direction', () => {
  const audit = check(filing);
  assert.deepEqual(audit(margin), []);
  for (const bad of [
    margin.replace('2026', '2025'),
    margin.replace('1—9月', '第三季度'),
    margin.replace('毛利率', '净利率'),
    margin.replace('提升', '下降'),
    margin.replace('个百分点', '%'),
    margin.replace('第 3 页', '第 2 页'),
    '乙公司' + margin,
  ])
    assert.ok(audit(bad).length, bad);
  const falling = check(filing.replace('提升', '下降'));
  assert.deepEqual(falling(margin.replace('提升', '下降')), []);
  assert.ok(falling(margin).length);
  for (const interruption of [
    '\n',
    '[PDF 第 3 页]\n',
    '[PDF 第 4 页]\n',
    '[OCR 待核]\n',
    '其他说明\n',
  ])
    assert.ok(
      check(filing.replace('百分点。', interruption + '百分点。'))(margin)
        .length,
      interruption,
    );
  for (const metadata of [
    { unverified: true },
    { method: 'ocr' },
    { method: 'vision' },
    { evidenceType: 'snippet' },
  ]) {
    assert.ok(check(filing, metadata)(cash).length);
    assert.ok(check(filing, metadata)(margin).length);
  }
  assert.ok(!financialCells(source(filing)).some((c) => c.unit === '个百分点'));
});
