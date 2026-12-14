import assert from 'node:assert/strict';
import { test } from 'node:test';
import { financialSegments } from '../src/lib/agents/search/financialSegments.ts';
import { selectReportFigures } from '../src/lib/agents/search/reportFigures.ts';

const cells = (content, metadata = {}) =>
  financialSegments({
    content,
    metadata: { evidenceType: 'excerpt', ...metadata },
  });

const page = '[PDF 第 4 页]';
const report = '样本公司   2026   年半年度报告全文';
const header = [
  '营业收入   营业成本   毛利率   营业收入比上',
  '年同期增减',
  '营业成本比上年',
  '同期增减',
  '毛利率比上年',
  '同期增减',
].join('\n');
const service =
  'ABC   业务   1,200.50   600.25   50.00%   8.44%   10.89%   -1.19%';
const product = '硬件   100   110   −10%   26%   58%   -6.59%';
const section = ['单位：元', header, '分产品或服务', service].join('\n');
const excerpt = [page, report, '4', page, section].join('\n');

test('native same-page product headers retain the complete data row and its own part index', () => {
  const found = cells(
    [excerpt, '  ' + product + '   ', '分地区', service].join('\n'),
  );
  assert.deepEqual(
    found.map(({ segment, metric, value, unit }) => [
      segment,
      metric,
      value,
      unit,
    ]),
    [
      ['ABC业务', '营业收入', '1,200.50', '元'],
      ['ABC业务', '营业成本', '600.25', '元'],
      ['ABC业务', '毛利率', '50.00', '%'],
      ['ABC业务', '营业收入同比增长', '8.44', '%'],
      ['ABC业务', '营业成本同比增长', '10.89', '%'],
      ['硬件', '营业收入', '100', '元'],
      ['硬件', '营业成本', '110', '元'],
      ['硬件', '毛利率', '-10', '%'],
      ['硬件', '营业收入同比增长', '26', '%'],
      ['硬件', '营业成本同比增长', '58', '%'],
    ],
  );
  assert.match(found[0].tableId, /^segment:/);
  for (const [i, cell] of found.entries()) {
    assert.equal(cell.partIndex, 1);
    assert.equal(cell.row, i < 5 ? service : product);
    assert.equal(cell.label, cell.segment);
    assert.equal(cell.year, '2026');
    assert.equal(cell.period, '2026-1-6月');
    assert.equal(cell.tableId, found[0].tableId);
  }
});

test('industry and region rows stay out and repeated product groups have distinct table ids', () => {
  const text = [
    excerpt,
    '其他情况说明',
    page,
    '单位：元',
    header,
    '分客户所处行业',
    '软件与信息技',
    '术服务业   600   300   50%   1%   2%   -1%',
    '分产品',
    service,
    '分地区',
    product,
  ].join('\n');
  const found = cells(text);
  assert.equal(found.length, 10);
  assert.notEqual(found[0].tableId, found[5].tableId);
  assert.deepEqual(
    found.map((c) => c.partIndex),
    [1, 1, 1, 1, 1, 2, 2, 2, 2, 2],
  );
  assert.ok(found.every((c) => c.segment === 'ABC业务'));
});

test('a comparison cannot splice product rows from adjacent tables on the same page', () => {
  const content = [excerpt, product, page, section, product].join('\n');
  const compare = (passageIndex) =>
    selectReportFigures(
      {
        figures: [
          {
            title: '2026年上半年分产品毛利率',
            groupIndex: 1,
            type: 'bar',
            unit: '%',
            metric: '毛利率',
            points: [
              { sourceIndex: 1, passageIndex: 2, label: 'ABC业务', value: 50 },
              { sourceIndex: 1, passageIndex, label: '硬件', value: -10 },
            ],
          },
        ],
      },
      [{ content, metadata: { evidenceType: 'excerpt' } }],
      1,
    );
  assert.equal(compare(2).accepted.length, 1);
  assert.equal(compare(3).accepted.length, 0);
});

const panel = (group) =>
  [
    '主营业务' + group + '情况',
    group + '   营业收入   营业成本   毛利率',
    '（%）',
    '营业收',
    '入比上',
    '年增减',
    '（%）',
    '营业成',
    '本比上',
    '年增减',
    '（%）',
    '毛利率比上',
    '年增减（%）',
  ].join('\n');
const annual = [
  page,
  '样本股份有限公司2025   年年度报告',
  '单位：万元   币种：人民币',
  panel('分行业'),
  '电气装备',
  '制造业   500   350   30   11.11   22.22   减少   3.45   个',
  '百分点',
  panel('分产品'),
  '甲类   300   240   20   15.73   14.42   增加   0.80   个百',
  '分点',
  '乙类   200   110   45   -0.50   -0.76   减少   0.21   个百分点',
  panel('分地区'),
  '东部   500   350   30   11.11   22.22   减少   3.45   个百分点',
].join('\n');

test('split percent headings and wrapped percentage points never turn changes into margins', () => {
  const found = cells(annual);
  assert.deepEqual(
    found.map((c) => [c.label, c.value, c.unit]),
    [
      ['甲类', '300', '万元'],
      ['甲类', '240', '万元'],
      ['甲类', '20', '%'],
      ['甲类', '15.73', '%'],
      ['甲类', '14.42', '%'],
      ['乙类', '200', '万元'],
      ['乙类', '110', '万元'],
      ['乙类', '45', '%'],
      ['乙类', '-0.50', '%'],
      ['乙类', '-0.76', '%'],
    ],
  );
  assert.ok(found.every((c) => c.period === '2025' && c.year === '2025'));
  assert.equal(found[2].metric, '毛利率');
  assert.ok(found[2].row.endsWith('个百'));
  for (const changed of [
    annual.replace('主营业务分产品情况', '主营业务分行业情况'),
    annual.replace(panel('分产品'), panel('分产品').replace('（%）', '')),
    annual.replace(panel('分产品'), '另一张表\n' + panel('分产品')),
    annual.replace('个百\n分点', '个百\n误读'),
    annual.replace('0.80   个百', '0.80   10   个百'),
  ])
    assert.deepEqual(cells(changed), []);
});

test('review, page and period boundaries cannot be supplied by a source title', () => {
  for (const metadata of [
    { method: 'ocr' },
    { method: 'vision' },
    { unverified: true },
    { evidenceType: 'snippet' },
  ])
    assert.deepEqual(cells(excerpt, metadata), []);
  for (const changed of [
    excerpt.replaceAll(page, ''),
    excerpt.replace(page, '[PDF 第 3 页]'),
    excerpt.replace(report, ''),
    excerpt.replace(report, '2026年第一季度报告'),
    excerpt.replace(report, '2025年和2026年年度报告'),
    excerpt.replace(report, '样本公司2025年年度报告\n' + report),
    excerpt.replace(report, '预计2026年年度报告'),
    excerpt.replace(header, header + '\n[PDF 第 5 页]'),
    excerpt.replace(header, header + '\n[OCR 待核]\n图表转录\n' + page),
    excerpt.replace(service, '[视觉识别 待核]\n' + service),
    excerpt.replace(service, '[文字层损坏 待核]\n' + service),
  ])
    assert.deepEqual(cells(changed, { title: report }), []);
});

test('only an unambiguous nearby monetary declaration can supply units', () => {
  for (const declaration of [
    '',
    '单位：股',
    '单位：元   币种：美元',
    '币种：港币\n单位：元',
    '单位：美元\n单位：元',
    '单位：元\n币种：欧元',
    '单位：元\n说明文字',
    '单位：元\n单位：万元',
  ])
    assert.deepEqual(
      cells(excerpt.replace('单位：元', declaration)),
      [],
      declaration,
    );
  for (const declaration of [
    '单位：人民币元',
    '单位：元\n币种：人民币',
    '币种：CNY\n单位：元',
  ])
    assert.equal(cells(excerpt.replace('单位：元', declaration)).length, 5);
});

test('a three-column product table has no change columns to infer', () => {
  const raw = [
    page,
    report,
    '单位：元',
    '分产品   营业收入   营业成本   毛利率（%）',
    '软件   100   50   50',
  ].join('\n');
  assert.deepEqual(
    cells(raw).map((c) => c.metric),
    ['营业收入', '营业成本', '毛利率'],
  );
  assert.deepEqual(cells(raw + '   12   14   18'), []);
  assert.deepEqual(cells(raw.replace('（%）', '')), []);
});

test('columns, explicit percent units and complete numeric rows are required', () => {
  for (const changed of [
    excerpt.replace('营业收入   营业成本', '营业成本   营业收入'),
    excerpt.replace('毛利率   ', '毛利率同比   '),
    excerpt.replace('营业成本比上年', '营业收入比上年'),
    excerpt.replace('毛利率比上年', '毛利率'),
    excerpt.replace('分产品或服务', '分客户所处行业'),
    excerpt.replace('分产品或服务', ''),
    excerpt.replace('1,200.50', '12,00.50'),
    excerpt.replace('600.25', '--'),
    excerpt.replace('50.00%', '50.00'),
    excerpt.replace('50.00%   ', ''),
    excerpt.replace('8.44%', '9.00%  8.44%'),
    excerpt.replace('-1.19%', '-1.19%（预计）'),
    excerpt.replace(service, '合计   100   60   40%   1%   2%   -1%'),
  ])
    assert.deepEqual(cells(changed), [], changed);
});
