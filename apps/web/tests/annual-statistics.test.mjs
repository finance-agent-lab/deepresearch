import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectReportFigures } from '../src/lib/agents/search/reportFigures.ts';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';

// These three rows share one citation in the annual bulletin. Direction,
// measure and year must come from the corresponding table, not the whole URL.
const production = `[网页 第 70 段]
表3 2025年规模以上工业主要产品产量及其增长速度[23]
产品名称 | 单位 | 产量 | 比上年增长（%）
同表 [网页 第 93 段]
集成电路 | 亿块 | 4842.8 | 10.9`;
const exportsTable = `[网页 第 212 段]
表11 2025年主要商品出口数量、金额及其增长速度
商品名称 | 单位 | 数量 | 比上年增长 （%） | 金额 （亿元） | 比上年增长 （%）
同表 [网页 第 222 段]
集成电路 | 亿个 | 3495 | 17.4 | 14442 | 27.4`;
const importsTable = `[网页 第 228 段]
表12 2025年主要商品进口数量、金额及其增长速度
商品名称 | 单位 | 数量 | 比上年增长 （%） | 金额 （亿元） | 比上年增长 （%）
同表 [网页 第 241 段]
集成电路 | 亿个 | 5917 | 7.8 | 30355 | 10.7`;
const bulletin = [production, exportsTable, importsTable].join('\n\n');
const query = '中国半导体行业现状与趋势';
const source = (content, metadata = {}) => ({
  content,
  metadata: {
    url: 'https://www.stats.gov.cn/sj/zxfbhjd/202602/t20260228_1962662.html',
    title: '中华人民共和国2025年国民经济和社会发展统计公报',
    evidenceType: 'excerpt',
    query,
    ...metadata,
  },
});
const audit = createNumberAudit([source(bulletin)], query, true);
const output =
  '2025年规模以上工业集成电路产量为4842.8亿块，同比增长10.9% [1]。';
const exported =
  '2025年集成电路出口3495亿个，同比增长17.4%；出口金额14442亿元人民币，同比增长27.4% [1]。';
const imported =
  '2025年集成电路进口5917亿个，同比增长7.8%；进口金额30355亿元人民币，同比增长10.7% [1]。';
const exportedPair =
  '2025年集成电路出口3495亿个、金额14442亿元人民币，分别同比增长17.4%和27.4% [1]。';

test('a single annual bulletin supports separate production, export and import rows', () => {
  assert.deepEqual(audit(output + exported + imported), []);
  assert.deepEqual(
    audit('2025年1—12月，规模以上工业集成电路产量4842.8亿块，同比+10.9% [1]。'),
    [],
  );
  assert.deepEqual(audit(exportedPair), []);
});

test('annual observations cannot move between years, windows, units or citations', () => {
  for (const line of [
    output.replace('2025年', '2024年'),
    output.replace('2025年', '2025年1—11月'),
    output.replace('亿块', '亿个'),
    output.replace('增长', '下降'),
    exported.replace('2025年', '2026年'),
    imported.replace('亿个', '亿块'),
    exported.replace('14442亿元', '14442亿个'),
    exported.replace('3495亿个', '3495亿元'),
    exported.replace(' [1]', '') + imported,
  ])
    assert.ok(audit(line).length, line);
  const check = createNumberAudit(
    [source(production), source(exportsTable)],
    query,
    true,
  );
  assert.deepEqual(check(output + exported.replace('[1]', '[2]')), []);
  assert.ok(check(output + exported).length);
});

test('import and export values and their two growth rates stay with the original measure', () => {
  for (const line of [
    exported.replace('3495', '5917'),
    imported.replace('30355', '14442'),
    exported.replace('17.4%', '7.8%'),
    imported.replace('10.7%', '27.4%'),
    exported.replace('17.4%', '27.4%'),
    exported.replace('27.4%', '17.4%'),
    imported.replace('7.8%', '10.7%'),
    imported.replace('10.7%', '7.8%'),
    exportedPair.replace('17.4%和27.4%', '27.4%和17.4%'),
    exported.replaceAll('出口', '进口'),
    imported.replaceAll('进口', '出口'),
  ])
    assert.ok(audit(line).length, line);
});

test('incomplete headers, missing row links and unverified images cannot supply annual units', () => {
  for (const [table, line] of [
    [production, output],
    [exportsTable, exported],
  ]) {
    for (const item of [
      source(table.replace(/^\[网页 第 \d+ 段\]\n/, '')),
      source(table.replace('同表 ', '')),
      source(table.replace('2025年', '')),
      source(table.replace('比上年增长', '占比')),
      source(table.replace('单位 | ', '')),
      source(table.replace(/ \| [\d.]+$/, '')),
      source(table, { method: 'ocr' }),
      source(table, { method: 'vision' }),
      source(table, { unverified: true }),
    ]) {
      const check = createNumberAudit([item], query, true);
      assert.ok(check(line).length, item.content);
    }
  }
});

test('trade direction carries across table cells, while each rate uses its own physical or monetary column', () => {
  const row =
    '| 2025年全年，集成电路出口（统计公报表11）[1] | 3495亿个，+17.4% [1] | 14442亿元，+27.4% [1] |';
  assert.deepEqual(audit(row), []);
  assert.deepEqual(
    audit(
      '| 国家统计局公报表12，2025年全年 | 集成电路进口 | 5917亿个，+7.8% | 30355亿元，+10.7% [1] |',
    ),
    [],
  );
  for (const other of [
    row.replace('出口', '进口'),
    row.replace('17.4%', '27.4%'),
    row.replace('27.4%', '10.7%'),
    row.replace('2025年', '2026年'),
  ])
    assert.ok(audit(other).length);
});

test('a neighbouring breakdown retains its original dates and measure, without displacing the requested row', async () => {
  const { webTableExtract } =
    await import('../src/lib/agents/search/researcher/actions/search/webQuality.ts');
  const header =
    '2026年11月份规模以上工业生产主要数据\n指标 | 11月 | 1—11月\n绝对量 | 同比增长 （%） | 绝对量 | 同比增长 （%）';
  const rows = [
    '移动通信手持机（万台） | 10618 | -24.6 | 120235 | -11.5',
    '其中：智能手机（万台） | 8095 | -31.0 | 98494 | -13.5',
    '集成电路（亿块） | 531 | 15.3 | 5508 | 22.2',
  ];
  const extract = (budget) =>
    webTableExtract([...header.split('\n'), ...rows], '集成电路 产量', budget);
  const full = extract(700);
  assert.ok(full.indexOf(rows[2]) < full.indexOf(rows[1]));
  assert.ok(extract(160).includes(rows[2]));
  const check = createNumberAudit([source(full)], query, true);
  assert.deepEqual(
    check(
      '2026年1—11月集成电路产量同比增长22.2%，同期智能手机产量同比下降13.5% [1]。',
    ),
    [],
  );
  assert.ok(check('2026年11月智能手机产量同比下降13.5% [1]。').length);
  assert.ok(check('2026年1—11月集成电路产量同比下降13.5% [1]。').length);
});

test('an access request notice at a government document URL is not evidence', async () => {
  const { unusablePage } =
    await import('../src/lib/agents/search/researcher/actions/search/webQuality.ts');
  const notice =
    'Due to aggressive automated scraping of FederalRegister.gov, programmatic access to these sites is limited to access to our extensive developer APIs.';
  assert.equal(
    unusablePage(
      source(notice, { title: 'Federal Register :: Request Access' }),
    ),
    'template',
  );
  assert.notEqual(
    unusablePage(source('集成电路设备技术标准。', { title: 'Request Access' })),
    'template',
  );
});

test('a broad monthly bulletin keeps the earlier product only for local ranking in the same period', async () => {
  const { statisticalReadingQuery, webTableExtract } =
    await import('../src/lib/agents/search/researcher/actions/search/webQuality.ts');
  const query = '国家统计局 2026年11月份 规模以上工业生产 主要产品产量表';
  const metadata = {
    query,
    url: 'https://www.stats.gov.cn/sj/release.html',
    title: '2026年11月份规模以上工业增加值增长4.6%',
  };
  const history = [
    '国家统计局 2026年11月 集成电路 产量 亿块',
    '国家统计局 2026年10月 钢材 产量',
    '2026年11月 钢材出口',
  ];
  const q = statisticalReadingQuery(metadata, history);
  assert.match(q, /集成电路/);
  assert.doesNotMatch(q, /钢材/);
  assert.equal(metadata.query, query);
  const lines = [
    '2026年11月份规模以上工业生产主要数据',
    '指标 | 11月 | 1—11月',
    '绝对量 | 同比增长 （%） | 绝对量 | 同比增长 （%）',
    '钢材（万吨） | 100 | 5 | 2000 | 6',
    '集成电路（亿块） | 531 | 15.3 | 5508 | 22.2',
  ];
  const excerpt = webTableExtract(lines, q, 500);
  assert.match(excerpt, /集成电路/);
  assert.doesNotMatch(excerpt, /钢材/);
  assert.equal(statisticalReadingQuery(metadata, history.slice(1)), query);
  for (const item of [
    { ...metadata, query: query + ' 钢材' },
    { ...metadata, url: 'https://example.com/article' },
    { ...metadata, title: '2026年11月份工业生产解读' },
    { ...metadata, query: '国家统计局 2026年 规模以上工业生产 产量表' },
  ])
    assert.equal(statisticalReadingQuery(item, history), item.query);
});

test('value-added release titles retain a same-month product in the excerpt without changing the provider query', async () => {
  const { statisticalReadingQuery, webTableExtract } =
    await import('../src/lib/agents/search/researcher/actions/search/webQuality.ts');
  const { readEvidence } =
    await import('../src/lib/agents/search/researcher/actions/search/evidence.ts');
  const { evidenceContext } =
    await import('../src/lib/agents/search/evidence.ts');
  const query = '国家统计局 2026年11月份规模以上工业增加值 主要产品产量';
  const title = '2026年11月份规模以上工业增加值增长4.6%';
  const release = source('', {
    query,
    title,
    url: 'https://example.gov/releases',
  });
  const targeted = '国家数据 2026年11月 主要工业产品产量 动力电池 累计增长';
  const history = [
    '2026年11月 钢材 产量',
    targeted,
    '2026年11月 工业增加值 主要产品产量 本月止累计',
    '2026年10月 钢材 产量',
  ];
  const read = (q) =>
    statisticalReadingQuery({ ...release.metadata, query: q }, history);
  assert.equal(read(query), query + ' ' + targeted);
  const lines = [
    '2026年11月份规模以上工业生产主要数据',
    '指标 | 11月 | 1—11月',
    '绝对量 | 同比增长 （%） | 绝对量 | 同比增长 （%）',
    '规模以上工业增加值 | … | 4.6 | … | 5.2',
    '钢材（万吨） | 100 | 5 | 2000 | 6',
    '动力电池（亿块） | 62 | -1.2 | 861 | 2.1',
  ];
  const explicit = query + ' 钢材';
  assert.equal(read(explicit), explicit);
  const selected = webTableExtract([...lines], read(explicit), 160);
  assert.ok(selected.includes(lines[4]));
  assert.doesNotMatch(selected, /动力电池/);
  const page = { title, content: ['前言'.repeat(500), ...lines].join('\n') };
  const record = await readEvidence(
    release,
    async () => page,
    4000,
    read(query),
  );
  assert.equal(record.metadata.query, query);
  const snippet = JSON.parse(evidenceContext([record], 320)).content;
  assert.match(snippet, /^\[网页 第 2 段\]/);
  assert.match(snippet, /同表 \[网页 第 7 段\]/);
  const check = createNumberAudit(
    [{ ...record, content: snippet }],
    query,
    true,
  );
  const claim = '2026年1—11月动力电池产量为861亿块，同比增长2.1% [1]。';
  assert.deepEqual(check(claim), []);
  assert.deepEqual(check(claim.replace('1—11月', '11月')), ['861亿块', '2.1%']);
  assert.deepEqual(check(claim.replace('亿块', '亿个')), ['861亿个']);
});

test('annual charts require exact bulletin rows, years, flows and original scales', () => {
  const previous = source(
    production
      .replace('2025年', '2024年')
      .replace('4842.8', '4514.2')
      .replace('10.9', '22.2'),
    {
      title: '中华人民共和国2024年国民经济和社会发展统计公报',
      url: 'https://www.stats.gov.cn/previous',
    },
  );
  const levels = {
    title: '2024年与2025年中国规模以上工业集成电路产量',
    type: 'bar',
    groupIndex: 1,
    metric: '集成电路',
    unit: '亿块',
    points: [
      { label: '2024年', value: 4514.2, sourceIndex: 1, passageIndex: 1 },
      { label: '2025年', value: 4842.8, sourceIndex: 2, passageIndex: 1 },
    ],
  };
  const trade = {
    ...levels,
    title: '2025年中国集成电路进口与出口金额',
    unit: '亿元',
    points: [
      { label: '进口', value: 30355, sourceIndex: 2, passageIndex: 3 },
      { label: '出口', value: 14442, sourceIndex: 2, passageIndex: 2 },
    ],
  };
  const check = (figures, first = previous) =>
    selectReportFigures({ figures }, [first, source(bulletin)], 1);
  const { accepted, rejected } = check([levels, trade]);
  assert.deepEqual(rejected, []);
  assert.deepEqual(
    accepted.map((f) => f.sourceIndices),
    [[1, 2], [2]],
  );
  assert.deepEqual(accepted[1].data.series[0].data, [30355, 14442]);
  const wrong = (f, patch) => ({
    ...f,
    points: [{ ...f.points[0], ...patch }, f.points[1]],
  });
  for (const invalid of [
    wrong(levels, { sourceIndex: 2 }),
    wrong(levels, { label: '2023年' }),
    wrong(levels, { value: 22.2 }),
    { ...levels, unit: '亿个' },
    { ...levels, title: levels.title.replace('产量', '进口量') },
    { ...trade, title: trade.title.replace('2025', '2024') },
    { ...trade, title: trade.title.replace('金额', '数量') },
    { ...trade, metric: '手机' },
    wrong(trade, { passageIndex: 2 }),
    wrong(trade, { label: '出口', value: 14442 }),
    wrong(trade, { value: 5917 }),
    {
      ...trade,
      points: trade.points.map((p, i) => ({
        ...p,
        label: i ? '进口' : '出口',
      })),
    },
  ])
    assert.equal(check([invalid]).accepted.length, 0);
  for (const patch of [
    { method: 'ocr' },
    { url: 'https://other.example.cn/year' },
    { title: '省级统计公报' },
    { unverified: true },
  ])
    assert.equal(
      check(
        [levels],
        source(previous.content, { ...previous.metadata, ...patch }),
      ).accepted.length,
      0,
    );
});
