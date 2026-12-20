import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cashRatios } from '../src/lib/agents/search/reportRatios.ts';

const source = (content, metadata = {}) => ({
  content,
  metadata: { evidenceType: 'excerpt', ...metadata },
});
const annual = [
  '[PDF 第 6 页]',
  '示例科技股份有限公司2025 年年度报告摘要',
  '6',
  '三、公司主要会计数据和财务指标',
  '近 3 年的主要会计数据和财务指标',
  '单位：千元   币种：人民币',
  '2025年末   2024年末   本期末比上年同',
  '期末增减（%）   2023年末',
  '总资产   367,718,196   353,415,296   4.0   338,463,197',
  '归属于上市公司股东的净资产   150,823,788   148,190,613   1.8   142,475,834',
  '2025年   2024年   本期比上年同期',
  '增减(%)   2023年',
  '营业收入   67,323,192   57,795,570   16.5   45,250,425',
  '归属于上市公司股东的净利润   5,040,734   3,698,665   36.3   4,822,814',
  '经营活动产生的现金流量净额   20,080,979   22,658,629   -11.4   23,047,761',
  '[PDF 第 6 页]',
  '报告期分季度的主要会计数据',
  '单位：千元   币种：人民币',
  '第一季度   第二季度   第三季度   第四季度',
  '营业收入   16,301,085   16,046,964   17,162,367   17,812,776',
  '经营活动产生的现金流量净额   -1,171,520   7,069,313   6,389,758   7,793,428',
].join('\n');
const pair = [
  '[PDF 第 9 页]',
  '甲公司2025年年度报告',
  '主要会计数据（合并口径）',
  '单位：元 币种：人民币',
  '项目   2024年度   2025年度',
  '营业收入   9007199254740993.01   100.00',
  '经营活动产生的现金流量净额   -4503599627370496.51   5.50',
].join('\n');

test('annual operating cash intensity uses the original currency, dates and physical page in a single 1-based note', () => {
  const notes = cashRatios([source('未披露'), source(annual), source(annual)]);
  assert.equal(notes.length, 1);
  const [{ sourceIndex, page, text }] = notes;
  assert.equal(sourceIndex, 2);
  assert.equal(page, 6);
  assert.match(
    text,
    /示例科技股份有限公司.*经营活动现金流量净额.*营业收入.*逐年下降/,
  );
  assert.match(text, /2023年 23,047,761千元 ÷ 45,250,425千元 ≈ 50\.93%/);
  assert.match(text, /2024年 22,658,629千元 ÷ 57,795,570千元 ≈ 39\.20%/);
  assert.match(text, /2025年 20,080,979千元 ÷ 67,323,192千元 ≈ 29\.83%/);
  assert.match(text, /\[2\]（PDF 第 6 页）/);
  assert.match(text, /回款率.*自由现金流/);
  assert.doesNotMatch(text, /\n|1,171,520|7,793,428/);
});

test('an explicit consolidated two-year table retains exact decimals and signed cash above Number precision', () => {
  const [{ text }] = cashRatios([source(pair)]);
  assert.match(
    text,
    /2024年 -4503599627370496\.51元 ÷ 9007199254740993\.01元 ≈ -50\.00%/,
  );
  assert.match(text, /2025年 5\.50元 ÷ 100\.00元 = 5\.50%/);
  assert.match(text, /上升/);
  const second = source(pair.replace('甲公司', '乙公司'));
  assert.equal(cashRatios([source(pair), second]).length, 2);
  assert.deepEqual(
    cashRatios([source(pair), source(pair.replace('5.50', '60.00'))]),
    [],
  );
});

test('unsupported issuer, currency, basis, restatement, review or incompleteness never supplies a ratio', () => {
  for (const bad of [
    pair.replace('合并口径', '母公司口径'),
    pair.replace('合并口径', '其他口径'),
    pair.replace('甲公司', ''),
    pair.replace('年度报告', '半年度报告'),
    pair.replace('2025年年度报告', '2026年年度报告'),
    pair.replace('2024年度', '2023年度'),
    pair.replace('2024年度', '第一季度'),
    pair.replace('合并口径', '合并口径，滚动12个月'),
    pair.replace('币种：人民币', '币种：美元'),
    pair.replace('100.00', '0.00'),
    pair.replace('100.00', '-1.00'),
    pair.replace('营业收入', '主营业务收入'),
    pair.replace('经营活动产生的现金流量净额', '投资活动产生的现金流量净额'),
    pair.replace(
      '经营活动产生的现金流量净额',
      '经营活动产生的现金流量净额（千元）',
    ),
    pair.replace('经营活动', '[PDF 第 10 页]\n经营活动'),
    pair.replace('[PDF 第 9 页]', '[网页 第 9 段]'),
    pair.replace('[PDF 第 9 页]', '[PDF 第 9 页]\n[OCR 待核]'),
    pair + '\n比较期数据已追溯重述',
    pair + '\n经营活动产生的现金流量净额   1.00   2.00',
    annual.replace('归属于上市公司股东的净资产', '净资产'),
    annual.replace('   16.5   ', '   10.1   '),
    annual.replace('-11.4', '11.4'),
    annual.replace('23,047,761', '—'),
    annual.replace('2023年末', '2022年末'),
    annual.replace('20,080,979', '22,658,629'),
    annual.replace(
      '经营活动产生的现金流量净额',
      '单位：万元 币种：人民币\n经营活动产生的现金流量净额',
    ),
  ])
    assert.deepEqual(cashRatios([source(bad)]), [], bad);

  for (const meta of [
    { unverified: true },
    { pdfPartial: true },
    { method: 'vision' },
    { method: 'ocr' },
    { evidenceType: 'snippet' },
    { truncated: true },
  ])
    assert.deepEqual(cashRatios([source(annual, meta)]), []);

  const revenueOnly = source(pair.split('\n').slice(0, -1).join('\n'));
  const cashOnly = source(pair.replace(/营业收入[^\n]+\n/, ''));
  assert.deepEqual(cashRatios([revenueOnly, cashOnly]), []);
});

test('cash analysis needs a relevant cited observation and stays within the intended chapter', async () => {
  const { planComparisons, insertComparisons, comparisonInSection } =
    await import('../src/lib/agents/search/reportComparisons.ts');
  const titles = ['费用', '现金流'];
  const fact = { sourceIndex: 1, sectionIndex: 2, page: 6, quote: annual };
  const plan = (request = '财务分析', selected = fact) =>
    planComparisons(
      [source(annual)],
      { kind: 'sector', current: false, cutoff: '2026-12-20' },
      titles,
      [selected],
      request,
    );
  const items = plan();
  assert.equal(items.length, 1);
  for (const request of [
    '不要推算',
    '100字内的分析',
    '英文报告',
    '仅使用原始数据',
  ])
    assert.deepEqual(plan(request), [], request);
  assert.deepEqual(plan('财务分析', { ...fact, page: 7 }), []);
  const lead = '## 费用\n\n';
  const heading = '## 现金流\n\n';
  const amount = '经营活动现金流量净额为20,080,979千元 [1]（PDF 第 6 页）。';
  const attach = (body) =>
    insertComparisons(lead + heading + body, titles, items);
  for (const body of [
    amount.replace('第 6 页', '第 9 页'),
    amount.replace('[1]', '[2]'),
    '2025年经营现金净额无法判断 [1]（PDF 第 6 页）。',
    '经营现金流未核实。收入上升16.5% [1]（PDF 第 6 页）。',
    '经营现金流增长12% [2]。营收增速16.5% [1]（PDF 第 6 页）。',
    '~~~\n' + amount + '\n~~~',
    '|' + amount + '|',
  ])
    assert.deepEqual(attach(body).added, [], body);
  const { content, added } = attach(amount + '\n\n' + amount);
  assert.deepEqual(added, items);
  const [note] = items;
  const valid = (text) => comparisonInSection(text, titles, note);
  assert.ok(valid(content));
  for (const text of [
    content + note.text,
    content.replace('29.83%', '39.20%'),
    lead + note.text + '\n' + heading + amount,
    heading + '~~~\n' + note.text + '\n~~~',
    heading + '伪造' + note.text,
  ])
    assert.equal(valid(text), false);
});
