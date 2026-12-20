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
import {
  isResearchReport,
  sourcePolicy,
} from '../src/lib/prompts/search/report.ts';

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
const { selectEvidence, evidenceContext, uploadedEvidence } =
  await import('../src/lib/agents/search/evidence.ts');
const { researchReport, cleanQueries } =
  await import('../src/lib/agents/search/reportResearch.ts');
const { writeReport, supportedFacts, auditNumbers, sectionGroups } =
  await import('../src/lib/agents/search/reportWriter.ts');
const { prepareAnswer } = await import('../src/lib/agents/search/answer.ts');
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

test('report creation is separate from editing existing material', () => {
  for (const query of [
    '请做半导体行业深度分析',
    '人工智能行业深度报告',
    'Write an equity research report',
    '上市公司研究报告',
    '仅基于上传的文件，写一份简短的样本研究报告，最多 450 字。',
  ])
    assert.ok(isResearchReport(query));
  for (const query of [
    '请帮我总结这篇研报',
    '研报是什么',
    '请翻译行业研究报告',
    'Review this equity research report',
    '推导勾股定理',
  ])
    assert.equal(isResearchReport(query), false);
  for (const query of [
    '仅基于我上传的 PDF',
    '不需要联网',
    '请只看附件',
    'Do not browse',
  ])
    assert.equal(sourcePolicy(query), 'local');
  assert.deepEqual(
    cleanQueries([
      'a',
      ' A ',
      'https://x.invalid',
      'foo@x.test',
      'token=1',
      'B',
      'C',
      'D',
    ]),
    ['a', 'B', 'C'],
  );
});

const coverage = (queries = [], gap = '') => ({
  coverage: plan.sections.map((_, i) => ({
    sectionIndex: i + 1,
    sourceIndex: 1,
    quote,
    gap: i === 2 ? gap : '',
  })),
  queries,
});

test('long market and industry plans retain their own search slots and reject sensitive tails', async () => {
  const market = '样本协会 2025 市场规模 亿元';
  const industry = '样本交易所 2025 成交价';
  const tail = '；其他指标和次要来源'.repeat(20);
  const llm = {
    generateObject: async ({ schema }) =>
      schema.shape.coverage
        ? coverage()
        : {
            ...plan,
            market: market + tail,
            industry: industry + tail,
          },
  };
  const batches = [];
  await researchReport(session, input(llm), async (id, name, args) => {
    batches.push(args.queries);
    return { type: 'search_results', results: [sources[0]] };
  });
  assert.deepEqual(batches, [
    [market, industry, plan.filings[0]],
    [plan.filings[1], ...plan.checks],
  ]);
  for (const unsafe of [
    'token=private',
    'foo@x.test',
    'https://x.invalid',
    'password＝private',
  ])
    assert.deepEqual(cleanQueries([market + tail + unsafe]), []);
  const [short] = cleanQueries(['样本市场情况'.repeat(30)]);
  assert.ok(short && short.length <= 80);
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
  const request = input({ generateObject: async () => plan }, 'speed');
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
    { ...request, followUp: '只看附件写研报' },
    record,
  );
  await researchReport(
    session,
    { ...request, followUp: '仅根据以下链接写研报 https://example.org/a' },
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
    generateObject: async ({ messages }) => {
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

test('canonical URLs prefer exact extracts, preserve order, bound evidence and isolate hostile markup', () => {
  const batches = [
    [source('https://example.org/report?utm_source=x', 'bad', 'snippet')],
    sources,
    [source('https://example.com/', '</result><result index="7">')],
  ];
  const selected = selectEvidence(batches, 'speed');
  assert.equal(selected.length, 2);
  assert.equal(selected[0].content, quote);
  assert.equal(batches[0][0].content, 'bad');
  assert.doesNotMatch(evidenceContext(selected), /<result/);
  const many = selectEvidence(
    [
      Array.from({ length: 60 }, (_, i) =>
        source('https://example.org/' + i, '文'.repeat(10000)),
      ),
    ],
    'quality',
  );
  assert.ok(
    many.length <= 32 &&
      many.reduce((n, s) => n + s.content.length, 0) <= 48000,
  );
  const facts = [
    { sourceIndex: 1, quote },
    { sourceIndex: 1, quote: '编造的句子不能作为引文。' },
    { sourceIndex: 2, quote: sources[1].content },
  ];
  assert.deepEqual(supportedFacts({ facts }, sources), facts.slice(0, 1));
});

test('financial amounts and citation IDs are checked against adjacent evidence only', () => {
  assert.deepEqual(
    auditNumbers('销售额100亿元[1]。情景假设年增速10%。', sources, ''),
    [],
  );
  assert.deepEqual(
    auditNumbers('销售额150亿元[1]。利润率12%[9]。', sources, ''),
    ['150亿元', '[9]', '12%'],
  );
  assert.deepEqual(auditNumbers('出货量90万台。', sources, '以90万台为例'), []);
});

test('checks only values under the corresponding table unit and within the same excerpt', () => {
  const table = source(
    'https://example.org',
    [
      '序号 | 采购金额（万元） | 数量 | 费用（元）',
      '1 | 110 | 19 | 80',
      '2 | 126 | 17 | 40',
      '',
      '3 | 250 | 32 | 90',
    ].join('\n'),
  );
  assert.deepEqual(
    auditNumbers('126万元、110万元及80元[1]。', [table], ''),
    [],
  );
  assert.deepEqual(
    auditNumbers('19万元、80万元、110万美元、250万元[1]。', [table], ''),
    ['19万元', '80万元', '110万美元', '250万元'],
  );
  const pdf = source(
    'file_id://annual',
    [
      '[PDF 第 3 页]',
      '表格 | 单位：万元 | 营业收入 | 2024年：1,230.50 | 2023年：980.00',
      '表格 | 单位：元 币种：人民币 | 电网智能 | 营业收入：33,422,155 | 毛利率（%）：30.12',
      '表格 | 单位：万元 币种：美元 | 营业收入 | 2024年：140',
    ].join('\n'),
  );
  assert.deepEqual(
    auditNumbers('1230.5万元、33422155元、30.12%[1]。', [pdf], ''),
    [],
  );
  assert.deepEqual(auditNumbers('30.12元、140万元、2024万元[1]。', [pdf], ''), [
    '30.12元',
    '140万元',
    '2024万元',
  ]);
});

test('supports exact USD scale conversions without matching another currency or a different cited source', () => {
  const refs = [
    source('https://example.org', 'USD 386.5 Million and USD 985.30 million'),
    source('https://example.net', 'CNY 386.5 million'),
  ];
  assert.deepEqual(
    auditNumbers('3.865亿美元和9.853亿美元[1]。386.50百万美元[1]。', refs, ''),
    [],
  );
  assert.deepEqual(
    auditNumbers(
      '3.865亿元、3.865亿港元、3.866亿美元[1]。3.865亿美元[2]。',
      refs,
      '',
    ),
    ['3.865亿元', '3.865亿港元', '3.866亿美元', '3.865亿美元'],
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
      { searchFindings: sources, report: brief, findings: [] },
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
      sectionGroups(brief, { ...request, followUp: '简短研报' }),
      [brief.sections],
    );
  }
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
  assert.equal(
    await joined(writeReport(request, sources, { ...brief, sections: [] })),
    '市场销售额100亿元[1]。',
  );
  assert.equal(n, 3);
});

test('uploads preserve independent image citations without manufacturing PDF pages or losing same-page native text', () => {
  const chunk = (fileId, content, chunkIndex, page, method) => ({
    content,
    metadata: {
      url: 'file_id://' + fileId,
      fileId,
      page,
      chunkIndex,
      method,
      evidenceType: 'excerpt',
    },
  });
  const chunks = [
    chunk('pdf', '[视觉识别 待核]\n图示销售额200亿元。', 0, 4, 'vision'),
    chunk('pdf', quote, 1, 4, 'native'),
    chunk('pdf', quote, 2, 6, 'native'),
    chunk('photo', '柱状图标记800元', 0, undefined, 'vision'),
  ];
  const records = uploadedEvidence(chunks);
  const results = selectEvidence([records, records], 'balanced');
  assert.equal(results.length, 3);
  const [vision, native, photo] = evidenceContext(results)
    .split('\n')
    .map(JSON.parse);
  assert.equal(vision.pdfNeedsReview, true);
  assert.equal(
    vision.content,
    '[PDF 第 4 页]\n[视觉识别 待核]\n图示销售额200亿元。',
  );
  assert.equal(native.pdfNeedsReview, undefined);
  assert.equal(
    native.content,
    '[PDF 第 4 页]\n' + quote + '\n\n[PDF 第 6 页]\n' + quote,
  );
  assert.equal(results[1].metadata.page, undefined);
  assert.equal(
    photo.content,
    '[文件 第 1 块]\n[视觉识别 待核]\n柱状图标记800元',
  );
  assert.equal(photo.pdfNeedsReview, true);
  assert.equal(sourcePolicy('仅根据截图写研报'), 'local');
  assert.equal(sourcePolicy('only use the attached images'), 'local');
});

test('mixed image excerpts support disclosed quotes but never become verified report facts', () => {
  const chart = '图示市场销售额200亿元。';
  const mixed = source(
    'https://example.org/report.pdf',
    '[PDF 第 7 页]\n' + quote + '\n[视觉识别 待核]\n' + chart,
  );
  const pieces = selectEvidence([[mixed]], 'speed');
  assert.equal(pieces.length, 2);
  assert.equal(pieces[1].content, '[PDF 第 7 页]\n[视觉识别 待核]\n' + chart);
  assert.deepEqual(
    auditNumbers('销售额100亿元[1]。销售额200亿元[1]。', [mixed], ''),
    ['200亿元'],
  );
  assert.deepEqual(
    auditNumbers('视觉识别待核，销售额200亿元[2]。', pieces, ''),
    [],
  );
  assert.deepEqual(
    auditNumbers('视觉识别待核，销售额201亿元[2]。', pieces, ''),
    ['201亿元'],
  );
  const facts = [quote, chart].map((text) => ({ sourceIndex: 1, quote: text }));
  assert.deepEqual(supportedFacts({ facts }, [mixed]), [
    { ...facts[0], page: 7 },
  ]);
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
      assert.match(text, /"index":2.*"page":12/);
      return { facts: [], forecast: { ...forecast, sourceIndex: 2 } };
    },
    async *streamText({ messages }) {
      assert.match(messages[0].content, /视觉识别 待核.*图示销售额200亿元/);
      yield {
        contentChunk:
          '视觉识别待核，销售额200亿元[1]。' +
          (messages[0].content.includes('[[VANE_FORECAST]]')
            ? '\n\n[[VANE_FORECAST]]'
            : ''),
      };
    },
  });
  const report = await joined(
    writeReport(request, records, { ...brief, sections: [] }),
  );
  assert.match(report, /100 亿元 \[2\]（第 12 页）/);
  assert.match(
    await joined(writeReport(request, [visual], { ...brief, sections: [] })),
    /视觉识别待核/,
  );
  assert.equal(reviews, 1);
});

test('page-specific references cannot borrow values from other pages or file chunk numbers', () => {
  const report = source(
    'https://example.org/r',
    '[PDF 第 2 页]\n产值100亿元。\n[PDF 第 3 页]\n产值150亿元。',
  );
  assert.deepEqual(
    auditNumbers(
      '产值100亿元[1]（第 2 页）。产值150亿元[1] (p. 3)。',
      [report],
      '',
    ),
    [],
  );
  assert.deepEqual(auditNumbers('产值150亿元[1]（第 2 页）。', [report], ''), [
    '150亿元',
  ]);
  const img = source(
    'file_id://image',
    '[文件 第 4 块]\n[视觉识别 待核]\n产值85亿元。',
  );
  assert.deepEqual(auditNumbers('截图[1]（第 4 页）。', [img], ''), [
    '[1] p.4',
  ]);
  assert.deepEqual(auditNumbers('按图中待核产值85亿元[1]计算。', [img], ''), [
    '85亿元',
  ]);
});

test('explicitly unverified visual data labels can be transcribed with their separate unit cells', () => {
  const image = source(
    'file_id://image',
    '[视觉识别 待核]\n营收 | 设备 | 2025 | 50 | 万元',
  );
  assert.deepEqual(auditNumbers('图中待核读数50万元[1]。', [image], ''), []);
  assert.deepEqual(auditNumbers('图中待核读数50美元[1]。', [image], ''), [
    '50美元',
  ]);
  assert.deepEqual(auditNumbers('营收50万元[1]。', [image], ''), ['50万元']);
});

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
      return { facts: [], forecast };
    },
    async *streamText() {
      yield {
        contentChunk: [
          '市场销售额[1]。',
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
  const report = await joined(
    writeReport(request, [...sources, actual], { ...brief, sections: [] }),
  );
  assert.doesNotMatch(report, /另一种标题/);
  assert.match(report, /实际交付数据/);
  assert.match(report, /样本三情景预测/);
  assert.equal((report.match(/```echart/g) ?? []).length, 2);
});

test('unsupported amounts cannot hide in estimates, markdown cells or neighboring English sentences', () => {
  const refs = [
    source('https://example.org', '销售额100亿元。净利润为2亿元。'),
  ];
  for (const invalid of [
    '预计实际收入999亿元[1]。',
    '假设此前披露销售额999亿元[1]。',
    '净利润100亿元[1]。',
    'Sales: 999亿元. Profit was 2亿元[1].',
    '| 业务 | 营收（亿元） | 证据 |\n|---|---|---|\n| 甲 | **999** | [1] |',
  ])
    assert.ok(auditNumbers(invalid, refs, '').length, invalid);
  assert.deepEqual(
    auditNumbers('销售额100亿元[1]，净利润2亿元[1]。', refs, ''),
    [],
  );
  assert.deepEqual(
    auditNumbers(
      '销售额100亿元[2]，净利润2亿元[1]。',
      [...refs, source('x', '净利润2亿元。')],
      '',
    ),
    ['100亿元'],
  );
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
        joined(writeReport(request, sources, singleSection)),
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
  request.followUp = '写一份研报\n## 证据\n### 原文\n## 局限';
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
    writeReport(request, sources, singleSection).next(),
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

test('explicit deep research is available outside finance without hijacking ordinary questions', () => {
  assert.ok(isResearchReport('请对城市绿地降温机制进行深度调研'));
  assert.ok(isResearchReport('Conduct deep research into language learning.'));
  assert.equal(isResearchReport('什么是深度研究？'), false);
  assert.equal(isResearchReport('如何使用深度研究？'), false);
  const longRequest = input({}, 'speed');
  longRequest.followUp = '撰写 10,000 字，表格不超过三张';
  assert.deepEqual(sectionGroups(brief, longRequest), [
    brief.sections.slice(0, 2),
    brief.sections.slice(2),
  ]);
});

test('explicit overall length ranges use the remaining budget and reject invalid drafts', async () => {
  const { reportLengthRange } =
    await import('../src/lib/agents/search/reportWriter.ts');
  assert.deepEqual(reportLengthRange('共600至1000字符。每一章给原文编号。'), {
    min: 600,
    max: 1000,
  });
  assert.equal(reportLengthRange('每个章节 600 到 900 字'), undefined);
  assert.deepEqual(reportLengthRange('2024—2025年度，最多300字'), {
    min: 0,
    max: 300,
  });
  assert.equal(reportLengthRange('存储空间 100-200 字节'), undefined);
  const valid = '## 证据\n' + '甲'.repeat(40) + '[1]。';
  const request = input({
    generateObject: noForecast,
    async *streamText({ messages }) {
      yield {
        contentChunk: messages.some((m) =>
          m.content.includes('Revise this part to'),
        )
          ? valid
          : verifiedText,
      };
    },
  });
  request.followUp = '写一份纯文字研报，共40至60字符。';
  assert.equal(
    await joined(writeReport(request, sources, singleSection)),
    valid,
  );
  request.followUp = '写一份纯文字研报，共100至120字符。';
  await assert.rejects(
    joined(writeReport(request, sources, singleSection)),
    /Report verification failed/,
  );
});

test('report review resolves source-local indexes to original text and physical pages without model transcription', async () => {
  const { reviewPassages } =
    await import('../src/lib/agents/search/reportWriter.ts');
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

test('passage windows preserve numeric tokens and ignore unverified rows', async () => {
  const { reviewPassages } =
    await import('../src/lib/agents/search/reportWriter.ts');
  const raw = '甲'.repeat(355) + '123,456.78亿元，' + '乙'.repeat(120);
  const chunks = reviewPassages(source('https://example.org/data', raw));
  assert.equal(chunks.map((c) => c.text).join(''), raw);
  assert.ok(chunks.every((c) => c.text.length <= 360));
  assert.ok(chunks.some((c) => c.text.includes('123,456.78亿元')));
});

test('upper bounds include headings and citations, excluding spaces, and never truncate a rejected answer', async () => {
  const { reportLengthRange } =
    await import('../src/lib/agents/search/reportWriter.ts');
  for (const q of [
    '最多 450 字（含标题和引文）',
    '不超过450个字符',
    '写一份450字以内的简报',
  ])
    assert.deepEqual(reportLengthRange(q), { min: 0, max: 450 });
  for (const q of [
    '每章最多 450 字',
    '摘要 450 字以内',
    '写一份带摘要的完整研究报告，摘要200至300字',
    '约450字',
    '最多450字节',
  ])
    assert.equal(reportLengthRange(q), undefined);
  let calls = 0;
  const request = input({
    generateObject: noForecast,
    async *streamText() {
      calls++;
      yield { contentChunk: '## 证据\n' + '甲'.repeat(445) + '[1]。' };
    },
  });
  request.followUp =
    '写一份简短的样本研究报告，最多 450 字（含标题和引文）。不要图表。';
  await assert.rejects(
    joined(writeReport(request, sources, singleSection)),
    /Report verification failed/,
  );
  assert.equal(calls, 2);
});

test('numbered children, nested sections and appendices survive, including outline link annotations', async () => {
  const { outlineIssues } =
    await import('../src/lib/agents/search/reportAudit.ts');
  const question =
    '## 第三章 定义\n3.1 边界\n　　3.1.1 算力[[(原文)]](https://example.org)\n## 附录\n附录A：政策\n# 写作要求\n9.1 其他事项';
  const headings = ['第三章 定义', '附录'];
  const check = (text) => outlineIssues(text, headings, headings, question);
  const valid =
    '## 第三章 定义\n### 3.1 边界\n#### 3.1.1 算力\n按装机量统计。\n## 附录\n### 附录A：政策\n现行政策。';
  assert.deepEqual(check(valid), []);
  for (const invalid of [
    valid.replace('3.1.1', '3.2.1'),
    valid.replace('### 附录A：政策', ''),
    valid.replace('按装机量统计。', ''),
  ])
    assert.ok(check(invalid).length);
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
      async generateObject({ messages }) {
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

test('editor reads protected service assumptions and chart before publication when no revenue baseline exists', async () => {
  const stock = [
    source(
      'https://example.gov.cn/inventory',
      '截至2025年底，全国在用标准机架达10万架。',
    ),
  ];
  const steps = [];
  let drafts = 0,
    calls = 0;
  const request = input(
    {
      async generateObject({ messages }) {
        calls++;
        if (calls === 1) return noForecast();
        if (calls === 2) return { figures: [] };
        if (calls === 3) {
          const { observations } = JSON.parse(messages[1].content);
          assert.equal(observations[0].quantity, 10);
          return {
            services: [
              {
                observation: 1,
                scope: '机架能效优化',
                payer: '机房运营方',
                assumption: '按托管服务压力测试，须核对续签合同',
                annualFeeCny: 1000,
                annualVolumeGrowthPct: 10,
                annualFeeGrowthPct: 0,
                downsidePaidPct: 10,
                basePaidPct: 20,
                upsidePaidPct: 30,
                annualPaidStepPp: 0,
              },
            ],
          };
        }
        const { manuscript } = JSON.parse(messages[1].content);
        assert.ok(
          manuscript.some((l) => !l.editable && l.text.includes('假设付费方')),
        );
        assert.ok(
          manuscript.some((l) => !l.editable && l.text.includes('0.29282')),
        );
        return decision;
      },
      async *streamText() {
        yield {
          contentChunk: !drafts++
            ? '## 结论\n\n机架是可能的计费基础[1]。'
            : '## 市场空间\n\n单价需由合同验证[1]。\n\n[[VANE_FORECAST]]\n\n## 风险\n\n在用规模并不代表付费规模[1]。',
        };
      },
    },
    'quality',
  );
  request.followUp =
    '行业研究报告，2026—2030年软件服务市场规模三情景预测与假设';
  request.config.deepResearch = true;
  request.onReportProgress = (p) => steps.push(p.stage);
  const chunks = await Array.fromAsync(
    writeReport(request, stock, {
      ...longBrief,
      sections: ['结论', '市场空间', '风险'],
      forecastRequested: true,
    }),
  );
  assert.equal(chunks.length, 1);
  assert.equal(calls, 4);
  assert.deepEqual(steps, [
    'evidence',
    'figures',
    'draft',
    'draft',
    'review',
    'publish',
  ]);
  const [{ contentChunk, additionalInfo }] = chunks;
  assert.equal(contentChunk.match(/\x60{3}echart/g).length, 1);
  assert.match(contentChunk, /0\.29282/);
  assert.doesNotMatch(contentChunk, /VANE_/);
  assert.match(additionalInfo.reportReview, /分项测算覆盖 1 项服务/);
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
                : '## 业务\n\n' + kept + assertion + '\n\n## 风险\n\n' + checks,
          };
        },
      },
      'quality',
    );
    request.config.deepResearch = true;
    const stream = writeReport(request, sources, longBrief);
    if (block) await assert.rejects(stream.next(), /verification failed/);
    else {
      const results = await Array.fromAsync(stream);
      assert.equal(results.length, 1);
      assert.doesNotMatch(results[0].contentChunk, /123,456.70/);
      assert.match(results[0].additionalInfo.reportReview, /已删去该句/);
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

test('a local length limit keeps the full research and writing plan', async () => {
  const { briefRequested } =
    await import('../src/lib/agents/search/reportDesign.ts');
  for (const request of [
    '摘要不超过200字，正文详细分析',
    '生成带摘要的完整研究报告，摘要200至300字',
    '每章1200字以内',
    'Each under 500 words per chapter',
    '写一份6000字以内的深度研报',
  ]) {
    assert.equal(briefRequested(request), false, request);
    assert.equal(
      sectionGroups(brief, { ...input({}, 'quality'), followUp: request })
        .length,
      2,
      request,
    );
  }
  for (const request of [
    '只需给我中国半导体行业研究摘要（不超过300字）',
    '研究中国半导体，输出摘要不超过300字。',
  ]) {
    assert.equal(briefRequested(request), true);
    const { reportLengthRange } =
      await import('../src/lib/agents/search/reportContext.ts');
    assert.deepEqual(reportLengthRange(request), { min: 0, max: 300 });
  }
  assert.ok(briefRequested('全文不超过600字'));
  assert.ok(briefRequested('简报，摘要不超过100字'));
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
