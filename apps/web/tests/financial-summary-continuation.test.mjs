import assert from 'node:assert/strict';
import { test } from 'node:test';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';
import { selectEvidence } from '../src/lib/agents/search/evidence.ts';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { selectExcerpt } from '../src/lib/agents/search/researcher/actions/search/evidence.ts';

// A synthetic annual summary with two consecutive physical pages, no
// printed folios, wrapped metrics and a redundant PDF reconstruction.
const title = '甲公司2024 年年度报告摘要';
const unit = '单位：万元   币种：人民币';
const p1 = '[PDF 第 4 页]';
const p2 = '[PDF 第 5 页]';
const revenue = '营业收入   2,400.00   2,000.00   20.00   1,990.00';
const net = '归属于上市公司股东的净利润   360.00   300.00   20.00   289.00';
const copy =
  '表格 | 单位：万元 币种：人民币 | 营业收入 | 2024年：2,400.00 | 2023年：2,000.00 | 增减(%)：20.00 | 2022年：1,990.00';
const first = [
  p1,
  title,
  '其他经营情况。'.repeat(88),
  '3、公司主要会计数据和财务指标',
  '3.1 近 3 年的主要会计数据和财务指标',
  unit,
  '2024年   2023年   本年比上年',
  '增减(%)   2022年',
  '总资产   5,500.00   5,000.00   10.00   4,895.00',
  '归属于上市公司股东的净资产   2,640.00   2,200.00   20.00   2,000.00',
  revenue,
  '利润总额   432.00   400.00   8.00   399.00',
  net,
  copy,
].join('\n');
const next = [
  p2,
  title,
  '归属于上市公司股东的扣除非',
  '经常性损益的净利润   315.00   252.00   25.00   236.00',
  '经营活动产生的现金流量净额   660.00   550.00   20.00   505.00',
  '加权平均净资产收益率（%）   13.00   13.27   减少0.27个',
  '百分点   13.37',
  '基本每股收益（元／股）   1.20   1.10   9.09   1.01',
  '3.2 报告期分季度的主要会计数据',
  unit,
  '第一季度',
  '（1-3 月份）',
  '第二季度',
  '（4-6 月份）',
  '第三季度',
  '（7-9 月份）',
  '第四季度',
  '（10-12 月份）',
  '营业收入   510.00   590.00   630.00   670.00',
  '归属于上市公司股东',
  '的净利润   80.00   85.00   95.00   100.00',
  '归属于上市公司股东',
  '的扣除非经常性损益',
  '后的净利润',
  '70.00   75.00   81.00   89.00',
  '经营活动产生的现金',
  '流量净额   150.00   155.00   165.00   190.00',
  '季度数据与已披露定期报告数据差异说明',
  '□适用   √不适用',
].join('\n');
const document = first + '\n\n' + next;
const query =
  '甲公司2024年年度报告摘要 营业收入 归母净利润 扣非归母净利润 经营现金流';
const source = (content, metadata) => ({
  content,
  metadata: { evidenceType: 'excerpt', title, ...metadata },
});
const audit = (body) => createNumberAudit([source(body)], query, true);
const verify = (body) => {
  const check = audit(body);
  for (const [metric, amount, page] of [
    ['营业收入', '2,400.00', 4],
    ['归母净利润', '360.00', 4],
    ['扣非归母净利润', '315.00', 5],
    ['经营活动产生的现金流量净额', '660.00', 5],
  ]) {
    const line =
      '甲公司2024年' +
      metric +
      '为' +
      amount +
      '万元[1]（PDF 第 ' +
      page +
      ' 页）。';
    assert.deepEqual(check(line), [], line);
    for (const bad of [
      line.replace('甲公司', '乙公司'),
      line.replace('2024', '2023'),
      line.replace('万元', '千元'),
      line.replace('2024年', '2024年上半年'),
      line.replace('第 ' + page, '第 ' + (9 - page)),
      line.replace(metric, '研发费用'),
    ])
      assert.ok(check(bad).length, bad);
  }
};

test('equal-priority filings keep the complete cross-page panel regardless of retrieval order', () => {
  const peer = (id) =>
    source(
      Array.from(
        { length: 7 },
        (_, n) =>
          '[PDF 第 ' +
          (n + 6) +
          ' 页]\n对照公司' +
          id +
          '股份有限公司2024年年度报告\n单位：万元\n2024年   2023年\n营业收入   ' +
          (2000 + id + n) +
          '   1998\n营业成本   1500   1499\n' +
          '业务概况。'.repeat(90),
      ).join('\n\n'),
      { query, url: 'https://example.org/peer/' + id + '.pdf' },
    );
  const peers = Array.from({ length: 31 }, (_, i) => peer(i));
  const sample = source(
    selectExcerpt(document + '\n\n' + peer(99).content, query, 4000),
    { query, url: 'https://example.org/panel.pdf' },
  );
  let prior;
  for (const i of [0, 15, 31]) {
    const records = [...peers];
    records.splice(i, 0, sample);
    let summary;
    const selected = selectEvidence([records], 'quality', {
      onBudget(s) {
        summary = s;
      },
    });
    const result = selected[i];
    assert.equal(result.metadata.url, sample.metadata.url);
    verify(result.content);
    assert.equal(result.content, prior ?? result.content);
    prior = result.content;
    assert.equal(
      summary.used,
      selected.reduce((n, s) => n + s.content.length, 0),
    );
    assert.equal(summary.used + summary.available, 48000);
    assert.ok(summary.used <= 48000 && summary.before > summary.used);
  }
});

test('native rows survive both budgets and recover the continued amounts on their actual page', () => {
  verify(document);
  const selected = selectExcerpt(document, query, 1300);
  const shortened = selectExcerpt(selected, query, 950);
  for (const content of [selected, shortened]) {
    assert.ok(content.includes(revenue) && content.includes(net));
    assert.ok(!content.includes(copy));
    verify(content);
    const check = audit(content);
    const quarter =
      '甲公司2024年第一季度营业收入为510.00万元[1]（PDF 第 5 页）。';
    assert.deepEqual(check(quarter), []);
    assert.ok(check(quarter.replace('第一季度', '全年')).length);
    assert.deepEqual(
      check('甲公司2023年扣非归母净利润为252.00万元[1]（PDF 第 5 页）。'),
      [],
    );
    assert.deepEqual(
      check(
        '甲公司2024年经营活动产生的现金流量净额同比增长20.00%[1]（PDF 第 5 页）。',
      ),
      [],
    );
  }
  assert.ok(shortened.length <= 950);
  const firstPageOnly = selectExcerpt(document, query, 520);
  assert.ok(firstPageOnly.length <= 520 && firstPageOnly.includes(net));
  assert.ok(!firstPageOnly.includes('315.00'));
});

test('no continuation survives a broken physical page, metric, date, basis, rate or quarter', () => {
  const continued = (content, fields) =>
    financialCells(source(content, fields), 'audit').filter((c) =>
      c.tableId.startsWith('summary-continuation-'),
    );
  assert.equal(continued(document).length, 8);
  for (const [from, to] of [
    [p1, '[PDF 第 3 页]'],
    [p2, '[PDF 第 6 页]'],
    [p2, p2 + '\n[OCR 待核]'],
    [title, '乙公司2024年年度报告摘要'],
    [title, '甲公司2023年年度报告摘要'],
    [title, '甲公司2024年半年度报告摘要'],
    [unit, '单位：元   币种：人民币'],
    ['□适用   √不适用', '√适用   □不适用'],
    ['2024年   2023年', '2023年   2024年'],
    ['增减(%)', '增减(%)   调整后'],
    [net, ''],
    [net, net + '\n子公司单体报表'],
    ['9 月份', '8 月份'],
    ['25.00   236.00', '25.01   236.00'],
    ['670.00', '670.01'],
    ['100.00', '100.01'],
    ['89.00\n经营活动', '89.01\n经营活动'],
    ['190.00', '191.00'],
  ]) {
    const damaged = document.replace(from, to);
    assert.notEqual(damaged, document, from);
    assert.deepEqual(continued(damaged), [], from);
    assert.ok(
      audit(damaged)(
        '甲公司2024年扣非归母净利润为315.00万元[1]（PDF 第 5 页）。',
      ).length,
      from,
    );
  }
  for (const fields of [
    { method: 'vision' },
    { unverified: true },
    { method: 'ocr' },
  ])
    assert.deepEqual(continued(document, fields), []);
});

test('a separately selected reconstruction cannot substantiate a different date or metric', () => {
  const isolated = p1 + '\n' + copy;
  for (const body of [isolated, document + '\n\n' + isolated]) {
    const check = audit(body);
    for (const claim of [
      '甲公司2023年营业收入为2,400万元',
      '甲公司2024年归母净利润为2,400万元',
    ])
      assert.ok(check(claim + '[1]（PDF 第 4 页）。').length, claim);
  }
});
