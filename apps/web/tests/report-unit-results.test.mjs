import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planComparisons,
  followupComparisons,
  comparisonGuidance,
  insertComparisons,
  comparisonInSection,
} from '../src/lib/agents/search/reportComparisons.ts';

// Minimal archived evidence. The complete financial table for consolidated
// earnings is not the denominator for the business-unit result.
const report =
  '2025年，公司实现快递业务完成量311.44亿件，同比增长17.20%，超出行业平均增速3.60个百分点；实现营业收入752.77亿元，同比增长9.05%；实现归属于母公司股东净利润43.22亿元，同比增长7.73%，其中，快递业务实现归属于母公司股东净利润46.14亿元，同比增长7.14%。';
const media =
  '[网页 第 1 段]\n上证报中国证券网讯圆通速递22日晚间发布2025年年度报告。' +
  report;
const annual =
  '[PDF 第 14 页]\n圆通速递股份有限公司2025 年年度报告摘要\n第三节 重要事项\n' +
  report.replace('年，', '年 ').replace('个百分点', '个\n百分点');
const national = [
  '[网页 第 1 段]',
  '2025年，邮政行业寄递业务量完成2165.1亿件，同比增长11.8%。其中,快递业务量完成1989.5亿件，同比增长13.6%。',
  '2025年，邮政行业业务收入（不包括邮政储蓄银行直接营业收入）累计完成1.8万亿元，同比增长6.1%。其中，快递业务收入累计完成1.5万亿元，同比增长6.5%。',
  '[网页 第 48 段]',
  '分省快递业务收入和快递业务量情况表',
  '单位 | 快递业务收入 （亿元） | 同比增长 （%） | 快递业务量 （万件） | 同比增长 （%）',
  '全国 | 14939.3 | 6.5 | 19894955.6 | 13.6',
].join('\n');
const mandate = { kind: 'sector', cutoff: '2026-12-20', current: false };
const source = (content, metadata = {}) => ({
  content,
  metadata: {
    evidenceType: 'excerpt',
    url: 'https://example.gov.cn/annual',
    ...metadata,
  },
});

test('follow-up evidence can nominate its own calculation without editing facts or bypassing the chapter and citation checks', () => {
  const facts = Object.freeze([
    Object.freeze({ sourceIndex: 1, sectionIndex: 2, quote: media }),
  ]);
  const initial = source(media, press);
  const follow = (
    second,
    section = titles[1],
    count = 1,
    request = '经营对比',
    includePrior = false,
  ) =>
    followupComparisons(
      [initial, second],
      mandate,
      titles,
      facts,
      request,
      count,
      section,
    ).filter((item) => includePrior || item.sourceIndex > count);
  const full = source(annual, { excerptReduced: true });
  // The writer needs both the new candidates and the still-valid old
  // ones. A conflict disqualifies both even if an old source was cited first.
  const active = (other) => follow(other, titles[1], 1, '经营对比', true);
  assert.deepEqual(
    active(full).map((c) => c.sourceIndex),
    [1, 2],
  );
  assert.deepEqual(active(source(annual.replace('7.14%', '6.25%'))), []);
  const items = follow(full);
  assert.equal(items.length, 1);
  const [candidate] = items;
  assert.equal(candidate.sourceIndex, 2);
  assert.equal(candidate.section, titles[1]);
  assert.match(candidate.text, /\[2\]（PDF 第 14 页）.*−8\.58%/);
  assert.equal(facts.length, 1);
  const line = '全年快递业务完成量为311.44亿件[2]（PDF 第 14 页）。';
  const attach = (value) =>
    insertComparisons('## ' + titles[1] + '\n\n' + value, titles, items);
  assert.equal(attach(line).added.length, 1);
  assert.equal(attach(line.replace('[2]', '[1]')).added.length, 0);
  assert.equal(attach(line.replace('14', '13')).added.length, 0);
  assert.deepEqual(follow(source(annual.replace('7.14%', '6.25%'))), []);
  assert.deepEqual(follow(full, '无关章节'), []);
  assert.deepEqual(follow(full, titles[1], 2), []);
  assert.deepEqual(follow(full, titles[1], 1, '不要计算'), []);
  for (const meta of [
    { pdfPartial: true },
    { truncated: true },
    { unverified: true },
    { page: 3 },
    { method: 'ocr' },
    { method: 'vision' },
    { needsReview: true },
    { evidenceType: 'snippet' },
    { publishedDate: '2027-01-03' },
  ])
    assert.deepEqual(follow(source(annual, meta)), []);
  for (const bad of [
    annual.replace('其中，', '其中，\n[PDF 第 15 页]\n'),
    annual.replace('其中，', '其中，\n[OCR 待核]\n'),
  ])
    assert.deepEqual(follow(source(bad)), []);
});
const titles = ['全国快递量价变化与增量来源', '圆通速递：单票收入与成本变化'];
const press = {
  title: '圆通速递：2025年归母净利润43.22亿元，同比增长7.73%',
  url: 'https://example.org/release',
};
const plan = (content, meta = {}, fact = {}, request = '快递行业研究') =>
  planComparisons(
    [source(content, meta)],
    mandate,
    titles,
    [{ sectionIndex: 1, sourceIndex: 1, quote: content, ...fact }],
    request,
  );

test('archived selected facts attach the two different bases exactly once and recover the original page', () => {
  const facts = [
    { sourceIndex: 1, sectionIndex: 2, quote: media },
    {
      sourceIndex: 2,
      sectionIndex: 1,
      quote: national.slice(national.indexOf('分省')),
    },
  ];
  const items = planComparisons(
    [source(media, press), source(national)],
    mandate,
    titles,
    facts,
    '2025年全国快递业务量增长，快递公司是否因此更赚钱了？',
  );
  assert.equal(items.length, 2);
  const revenue = items.find((c) => c.kind === 'unitRevenue');
  const profit = items.find((c) => c.kind === 'unitProfit');
  assert.match(
    revenue.text,
    /7\.51元（14939\.3亿元 ÷ 19894955\.6万件）.*−6\.25%.*\+13\.6个百分点.*−7\.1个百分点/,
  );
  assert.match(revenue.text, /网页 第 1、48 段/);
  assert.match(
    profit.text,
    /媒体转述.*0\.148元（46\.14亿元 ÷ 311\.44亿件）.*−8\.58%.*\+17\.2(?:0)?个百分点.*−10\.06个百分点/,
  );
  assert.doesNotMatch(profit.text, /43\.22|752\.77|9\.05|7\.73|3\.60/);
  const text = [
    '## ' + titles[0],
    '2025年全国快递业务收入累计为14939.3亿元，业务量为1989.5亿件[2]。',
    '## ' + titles[1],
    '全年快递业务完成量为311.44亿件，同比增长17.20%；年报摘要披露，快递业务归母净利润为46.14亿元，同比增长7.14%，慢于件量增长[1][3]。',
  ].join('\n\n');
  const inserted = insertComparisons(text, titles, items);
  assert.equal(inserted.added.length, 2);
  for (const item of items)
    assert.ok(comparisonInSection(inserted.content, titles, item));
  const [pdf] = plan(annual, {}, { page: 14, sectionIndex: 2 });
  assert.match(pdf.text, /PDF 第 14 页.*−8\.58%/);
  assert.doesNotMatch(pdf.text, /媒体转述/);
  assert.deepEqual(plan(annual, {}, { page: 12 }), []);
});

test('one annual source and segment must contain both measurements, not a group, forecast, or unverified rate', () => {
  for (const altered of [
    media.replace('快递业务实现', '公司实现'),
    media.replace('快递业务实现', '货代业务实现'),
    media.replace('归属于母公司股东净利润46', '净利润46'),
    media.replace('其中，', '其中，2024年'),
    media.replace('2025年，公司', '2025年上半年，公司'),
    media.replace('2025年，公司', '2024年，公司'),
    media.replace('311.44', '0'),
    media.replace('311.44', '31 1.44'),
    media.replace('311.44亿件', '311.44亿元'),
    media.replace('7.14%', '17.19%'),
    media.replace('增长17.20%', '下降100%'),
    media.replace('其中，', '其中，\n[网页 第 2 段]\n'),
    media.replace('圆通速递', '其他运输'),
  ])
    assert.deepEqual(plan(altered, press), [], altered);
  for (const untrusted of [
    { method: 'ocr' },
    { method: 'vision' },
    { pdfPartial: true },
    { truncated: true },
    { unverified: true },
    { publishedDate: '2027-01-02' },
  ])
    assert.deepEqual(plan(media, { ...press, ...untrusted }), []);
  assert.deepEqual(plan(media, press, { quote: '公司卖得多' }), []);
  assert.deepEqual(plan(media, press, {}, '只使用原始数据'), []);
  const conflict = media.replace('7.14%', '6.79%');
  assert.deepEqual(
    planComparisons(
      [source(media, press), source(conflict, press)],
      mandate,
      titles,
      [media, conflict].map((quote, i) => ({
        quote,
        sourceIndex: i + 1,
        sectionIndex: 2,
      })),
      '快递行业研究',
    ),
    [],
  );
});

test('national amount, units, period and rounded annual corroboration must all agree', () => {
  for (const altered of [
    national.replace('全国 |', '北京 |'),
    national.replace('（万件）', '（亿件）'),
    national.replace('快递业务量 （', '快递处理量 （'),
    national.replace('1989.5亿件', '1989.4亿件'),
    national
      .replace('19894955.6', '19895000.0')
      .replace('1989.5亿件', '1989.4亿件'),
    national.replace('14939.3', '14500'),
    national.replace('2025年', '2024年'),
    national.replace('2025年', '12月'),
    national.replace('6.5 |', '6.6 |'),
    national.replace('13.6%。', '13.7%。'),
    national.replace('全国 |', '[网页 第 49 段]\n全国 |'),
  ])
    assert.deepEqual(plan(altered), [], altered);
  assert.deepEqual(plan(national, { url: 'https://example.org' }), []);
  const items = plan(national);
  for (const line of [
    '2024年全国快递业务收入为14939.3亿元[1]。',
    '2025年全国快递业务收入为14939.3亿元[1]（网页 第 3 段）。',
    '2025年全国快递业务收入为114939.3亿元[1]。',
    '2025年全国快递业务收入为14939.3亿元[2]。',
    '2025年12月全国快递业务收入为14939.3亿元[1]。',
  ])
    assert.deepEqual(
      insertComparisons('## ' + titles[0] + '\n\n' + line, titles, items).added,
      [],
    );
});

const equipment = [
  '[PDF 第 12 页]',
  '示例装备股份有限公司2025年年度报告',
  '项目 | 单位 | 2025年 | 2024年',
  '风机销量 | 万台 | 120 | 100',
  '风机销售收入 | 亿元 | 108 | 100',
].join('\n');
const steel = [
  '[网页 第 7 段]',
  '2025年全国工业生产统计公报',
  '指标 | 单位 | 2024年 | 2025年',
  '钢材产量 | 万吨 | 100 | 120',
  '钢材生产耗电量 | 万千瓦时 | 1000 | 900',
].join('\n');
const observation = { ...mandate, kind: 'observation' };
const generic = (text, options = {}) =>
  planComparisons(
    [source(text)],
    observation,
    ['示例装备', '全国钢铁'],
    [{ sectionIndex: 1, sourceIndex: 1, page: 12, quote: text, ...options }],
    '年度对比',
  );
test('native year columns support different sectors, units, year order and non-monetary outcomes', () => {
  const [sales] = generic(equipment);
  assert.match(sales.text, /10000元.*9000元.*\+8亿元.*\+20亿元.*−12亿元/);
  const [power] = generic(steel, { sectionIndex: 2, page: undefined });
  assert.match(
    power.text,
    /每吨耗电量.*10千瓦时.*7\.5千瓦时.*−100万千瓦时.*\+200万千瓦时.*−300万千瓦时/,
  );
  assert.ok(
    insertComparisons(
      '## 全国钢铁\n2025年钢材产量120万吨[1]。',
      ['全国钢铁'],
      [power],
    ).added.length,
  );
  assert.deepEqual(generic(annual, { page: 14 }), []);
  const later = followupComparisons(
    [source(annual), source(steel)],
    observation,
    ['全国钢材'],
    [],
    '比较能耗',
    1,
    '全国钢材',
  );
  assert.deepEqual(
    later.map((i) => [i.sourceIndex, i.kind]),
    [[2, 'unitUse']],
  );
  assert.doesNotMatch(comparisonGuidance(later), /归母|毛利|营运资金/);
});
test('physical panels decline incompatible units, shifted years, mixed population, precision ties and incompatible business definitions', () => {
  for (const altered of [
    equipment.replace('风机销量', '风机产量'),
    equipment.replace('风机销量', '海外风机销量'),
    equipment.replace('风机销售收入', '集团营业收入'),
    equipment.replace('风机销售收入', '风机销售收入（调整前）'),
    equipment.replace('2024年', '2023年'),
    equipment.replace('2024年', '2025年'),
    equipment.replace('2024年', '2024年上半年'),
    equipment.replace('120', '0'),
    equipment.replace('亿元', '万美元'),
    equipment.replace('亿元', '万台'),
    equipment.replace('120', '108'),
    equipment.replace('120', '1 20'),
    equipment.replace('120', '120 | 121'),
    equipment.replace('风机销售收入', '[PDF 第 13 页]\n风机销售收入'),
    equipment + '\n风机销量 | 万台 | 140 | 130',
  ])
    assert.deepEqual(generic(altered), [], altered);
  assert.deepEqual(
    generic(steel.replace('钢材产量', '钢材销量'), { page: undefined }),
    [],
  );
});

test('use decimal arithmetic for signed changes, preserve the identity beyond safe integer precision', () => {
  const [negative] = plan(
    annual
      .replace('增长17.20%', '下降12.50%')
      .replace('增长7.14%', '增长5.00%'),
    {},
    { page: 14 },
  );
  assert.match(
    negative.text,
    /\(1 − 12\.50%\).*≈ 20%.*−12\.50个百分点.*\+17\.50个百分点/,
  );
  const huge = equipment
    .replace('万台 | 120 | 100', '台 | 8 | 4')
    .replace(
      '亿元 | 108 | 100',
      '元 | 9,007,199,254,740,994 | 9,007,199,254,740,993',
    );
  const [panel] = generic(huge);
  assert.match(panel.text, /\+1元.*\+9007199254740993元.*−9007199254740992元/);
});

test('do not attach an operation to another issuer, column or original page or duplicate an existing result', () => {
  const items = generic(equipment);
  const attach = (claim) =>
    insertComparisons('## 示例装备\n\n' + claim, ['示例装备'], items);
  const line = '2025年风机销量为120万台[1]（PDF 第 12 页）。';
  const valid = attach(line);
  assert.equal(valid.added.length, 1);
  assert.equal(
    insertComparisons(valid.content, ['示例装备'], items).added.length,
    0,
  );
  for (const incorrect of [
    '其他装备' + line,
    line.replace('风机销量', '风机交付量'),
    line.replace('120万台', '108亿元'),
    line.replace('2025', '2024'),
    line.replace('第 12 页', '第 13 页'),
  ])
    assert.equal(attach(incorrect).added.length, 0, incorrect);
  assert.deepEqual(
    generic(equipment, { quote: '风机销量 | 万台 | 120 | 100' }),
    [],
  );
});
