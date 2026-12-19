import assert from 'node:assert/strict';
import { test } from 'node:test';
import { zodResponseFormat } from 'openai/helpers/zod';
import { parseChart } from '../src/components/MessageRenderer/EChart/parse.ts';
import {
  figurePassages,
  figurePlanSchema,
  selectReportFigures,
} from '../src/lib/agents/search/reportFigures.ts';

const source = (content, metadata = {}) => ({
  content,
  metadata: { evidenceType: 'excerpt', ...metadata },
});
const pt = (label, value, sourceIndex = 1, passageIndex = 1) => ({
  label,
  value,
  sourceIndex,
  passageIndex,
});
const excerpt = source(
  '[网页 第 1 段]\n2026年1至9月，全国交易电量58536亿千瓦时。省内交易电量45499亿千瓦时，同比增长22%；跨省跨区交易电量13037亿千瓦时，同比增长9.1%。其中，9月，省内交易电量5235亿千瓦时，跨省跨区交易电量1502亿千瓦时。',
);
const regional = {
  groupIndex: 2,
  title: '2026年1—9月各范围交易电量',
  metric: '交易电量',
  unit: '亿千瓦时',
  type: 'bar',
  points: [pt('省内', 45499), pt('跨省跨区', 13037)],
};
const run = (figures, sources = [excerpt], limit = 4) =>
  selectReportFigures({ figures }, sources, 3, limit);

test('OpenAI structured outputs require a closed object at each level', () => {
  const shape = zodResponseFormat(figurePlanSchema, 'figure_plan').json_schema;
  assert.equal(shape.strict, true);
  const chart = shape.schema.properties.figures.items;
  for (const item of [shape.schema, chart, chart.properties.points.items]) {
    assert.equal(item.additionalProperties, false);
    assert.deepEqual(item.required, Object.keys(item.properties));
  }
  assert.ok(figurePlanSchema.safeParse({ figures: [regional] }).success);
  assert.deepEqual(run([]), { accepted: [], rejected: [] });
  for (const p of [
    { ...regional, series: [] },
    { ...regional, points: [{ ...regional.points[0], quote: '伪造引文' }] },
  ]) {
    assert.ok(!figurePlanSchema.safeParse({ figures: [p] }).success);
  }
});

test('a valid chart carries checked local citations through the actual EChart parser', () => {
  const { accepted, rejected } = run([regional]);
  assert.deepEqual(rejected, []);
  const [figure] = accepted;
  assert.equal(figure.groupIndex, 2);
  assert.deepEqual(figure.sourceIndices, [1]);
  assert.deepEqual(figure.data.series[0].data, [45499, 13037]);
  assert.deepEqual(figure.data.xAxis.data, ['省内', '跨省跨区']);
  assert.equal(figure.data.yAxis.name, '亿千瓦时');
  assert.ok(figure.points.every((p) => excerpt.content.includes(p.quote)));
  assert.equal(figure.caption, '交易电量（亿千瓦时）[1]');
  const code = figure.markdown.split('\n');
  assert.deepEqual(
    [code[0], code.at(-1)],
    ['\x60\x60\x60echart', '\x60\x60\x60'],
  );
  assert.deepEqual(parseChart(code[1], [excerpt]).data, figure.data);
});

test('single-source number swaps, mixed annual/monthly scopes and fabricated periods are rejected per figure', () => {
  const bad = [
    { metric: '发电量' },
    { unit: '亿千瓦' },
    { unit: '亿' },
    { title: '2025年1—9月全国交易电量' },
    { title: '2026年全年交易电量' },
    { title: '交易电量增长500%' },
    { points: [pt('省内', 13037), pt('跨省跨区', 45499)] },
    { points: [pt('省内', 5235), pt('跨省跨区', 13037)] },
    { points: [pt('省内', 5235), pt('跨省跨区', 1502)] },
    { points: [pt('省内', 45499), pt('省外', 13037)] },
    { points: [pt('省内', 45499), pt('省内', 45499)] },
    { points: [pt('省内', 45499), pt('跨省跨区', 13037, 2)] },
    { points: [pt('省内', 45499), pt('跨省跨区', 13037, 1, 2)] },
    { groupIndex: 0 },
    { groupIndex: 1.5 },
    { groupIndex: 4 },
    { type: 'line' },
    { points: [] },
    { title: '\x60\x60\x60\nunsafe' },
    { formatter: 'unsafe()' },
  ];
  const { accepted, rejected } = run([
    ...bad.map((v) => ({ ...regional, ...v })),
    regional,
  ]);
  assert.deepEqual(
    rejected.map((x) => x.index),
    bad.map((_, i) => i + 1),
  );
  assert.ok(rejected.every((x) => !!x.reason));
  assert.equal(accepted.length, 1);
});

test('ignores summaries, visual readings and unverified OCR, preserves physical pages per native block', () => {
  for (const meta of [
    { method: 'vision' },
    { method: 'ocr' },
    { unverified: true },
    { evidenceType: 'snippet' },
    { evidenceType: 'summary' },
  ])
    assert.equal(
      run([regional], [source(excerpt.content, meta)]).accepted.length,
      0,
    );
  const text = excerpt.content.split('\n')[1];
  const mixed = source(
    '[PDF 第 3 页]\n[视觉识别 待核]\n' +
      text +
      '\n[PDF 第 8 页]\n' +
      text +
      '\n[OCR 待核]\n' +
      text,
  );
  assert.deepEqual(
    figurePassages(mixed).map((p) => p.page),
    [8],
  );
  const { accepted } = run([regional], [mixed]);
  assert.equal(accepted[0].points[0].page, 8);
  assert.match(accepted[0].caption, /\[1\]（PDF 第 8 页）/);
});

test('respects classification boundaries and prevents relabeling one number as multiple observations', () => {
  const src = source(
    '2026年1至9月，从交易范围看，省内交易电量45499亿千瓦时，跨省跨区交易电量13037亿千瓦时。从交易品种看，中长期交易电量52189亿千瓦时。',
  );
  const mixed = {
    ...regional,
    points: [pt('省内', 45499), pt('中长期', 52189)],
  };
  const duplicate = {
    ...regional,
    points: [pt('省内', 45499), pt('省内交易电量', 45499)],
  };
  const { accepted, rejected } = run([mixed, duplicate, regional], [src]);
  assert.match(rejected[0].reason, /口径/);
  assert.match(rejected[1].reason, /重复/);
  assert.equal(accepted[0].title, regional.title);
});

test('time series keep a common subject and ignore projections or incomplete period coverage', () => {
  const series = {
    ...regional,
    metric: '营业收入',
    title: '年度营业收入',
    unit: '万元',
    points: [pt('2023年', 120), pt('2024年', 165)],
  };
  const annual = '2023年甲公司营业收入120万元，2024年甲公司营业收入165万元。';
  assert.equal(run([series], [source(annual)]).accepted.length, 1);
  for (const text of [
    annual.replace('2024年甲', '2024年乙'),
    annual.replace('2024年', '2024年上半年'),
    annual.replace('2024年', '预计2024年'),
    annual.replace('165万元', '165万元以上'),
  ]) {
    assert.equal(run([series], [source(text)]).accepted.length, 0);
  }
});

test('a missing table column never silently moves the values into different years', () => {
  const src = source('2025 年   2024 年   2023 年\n营业收入（元）   100   55');
  const f = {
    ...regional,
    metric: '营业收入',
    title: '年度营业收入',
    unit: '元',
    points: [pt('2023年', 55), pt('2024年', 100)],
  };
  assert.equal(run([f], [src]).accepted.length, 0);
});

test('quarterly tables require consistent contiguous headers and an explicit unit', () => {
  const raw =
    '[PDF 第 11 页]\n单位：元   币种：人民币\n第一季度\n（1-3 月份）\n第二季度\n（4-6 月份）\n第三季度\n（7-9 月份）\n第四季度\n（10-12 月份）\n营业收入   3,250.50   2,480.00   3,520.25   5,085.00';
  const f = {
    ...regional,
    type: 'line',
    metric: '营业收入',
    title: '分季度营业收入',
    unit: '元',
    points: [
      pt('第一季度', 3250.5),
      pt('第二季度', 2480),
      pt('第三季度', 3520.25),
      pt('第四季度', 5085),
    ],
  };
  assert.equal(run([f], [source(raw)]).accepted.length, 1);
  for (const content of [
    raw.replace('单位：元', '单位：万元'),
    raw.replace('第二季度', '第三季度'),
    raw.replace('营业收入', '其他行\n营业收入'),
  ])
    assert.equal(run([f], [source(content)]).accepted.length, 0);
});

test('binds each observation to a specific source, unit, sign and period', () => {
  const sources = [
    source('2022年营业收入1,300.90万元。'),
    source('2023年营业收入−25.2万元。'),
    source('2024年营业收入830万元。'),
  ];
  const points = [
    pt('2022年', 1300.9),
    pt('2023年', -25.2, 2),
    pt('2024年', 830, 3),
  ];
  const f = {
    ...regional,
    type: 'line',
    title: '年度营业收入',
    metric: '营业收入',
    unit: '万元',
    points,
  };
  const { accepted, rejected } = run(
    [
      f,
      { ...f, points: [...points].reverse() },
      { ...f, points: [points[0], pt('2023年', 25.2, 2), points[2]] },
      { ...f, points: [points[0], pt('2023年', 830, 2), points[2]] },
      { ...f, points: [points[0], points[1], pt('2025年', 830, 3)] },
    ],
    sources,
  );
  assert.deepEqual(accepted[0].sourceIndices, [1, 2, 3]);
  assert.deepEqual(
    rejected.map((p) => p.index),
    [2, 3, 4, 5],
  );
});

test('annual and monthly rates sharing a passage retain their full compound unit and governing label', () => {
  const direct = source(
    '年度补贴：秒级响应资源4万元/兆瓦·年，30分钟响应资源3万元/兆瓦·年；月度补贴：秒级响应资源2000元/兆瓦·月，30分钟响应资源1500元/兆瓦·月。',
  );
  const f = {
    ...regional,
    title: '响应资源年度补贴',
    metric: '年度补贴',
    unit: '万元/兆瓦·年',
    points: [pt('秒级响应资源', 4), pt('30分钟响应资源', 3)],
  };
  const { accepted, rejected } = run(
    [{ ...f, unit: '万元' }, { ...f, metric: '月度补贴' }, f],
    [direct],
  );
  assert.deepEqual(
    rejected.map((x) => x.index),
    [1, 2],
  );
  assert.equal(accepted[0].unit, '万元/兆瓦·年');
});

test('PDF tables bind signed values to explicit period columns across only a contiguous same-page header', () => {
  const row =
    '营业收入（元）   4,516,760,968.30   4,479,343,609.52   0.84%   4,727,289,210.10';
  const head =
    '[PDF 第 8 页]\n' +
    '前文'.repeat(146) +
    '\n2025 年   2024 年   本年比上年增减   2023 年\n';
  const f = {
    ...regional,
    title: '分年营业收入',
    unit: '元',
    metric: '营业收入',
    points: [
      pt('2023年', 4727289210.1, 1, 2),
      pt('2024年', 4479343609.52, 1, 2),
      pt('2025年', 4516760968.3, 1, 2),
    ],
  };
  const src = source(head + row);
  assert.equal(figurePassages(src)[1].text, row);
  assert.equal(run([f], [src]).accepted.length, 1);
  for (const content of [
    head + '[PDF 第 9 页]\n' + row,
    head + '[OCR 待核]\n' + row,
    head + row.replace('（元）', '（美元）'),
    head + row.replace('0.84%   ', ''),
    head.replace('2024 年', '2022 年') + row,
  ]) {
    assert.equal(run([f], [source(content)]).accepted.length, 0);
  }
});

test('reordered or retitled copies are suppressed before applying a chart budget', () => {
  const second = source(
    '2026年1至9月，中长期交易电量52189亿千瓦时，现货交易电量6347亿千瓦时。',
  );
  const peers = {
    ...regional,
    title: '2026年1至9月分品种交易电量',
    points: [pt('中长期', 52189, 2), pt('现货', 6347, 2)],
  };
  const figures = [
    regional,
    { ...regional, title: '另一标题', points: [...regional.points].reverse() },
    peers,
  ];
  const selection = run(figures, [excerpt, second]);
  assert.deepEqual(
    selection.accepted.map((c) => c.title),
    [regional.title, peers.title],
  );
  assert.match(selection.rejected[0].reason, /重复/);
  assert.match(
    run(figures, [excerpt, second], 1).rejected.at(-1).reason,
    /上限/,
  );
});

test('maps annual columns after a year-end panel and keeps the change rate out of the series', () => {
  const raw = [
    '[PDF 第 3 页]',
    '甲公司 2025 年年度报告摘要',
    '元',
    '2025 年末   2024 年末   本年末比上年末增减   2023 年末',
    '总资产   900   750   20.00%   690',
    '[PDF 第 3 页]',
    '2025 年   2024 年   本年比上年增减   2023 年',
    '营业收入   255   204   25.00%   192',
    '归属于上市公司股东的净利润   60   -20   400.00%   120',
  ].join('\n');
  const f = {
    ...regional,
    metric: '归属于上市公司股东的净利润',
    unit: '元',
    title: '甲公司2023—2025年归属于上市公司股东的净利润',
    type: 'line',
    points: [
      pt('2023年', 120, 1, 2),
      pt('2024年', -20, 1, 2),
      pt('2025年', 60, 1, 2),
    ],
  };
  const { accepted, rejected } = run(
    [
      { ...f, title: '2023—2026年净利润' },
      { ...f, title: '2024年净利润' },
      { ...f, metric: '净利润' },
      { ...f, points: [pt('2023年', 400, 1, 2), ...f.points.slice(1)] },
      { ...f, points: [f.points[0], pt('2024年', 20, 1, 2), f.points[2]] },
      { ...f, points: [pt('2023年', 120), ...f.points.slice(1)] },
      f,
    ],
    [source(raw)],
  );
  assert.deepEqual(
    rejected.map((r) => r.index),
    [1, 2, 3, 4, 5, 6],
  );
  assert.deepEqual(accepted[0].data.series[0].data, [120, -20, 60]);
  assert.equal(accepted[0].points[0].page, 3);
});

test('uses the physical report year for quarters and requires the exact row in the nominated part', () => {
  const raw = [
    '[PDF 第 3 页]',
    '甲公司 2025 年年度报告摘要',
    '（2）分季度主要会计数据',
    '单位：元',
    '第一季度   第二季度   第三季度   第四季度',
    '[PDF 第 3 页]',
    '营业收入   31   40   53   68',
    '经营活动产生的现金流量净额   -21.25   -3   12.90   59.80',
  ].join('\n');
  const f = {
    ...regional,
    metric: '经营活动产生的现金流量净额',
    title: '甲公司2025年分季度经营活动产生的现金流量净额',
    unit: '元',
    type: 'line',
    points: [
      pt('第一季度', -21.25, 1, 2),
      pt('第二季度', -3, 1, 2),
      pt('第三季度', 12.9, 1, 2),
      pt('第四季度', 59.8, 1, 2),
    ],
  };
  const { accepted, rejected } = run(
    [{ ...f, title: '2024年各季度经营现金流' }, f],
    [source(raw)],
  );
  assert.deepEqual(
    rejected.map((r) => r.index),
    [1],
  );
  assert.ok(
    accepted[0].points.every(
      (p) => p.quote.startsWith('营业收入') && p.page === 3,
    ),
  );
  for (const changed of [
    raw.replace('甲公司 2025 年年度报告摘要', '其他报告'),
    raw.replace('[PDF 第 3 页]\n营业收入', '[PDF 第 4 页]\n营业收入'),
    raw.replace('单位：元', '单位：万元'),
    raw.replace('第一季度', '第二季度'),
    raw.replace('营业收入', '[视觉识别 待核]\n营业收入'),
    raw.replace('营业收入', '另一张表\n营业收入'),
  ]) {
    assert.equal(
      run([f], [source(changed, { title: '2025年年度报告' })]).accepted.length,
      0,
    );
  }
});

test('relative fiscal columns bind to the current report year and exclude the bare percentage column', () => {
  const raw = [
    '[PDF 第 26 页]',
    '乙公司2025 年年度报告',
    '单位：元   币种：人民币',
    '科目   本期数   上年同期数   变动比例（%）',
    '营业收入   255   204   25.00',
    '[PDF 第 26 页]',
    '研发费用   99   90   10.00',
  ].join('\n');
  const f = {
    ...regional,
    metric: '研发费用',
    title: '乙公司2025年及上年同期研发费用',
    unit: '元',
    points: [pt('上年同期数', 90, 1, 2), pt('本期数', 99, 1, 2)],
  };
  const { accepted, rejected } = run(
    [
      { ...f, title: '乙公司2024年及上年同期研发费用' },
      { ...f, title: '乙公司2026年及上年同期研发费用' },
      { ...f, points: [pt('上年同期数', 99, 1, 2), pt('本期数', 90, 1, 2)] },
      { ...f, points: [pt('上年同期数', 10, 1, 2), f.points[1]] },
      { ...f, points: [pt('变动比例（%）', 10, 1, 2), f.points[1]] },
      { ...f, points: [pt('上年同期数', 90, 1, 1), f.points[1]] },
      { ...f, unit: '%' },
      f,
    ],
    [source(raw)],
  );
  assert.deepEqual(
    rejected.map((r) => r.index),
    [1, 2, 3, 4, 5, 6, 7],
  );
  assert.deepEqual(accepted[0].data.series[0].data, [90, 99]);
  assert.equal(
    run([f], [source(raw.replace('乙公司2025 年年度报告', '乙公司'))]).accepted
      .length,
    0,
  );
});

test('never splices a financial series from two source records, tables or cited prose', () => {
  const header = '[PDF 第 5 页]\n单位：元\n2025 年   2024 年\n';
  const a = header + '营业收入   255   204';
  const b = header + '营业收入   265   194';
  const f = {
    ...regional,
    title: '两期营业收入',
    metric: '营业收入',
    unit: '元',
    points: [pt('2024年', 204), pt('2025年', 265, 2)],
  };
  const mixed = { ...f, points: [f.points[0], pt('2025年', 265, 1, 2)] };
  for (const result of [
    run([f], [source(a), source(b)]),
    run([mixed], [source(a + '\n' + b)]),
    run([f], [source(a), source('2025年营业收入265元。')]),
  ]) {
    assert.equal(result.accepted.length, 0);
    assert.match(result.rejected[0].reason, /同一来源同一张表/);
  }
});

test('a visible financial title cannot substitute another metric, currency, or scale for a valid series', () => {
  const src = source(
    '[PDF 第 5 页]\n单位：元   币种：人民币\n2025年度   2024年度\n营业收入   120   80\n研发费用   29   13',
  );
  const f = {
    ...regional,
    metric: '营业收入',
    unit: '元',
    title: '年度营收（元）',
    points: [pt('2024年度', 80), pt('2025年度', 120)],
  };
  for (const title of [
    '年度研发费用',
    '年度净利润',
    '年度营业收入（美元）',
    '年度营业收入（万元）',
    '年度营业收入（%）',
  ]) {
    assert.equal(run([{ ...f, title }], [src]).accepted.length, 0, title);
  }
  assert.equal(run([f], [src]).accepted.length, 1);
});

test('year-end balances and relative amounts retain their exact column basis', () => {
  const balance = source(
    '[PDF 第 9 页]\n单位：元\n2025 年末   2024 年末\n总资产   120   80',
  );
  const f = {
    ...regional,
    title: '2024年末与2025年末总资产',
    metric: '总资产',
    unit: '元',
    points: [pt('2024年末', 80), pt('2025年末', 120)],
  };
  assert.equal(run([f], [balance]).accepted.length, 1);
  assert.equal(
    run([{ ...f, points: [pt('2024年', 80), pt('2025年', 120)] }], [balance])
      .accepted.length,
    0,
  );
  const relative = source(
    '[PDF 第 9 页]\n样本公司2025 年年度报告\n单位：元\n项目   本期发生额   上期发生额\n财务费用   −120   80',
  );
  const costs = {
    ...f,
    metric: '财务费用',
    title: '2025年与上期财务费用',
    points: [pt('上期发生额', 80), pt('本期发生额', -120)],
  };
  assert.equal(run([costs], [relative]).accepted.length, 1);
  assert.equal(
    run(
      [{ ...costs, points: [costs.points[0], pt('本期发生额', 120)] }],
      [relative],
    ).accepted.length,
    0,
  );
});

test('a repeated half-year in a chart title or column must agree with the source period', () => {
  const raw = [
    '[PDF 第 6 页]',
    '乙公司2026 年半年度报告',
    '单位：元   币种：人民币',
    '科目   本期数   上年同期数   变动比例（%）',
    '营业收入   255   204   25.00',
  ].join('\n');
  const f = {
    ...regional,
    title: '乙公司2026年半年度（1－6月）营业收入同比比较',
    metric: '营业收入',
    unit: '元',
    points: [pt('上年同期数', 204), pt('本期数（1—6月）', 255)],
  };
  assert.deepEqual(run([f], [source(raw)]).rejected, []);
  for (const invalid of [
    { ...f, title: f.title.replace('1－6', '1－9') },
    { ...f, title: f.title.replace('半年度', '下半年') },
    { ...f, title: f.title.replace('2026', '2024') },
    { ...f, points: [f.points[0], pt('本期数（7—12月）', 255)] },
    { ...f, points: [f.points[0], pt('本期数（1—6月）', 204)] },
    { ...f, points: [f.points[0], pt('本期数（预测）', 255)] },
  ])
    assert.equal(run([invalid], [source(raw)]).accepted.length, 0);
  assert.equal(
    run([f], [source(raw.replace('半年度', '年度'))]).accepted.length,
    0,
  );
});
