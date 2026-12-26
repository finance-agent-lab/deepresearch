import {
  fixtureInput,
  fixtureBrief,
  intent,
  checked,
} from './research-fixtures.mjs';
const researchReport = (session, input, ...args) =>
  runresearchReport(session, fixtureInput(input), ...args);
const writeReport = (input, sources, brief) =>
  runwriteReport(
    fixtureInput(input),
    sources,
    brief.intent
      ? brief
      : fixtureBrief(sources, brief, {
          forecastRequested: brief.forecastRequested ?? false,
          ...input.decision,
        }),
  );
const prepareAnswer = (input, results, widgets = []) =>
  runprepareAnswer(
    fixtureInput(input),
    results,
    widgets,
    results?.report?.intent ?? intent(input.decision),
  );
import { reportMarkdown } from '../src/lib/utils/reportMarkdown.ts';
import { test, after } from 'node:test';
import {
  existsSync,
  mkdtempSync,
  rmSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const oldDataDir = process.env.DATA_DIR;
const root = mkdtempSync(join(tmpdir(), 'vane-reports-'));
process.env.DATA_DIR = root;
after(() => {
  if (oldDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = oldDataDir;
  rmSync(root, { recursive: true, force: true });
});

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/')) {
      return next(
        new URL('../src/' + specifier.slice(2) + '.ts', import.meta.url).href,
        context,
      );
    }
    if (
      specifier.startsWith('./') &&
      !specifier.endsWith('.ts') &&
      context.parentURL?.includes('/src/lib/agents/search/')
    )
      return next(specifier + '.ts', context);
    return next(specifier, context);
  },
});
const { researchReport: runresearchReport, cleanQueries } =
  await import('../src/lib/agents/search/reportResearch.ts');
const {
  writeReport: runwriteReport,
  supportedFacts,
  sectionGroups,
} = await import('../src/lib/agents/search/reportWriter.ts');
const { prepareAnswer: runprepareAnswer } =
  await import('../src/lib/agents/search/answer.ts');
hooks.deregister();

const plan = {
  topic: '样本',
  market: '样本 历史规模',
  industry: '样本 行业协会 出货量',
  filings: ['甲 年报', '乙 财务报告'],
  checks: ['样本 库存', '甲 现金流'],
  sections: ['结论', '市场规模', '上市公司', '风险'],
  forecastRequested: true,
};
const input = (llm, mode = 'balanced') => ({
  followUp: '写一份样本行业研究报告，解释市场规模预测和上市公司差异',
  config: { mode, sources: ['web'], fileIds: [], systemInstructions: '', llm },
  chatHistory: [],
});
const session = { emitBlock() {} };
const source = (url, content, evidenceType = 'excerpt') => ({
  content,
  metadata: { url, title: '记录', evidenceType },
});
const quote = '2024年样本市场销售额为100亿元。';
const sources = [
  source('https://example.org/report', quote),
  source('https://example.net/news', '2025年预计150亿元。', 'snippet'),
];
const forecast = {
  sectionIndex: 2,
  scope: '样本',
  sourceIndex: 1,
  baseYear: 2024,
  endYear: 2026,
  baseValue: 100,
  quote,
  unit: '亿元',
  method: 'growth',
  scenarios: [0, 10, 20].map((growthPct) => ({
    growthPct,
    priceGrowthPct: null,
    rationale: '假设出货量增加',
  })),
};
const brief = {
  sections: plan.sections,
  forecastRequested: true,
  limitations: [],
};
const joined = async (stream) =>
  (await Array.fromAsync(stream)).map((chunk) => chunk.contentChunk).join('');

const coverage = (queries = [], gap = '') => ({
  coverage: plan.sections.map((_, i) => ({
    sectionIndex: i + 1,
    sourceIndex: 1,
    quote,
    gap: i === 2 ? gap : '',
  })),
  queries,
});

test('a malformed query requires a fresh complete plan, never a prefix or a sensitive tail', async () => {
  const market = '样本协会 2025 市场规模 亿元';
  const industry = '样本交易所 2025 成交价';
  const tail = '；其他指标和次要来源'.repeat(20);
  let proposals = 0;
  const llm = {
    generateObject: async ({ schema, messages }) => {
      if (schema.shape.coverage) return coverage();
      if (++proposals === 1)
        return {
          ...plan,
          market: market + tail + ' 排除线上',
          industry: industry + tail + ' 排除线上',
        };
      assert.match(messages.at(-1).content, /too_long/);
      return {
        ...plan,
        market: market + ' 排除线上',
        industry: industry + ' 排除线上',
      };
    },
  };
  const batches = [];
  await researchReport(session, input(llm), async (id, name, args) => {
    batches.push(args.queries);
    return { type: 'search_results', results: [sources[0]] };
  });
  assert.deepEqual(batches, [
    [market + ' 排除线上', industry + ' 排除线上', plan.filings[0]],
    [plan.filings[1], ...plan.checks],
  ]);
  for (const unsafe of [
    'token=private',
    'foo@x.test',
    'https://x.invalid',
    'password＝private',
  ])
    assert.deepEqual(cleanQueries([market + tail + unsafe]), []);
  assert.equal(proposals, 2);
  assert.deepEqual(cleanQueries(['样本市场情况'.repeat(30)]), []);
  assert.deepEqual(cleanQueries(['甲\n乙']), []);
  const complete = '甲'.repeat(116) + ' 不含乙';
  assert.deepEqual(cleanQueries([complete]), [complete]);
  assert.deepEqual(cleanQueries([complete + '丙']), []);
});

test('a bad secondary query cannot be discarded while other searches proceed', async () => {
  const llm = {
    generateObject: async () => ({
      ...plan,
      checks: [...plan.checks, '排除'.repeat(62)],
    }),
  };
  await assert.rejects(
    researchReport(session, input(llm), () => assert.fail('search dispatched')),
    /Invalid research plan/,
  );
});

test('quality research runs the actual market and issuer plan then checks novel gaps', async () => {
  let n = 0;
  const llm = {
    generateObject: async () =>
      ++n === 1
        ? plan
        : n === 2
          ? coverage(['甲 年报', '乙 应收账款 变动', '乙 应收账款 变动'])
          : n === 3
            ? coverage(['乙 财务报表 现金流量附注'])
            : coverage([], '缺少单独分部现金流'),
  };
  const calls = [];
  const result = await researchReport(
    session,
    input(llm, 'quality'),
    async (id, tool, args) => {
      calls.push([tool, args.queries]);
      return {
        type: 'search_results',
        results: [
          source(
            'https://example.org/' + calls.length,
            quote + ' 证据 ' + calls.length,
          ),
        ],
      };
    },
  );
  assert.deepEqual(
    calls.map((c) => c[1]),
    [
      [plan.market, plan.industry, plan.filings[0]],
      [plan.filings[1], ...plan.checks],
      ['乙 应收账款 变动'],
      ['乙 财务报表 现金流量附注'],
    ],
  );
  assert.equal(result.searchFindings.length, 4);
  assert.equal(result.report.limitations.length, 1);
  assert.deepEqual(result.report.sections, plan.sections);
});

test('disabled sources, file-only and link-only reports do not launch web searches', async () => {
  const request = input(
    {
      generateObject: async ({ schema }) =>
        schema.shape.coverage ? coverage() : plan,
    },
    'speed',
  );
  request.config.fileIds = ['f'];
  const actions = [];
  const record = async (id, name) => {
    actions.push(name);
    const s =
      name === 'uploads_search'
        ? source('file_id://f', quote)
        : source('https://example.org/a', quote);
    if (name === 'uploads_search') s.metadata.fileId = 'f';
    return { type: 'search_results', results: [s] };
  };
  await researchReport(
    session,
    {
      ...request,
      decision: { policy: 'local', requireFiles: true },
      followUp: '只看附件写研报',
    },
    record,
  );
  await researchReport(
    session,
    {
      ...request,
      decision: { policy: 'links', approvedLinks: ['https://example.org/a'] },
      followUp: '仅根据以下链接写研报 https://example.org/a',
    },
    record,
  );
  await assert.rejects(
    researchReport(
      session,
      { ...request, config: { ...request.config, fileIds: [], sources: [] } },
      record,
    ),
    /No enabled research source/,
  );
  assert.deepEqual(actions, ['uploads_search', 'scrape_url']);
});

test('malformed plans receive one same-model correction, never a synthetic public search', async () => {
  let attempts = 0;
  const llm = {
    generateObject: async ({ messages, schema }) => {
      if (schema.shape.coverage) return coverage();
      if (++attempts === 1) return {};
      assert.match(messages.at(-1).content, /JSON/);
      return plan;
    },
  };
  const result = await researchReport(
    session,
    input(llm, 'speed'),
    async (id, name, args) => {
      assert.deepEqual(args.queries, [
        plan.market,
        plan.industry,
        plan.filings[0],
      ]);
      return { type: 'search_results', results: [sources[0]] };
    },
  );
  assert.equal(attempts, 2);
  assert.equal(result.searchFindings[0].content, quote);
  await assert.rejects(
    researchReport(
      session,
      input({ generateObject: async () => ({}) }),
      async () => assert.fail(),
    ),
    /Invalid research plan/,
  );
  await assert.rejects(
    researchReport(
      session,
      input({ generateObject: async () => plan }),
      async () => {
        throw new Error('SearXNG unavailable');
      },
    ),
    /SearXNG unavailable/,
  );
  const error = Object.assign(new Error('JSON denied'), { status: 401 });
  await assert.rejects(
    researchReport(
      session,
      input({
        generateObject: async () => {
          throw error;
        },
      }),
      async () => assert.fail(),
    ),
    error,
  );
});

test('section drafting, one computed chart, text-only mode and verification of the base quote', async () => {
  for (const [textOnly, valid] of [
    [false, true],
    [true, true],
    [false, false],
  ]) {
    const requests = [];
    let reviews = 0;
    const llm = {
      modelId: 'gpt-4o',
      generateObject: async () => {
        reviews++;
        return {
          facts: [],
          forecast: valid
            ? forecast
            : reviews === 1
              ? { ...forecast, baseValue: 101 }
              : null,
        };
      },
      async *streamText({ messages }) {
        requests.push(messages);
        yield {
          contentChunk:
            requests.length === 1
              ? '## 结论\n原文给出市场基期[1]。\n## 市场规模\n市场规模100亿元[1]。' +
                (valid ? '\n\n[[VANE_FORECAST]]' : '')
              : '## 上市公司\n市场数据不能直接代表公司[1]。\n## 风险\n公司与风险。',
          toolCallChunk: [],
        };
      },
    };
    const request = input(llm, 'quality');
    if (textOnly) request.followUp += '，纯文字';
    const output = prepareAnswer(
      request,
      {
        searchFindings: sources,
        report: fixtureBrief(sources, brief, {
          forecastRequested: true,
          textOnly,
        }),
        findings: [],
      },
      [],
    );
    assert.deepEqual(output.sources, sources);
    const report = await joined(output.answerStream);
    assert.equal(requests.length, 2);
    assert.equal(reviews, valid ? 1 : 2);
    assert.doesNotMatch(report, /VANE_FORECAST/);
    assert.match(report, /公司与风险/);
    assert.equal(report.includes('121 亿元'), valid);
    assert.equal(report.includes('"basis":"estimate"'), valid && !textOnly);
    assert.deepEqual(
      sectionGroups(
        fixtureBrief(sources, brief, { writing: { concise: true } }),
        request,
      ),
      [brief.sections],
    );
  }
});

test('explicit length survives ordinary report mode, and format pages cannot absorb a continuation', () => {
  const config = { mode: 'quality', llm: { modelId: 'gpt-4o' } };
  const sections = ['总览', '原始观测', '对照', '结论'];
  const long = intent({ writing: { target: 12000 } });
  assert.deepEqual(
    sectionGroups({ sections, intent: long }, { config }),
    sections.map((s) => [s]),
  );
  const withPages = ['前页', '实证', '目录'];
  const scoped = intent();
  scoped.requestScope.headings = withPages.map((text, i) => ({
    text, role: i === 1 ? 'body' : 'format', children: [],
  }));
  const deep = { config: { ...config, deepResearch: true } };
  assert.deepEqual(
    sectionGroups({ sections: withPages, intent: scoped }, deep),
    withPages.map((s) => [s]),
  );
  const required = intent();
  required.requestScope.headings = [
    { text: '对照', role: 'body', children: ['历史', '当期', '口径'] },
  ];
  assert.deepEqual(
    sectionGroups({ sections, intent: required }, deep),
    sections.map((s) => [s]),
  );
});

test('truncated drafts continue once and unsupported figures trigger a bounded correction', async () => {
  let n = 0;
  const request = input({
    generateObject: async () => ({ facts: [], forecast: null }),
    async *streamText() {
      n++;
      yield {
        contentChunk: ['市场', '销售额999亿元[1]。', '市场销售额100亿元[1]。'][
          n - 1
        ],
        additionalInfo: { finishReason: n === 1 ? 'length' : 'stop' },
      };
    },
  });
  request.disputes = ['999亿元'];
  assert.equal(
    await joined(writeReport(request, sources, { ...brief, sections: [] })),
    '市场销售额100亿元[1]。',
  );
  assert.equal(n, 3);
});

test('unverified images remain visible to writing but not to fact extraction or forecasting', async () => {
  const visual = source(
    'file_id://photo',
    '[视觉识别 待核]\n图示销售额200亿元。',
  );
  const actual = source('file_id://pdf', '[PDF 第 12 页]\n' + quote);
  const records = [visual, actual];
  let reviews = 0;
  const request = input({
    async generateObject({ messages }) {
      reviews++;
      const text = messages.at(-1).content;
      assert.doesNotMatch(text, /200亿元/);
      assert.match(text, /"index":2.*"page":12/s);
      return {
        facts: [],
        forecast: { ...forecast, sectionIndex: 1, sourceIndex: 2 },
      };
    },
    async *streamText({ messages }) {
      assert.match(messages[0].content, /视觉识别 待核.*图示销售额200亿元/);
      yield {
        contentChunk:
          '## 市场规模\n视觉识别待核，销售额200亿元[1]。' +
          (messages[0].content.includes('[[VANE_FORECAST]]')
            ? '\n\n[[VANE_FORECAST]]'
            : ''),
      };
    },
  });
  const report = await joined(
    writeReport(request, records, { ...brief, sections: ['市场规模'] }),
  );
  assert.match(report, /100 亿元 \[2\]（第 12 页）/);
  assert.match(
    await joined(
      writeReport(request, [visual], { ...brief, sections: ['市场规模'] }),
    ),
    /视觉识别待核/,
  );
  assert.equal(reviews, 1);
});

import { originalPassages as reviewPassages } from '../src/lib/agents/search/semanticFigures.ts';
function approve(sources, ...charts) {
  for (const chart of charts)
    for (const id of chart.sourceIndices) {
      const s = sources[id - 1];
      (s.metadata.verifiedFigures ??= []).push({
        code: JSON.stringify(chart),
        points: chart.series[0].data.map((_, i) => ({
          index: i + 1,
          page: s.metadata.page ?? 0,
          quote: s.content,
        })),
      });
    }
}
const chartBlock = (chart) => '```echart\n' + JSON.stringify(chart) + '\n```';

test('report retains one nominal bar dataset across groups despite orientation, synonyms and category order', async () => {
  const prompts = [];
  const refs = Array.from({ length: 12 }, (_, i) =>
    source('https://example.org/' + i, '金额 62 | 110 | 126'),
  );
  const chart = {
    title: {
      text: '南网人工智能科技调度专项：三项标包预计采购金额',
      subtext: '2026年',
    },
    sourceIndices: [12],
    xAxis: { data: ['项目甲', '项目乙', '项目丙'] },
    yAxis: { name: '采购金额（万元）' },
    series: [{ type: 'bar', name: '预算', data: [62, 110, 126] }],
  };
  const horizontal = {
    ...chart,
    title: '2026年南网AI公司调度专项：分包投标上限（含税）',
    xAxis: { name: '万元' },
    yAxis: { data: ['乙', '丙', '甲'] },
    series: [{ type: 'bar', name: '采购限价', data: [110, 126, 62] }],
  };
  const request = input(
    {
      async generateObject() {
        return { facts: [], forecast: null };
      },
      async *streamText({ messages }) {
        prompts.push(messages[0].content);
        yield {
          contentChunk:
            prompts.length === 1
              ? '## 结论\n三项标包[12]。\n## 市场规模\n暂不另作外推。\n' +
                chartBlock(chart) +
                '\n\n' +
                chartBlock({
                  ...chart,
                  title: '南方电网调度专项：三个标包预计采购金额（含税）',
                })
              : '## 上市公司\n三项标包不等于收入[12]。\n## 风险\n' +
                chartBlock(horizontal) +
                '\n\n保留分析。',
        };
      },
    },
    'quality',
  );
  approve(refs, chart, horizontal, {
    ...chart,
    title: '南方电网调度专项：三个标包预计采购金额（含税）',
  });
  const report = await joined(writeReport(request, refs, brief));
  assert.equal((report.match(/```echart/g) ?? []).length, 1);
  assert.match(report, /三项标包预计采购金额/);
  assert.match(report, /保留分析/);
  assert.doesNotMatch(report, /三个标包预计采购金额|分包投标上限|已省略/);
  assert.match(
    prompts[1],
    /"title":"南网人工智能科技调度专项：三项标包预计采购金额","sourceIndices":\[12\],"units":\["万元"\],"values":\[\[62,110,126\]\]/,
  );
});

test('same title or sorted values cannot erase changed observations, units, sources and time series', async () => {
  const refs = ['a', 'b'].map((id) =>
    source('https://example.org/' + id, '金额 62 | 110 | 126 | 127 | 111'),
  );
  const bar = (
    values,
    categories = ['A', 'B', 'C'],
    unit = '万元',
    id = 1,
  ) => ({
    title: '同一标题',
    sourceIndices: [id],
    xAxis: { data: categories },
    yAxis: { name: unit },
    series: [{ type: 'bar', data: values }],
  });
  const values = [62, 110, 126];
  const charts = [
    bar(values),
    bar(values, undefined, '万美元'),
    bar(values, undefined, '万元', 2),
    bar([62, 110, 127]),
    bar([110, 126, 62]),
    bar(values, ['Q1', 'Q2', 'Q3']),
    bar([110, 126, 62], ['Q1', 'Q2', 'Q3']),
    bar(values, ['2023', '2024', '2025']),
    { ...bar([111, 110, 62]), title: '2026年采购金额' },
    { ...bar([111, 110, 62]), title: '2027年采购金额' },
  ];
  const request = input({
    async generateObject() {
      return { facts: [], forecast: null };
    },
    async *streamText() {
      yield {
        contentChunk:
          '已披露对照组[1][2]。\n' + charts.map(chartBlock).join('\n\n'),
      };
    },
  });
  approve(refs, ...charts);
  const report = await joined(
    writeReport(request, refs, { ...brief, sections: [] }),
  );
  assert.equal((report.match(/```echart/g) ?? []).length, charts.length);
});

test('computed forecast suppression uses the actual period series instead of a title match', async () => {
  const chart = {
    title: '另一种标题',
    basis: 'estimate',
    xAxis: { data: ['2024', '2025E', '2026E'] },
    yAxis: { name: '亿元' },
    series: [
      [100, 100, 100],
      [100, 110, 121],
      [100, 120, 144],
    ].map((data) => ({ type: 'line', data })),
  };
  const different = {
    ...chart,
    title: '实际交付数据',
    basis: undefined,
    sourceIndices: [3],
    series: [{ type: 'line', data: [30, 35, 39] }],
  };
  const request = input({
    async generateObject() {
      return { facts: [], forecast: { ...forecast, sectionIndex: 1 } };
    },
    async *streamText() {
      yield {
        contentChunk: [
          '## 市场规模\n市场销售额[1]。',
          chartBlock(chart),
          chartBlock(different),
          '[[VANE_FORECAST]]',
        ].join('\n\n'),
      };
    },
  });
  const actual = source(
    'https://example.org/actual',
    '30亿元。35亿元。39亿元。',
  );
  approve([...sources, actual], different);
  const report = await joined(
    writeReport(request, [...sources, actual], {
      ...brief,
      sections: ['市场规模'],
    }),
  );
  assert.doesNotMatch(report, /另一种标题/);
  assert.match(report, /实际交付数据/);
  assert.match(report, /样本三情景预测/);
  assert.equal((report.match(/```echart/g) ?? []).length, 2);
});

const singleSection = {
  sections: ['证据'],
  forecastRequested: false,
  limitations: [],
};
const verifiedText = '## 证据\n2024年销售额100亿元[1]。';
const noForecast = async () => ({ facts: [], forecast: null });

test('failed review or repeated failed correction never returns a successful report', async () => {
  let drafts = 0;
  for (const generateObject of [
    async () => {
      throw new Error('schema unavailable');
    },
    async () => ({ facts: [], forecast: { ...forecast, baseValue: 99 } }),
    async () => ({
      facts: [
        {
          subject: '甲',
          metric: '销量',
          quote,
          passageIndex: 999,
          sourceIndex: 1,
        },
      ],
      forecast: null,
    }),
  ]) {
    const request = input({
      generateObject,
      async *streamText() {
        drafts++;
        yield { contentChunk: verifiedText };
      },
    });
    await assert.rejects(
      joined(
        writeReport(request, sources, {
          ...singleSection,
          forecastRequested: true,
        }),
      ),
      /schema unavailable|Report verification failed/,
    );
  }
  assert.equal(drafts, 0);
  for (const mode of ['speed', 'balanced', 'quality']) {
    for (const invalid of [
      '## 证据\n销售额100亿元[99]。',
      '## 证据\n销售额150亿元[2]。',
      '## 证据\n2025年销售额100亿元[1]。',
      '## 证据\n销售额100亿元[1-2]。',
      '## 证据\n[1]',
      '## 证据\n无原文引用。',
      verifiedText + '\n```echart\n{}\n```',
    ]) {
      let calls = 0;
      const request = input(
        {
          generateObject: noForecast,
          async *streamText() {
            calls++;
            yield { contentChunk: invalid };
          },
        },
        mode,
      );
      await assert.rejects(
        joined(
          writeReport(
            {
              ...request,
              disputes: ['150亿元', '2025年销售额100亿元', '100亿元[1-2]'],
            },
            sources,
            singleSection,
          ),
        ),
        /Report verification failed/,
        invalid,
      );
      assert.equal(calls, 2);
    }
  }
});

test('each group gets one verified correction and explicit child headings cannot disappear', async () => {
  const responses = [
    '## 证据\n销售额100亿元[1]。',
    '## 证据\n### 原文\n销售额100亿元[1]。',
    '## 证据\n不应重复[1]。',
    '## 局限\n销售额没有覆盖所有主体[1]。',
  ];
  let calls = 0;
  const request = input(
    {
      generateObject: noForecast,
      async *streamText() {
        yield { contentChunk: responses[calls++] };
      },
    },
    'quality',
  );
  request.decision = {
    customOutline: true,
    requestScope: {
      title: null,
      sectionCount: 3,
      headings: [
        { text: '证据', role: 'body', children: ['原文'] },
        { text: '局限', role: 'body', children: [] },
        { text: '附录', role: 'supplement', children: [] },
      ],
      tasks: [],
      challenges: [],
    },
  };
  request.followUp = '写一份研报，按证据、局限、附录分章，在证据章设小节“原文”。';
  const outline = { ...singleSection, sections: ['证据', '局限', '附录'] };
  responses[3] += '\n## 附录\n引用说明[1]。';
  const result = await joined(writeReport(request, sources, outline));
  assert.equal(result, responses[1] + '\n\n' + responses[3]);
  assert.equal(calls, 4);
});

test('an error during correction propagates and no draft is released', async () => {
  let calls = 0;
  const request = input({
    generateObject: noForecast,
    async *streamText() {
      if (calls++) throw new Error('provider timeout');
      yield { contentChunk: '## 证据\n销售额999亿元[1]。' };
    },
  });
  await assert.rejects(
    writeReport(
      { ...request, disputes: ['999亿元'] },
      sources,
      singleSection,
    ).next(),
    /provider timeout/,
  );
  assert.equal(calls, 2);
});

test('regular answers reject empty or truncated completions and validate retrieved facts before release', async () => {
  for (const [contentChunk, finishReason] of [
    ['   ', 'stop'],
    ['partial', 'length'],
    ['这是编造的引文[3]。', 'stop'],
  ]) {
    const request = input({
      async *streamText() {
        yield { contentChunk, additionalInfo: { finishReason } };
      },
    });
    await assert.rejects(
      joined(prepareAnswer(request, null, []).answerStream),
      /Empty model response|Incomplete OpenAI response|Answer verification failed/,
    );
  }
  const plain = input({
    async *streamText() {
      yield { contentChunk: '2+2' };
      yield { contentChunk: '=4' };
    },
  });
  assert.equal(
    await joined(prepareAnswer(plain, null, []).answerStream),
    '2+2=4',
  );
  let calls = 0;
  const request = input({
    async generateObject({ schema }) {
      if (schema.shape.analysis)
        return { analysis: { reason: '仅转述', inputs: [], steps: [] } };
      return { checkedLines: [1], problems: [], quantities: [] };
    },
    async *streamText() {
      yield {
        contentChunk: calls++ ? '销售额100亿元[1]。' : '销售额120亿元[4]。',
      };
    },
  });
  const result = await joined(
    prepareAnswer(request, { searchFindings: sources, findings: [] }, [])
      .answerStream,
  );
  assert.equal(result, '销售额100亿元[1]。');
  assert.equal(calls, 2);
});

test('report review resolves source-local indexes to original text and physical pages without model transcription', async () => {
  const fact = '液冷、预制模块化、智能化运维等技术用于数据中心。';
  const sample = source(
    'https://example.org/report.pdf',
    '[PDF 第 1 页]\n' +
      fact +
      '\n[视觉识别 待核]\n图示推测值不得作事实。\n[PDF 第 9 页]\n' +
      fact,
  );
  assert.deepEqual(reviewPassages(sample), [
    { passageIndex: 1, page: 1, text: fact },
    { passageIndex: 2, page: 9, text: fact },
  ]);
  const request = input({
    generateObject: async ({ messages }) => {
      const record = JSON.parse(messages.at(-1).content.split('\n').at(-1));
      assert.equal(record.passages[1].text, fact);
      return {
        facts: [
          {
            sourceIndex: 1,
            quote: fact,
            passageIndex: 2,
            subject: '数据中心',
            metric: '运维',
          },
        ],
        forecast: null,
      };
    },
    async *streamText({ messages }) {
      const index = JSON.parse(
        messages[0].content
          .split('Verify labels against the source before use:\n')[1]
          .trim()
          .split('\n')[0],
      );
      assert.deepEqual(index, [
        {
          sourceIndex: 1,
          page: 9,
          subject: '数据中心',
          metric: '运维',
          quote: fact,
        },
      ]);
      yield { contentChunk: '## 证据\n原文提到智能化运维[1]（PDF 第 9 页）。' };
    },
  });
  await joined(writeReport(request, [sample], singleSection));
});

test('fact selection keeps the full original passage including split-prone numbers', () => {
  const raw = '甲'.repeat(355) + '123,456.78亿元，' + '乙'.repeat(120);
  assert.deepEqual(reviewPassages(source('https://example.org/data', raw)), [
    { text: raw, page: undefined, passageIndex: 1 },
  ]);
});
test('resolved children and appendices survive without treating numbered examples as requirements', async () => {
  const { outlineIssues } =
    await import('../src/lib/agents/search/reportAudit.ts');
  const { scopeIssue } =
    await import('../src/lib/agents/search/requestScope.ts');
  const question =
    '## 第三章 定义\n3.1 边界\n　　3.1.1 算力[[(原文)]](https://example.org)\n## 附录\n附录A：政策\n# 写作要求\n9.1 其他事项';
  const headings = ['第三章 定义', '附录'];
  const scope = {
    title: null,
    sectionCount: 2,
    headings: [
      { text: headings[0], role: 'body', children: ['3.1 边界', '3.1.1 算力'] },
      { text: headings[1], role: 'supplement', children: ['附录A：政策'] },
    ],
    tasks: [],
    challenges: [],
  };
  assert.equal(scopeIssue(scope, true, [question]), undefined);
  const check = (text) => outlineIssues(text, headings, headings, scope, false);
  const valid =
    '## 第三章 定义\n### 3.1 边界\n#### 3.1.1 算力\n按装机量统计。\n## 附录\n### 附录A：政策\n现行政策。';
  assert.deepEqual(check(valid), []);
  for (const invalid of [
    valid.replace('3.1.1', '3.2.1'),
    valid.replace('### 附录A：政策', ''),
    valid.replace('### 附录A：政策', '## 附录A：政策'),
    valid.replace('按装机量统计。', '#### 其他内容\n按装机量统计。'),
    valid.replace('按装机量统计。', ''),
  ])
    assert.ok(check(invalid).length);
});

test('a required H1 may repeat the first H2 without merging distinct numbered chapters', async () => {
  const { outlineIssues } =
    await import('../src/lib/agents/search/reportAudit.ts');
  const names = ['第一章 风险', '第二章 风险'];
  const scope = {
    title: names[0],
    sectionCount: 2,
    headings: names.map((text) => ({ text, role: 'body', children: ['C#'] })),
    tasks: [],
    challenges: [],
  };
  const first = '# 第一章 风险\n## 第一章 风险\n### C#\n样本甲[1]。';
  const last = '## 第二章 风险\n### C#\n样本乙[2]。';
  const valid = first + '\n' + last;
  assert.deepEqual(outlineIssues(valid, names, names, scope), []);
  assert.deepEqual(outlineIssues(first, [names[0]], names, scope), []);
  assert.deepEqual(outlineIssues(last, [names[1]], names, scope), []);
  for (const value of [
    valid.slice(valid.indexOf('##')),
    valid.replace('## 第一章 风险\n', ''),
    valid.replace('## 第二章 风险', '## 第一章 风险'),
    valid.replace('## 第二章 风险', '### 第二章 风险'),
    valid.replace('### C#', '### C'),
    valid.replace('### C#\n', '').replace(last, last + '\n### C#\n重复。'),
    valid
      .replace('## 第一章 风险', '## 第二章 风险')
      .replace(last, last.replace('第二章', '第一章')),
  ])
    assert.ok(outlineIssues(value, names, names, scope).length, value);
  assert.ok(outlineIssues(first, [names[0]], [names[0]], scope).length);
});

const longBrief = { ...singleSection, sections: ['结论', '业务', '风险'] };
const longSources = [
  source(
    'https://example.org/power',
    '2026年1至9月，全国交易电量58536亿千瓦时。省内交易电量45499亿千瓦时，同比增长22%；跨省跨区交易电量13037亿千瓦时，同比增长9.1%。',
  ),
];
const figure = {
  groupIndex: 2,
  title: '2026年1—9月各范围交易电量',
  metric: '交易电量',
  unit: '亿千瓦时',
  type: 'bar',
  points: ['省内', '跨省跨区'].map((label, i) => ({
    label,
    value: [45499, 13037][i],
    sourceIndex: 1,
    passageIndex: 1,
  })),
};
const decision = { notes: ['不能直接推断利润。'], edits: [], blockers: [] };
function editorialRequest(decide, { skip = false, omit = false } = {}) {
  let calls = 0;
  let drafts = 0;
  const request = input(
    {
      async generateObject({ messages, schema }) {
        if (schema.shape.checkedFigures)
          return {
            checkedFigures: [
              {
                index: 1,
                supported: true,
                points: figure.points.map((p) => ({
                  quote: longSources[0].content,
                  value: p.value,
                })),
              },
              { index: 2, supported: false, points: [] },
            ],
          };
        if (!calls++) return noForecast();
        if (!skip && calls === 2)
          return { figures: [figure, { ...figure, unit: '亿元' }] };
        const { manuscript } = JSON.parse(messages[1].content);
        assert.ok(
          manuscript.some((m) => m.text === '## 结论') &&
            manuscript.some((m) => m.text === '## 风险'),
        );
        return decide(manuscript);
      },
      async *streamText({ messages }) {
        const prompt = messages[0].content;
        if (!drafts++) {
          yield { contentChunk: '## 结论\n\n交易扩容必然增利[1]。' };
          return;
        }
        assert.ok(prompt.includes('交易扩容必然增利'));
        assert.equal(prompt.includes('[[VANE_FIGURE_A]]'), !skip);
        yield {
          contentChunk:
            '## 业务\n\n各区域交易量有差异[1]。\n\n' +
            (skip || omit ? '' : '[[VANE_FIGURE_A]]\n\n') +
            '## 风险\n\n仍需核对利润[1]。',
        };
      },
    },
    'quality',
  );
  request.reviewFigures = !skip;
  request.disputes = ['999亿元'];
  request.decision = { textOnly: skip };
  request.followUp = skip ? '纯文本行业研究报告' : '行业研究报告';
  request.config.deepResearch = true;
  return request;
}

test('the final editor reads saved Markdown and releases a verified revision with a checked chart exactly once', async () => {
  const dir = join(root, 'data', 'reports');
  const old = new Set(existsSync(dir) ? readdirSync(dir) : []);
  let reviews = 0;
  const request = editorialRequest((lines) => {
    const original = lines.find((l) => l.text.includes('必然'));
    if (!reviews++) {
      assert.ok(original.editable);
      assert.ok(lines.some((l) => l.text.includes('"series"') && !l.editable));
      return {
        ...decision,
        edits: [
          {
            line: original.line,
            reason: '混淆电量与利润',
            replacement: '交易扩容与利润不可等同[1]。',
          },
        ],
      };
    }
    assert.equal(original, undefined);
    return decision;
  });
  const chunks = await Array.fromAsync(
    writeReport(request, longSources, longBrief),
  );
  assert.equal(chunks.length, 1);
  assert.equal(reviews, 2);
  const [{ contentChunk, additionalInfo }] = chunks;
  assert.match(contentChunk, /不可等同/);
  assert.equal(contentChunk.match(/\x60{3}echart/g).length, 1);
  assert.doesNotMatch(contentChunk, /VANE_|必然/);
  assert.match(additionalInfo.reportReview, /未使用候选图/);
  assert.match(additionalInfo.reportReview, /混淆电量与利润/);
  const location = join(
    dir,
    readdirSync(dir).find((s) => !old.has(s)),
  );
  assert.equal(
    readFileSync(join(location, 'report.md'), 'utf8'),
    reportMarkdown(contentChunk, longSources),
  );
  assert.deepEqual(
    readdirSync(location).filter((n) => n.endsWith('.md')),
    ['report.md'],
  );
  assert.match(additionalInfo.reportReview, /终审通过/);
  assert.equal(
    JSON.parse(readFileSync(join(location, 'manifest.json'))).status,
    'completed',
  );
});

test('missing figure markers, editorial blockers and unsupported or structural revisions release no partial draft', async () => {
  for (const request of [
    editorialRequest(() => decision, { omit: true }),
    editorialRequest(() => ({ ...decision, blockers: ['期间不可比'] })),
    ...['销售额999亿元[1]。', '## 篡改标题', '抹去原引注。'].map(
      (replacement) =>
        editorialRequest((lines) => ({
          ...decision,
          edits: [
            {
              line: lines.find((l) => l.editable).line,
              reason: '示例',
              replacement,
            },
          ],
        })),
    ),
  ]) {
    await assert.rejects(
      writeReport(request, longSources, longBrief).next(),
      /Report verification failed|Invalid research plan/,
    );
  }
  const text = await joined(
    writeReport(
      editorialRequest(() => decision, { skip: true }),
      longSources,
      longBrief,
    ),
  );
  assert.doesNotMatch(text, /echart|VANE_FIGURE/);
});

test('the complete editor sees the retained financial paragraph and can still block release after an omission', async () => {
  const sources = [
    source(
      'https://example.org/report.pdf',
      '[PDF 第 4 页]\n营业收入   123,456.70   120,000.00\n公司提供工业软件服务，验收后计费。',
    ),
  ];
  const assertion =
    '甲公司2025年集团营业收入为123,456.70元 [1]（PDF 第 4 页）。';
  const kept =
    '公司披露其工业软件业务在验收后开始计费 [1]（PDF 第 4 页）。经营层需按不同客户说明项目交付的实际节奏，单独披露存量客户续约率和净回款情况。';
  const checks =
    '把合同按验收年份和产品类型分开，逐项比较客户回款和实际成本。' +
    '对交付进度相近的项目，应核对合同里的验收标准是否相同。即使实施周期相似，验收依赖客户系统切换的项目也可能更晚开始计费。' +
    '如果验收完成后付款仍延迟，应检查账期、回款安排和客户预算，再判断影响来自交付还是结算。' +
    '按签约年度汇总无法排除不同批次集中上线的影响，若用当年合同额估算回款，可能将次年才开始计费的合同一并计入。' +
    '续约业务也须另行观察，客户减少新增采购与取消已部署服务对未来回款的影响并不相同。' +
    '对既有客户，需要把到期未续的项目和继续服务却延迟付款的项目拆开，对照服务期间、开票时间及付款记录。' +
    '若回款只是随验收顺延且实际成本未增加，短期资金安排会受影响，项目的长期经济性却未必恶化。若项目需要追加大量实施工时，风险会从收款时点扩展到履约成本。';
  for (const block of [false, true]) {
    let drafts = 0,
      editors = 0;
    const request = input(
      {
        async generateObject({ schema, messages }) {
          if (schema.shape.facts) return noForecast();
          if (schema.shape.figures) return { figures: [] };
          editors++;
          const { manuscript } = JSON.parse(messages[1].content);
          assert(manuscript.some((l) => l.text === kept));
          assert(!manuscript.some((l) => l.text.includes('123,456.70')));
          return { ...decision, blockers: block ? ['缺少经营数据'] : [] };
        },
        async *streamText() {
          yield {
            contentChunk:
              drafts++ === 0
                ? '## 结论\n\n结算取决于合同验收 [1]（PDF 第 4 页）。'
                : '## 业务\n\n' +
                  kept +
                  (drafts === 2 ? assertion : '') +
                  '\n\n## 风险\n\n' +
                  checks,
          };
        },
      },
      'quality',
    );
    request.config.deepResearch = true;
    request.disputes = ['123,456.70元'];
    const stream = writeReport(request, sources, longBrief);
    if (block) await assert.rejects(stream.next(), /verification failed/);
    else {
      const results = await Array.fromAsync(stream);
      assert.equal(results.length, 1);
      assert.doesNotMatch(results[0].contentChunk, /123,456.70/);
      assert.match(results[0].additionalInfo.reportReview, /终审通过/);
    }
    assert.equal(drafts, 3);
    assert.equal(editors, 1);
  }
});

test('a length continuation joins an exact replay once and never publishes a repeated or unfinished draft', async () => {
  const lead = '## 范围\n\n本研究仅讨论样本。';
  const overlap = '样本市场的年度销售额与实际回款不能直接等同[1]。';
  const ending = '回款还取决于账期。';
  for (const [second, finish, expected] of [
    [overlap + ending, 'stop', lead + overlap + ending],
    [lead + overlap + ending, 'stop', lead + overlap + ending],
    [ending, 'stop', lead + overlap + ending],
    [overlap, 'stop', undefined],
    [ending, 'length', undefined],
  ]) {
    let count = 0;
    const request = input({
      generateObject: async () => ({ facts: [], forecast: null }),
      async *streamText({ messages }) {
        count++;
        if (count > 1) assert.equal(messages.at(-2).content, lead + overlap);
        yield {
          contentChunk: count === 1 ? lead + overlap : second,
          additionalInfo: { finishReason: count === 1 ? 'length' : finish },
        };
      },
    });
    const stream = writeReport(request, sources, {
      ...brief,
      sections: ['范围'],
    });
    if (expected) assert.equal(await joined(stream), expected);
    else await assert.rejects(stream.next(), /generation incomplete/);
    assert.equal(count, 2);
  }
});

test('deep link-only research reads beyond the first batch and audits the actual final numbering without public searches', async () => {
  const links = Array.from(
    { length: 7 },
    (_, i) => 'https://example.org/record-' + i,
  );
  const calls = [];
  const request = input(
    {
      async generateObject({ schema, messages }) {
        if (schema.shape.sections)
          return {
            ...plan,
            sections: ['对照'],
            design: {
              method: 'empirical',
              question: '如何比较样本？',
              scope: '仅限指定链接',
              chapters: [
                {
                  question: '样本是否一致？',
                  comparison: '同期样本',
                  alternative: '抽样差异',
                  evidence: '试验记录',
                  query: '样本',
                },
              ],
            },
          };
        assert.ok(schema.shape.coverage);
        assert.ok(!schema.shape.queries);
        const [header, ...records] = messages[1].content
          .split('\n')
          .map((s) => JSON.parse(s));
        assert.deepEqual(header.searched, []);
        const final = records.find((r) => r.url === links.at(-1));
        return {
          coverage: [
            {
              sectionIndex: 1,
              sourceIndex: final.index,
              quote: final.content,
              gap: '',
            },
          ],
        };
      },
    },
    'quality',
  );
  request.config.deepResearch = true;
  request.decision = { policy: 'links', approvedLinks: links };
  request.followUp =
    '仅根据以下链接写一份样本报告 ' + [...links, links[0]].join(' ');
  const output = await researchReport(
    session,
    request,
    async (_, name, { urls }) => {
      assert.equal(name, 'scrape_url');
      calls.push(urls);
      return {
        type: 'search_results',
        results: urls.map((url) =>
          source(
            url,
            '此处记录了该组试验的样本口径及测量条件，编号为' + url.at(-1),
          ),
        ),
      };
    },
  );
  assert.deepEqual(calls, [
    links.slice(0, 3),
    links.slice(3, 6),
    links.slice(6),
  ]);
  const id = output.report.sectionEvidence[0].supporting[0].sourceIndex;
  assert.equal(output.searchFindings[id - 1].metadata.url, links.at(-1));
});

test('a single long chapter uses successive writing tasks, then streams only the checked manuscript with one review', async () => {
  const lines = [
    '## 范围\n\n本研究讨论样本范围[1]。',
    '原文记录样本市场销售额[1]。',
    '销售额不能说明回款进度[1]。',
    '尚需客户付款记录才能判断回款[1]。',
  ];
  const progress = [];
  let turns = 0;
  const request = input(
    {
      modelId: 'gpt-6.2-sol',
      generateObject: async () => ({ facts: [], forecast: null }),
      async *streamText({ messages }) {
        const i = turns++;
        assert.match(
          messages.at(-1).content,
          new RegExp('only block ' + (i + 1) + ' of 4'),
        );
        if (i)
          assert.equal(messages.at(-2).content, lines.slice(0, i).join('\n\n'));
        yield { contentChunk: lines[i] };
      },
    },
    'quality',
  );
  request.config.deepResearch = true;
  request.decision = {
    writing: { split: true, target: 10000 },
    textOnly: true,
  };
  request.followUp = '写一万字，分块写作，纯文字';
  request.onReportProgress = (s) => progress.push(s);
  const report = {
    intent: intent(request.decision),
    analysis: fixtureBrief(sources, { sections: ['范围'] }, request.decision)
      .analysis,
    sections: ['范围'],
    forecastRequested: false,
    limitations: [],
  };
  const stream = prepareAnswer(
    request,
    { searchFindings: sources, report, findings: [] },
    [],
  ).answerStream;
  const chunks = await Array.fromAsync(stream);
  assert.equal(turns, 4);
  assert.deepEqual(
    progress.filter((p) => p.stage === 'draft').map((p) => p.block),
    [1, 2, 3, 4],
  );
  assert.equal(chunks.map((p) => p.contentChunk).join(''), lines.join('\n\n'));
  assert.ok(chunks.at(-1).additionalInfo.reportReview);
  assert.deepEqual(
    sectionGroups({ ...report, sections: ['一', '二', '三', '四'] }, request),
    [['一'], ['二'], ['三'], ['四']],
  );
  assert.equal(
    sectionGroups(
      { ...report, sections: Array.from({ length: 22 }, (_, i) => String(i)) },
      request,
    ).length,
    11,
  );
});

test('selected models can finish a second length stop without losing or replaying text', async () => {
  let i = 0;
  const pieces = [
    '## 范围\n\n证据只涵盖样本市场[1]。',
    '销售额不能说明回款[1]。',
    '仍需实际到账记录。',
  ];
  const request = input({
    modelId: 'gpt-6.2-sol',
    generateObject: async () => ({ facts: [], forecast: null }),
    async *streamText({ messages }) {
      if (i > 0)
        assert.equal(messages.at(-2).content, pieces.slice(0, i).join(''));
      yield {
        contentChunk: pieces[i++],
        additionalInfo: { finishReason: i < pieces.length ? 'length' : 'stop' },
      };
    },
  });
  assert.equal(
    await joined(
      writeReport(request, sources, { ...brief, sections: ['范围'] }),
    ),
    pieces.join(''),
  );
  assert.equal(i, 3);
});

test('a failed quantity protocol can request one new draft but cannot release an identical or unverified revision', async () => {
  for (const report of [true, false])
    for (const mode of ['correct', 'unchanged', 'invalid', 'network']) {
      let drafts = 0,
        attempts = 0;
      const prefix = report ? '## 证据\n' : '';
      const invalid = prefix + '上年销售额不明[1]。';
      const corrected = prefix + '样本市场口径以原文为准[1]。';
      const request = input({
        async generateObject({ schema, messages }) {
          if (!schema.shape.checkedLines) return noForecast();
          attempts++;
          if (mode === 'network') throw new Error('provider timeout');
          if (attempts === 2) assert.equal(messages.at(-2).role, 'assistant');
          const review = checked(messages);
          if (attempts <= 2 || mode === 'invalid')
            review.problems = [
              { line: 1, quote: 'not in this draft', reason: 'missing source' },
            ];
          return review;
        },
        async *streamText({ messages }) {
          drafts++;
          if (drafts === 2)
            assert.match(
              messages.at(-1).content,
              /failed independent quantity verification/,
            );
          yield {
            contentChunk:
              drafts === 1 || mode === 'unchanged' ? invalid : corrected,
          };
        },
      });
      request.reviewQuantities = true;
      const stream = report
        ? writeReport(request, sources, singleSection)
        : prepareAnswer(request, { searchFindings: sources, findings: [] })
            .answerStream;
      if (mode === 'correct') {
        assert.equal(await joined(stream), corrected);
        assert.ok(attempts >= 3);
      } else {
        await assert.rejects(
          stream.next(),
          mode === 'network' ? /provider timeout/ : /Invalid research plan/,
        );
        assert.equal(attempts, { unchanged: 2, invalid: 4, network: 1 }[mode]);
      }
      assert.equal(drafts, mode === 'network' ? 1 : 2);
    }
});

test('a cutoff between the sentence and its citation is joined before checking the final text', async () => {
  let attempts = 0;
  const request = input({
    generateObject: noForecast,
    async *streamText() {
      yield ++attempts === 1
        ? {
            contentChunk: '## 证据\n销售额100亿元。',
            additionalInfo: { finishReason: 'max_output_tokens' },
          }
        : {
            contentChunk: '[1] 次年未作预测。',
            additionalInfo: { finishReason: 'stop' },
          };
    },
  });
  assert.equal(
    await joined(writeReport(request, sources, singleSection)),
    '## 证据\n销售额100亿元[1]。 次年未作预测。',
  );
  assert.equal(attempts, 2);
});

test('ordinary answers cannot resubmit a disputed amount unchanged to obtain a different verdict', async () => {
  let drafts = 0,
    audits = 0;
  const request = input({
    async generateObject({ messages }) {
      return checked(messages, audits++ === 0 ? ['120亿元'] : []);
    },
    async *streamText() {
      yield {
        contentChunk: drafts++ ? ' 销售额120亿元。[1] ' : '销售额120亿元[1]。',
      };
    },
  });
  request.reviewQuantities = true;
  const answer = prepareAnswer(request, {
    searchFindings: sources,
    findings: [],
  }).answerStream;
  await assert.rejects(answer.next(), /Answer verification failed/);
  assert.equal(audits, 1);
  assert.equal(drafts, 2);
});
