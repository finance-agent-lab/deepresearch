import test from 'node:test';
import assert from 'node:assert/strict';
import { compiler, RuleType } from 'markdown-to-jsx';
import { chartCatalog } from '../src/lib/charts/catalog.ts';
import {
  chartDisclosure,
  parseChart,
} from '../src/components/MessageRenderer/EChart/parse.ts';
import {
  prepareAnswerMarkdown,
  sourceReference,
} from '../src/lib/utils/answerMarkdown.ts';
import { priceHistorySource } from '../src/lib/agents/search/widgets/priceHistory.ts';

const sources = [
  {
    content: 'Revenue: 1,200.50 and 830. Loss: −14.2%',
    metadata: { url: 'https://example.org/data' },
  },
];
const line = {
  sourceIndices: [1],
  xAxis: { data: ['Q1', 'Q2'] },
  series: [{ type: 'line', data: [1200.5, 830] }],
};
const parse = (input) => parseChart(JSON.stringify(input), sources);

function blocks(text) {
  const code = [];
  compiler(text, {
    renderRule(next, node) {
      if (node.type === RuleType.codeBlock)
        code.push([node.lang, node.text.trim()]);
      return next();
    },
  });
  return code;
}

test('all finance examples survive the real Markdown parser', () => {
  for (const { id, example } of chartCatalog) {
    const raw = '```echart\n' + JSON.stringify(example, null, 2) + '\n```';
    const { markdown, speech } = prepareAnswerMarkdown(raw, [], false);
    const [[lang, code]] = blocks(markdown);
    assert.equal(lang, 'echart');
    assert.ok(parseChart(code, []).data, id);
    assert.equal(speech, '');
  }
});

test('citations only affect prose, not arrays or ordinary code', () => {
  const ordinary = '```js\nconst list = [1, 2];\n```';
  const json = JSON.stringify(line);
  const raw =
    'Result[1] and `[1]`\n\n```ECHARTS\n' +
    json +
    '\n```\n\n' +
    ordinary +
    '\n\n```\nechart\n' +
    json +
    '\n```\n\nEnd[1]';
  const { markdown, speech } = prepareAnswerMarkdown(raw, sources, false);
  assert.equal(markdown.match(/<citation /g).length, 2);
  assert.deepEqual(blocks(markdown), [
    ['echart', json],
    ['js', 'const list = [1, 2];'],
    ['echart', json],
  ]);
  assert.match(markdown, /`\[1\]`/);
  assert.doesNotMatch(speech, /1200/);
});

test('prose retains invalid source numbers for review and never interpolates URLs into Markdown', () => {
  const { markdown } = prepareAnswerMarkdown(
    '收入[1，1、7][0]。见 [1](https://example.net) 和 `[3]`。',
    sources,
    false,
  );
  const ids = [];
  compiler(markdown, {
    renderRule(next, node) {
      if (node.tag === 'citation') ids.push(node.attrs.sourceid);
      return next();
    },
  });
  assert.deepEqual(ids, ['1', '7', '0']);
  assert.doesNotMatch(markdown, /example\.org/);
  assert.match(markdown, /\[1\]\(https:\/\/example\.net\)/);
  assert.equal(prepareAnswerMarkdown('[2, 4]', [], false).markdown, '[2, 4]');
});

test('source references distinguish uploaded files, excerpts, and snippets without exposing internal IDs', () => {
  const metadata = {
    title: '年度报告',
    url: 'https://example.org/report',
    evidenceType: 'excerpt',
    publishedDate: '2025-03-01',
  };
  const ref = sourceReference({
    metadata,
    content: '[PDF 第 12 页]数据\n[PDF 第 12 页]\n[PDF 第 15 页]',
  });
  assert.equal(ref.detail, '原文摘录 · 2025-03-01 · 摘录页 12、15');
  assert.equal(ref.href, metadata.url);
  assert.equal(
    sourceReference({
      metadata: { ...metadata, evidenceType: 'snippet' },
      content: '摘要',
    }).kind,
    '搜索摘要',
  );
  const upload = sourceReference({
    metadata: { url: 'file_id://private', fileName: '文件.pdf' },
    content: '附件',
  });
  assert.equal(upload.title, '文件.pdf');
  assert.equal(upload.href, undefined);
  assert.doesNotMatch(JSON.stringify(upload), /private/);
  for (const url of [
    'https://user:password@example.org/',
    'javascript:void(0)',
    'bad',
  ]) {
    assert.equal(
      sourceReference({ metadata: { url }, content: 'test' }),
      undefined,
    );
  }
});

test('factual figures cannot be sourced to headings, dates, PDF pages, or unrelated documents', () => {
  const evidence = [
    {
      metadata: { title: '年度报告 17', url: 'https://example.org/a' },
      content: '[PDF 第 12 页]\n2023年营收为55亿元。2024年营收为68亿元。',
    },
    {
      metadata: { title: '其他文档', url: 'https://example.org/b' },
      content: '[网页 第 25 段] 2025-03-01 发布。',
    },
  ];
  const check = (values, unit = '亿元', sourceIndices = [1]) =>
    parseChart(
      JSON.stringify({
        sourceIndices,
        xAxis: { data: ['2023', '2024'] },
        yAxis: { name: unit },
        series: [{ type: 'bar', data: values }],
      }),
      evidence,
    );
  assert.ok(check([55, 68]).data);
  assert.ok(check([68, 55]).error);
  assert.ok(check([55, 68], '%').error);
  assert.ok(check([55, 68], '万元').error);
  assert.ok(check([55, 68], '亿元', [1, 2]).error);
  assert.ok(check([17, 12]).error);
  assert.ok(check([25, 2025], '亿元', [2]).error);
});

test('scatter pairs use a single supporting document and estimates stay labelled', () => {
  const pair = {
    sourceIndices: [1, 2],
    series: [
      {
        type: 'scatter',
        data: [
          [10, 20],
          [30, 40],
        ],
      },
    ],
  };
  const evidence = ['10, 30', '20, 40'].map((content, i) => ({
    content,
    metadata: { url: 'https://example.org/' + i },
  }));
  assert.ok(parseChart(JSON.stringify(pair), evidence).error);
  const model = { ...line, basis: 'estimate', calculation: '演示假设' };
  assert.ok(parse(model).error);
  const estimate = parse({ ...model, sourceIndices: undefined });
  assert.match(
    chartDisclosure(estimate.data, estimate.scenario),
    /模型测算.*演示假设/,
  );
  const supplied = parse({ ...line, sourceIndices: undefined });
  assert.match(
    chartDisclosure(supplied.data, supplied.scenario),
    /未标注数据来源/,
  );
});

test('no raw data is shown while a chart streams, even with a partial closing fence', () => {
  const raw = '```echart\n' + JSON.stringify(line) + '\n```';
  for (let length = 9; length < raw.length; length++) {
    const { markdown } = prepareAnswerMarkdown(
      raw.slice(0, length),
      sources,
      true,
    );
    assert.deepEqual(blocks(markdown), [['echart-pending', '...']]);
  }
  assert.equal(
    blocks(prepareAnswerMarkdown(raw, sources, true).markdown)[0][0],
    'echart',
  );
});

test('validates source ids, numeric tokens, rows, gaps and JSON', () => {
  assert.ok(parse(line).data);
  assert.ok(parse({ ...line, sourceIndices: [2] }).error);
  assert.ok(
    parse({ ...line, series: [{ type: 'line', data: [1200.5, 83] }] }).error,
  );
  assert.ok(
    parse({ ...line, series: [{ type: 'line', data: [-14.2, 830] }] }).data,
  );
  assert.ok(parse({ ...line, xAxis: { data: ['a', 'b', 'c'] } }).error);
  assert.ok(parseChart('{bad', []).error);
  assert.ok(parseChart(' '.repeat(64001), []).error);
  const unsafe = parse({
    ...line,
    tooltip: { formatter: 'alert(1)' },
    graphic: { type: 'image' },
    title: { text: 'OK', link: 'javascript:bad' },
  });
  assert.equal(unsafe.data.tooltip, undefined);
  assert.equal(unsafe.data.graphic, undefined);
  assert.deepEqual(unsafe.data.title, { text: 'OK' });
});

test('rejects impossible candles, negative volume and mismatched axes', () => {
  const candles = structuredClone(chartCatalog[0].example);
  candles.series[0].data[0][2] = 500;
  assert.ok(parse(candles).error);
  const invalidVolume = structuredClone(chartCatalog[0].example);
  invalidVolume.series[1].data[0] = -1;
  assert.ok(parse(invalidVolume).error);
  const combo = structuredClone(chartCatalog[1].example);
  combo.yAxis.pop();
  assert.ok(parse(combo).error);
});

test('daily stock results preserve exchange dates and ECharts candle order', () => {
  const quotes = [1, 2].map((day) => ({
    date: new Date(Date.UTC(2026, 0, day, 17)),
    open: 41,
    high: 47,
    low: 39,
    close: 46,
    volume: 17,
  }));
  const source = priceHistorySource('TEST', 'CNY', 'Asia/Shanghai', quotes);
  assert.match(source.content, /2026-01-02 \| 41 \| 46 \| 39 \| 47 \| 17/);
  const chart = {
    sourceIndices: [1],
    xAxis: { data: ['2026-01-02', '2026-01-03'] },
    series: [
      {
        type: 'candlestick',
        data: [
          [41, 46, 39, 47],
          [41, 46, 39, 47],
        ],
      },
    ],
  };
  assert.ok(parseChart(JSON.stringify(chart), [source]).data);
  chart.series[0].data[0] = [46, 41, 39, 47];
  assert.ok(parseChart(JSON.stringify(chart), [source]).error);
});

test('annual scenario estimates render without presenting policy citations as data', () => {
  const raw = `### 市场规模预测
单位为**亿元人民币／年**。

| 情景 | 2026 | 2030 | 情景成立条件 |
|---|---:|---:|---|
| 悲观 | 34 | 65 | A |
| 基准 | 48 | 143 | B |
| 乐观 | 62 | 246 | C |`;
  const { markdown, speech } = prepareAnswerMarkdown(raw, [], false);
  assert.equal(speech, raw);
  assert.ok(!markdown.includes('| 情景 |'));
  assert.match(markdown, /基准情景成立条件.*B/);
  assert.equal(
    prepareAnswerMarkdown(raw, [], false, '只要纯文字').markdown,
    raw,
  );
  const [[lang, body]] = blocks(markdown);
  assert.equal(lang, 'echart');
  const chart = JSON.parse(body);
  assert.equal(chart.yAxis.name, '亿元人民币／年');
  assert.deepEqual(
    chart.series.map((s) => s.data),
    [
      [34, 65],
      [48, 143],
      [62, 246],
    ],
  );
  const legacy = {
    ...chart,
    title: '市场规模情景（分析师测算）',
    sourceIndices: [1, 8],
  };
  assert.equal(parse(legacy).scenario, true);
  assert.equal(parse(legacy).data.sourceIndices, undefined);
  assert.ok(parse({ ...legacy, title: '历史实绩' }).error);
  assert.equal(
    blocks(prepareAnswerMarkdown(markdown, [], false).markdown).length,
    1,
  );
  assert.equal(blocks(prepareAnswerMarkdown(raw, [], true).markdown).length, 0);
  for (const text of [
    raw.replace('143', '—'),
    raw.replace('基准', '悲观'),
    raw.replace('2030', '环节'),
    raw.replace('预测', '实绩'),
  ])
    assert.equal(
      blocks(prepareAnswerMarkdown(text, [], false).markdown).length,
      0,
    );
});

test('explicit modeled charts preserve validation of factual sources and shape', () => {
  const example = {
    basis: 'estimate',
    title: '单位经济性',
    xAxis: { data: ['甲', '乙'] },
    yAxis: { name: '万元' },
    series: [{ type: 'bar', name: '成本', data: [24, 37] }],
  };
  assert.equal(parse(example).scenario, true);
  assert.ok(parse({ ...example, sourceIndices: [1] }).error);
  assert.ok(parse({ ...example, xAxis: { data: ['甲', '乙', '丙'] } }).error);
});

test('adjacent raw grids fold in either order without swallowing prose or code', () => {
  const grid = '| 口径 | 数值 |\n|---|---|\n| 甲 | 20 |';
  const chart = '```echart\n' + JSON.stringify(line) + '\n```';
  for (const raw of [grid + '\n\n' + chart, chart + '\n\n' + grid]) {
    const { markdown } = prepareAnswerMarkdown(raw, [], false);
    assert.match(markdown, /<details>/);
    assert.ok(markdown.includes(grid));
    assert.equal(blocks(markdown).length, 1);
  }
  const independent = grid + '\n\n这里解释了两者之间的差异。\n\n' + chart;
  assert.equal(
    prepareAnswerMarkdown(independent, [], false).markdown,
    independent,
  );
});

test('multiple forecast tables with different units are converted independently', () => {
  const grid =
    '市场预测，单位：亿元。\n\n| 情景 | 2026 | 2030 |\n|---|---|---|\n| 悲观 | 1 | 2 |\n| 基准 | 2 | 3 |\n| 乐观 | 3 | 4 |';
  const { markdown } = prepareAnswerMarkdown(
    grid + '\n\n' + grid.replace('亿元', '万元'),
    [],
    false,
  );
  assert.deepEqual(
    blocks(markdown).map(([, body]) => JSON.parse(body).yAxis.name),
    ['亿元', '万元'],
  );
});

test('segment forecast grids keep intermediate years and explain the largest differences', () => {
  const grid = `市场空间预测，单位：亿元。
| 情景 | 环节 | 2026 | 2027 | 2028 |
|---|---|---|---|---|
| 悲观 | 发电 | 1 | 2 | 3 |
| 悲观 | 电网 | 2 | 3 | 4 |
| 基准 | 发电 | 1 | 4 | 6 |
| 基准 | 电网 | 2 | 4 | 5 |
| 乐观 | 发电 | 2 | 6 | 7 |
| 乐观 | 电网 | 3 | 8 | 12 |`;
  const { markdown, speech } = prepareAnswerMarkdown(grid, [], false);
  assert.equal(speech, grid);
  assert.ok(markdown.includes('<details>'));
  assert.ok(markdown.includes('| 乐观 | 电网 | 3 | 8 | 12 |'));
  assert.match(markdown, /发电.*增加 5 亿元/);
  assert.match(markdown, /电网.*相差 8 亿元/);
  const panels = blocks(markdown).map(([, body]) => parseChart(body, []).data);
  assert.equal(panels.length, 2);
  assert.deepEqual(panels[0].series[1].data, [2, 4, 5]);
  assert.deepEqual(panels[1].series[2].data, [7, 12]);
  for (const broken of [
    grid.replace('电网', '发电'),
    grid.replace('12', '—'),
    grid.replace('2027', '2028'),
  ]) {
    assert.equal(prepareAnswerMarkdown(broken, [], false).markdown, broken);
  }
});
test('a single reference point can accompany a scatter series but cannot stand alone', () => {
  const point = { name: '基准点', type: 'scatter', data: [[1, 50]] };
  assert.ok(parse({ series: [point] }).error);
  assert.ok(
    parse({
      series: [
        {
          type: 'scatter',
          data: [
            [1, 54],
            [1.2, 45],
          ],
        },
        point,
      ],
    }).data,
  );
});

test('the research style stays scoped to reports and respects text-only requests', async () => {
  const { isResearchReport, reportInstructions } =
    await import('../src/lib/prompts/search/report.ts');
  assert.ok(isResearchReport('请撰写一份半导体深度研究报告'));
  assert.ok(!isResearchReport('请总结这份研报'));
  assert.ok(!isResearchReport('明天天气怎么样？'));
  assert.doesNotMatch(reportInstructions('行业研报，只要纯文字'), /```echart/);
  const guide = reportInstructions('行业研报');
  assert.match(guide, /sourceIndices/);
  assert.match(guide, /禁止自制模拟数据图/);
  assert.doesNotMatch(guide, /"basis":"estimate"/);
});

test('math survives Markdown escaping without changing code or citations', () => {
  const expr = String.raw`1{,}000\times(12-d)/12\times80\%-600`;
  const raw =
    '公式 \\(' +
    expr +
    '\\) [1] 和 $x_1$\n\n\\[a+b\\]\n\n`$x$`\n\n```tex\n\\(a\\)\n```';
  const { markdown } = prepareAnswerMarkdown(raw, sources, false);
  assert.equal(markdown.match(/<reportmath /g).length, 3);
  assert.ok(markdown.includes(encodeURIComponent(expr)));
  assert.ok(markdown.includes('<citation'));
  assert.ok(markdown.includes('`$x$`'));
  assert.equal(blocks(markdown)[0][1], '\\(a\\)');
});

test('render the exact submitted sensitivity grid without inferring extra months from nearby prose', () => {
  const prose =
    '年度合同金额1,000万元，原本在年内均匀完成验收；验收额中80%可在当年收款，年内已承诺现金支出600万元。';
  const data = {
    basis: 'estimate',
    xAxis: { data: ['不延迟', '延迟3个月', '延迟6个月'] },
    series: [{ name: '现金净贡献', type: 'bar', data: [200, 0, -200] }],
  };
  const chart = (c, p = prose) =>
    JSON.parse(
      blocks(
        prepareAnswerMarkdown(
          p + '\n\n```echart\n' + JSON.stringify(c) + '\n```',
          [],
          false,
        ).markdown,
      )[0][1],
    );
  assert.deepEqual(chart(data), data);
  assert.deepEqual(chart(data, prose.replace('80%', '90%')), data);
  assert.deepEqual(chart({ ...data, sourceIndices: [1] }).series, data.series);
  assert.deepEqual(chart({ ...data, basis: undefined }).series, data.series);
});

test('visual values cannot support factual charts or disqualify native values on the same page', () => {
  const native = sources[0].content;
  const visual = '[视觉识别 待核]\nRevenue: 550 and 560.';
  const mixed = [
    { ...sources[0], content: '[PDF 第 8 页]\n' + native + '\n' + visual },
  ];
  const altered = { ...line, series: [{ type: 'bar', data: [1200.5, 560] }] };
  assert.ok(parseChart(JSON.stringify(line), mixed).data);
  assert.ok(parseChart(JSON.stringify(altered), mixed).error);
  assert.ok(
    parseChart(JSON.stringify(line), [
      { content: native, metadata: { method: 'vision' } },
    ]).error,
  );
  assert.ok(
    parseChart(JSON.stringify(line), [
      { content: '[视觉识别 待核]\n' + native, metadata: {} },
    ]).error,
  );
});

test('a visually transcribed grid stays a table and is never converted into computed scenarios', () => {
  const table =
    '情景预测，单位：亿元。\n|情景|2025|2026|\n|---|---|---|\n|悲观|1|2|\n|基准|2|3|\n|乐观|3|4|';
  assert.equal(
    blocks(prepareAnswerMarkdown(table, [], false).markdown).length,
    1,
  );
  const source = { metadata: { method: 'vision' }, content: '[视觉识别 待核]' };
  assert.equal(prepareAnswerMarkdown(table, [source], false).markdown, table);
});

test('electric charts match energy quantities and never substitute power, dates or visual estimates', () => {
  const rows = 'North | Q1 | 12.5 | TWh\nSouth | Q2 | 14 | TWh';
  const check = (unit, values, content = rows) =>
    parseChart(
      JSON.stringify({
        ...line,
        yAxis: { name: unit },
        series: [{ type: 'bar', data: values }],
      }),
      [{ content, metadata: {} }],
    );
  assert.ok(check('TWh', [12.5, 14]).data);
  assert.ok(check('用电量（亿千瓦时）', [125, 140]).data);
  assert.ok(check('TW', [12.5, 14]).error);
  assert.ok(check('GWh', [12.5, 14]).error);
  assert.ok(check('TWh', [12.5, 14], '[视觉识别 待核]\n' + rows).error);
  const batch =
    'Batch: A-317 | Date: 2025-06 | Capacity: 48.75 MWh | Change: -3.2%\nCapacity: 50 MWh';
  assert.ok(check('MWh', [48.75, 50], batch).data);
  assert.ok(check('MWh', [317, 50], batch).error);
  assert.ok(check('MW', [48.75, 50], batch).error);
});

test('report SVG keeps every product name and separates trough labels from line segments', async () => {
  const { options } =
    await import('../src/components/MessageRenderer/EChart/engine.ts');
  const { init, use } = await import('echarts/core');
  const { SVGRenderer } = await import('echarts/renderers');
  use([SVGRenderer]);
  const names = [
    '存储芯片',
    '微控制器',
    '传感器',
    '模拟产品',
    '技术服务及其他收入',
  ];
  const bars = {
    xAxis: { data: names },
    yAxis: { name: '元' },
    series: [
      {
        type: 'bar',
        name: '收入',
        data: [6700000000, 1800000000, 390000000, 330000000, 4200000],
      },
    ],
  };
  const chart = init(null, undefined, {
    renderer: 'svg',
    ssr: true,
    width: 780,
    height: 340,
  });
  try {
    chart.setOption({ ...options(bars, false, false, true), animation: false });
    const svg = chart.renderToSVGString().replace(/<[^>]+>/g, '');
    for (const name of names) assert.ok(svg.includes(name), name);
    const withDip = {
      xAxis: { data: ['甲', '乙', '丙'] },
      series: [{ type: 'line', data: [64000000, -57000000, -9000000] }],
    };
    const printed = options(withDip, false, false, true);
    assert.equal(printed.series[0].data[1].label.position, 'bottom');
    assert.ok(
      printed.xAxis.axisLabel.margin > 2 * printed.xAxis.axisLabel.lineHeight,
    );
    assert.deepEqual(
      printed.series[0].data.map((point) => point.value),
      withDip.series[0].data,
    );
    chart.setOption({ ...printed, animation: false }, true);
    assert.match(chart.renderToSVGString(), /-57,000,000/);
  } finally {
    chart.dispose();
  }
});
