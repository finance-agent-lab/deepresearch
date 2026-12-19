import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';

const heading = `[PDF 第 3 页]
甲公司   2026   年第三季度报告
3   /   18
三、主要财务数据
（一） 主要会计数据和财务指标
单位：元 币种：人民币
项目   本报告期   上年同期
本报告期
比上年同
期增减变
动幅度(%)
年初至报告期末   上年同期
年初至报
告期末比
上年同期
增减变动
幅度(%)
调整前   调整后   调整后   调整前   调整后   调整后`;
const sales =
  '营业收入   6,706,076,471.99   4,565,736,161.09   5,885,180,431.19   13.95   18,611,210,305.57   12,583,393,068.62   16,317,391,843.70   14.06';
const profit =
  '利润总额   901,485,917.50   13,351,021.23   275,226,425.75   227.54   1,366,567,352.19   -581,426,312.78   26,253,040.48   5,105.37';
const report = [heading, sales, profit].join('\n');
const source = (content, metadata = {}) => ({
  content,
  metadata: {
    evidenceType: 'excerpt',
    title: '甲公司2026年第三季度报告',
    ...metadata,
  },
});
const check = createNumberAudit([source(report)], '业绩比较', true);
const cite = (text, page = 3) => text + ' [1]（PDF 第 ' + page + ' 页）。';
const basis = '按重述后的上年同期比较，';
const claims =
  '当季营业收入同比增长13.95%，前三季度营业收入同比增长14.06%，当季利润总额同比增长227.54%';

test('a restated basis can introduce the quarter or intervene between revenue and growth', () => {
  const opening =
    '按人民币合并报表的重述同期口径，甲公司2026年第三季度单季营业收入同比增长13.95%';
  const inline = '甲公司第三季度单季合并营业收入较调整后的上年同期增长13.95%';
  for (const value of [
    opening,
    inline,
    inline + '，该增幅不是前三季度累计增幅',
    '2026年前三季度营业收入较重述后的上年同期增长14.06%',
  ])
    assert.deepEqual(check(cite(value)), []);
  for (const invalid of [
    opening.replace('按人民币', '未按人民币'),
    opening.replace('重述同期', '原同期'),
    opening.replace('13.95%', '14.06%'),
    inline.replace('13.95%', '14.06%'),
    inline.replace('第三季度单季', '前三季度累计'),
    inline.replace('第三季度单季', '第二季度单季'),
    inline.replace('调整后', '调整前'),
    inline.replace('调整后', '未经调整后'),
    inline.replace('上年同期', '上季度'),
    inline.replace('增长', '下降'),
    inline.replace('合并营业收入', '利润总额'),
    inline.replace('甲公司', '乙公司'),
  ])
    assert.ok(check(cite(invalid)).length, invalid);
  assert.ok(check(cite(inline, 4)).length);
});

test('restated quarterly and cumulative YoY columns retain the comparator and metric', () => {
  const cells = financialCells(source(report), 'audit').filter(
    (c) => c.unit === '%',
  );
  assert.ok(
    cells.every((c) => c.restated && c.unit === '%' && c.issuer === '甲公司'),
  );
  assert.deepEqual(
    cells.map((c) => [c.metric, c.value, c.period]),
    [
      ['营业收入', '13.95', '2026-7-9月'],
      ['营业收入', '14.06', '2026-1-9月'],
      ['利润总额', '227.54', '2026-7-9月'],
      ['利润总额', '5,105.37', '2026-1-9月'],
    ],
  );
  assert.deepEqual(check(cite(basis + claims)), []);
  assert.deepEqual(
    check(cite('甲公司按调整后口径，2026年第三季度营业收入同比增长13.95%')),
    [],
  );
  assert.deepEqual(
    check(cite(basis + '2026年前三季度利润总额同比增长5,105.37%')),
    [],
  );
});

const amountComparison =
  '按人民币财务表，第三季度合并营业收入为 6,706,076,471.99 元，上年同期调整后为 5,885,180,431.19 元，调整后口径同比增长13.95%';
test('only explicitly restated comparators can be carried from a native amount pair to its growth rate', () => {
  const amounts = financialCells(source(report), 'audit').filter(
    (c) => c.unit === '元',
  );
  assert.deepEqual(
    amounts
      .filter((c) => c.metric === '营业收入')
      .map((c) => [c.period, c.value]),
    [
      ['2026-7-9月', '6,706,076,471.99'],
      ['2025-7-9月', '5,885,180,431.19'],
      ['2026-1-9月', '18,611,210,305.57'],
      ['2025-1-9月', '16,317,391,843.70'],
    ],
  );
  assert.equal(
    financialCells(source(report)).some((c) => c.unit === '元'),
    false,
  );
  assert.deepEqual(check(cite(amountComparison)), []);
  assert.deepEqual(
    check(
      cite(
        '2026年第三季度营业收入为6706076471.99元，上年同期重述后5885180431.19元，同比增长13.95%',
      ),
    ),
    [],
  );
  assert.deepEqual(
    check(
      cite(
        '2026年前三季度营业收入为18,611,210,305.57元，上年同期调整后为16,317,391,843.70元，同比增长14.06%',
      ),
    ),
    [],
  );
});

test('a comparison cannot borrow from the original base, other period, row, currency, year or company', () => {
  for (const line of [
    amountComparison.replace('调整后为', '调整前为'),
    amountComparison.replace('调整后为', '为'),
    amountComparison.replace('上年同期调整后', '本期'),
    amountComparison.replace('5,885,180,431.19', '4,565,736,161.09'),
    amountComparison.replace('5,885,180,431.19', '6,706,076,471.99'),
    amountComparison.replace('5,885,180,431.19', '275,226,425.75'),
    amountComparison.replace('6,706,076,471.99', '5,885,180,431.19'),
    amountComparison.replace('6,706,076,471.99', '18,611,210,305.57'),
    amountComparison.replace('第三季度', '前三季度'),
    amountComparison.replace('第三季度', '2025年第三季度'),
    amountComparison.replace('第三季度', '乙公司第三季度'),
    amountComparison.replace('营业收入', '利润总额'),
    amountComparison.replace('13.95%', '14.06%'),
    amountComparison.replace('431.19 元', '431.19 万元'),
    amountComparison.replace('471.99 元', '471.99 美元'),
  ])
    assert.ok(check(cite(line)).length, line);
  assert.ok(check(cite(amountComparison, 4)).length);
});

test('unadjusted, undated, ambiguous or cross-metric claims fail closed', () => {
  for (const text of [
    claims,
    '按重述前的上年同期比较，' + claims,
    '按上年同期调整前口径，' + claims,
    '按未经调整后的上年同期比较，' + claims,
    '乙公司' + basis + claims,
    basis + '营业收入同比增长13.95%',
    basis + '2025年第三季度营业收入同比增长13.95%',
    basis + '2026年第二季度营业收入同比增长13.95%',
    '2026年第二季度，' + basis + '当季营业收入同比增长13.95%',
    basis + claims.replace('当季营业收入', '前三季度营业收入'),
    basis + claims.replace('前三季度营业收入', '当季营业收入'),
    basis + claims.replace('利润总额', '营业收入'),
    basis + claims.replace('13.95%', '227.54%'),
    basis + claims.replace('增长13.95%', '下降13.95%'),
    basis + claims.replace('同比增长14.06%', '环比增长14.06%'),
  ])
    assert.ok(check(cite(text)).length, text);
  assert.ok(check(cite(basis + claims, 4)).length);
});

test('missing, reordered and damaged restatement headers cannot supply columns', () => {
  for (const content of [
    report.replace('项目   本报告期   上年同期', '项目   本报告期'),
    report.replace('调整前   调整后', '调整后   调整前'),
    report.replace('调整前   调整后   调整后', '调整前   调整后'),
    report.replace('增减变动\n幅度(%)', '增减变动'),
    report.replace('单位：元 币种：人民币', ''),
    report.replace('2026', ''),
    report.replace('营业收入', '[PDF 第 4 页]\n营业收入'),
    report.replace('营业收入', '[OCR 待核]\n营业收入'),
  ]) {
    assert.deepEqual(financialCells(source(content), 'audit'), [], content);
    const audit = createNumberAudit([source(content)], '研究', true);
    assert.ok(audit(cite(amountComparison)).length, content);
  }
  for (const metadata of [
    { method: 'ocr' },
    { method: 'vision' },
    { unverified: true },
    { evidenceType: 'snippet' },
  ])
    assert.deepEqual(financialCells(source(report, metadata), 'audit'), []);
});

test('printed rates must reconcile against the restated base for both reporting periods', () => {
  for (const row of [
    sales.replace('5,885,180,431.19', '4,565,736,161.09'),
    sales.replace('16,317,391,843.70', '12,583,393,068.62'),
    sales.replace('13.95', '14.06'),
    sales.replace('14.06', '14.07'),
    sales.replace('13.95', '-13.95'),
    sales.replace('   13.95', ''),
    sales + '   1.20',
  ])
    assert.deepEqual(
      financialCells(source(heading + '\n' + row), 'audit'),
      [],
      row,
    );
});
