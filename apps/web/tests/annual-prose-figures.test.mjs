import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectReportFigures } from '../src/lib/agents/search/reportFigures.ts';
import { parseChart } from '../src/components/MessageRenderer/EChart/parse.ts';

const source = (text, metadata = {}) => ({
  content: '[网页 第 1 段]\n' + text,
  metadata: { evidenceType: 'excerpt', ...metadata },
});
const point = (label, value, sourceIndex = 1, passageIndex = 1) => ({
  label,
  value,
  sourceIndex,
  passageIndex,
});
const select = (f, ...sources) =>
  selectReportFigures({ figures: [f] }, sources, 1).accepted;
const categories = {
  groupIndex: 1,
  title: '2025年全国快递业务量按业务类型分布',
  metric: '快递业务量',
  unit: '亿件',
  type: 'bar',
  points: [
    point('同城', 157.9),
    point('异地', 1789.4),
    point('国际/港澳台', 42.2),
  ],
};
const paragraph =
  '2025年同城快递业务量完成157.9亿件，同比增长1.0%；异地快递业务量完成1789.4亿件，同比增长15.0%；国际/港澳台快递业务量完成42.2亿件，同比增长8.8%。同城、异地、国际/港澳台快递业务量占全部比例分别为7.9%、90.0%和2.1%。';

test('one complete dated list supports the original category levels, without adding geography from the title', () => {
  const src = source(paragraph, { title: '2025年全国快递业务量' });
  const [chart] = select(categories, src);
  assert.equal(chart.title, '2025年快递业务量分类对比');
  assert.equal(chart.data.title.text, chart.title);
  const byCategory = { ...categories, title: '2025年全国分业务类型快递业务量' };
  assert.deepEqual(select(byCategory, src)[0].data, chart.data);
  assert.deepEqual(
    select({ ...byCategory, title: '2025年某市分业务类型快递业务量' }, src),
    [],
  );
  assert.doesNotMatch(chart.markdown, /全国/);
  assert.equal(chart.caption, '快递业务量（亿件）[1]');
  assert.deepEqual(chart.data.xAxis.data, ['同城', '异地', '国际/港澳台']);
  assert.deepEqual(chart.data.series[0].data, [157.9, 1789.4, 42.2]);
  assert.ok(chart.points.every((p) => p.quote === paragraph));
  assert.deepEqual(
    parseChart(chart.markdown.split('\n')[1], [src]).data,
    chart.data,
  );
  const national = source(paragraph.replace('年', '年全国'));
  assert.equal(
    select(categories, national)[0].title,
    '2025年全国快递业务量分类对比',
  );
});

test('a category must carry its own metric, level and full unit inside the same dated list', () => {
  for (const text of [
    paragraph.replace('2025年', ''),
    paragraph.replace('2025年', '2025年1—11月'),
    paragraph.replace('异地', '11月异地'),
    paragraph.replace('异地', '上半年异地'),
    paragraph.replace('异地快递业务量', '异地'),
    paragraph.replace('异地快递业务量', '异地寄递业务量'),
    paragraph.replace('157.9亿件', '157.9'),
    paragraph.replace('157.9亿件', '157.9万件'),
    paragraph.replace('157.9亿件', '157.9亿件以上'),
    paragraph.replace('完成157.9', '预计完成157.9'),
    paragraph.replace('；异地', '。异地'),
    paragraph.replace('；异地', '；\n[网页 第 2 段]\n异地'),
    paragraph.replace('；异地', '；某省异地'),
    paragraph.replace('2025年', '2025年某市'),
    paragraph.replace(
      '42.2亿件，同比增长8.8%。',
      '42.2亿件，同比增长8.8%；其他快递业务量完成3亿件。',
    ),
    paragraph + '统计口径变更。',
  ])
    assert.deepEqual(
      select(categories, source(text, { title: categories.title })),
      [],
      text,
    );
  for (const patch of [
    { unit: '%' },
    { title: '2024年全国快递业务量分类对比' },
    { title: '2025年某公司快递业务量分类对比' },
    { points: categories.points.map((p, i) => (i ? p : point('同城', 1))) },
    { points: categories.points.map((p, i) => (i ? p : point('同城', 7.9))) },
    {
      points: categories.points.map((p, i) => (i ? p : point('同城', 1989.5))),
    },
    { points: categories.points.slice(0, 2) },
  ])
    assert.deepEqual(
      select({ ...categories, ...patch }, source(paragraph)),
      [],
    );
});

test('totals and subgroups, regions and independent passages cannot be combined into a list', () => {
  for (const label of [
    '合计',
    '总',
    '全行业',
    '累计',
    '甲省异地',
    '东部地区',
    '第四季度',
  ]) {
    const f = {
      ...categories,
      points: categories.points.map((p, i) => (i === 1 ? { ...p, label } : p)),
    };
    assert.deepEqual(select(f, source(paragraph.replace('异地', label))), []);
  }
  const split = (i, j) => ({
    ...categories,
    points: categories.points.map((p, k) =>
      k === 1 ? point(p.label, p.value, i, j) : p,
    ),
  });
  assert.deepEqual(
    select(split(2, 1), source(paragraph), source(paragraph)),
    [],
  );
  assert.deepEqual(
    select(split(1, 2), source(paragraph + '\n[网页 第 2 段]\n' + paragraph)),
    [],
  );
});

test('flattened statements cannot recover the company, year columns or unit from metadata', () => {
  const f = {
    ...categories,
    title: '2024—2025年甲公司归母净利润',
    metric: '归属于上市公司股东的净利润',
    unit: '人民币千元',
    points: [point('2024年', 10170427), point('2025年', 11117216)],
  };
  for (const text of [
    '单位：人民币千元2025年2024年本年比上年增减2023年归属于上市公司股东的净利润11,117,21610,170,4279.31%8,234,493',
    '归属于上市公司股东的净利润 11,117,216 10,170,427 9.31\n甲公司2025年年度报告摘要',
  ])
    assert.deepEqual(
      select(f, source(text, { title: f.title + '（人民币千元）' })),
      [],
    );
});

const annual = {
  ...categories,
  title: '2024—2025年全国快递业务量',
  points: [point('2024年', 1750.8), point('2025年', 1989.5, 2)],
};
const prior =
  '2024年全国邮政行业寄递业务量完成1936.8亿件，同比增长19.2%。其中，快递业务量完成1750.8亿件，同比增长21.5%。';
const current =
  '2025年全国邮政行业寄递业务量完成2165.2亿件，同比增长11.8%。其中，快递业务量完成1989.5亿件，同比增长13.6%。';

test('annual subgroups require identical explicit scope, a contiguous parent and their own quantity', () => {
  const [chart] = select(annual, source(prior), source(current));
  assert.deepEqual(chart.sourceIndices, [1, 2]);
  assert.deepEqual(chart.data.series[0].data, [1750.8, 1989.5]);
  const total = {
    ...annual,
    points: [point('2024年', 1936.8), annual.points[1]],
  };
  assert.deepEqual(select(total, source(prior), source(current)), []);
  for (const text of [
    current.replace('全国', ''),
    current.replace('全国', '甲省'),
    current.replace('2025年', '2025年12月'),
    current.replace('2025年', '2025年1—12月'),
    current.replace('邮政行业', '物流行业'),
    current.replace('其中，', '其中，异地'),
    current.replace('其中，', '\n其中，'),
    current.replace('其中，', '其中，累计'),
    current.replace('2165.2', '1000'),
    current.replace('1989.5亿件', '1989.5万件'),
    current.replace('其中，', '\n[网页 第 2 段]\n其中，'),
    '2025年全国快递业务量完成1989.5亿件。',
  ])
    assert.deepEqual(select(annual, source(prior), source(text)), [], text);
  const src = (s) =>
    source(s.replace('全国', ''), { title: '全国邮政行业发展统计公报' });
  assert.deepEqual(select(annual, src(prior), src(current)), []);
});

const bulletin = (year, entry) =>
  source(
    [
      '全行业业务规模统计。',
      entry.replace('全国', ''),
      '[网页 第 25 段]',
      '2.各项统计数据未包括港澳台地区。',
      '4.全国人口数据来自国家统计局《中华人民共和国' +
        year +
        '年国民经济和社会发展统计公报》。',
    ].join('\n'),
    { title: year + '年邮政行业发展统计公报 - 发布栏目' },
  );

test('matching annual bulletin notes support a subgroup without borrowing geography or data from another paragraph', () => {
  const a = bulletin(2024, prior);
  const b = bulletin(2025, current);
  const f = { ...annual, title: '2024年与2025年全国快递业务量' };
  const [chart] = select(f, a, b);
  assert.equal(chart.title, '2024年与2025年快递业务量');
  assert.equal(chart.data.title.text, chart.title);
  assert.deepEqual(chart.data.series[0].data, [1750.8, 1989.5]);
  assert.deepEqual(chart.sourceIndices, [1, 2]);
  assert.ok(chart.points.every((p) => !p.quote.includes('人口数据')));
  assert.deepEqual(
    select({ ...f, title: chart.title }, a, b)[0].data,
    chart.data,
  );
  for (const patch of [
    { title: '2024年与2025年甲省快递业务量' },
    { title: '2023年与2025年快递业务量' },
    { title: '2025年与2024年快递业务量' },
    { unit: '万件' },
    { metric: '寄递业务量' },
    { points: [point('2024年', 1936.8), f.points[1]] },
    { points: [point('2024年', 21.5), f.points[1]] },
  ])
    assert.deepEqual(select({ ...f, ...patch }, a, b), []);
});

test('shared titles or footnotes cannot bridge different scopes, periods or incomplete observations', () => {
  const a = bulletin(2024, prior);
  const b = bulletin(2025, current);
  const changed = (from, to) => ({
    ...b,
    content: b.content.replace(from, to),
  });
  for (const record of [
    source(current),
    source(current.replace('全国', ''), b.metadata),
    changed('全行业', '全区'),
    changed('全国人口', '全省人口'),
    changed('共和国2025年', '共和国2024年'),
    changed('港澳台地区', '境外地区'),
    changed('4.全国人口', '[OCR 待核]\n4.全国人口'),
    changed('2025年邮政', '2025年上半年邮政'),
    changed('2025年邮政', '2025年1—11月邮政'),
    changed('2025年邮政', '2024年邮政'),
    changed('行业寄递', '行业收寄'),
    changed('其中，快递', '其中，异地快递'),
    changed('其中，快递', '\n其中，快递'),
    changed('1989.5亿件', '1989.5万件'),
    changed('2165.2亿件', '2165.2万件'),
    changed('1989.5亿件', '1989.5亿件左右'),
    changed('量完成1989', '量预计完成1989'),
    { ...b, metadata: { ...b.metadata, title: a.metadata.title } },
    { ...b, metadata: { ...b.metadata, unverified: true } },
  ])
    assert.deepEqual(select(annual, a, record), []);
  const halves = [a, b].map((s) => ({
    ...s,
    content: s.content.replace('年邮政', '年上半年邮政'),
  }));
  assert.deepEqual(select(annual, ...halves), []);
});

test('the annual comparison follows the industry and series printed in each bulletin', () => {
  const freight = (year, total, level) => {
    const record = bulletin(
      year,
      year +
        '年运输行业货运量完成' +
        total +
        '万吨。其中，公路货运量完成' +
        level +
        '万吨。',
    );
    record.metadata.title = year + '年运输行业发展统计公报';
    return record;
  };
  const f = {
    ...annual,
    metric: '公路货运量',
    title: '2021—2022年公路货运量',
    unit: '万吨',
    points: [point('2021年', 95), point('2022年', 104, 2)],
  };
  const a = freight(2021, 123, 95);
  const b = freight(2022, 130, 104);
  assert.deepEqual(select(f, a, b)[0].data.series[0].data, [95, 104]);
  b.content = b.content.replace('运输行业', '物流行业');
  b.metadata.title = '2022年物流行业发展统计公报';
  assert.deepEqual(select(f, a, b), []);
});

test('direct annual levels generalize to other measured activities, not a table with a missing year', () => {
  const f = {
    ...annual,
    title: '2024年与2025年全国货运量',
    metric: '货运量',
    unit: '万吨',
    points: [point('2024年', 1200), point('2025年', 1250, 2)],
  };
  const a = source('2024年全国货运量完成1,200万吨。');
  const b = source('2025年全国货运量完成1,250万吨。');
  assert.deepEqual(select(f, a, b)[0].data.series[0].data, [1200, 1250]);
  assert.deepEqual(select(f, a, source(b.content, { method: 'ocr' })), []);
  assert.deepEqual(
    select(
      f,
      a,
      source(
        '指标名称 | 单位 | 12月份 | 比去年同期增长（%）\n同表 [网页 第 54 段]\n货运量 | 万吨 | 1250 | 137 | 10 | 20',
        { title: f.title },
      ),
    ),
    [],
  );
});
