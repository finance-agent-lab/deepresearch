import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';

const title = '示例设备股份有限公司 2026 年第三季度报告';
const cover = [
  '[PDF 第 1 页]',
  title,
  '证券代码：123456   证券简称：示例设备',
  '单位：千元 币种：人民币',
  '项目   本报告期',
  '本报告期比',
  '上年同期增',
  '减变动幅度',
  '(%)',
  '年初至报告',
  '期末',
  '年初至报告',
  '期末比上年',
  '同期增减变',
  '动幅度(%)',
  '营业收入   3,200   22.1   6,300   17.8',
  '经营活动产生的现金流量净额   121   5.7   199   20.8',
].join('\n');
const columns = [
  '2026 年第三季度',
  '（7-9 月）',
  '2026 年第二季度',
  '（4-6 月）',
  '2025 年第三季度',
  '（7-9 月）',
].join('\n');
const panel = [
  '[PDF 第 5 页]',
  title,
  '主营业务收入分析',
  '以地区分类   ' + columns,
  '中国区   90.8%   90.2%   86.2%',
  '美国区   7.8%   8.2%   10.8%',
  '欧亚区   1.4%   1.6%   3.0%',
  '设备收入分析',
  '以应用分类   ' + columns,
  '工业与汽车   19.3%   16.5%   11.9%',
  '其他   80.7%   83.5%   88.1%',
].join('\n');
const filing = (content, metadata = {}) => ({
  content,
  metadata: { evidenceType: 'excerpt', ...metadata },
});
const audit = createNumberAudit(
  [
    filing(cover),
    filing(panel),
    filing(
      cover.replaceAll('示例设备', '样本材料').replace('123456', '654321'),
    ),
  ],
  '核对财务数据',
  true,
);
const cite = '[1]（PDF 第 1 页）';
const mixCite = '[2]（PDF 第 5 页）';

test('stock abbreviations on a native cover bind to the matching issuer across excerpts', () => {
  const table = [
    '| 企业 | 报告期 | 营业收入同比（%） | 经营活动现金流量净额同比（%） | 依据 |',
    '|---|---|---:|---:|---|',
    '| 示例设备 | 2026年7—9月 | 22.1 | 5.7 | ' + cite + ' |',
    '| 样本材料 | 2026年1—9月 | 17.8 | 20.8 | [3]（PDF 第 1 页） |',
  ].join('\n');
  assert.deepEqual(audit(table), []);
  for (const bad of [
    table.replace('示例设备', '样本材料'),
    table.replace('示例设备', '另一家企业'),
    table.replace('样本材料', '示例设备'),
    table.replace('[1]', '[3]'),
    table.replace('7—9月', '1—9月'),
    table.replace('22.1 | 5.7', '5.7 | 22.1'),
    table.replace(cite, ''),
  ])
    assert.ok(audit(bad).length, bad);
  const line = '示例设备2026年第三季度营收同比增长22.1% ' + cite;
  assert.deepEqual(audit(line), []);
  assert.deepEqual(audit(line.replace('示例设备', '样本材料')), ['22.1%']);
});

test('a dated revenue share keeps its denominator, category and comparison quarter', () => {
  const region =
    '示例设备披露，其2026年第三季度中国区主营业务收入占比为90.8%，上年同季为86.2% ' +
    mixCite;
  const category =
    '示例设备2026年第三季度设备收入中，工业与汽车合计占19.3%，上年同期为11.9% ' +
    mixCite;
  assert.deepEqual(audit(region), []);
  assert.deepEqual(audit(category), []);
  assert.deepEqual(
    audit('2026年第二季度中国区主营业务收入占比为90.2% ' + mixCite),
    [],
  );
  for (const bad of [
    region.replace('示例设备', '样本材料'),
    region.replace('2026年', '2024年'),
    region.replace('第三季度', '第二季度'),
    region.replace('90.8%', '90.2%'),
    region.replace('86.2%', '90.8%'),
    region.replace('中国区', '美国区'),
    region.replace('中国区', '其他地区'),
    region.replace('主营业务收入', '设备收入'),
    region.replace('占比为', '同比增长'),
    region.replace('90.8%', '90.8个百分点'),
    region.replace(mixCite, ''),
    category.replace('工业与汽车', '其他'),
    category.replace('19.3%', '11.9%'),
  ])
    assert.ok(audit(bad).length, bad);
});

test('revenue mix observations require complete native quarter headings and consistent month ranges', () => {
  const shares = (source) =>
    financialCells(source, 'audit').filter((cell) => cell.shareOf);
  assert.equal(shares(filing(panel)).length, 15);
  for (const invalid of [
    filing(panel.replaceAll('（7-9 月）', '（1-9 月）')),
    filing(panel.replaceAll('2025 年第三季度', '2024 年第三季度')),
    filing(panel.replaceAll('2026 年第二季度', '2026 年第三季度')),
    filing(panel.replaceAll('（4-6 月）', '[PDF 第 6 页]\n（4-6 月）')),
    filing(panel, { method: 'vision' }),
    filing(panel, { unverified: true }),
    filing(panel, { method: 'ocr' }),
  ]) {
    assert.deepEqual(shares(invalid), []);
    const check = createNumberAudit([invalid], '核对收入构成', true);
    assert.ok(
      check('2024年第三季度中国区主营业务收入占比为90.8% [1]（PDF 第 5 页）')
        .length,
    );
  }
});

test('ordered financial growth pairs cannot swap metrics or borrow a prior sentence’s citation', () => {
  const first =
    '示例设备2026年7—9月营收和经营现金流净额分别同比增长22.1%和5.7% ' +
    cite +
    '。';
  const next =
    '其2026年7—9月两项增速分别为22.1%和5.7%，1—9月分别为17.8%和20.8% ' +
    cite +
    '。';
  assert.deepEqual(audit(first + next), []);
  assert.deepEqual(
    audit(
      first
        .replace('营收和经营现金流净额', '经营现金流净额和营收')
        .replace('22.1%和5.7%', '5.7%和22.1%'),
    ),
    [],
  );
  for (const bad of [
    first.replace('22.1%和5.7%', '5.7%和22.1%'),
    first.replace('营收和经营现金流净额', '经营现金流净额和营收'),
    first + next.replace('22.1%和5.7%', '5.7%和22.1%'),
    first + next.replace('17.8%和20.8%', '20.8%和17.8%'),
    first + next.replace(cite, ''),
  ])
    assert.ok(audit(bad).length, bad);
});

test('a dated business review lead binds the first product growth disclosure on the same page', () => {
  const report = filing(
    [
      '[PDF 第 10 页]',
      '示例设备股份有限公司 2026 年半年度报告',
      '现将   2026   年上半年公司经营情况总结如下：',
      '（一）产品销售进展',
      '公司机械设备营收同比大幅增长 245.44%，其中海外业务增长较快。',
    ].join('\n'),
  );
  const check = createNumberAudit([report], '核对分部收入', true);
  const line =
    '示例设备2026年上半年机械设备收入同比增长245.44% [1]（PDF 第 10 页）。';
  assert.deepEqual(check(line), []);
  assert.deepEqual(check(line.replace('2026年', '2024年')), ['245.44%']);
  assert.deepEqual(check(line.replace('上半年', '全年')), ['245.44%']);
  assert.deepEqual(check(line.replace('增长', '下降')), ['245.44%']);
});
