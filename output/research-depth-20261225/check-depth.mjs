// Vane 72ca3cb 的离线对照。默认只使用合成输入，--archives 可另读四次本地实验。
// 从仓库根目录用 Node 24 执行。无需模型和搜索服务，不写入历史记录。
import { registerHooks } from 'node:module';
import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const src = new URL('../../apps/web/src/', import.meta.url);
const hooks = registerHooks({
  resolve(s, c, next) {
    if (s.startsWith('@/'))
      return next(new URL(s.slice(2) + '.ts', src).href, c);
    if (
      s.startsWith('./') &&
      !s.endsWith('.ts') &&
      c.parentURL?.includes('/lib/agents/search/')
    )
      return next(s + '.ts', c);
    return next(s, c);
  },
});
const load = (name) =>
  import(new URL('lib/agents/search/' + name + '.ts', src));
const { researchReport } = await load('reportResearch');
const { sectionGroups } = await load('reportWriter');
const { developmentIssues } = await load('reportEditor');
const { auditProse, chapterLines, narrativeScope } = await load('reportProse');
const { briefRequested, hasLengthRequest } = await load('reportDesign');
const { reportFormat } = await load('reportContext');
const { noCalculation } = await load('reportChange');
const { financialResearch } = await load('financialResearch');
const { insertComparisons, planComparisons } = await load('reportComparisons');
const { selectEvidence } = await load('evidence');
hooks.deregister();

const sections = Array.from(
  { length: 8 },
  (_, i) => '地区' + (i + 1) + '的气温变化',
);
const input = (followUp) => ({
  followUp,
  chatHistory: [],
  config: {
    mode: 'quality',
    deepResearch: true,
    sources: ['web', 'academic'],
    fileIds: [],
    systemInstructions: '',
  },
});
const sectionRows = sections.map((section) => ({
  section,
  gap: '',
  supporting: [],
  counter: [],
}));
const sample = sections
  .map((s) => '## ' + s + '\n观测结果仍不足以识别树荫的净效应[1]。')
  .join('\n\n');
const chapters = chapterLines(sample, sectionRows);
const prompts = [
  '',
  '，不要简要总结',
  '，先用一句话概括结论，再详细分析',
  '，附300字摘要',
  '，写一万字',
  '，只写一页简报',
];
const writing = prompts.map((suffix) => {
  const query = input('请深入研究城市路树的降温效果' + suffix);
  const request = reportFormat(query, []);
  return {
    suffix,
    brief: briefRequested(request),
    length: hasLengthRequest(request),
    groups: sectionGroups({ sections }, { ...query, followUp: request }).length,
    bridge: narrativeScope(chapters, request).bridge,
    thinChapters: developmentIssues(sample, sectionRows, request).filter((s) =>
      s.includes('Underdeveloped'),
    ).length,
  };
});

// 同一张合成表在两家公司分别出现。原文与核验页固定，仅改变问法和排列顺序。
const titles = ['甲公司现金流', '乙公司现金流'];
const sources = titles.map((t, i) => ({
  metadata: {
    evidenceType: 'excerpt',
    url: 'https://example.org/' + i + '.pdf',
  },
  content: [
    '[PDF 第 9 页]',
    t[0] + '公司2025年年度报告',
    '主要会计数据（合并口径）',
    '单位：元 币种：人民币',
    '项目   2024年度   2025年度',
    '营业收入   100.00   110.00',
    '经营活动产生的现金流量净额   8.00   ' + (i ? '9.00' : '6.00'),
  ].join('\n'),
}));
const facts = sources.map(({ content }, i) => ({
  sourceIndex: i + 1,
  sectionIndex: i + 1,
  page: 9,
  quote: content.split('\n').at(-1),
}));
const blocks = titles.map(
  (t, i) =>
    '## ' +
    t +
    '\n\n' +
    t[0] +
    '公司2025年经营活动现金流量净额为' +
    (i ? '9.00' : '6.00') +
    '元 [' +
    (i + 1) +
    ']（PDF 第 9 页）。',
);
const base = '对比两家公司经营现金流';
const calculations = [
  base,
  '写一万字，' + base,
  '摘要200字，正文完整，' + base,
  '不要泛泛而谈，' + base,
  '不限字数，' + base,
  base + '，不限字数',
  base + '，不要计算',
].map((prompt) => {
  const request = reportFormat(input(prompt), []);
  const finance = financialResearch(
    request,
    { method: 'comparison' },
    '2026-12-25',
  );
  const comparisons = planComparisons(sources, finance, titles, facts, request);
  const insert = (parts, items) =>
    insertComparisons(parts.join('\n\n'), titles, items).added.map(
      (x) => x.sourceIndex,
    );
  return {
    prompt,
    length: hasLengthRequest(request),
    prohibited: noCalculation.test(request),
    candidates: comparisons.length,
    individual: comparisons.map((x) => insert(blocks, [x]).length),
    together: insert(blocks, comparisons),
    reversed: insert([...blocks].reverse(), comparisons),
  };
});

// 同样的材料、缺口与查询提议。只改变每轮选哪一句作定位标记。
async function trace(vary, partial, suffix = '') {
  const plan = {
    topic: '城市路树',
    market: '路树 温度 记录',
    industry: '路树 风速 记录',
    sections,
    forecastRequested: false,
    filings: Array.from({ length: 6 }, (_, i) => '路树 观测原件 ' + i),
    checks: Array.from({ length: 10 }, (_, i) => '街区 风向 对照 ' + i),
    design: {
      question: '路树能否降温？',
      method: 'empirical',
      scope: '同年同街区',
      chapters: sections.map((s, i) => ({
        question: s + '如何解释？',
        comparison: '同街区无遮挡点位',
        alternative: '风向变化',
        evidence: '配对气温与风向观测',
        query: '地区 ' + (i + 1) + ' 路树 气温',
      })),
    },
  };
  const lines = Array.from({ length: 6 }, (_, k) =>
    sections.map(
      (s, i) =>
        '地区' + (i + 1) + '的路树温度记录存档副本编号为' + (k + 1) + '。',
    ),
  );
  const doc = {
    content: lines.flat().join('\n'),
    metadata: {
      title: '各地区路树温度记录清单',
      evidenceType: 'excerpt',
      url: 'https://example.org/trees',
      query: '路树 温度 记录',
    },
  };
  let turns = 0;
  const calls = [];
  const task = input('研究城市路树的降温效果' + suffix);
  task.config.llm = {
    async generateObject({ schema }) {
      if (!schema.shape.coverage) return plan;
      const row = lines[vary ? turns : 0];
      turns++;
      return {
        coverage: row.map((quote, i) => ({
          sectionIndex: i + 1,
          sourceIndex: partial && i > 0 ? 0 : 1,
          quote: partial && i > 0 ? '' : quote,
          gap: '缺少对照组的同期气温和风速，无法排除风向变化。',
        })),
        revisions: [],
        queries: [1, 2, 3].map((n) => '第' + turns + '轮 风速对照站 ' + n),
      };
    },
  };
  const { report } = await researchReport(
    { emitBlock() {} },
    task,
    async (_id, name, { queries }) => {
      calls.push({ name, queries });
      return { type: 'search_results', results: [doc] };
    },
  );
  const queries = new Set(calls.flatMap((c) => c.queries));
  const hits = (items) => items.filter((q) => queries.has(q)).length;
  return {
    vary,
    partial,
    suffix,
    web: calls.filter((c) => c.name === 'web_search').length,
    academic: calls.filter((c) => c.name === 'academic_search').length,
    queries: queries.size,
    chapterQueries: hits(plan.design.chapters.map((c) => c.query)),
    filings: hits(plan.filings),
    checks: hits(plan.checks),
    withQuotes: report.sectionEvidence.filter((s) => s.supporting.length)
      .length,
    withGaps: report.sectionEvidence.filter((s) => s.gap).length,
  };
}
const retrieval = [
  await trace(false, false),
  await trace(true, false),
  await trace(false, true),
  await trace(true, false, '，不要简要总结'),
];

// 单测正文定位模块，其他终审环节未执行。
const prose =
  '## 出货\n销量增加不能证明终端需求回升。出货增加而零售持平[1]。\n经销商补库存也会推高当期出货。若终端销量同步攀升，才支持需求回暖。';
const checks = [
  {
    line: 2,
    interpretationLine: 3,
    treatment: 'analysis',
    argument: {
      judgment: '销量增加不能证明终端需求回升',
      reason: '经销商补库存也会推高当期出货',
      challenge: '若终端销量同步攀升',
    },
  },
];
const counter = [2, 1].map((sourceIndex) => {
  const section = {
    section: '出货',
    gap: '',
    supporting: [{ sourceIndex: 1, quote: '出货增加而零售持平' }],
    counter: [{ sourceIndex, quote: '同地区库存上升，门店实际销售下滑' }],
  };
  const { status, issues, warnings } = auditProse(
    prose,
    [section],
    '行业深度研究',
    checks,
    undefined,
  );
  return { sourceIndex, status, issues, warnings };
});

// 初摘相同，只有缓存末段不同。模拟外部检索始终能提供实测，统计补查是否真的调用。
const { followupFor } = await load('reportFollowup');
const { readReportEvidence, clearOriginals } = await load(
  'researcher/actions/search/originals',
);
const observed =
  '同一路段的对照实测中，林下风速为每秒一米，无遮阴处为每秒两米。';
async function reread(tail) {
  const first = '路面观测比较了同一时段遮阴区与无遮阴区的表面温度。';
  const chapter = {
    question: '什么能证明降温？',
    comparison: '同一街区',
    alternative: '风向不同',
    evidence: '传感器风速对照',
    query: '公园 降温',
  };
  const plan = {
    sections: ['路面温度'],
    topic: '路树',
    market: '道路 温度',
    industry: '传感器 风速',
    checks: [],
    filings: [],
    forecastRequested: false,
    design: {
      question: '树荫的作用如何测量？',
      scope: '同一街区',
      method: 'empirical',
      chapters: [chapter],
    },
  };
  const job = { emitBlock() {} };
  const issue = {
    coverage: [
      { sectionIndex: 1, sourceIndex: 1, quote: first, gap: '缺少风速' },
    ],
    queries: [],
  };
  const task = input('## 路面温度\n纯文字');
  task.config.sources = ['web'];
  task.config.llm = {
    async generateObject({ schema }) {
      return schema.shape.coverage ? issue : plan;
    },
  };
  const metadata = {
    url: 'https://example.org/log',
    title: '成对观测记录',
    evidenceType: 'excerpt',
    query: '道路 温度',
  };
  const page = [
    first,
    ...Array.from(
      { length: 45 },
      (_, i) => '街区' + i + '路面观测记录。'.repeat(24),
    ),
    tail,
  ].join('\n');
  const original = await readReportEvidence(
    job,
    { content: first, metadata },
    async () => ({ title: metadata.title, content: page }),
    4000,
    '路面温度',
  );
  if (
    !original ||
    original.content.includes('风速') ||
    original.content.includes(tail)
  )
    throw Error('首摘条件不成立');
  let late = false,
    calls = 0;
  const { report, searchFindings } = await researchReport(
    job,
    task,
    async (_, name, args) => {
      if (late) calls++;
      return {
        type: 'search_results',
        results: [
          late
            ? {
                content: observed,
                metadata: {
                  ...metadata,
                  url: 'https://example.org/wind',
                  query: args.queries[0],
                },
              }
            : original,
        ],
      };
    },
  );
  late = true;
  const added = await followupFor(report)(
    [{ sectionIndex: 1, sourceIndex: 1, query: '林下 风速' }],
    searchFindings,
  );
  clearOriginals(job);
  return {
    tail,
    calls,
    added: added.length,
    obtained: added.some((r) => r.content.includes(observed)),
  };
}
const rereads = [];
for (const s of [
  '清扫记录由后勤统一存档。',
  '林下风速传感器的维护手册由设备服务部门统一存档。',
  observed,
])
  rereads.push(await reread(s));

function archives() {
  const counts = [];
  for (const id of ['live', 'blind', 'parcel', 'workweek']) {
    const paths = globSync(
      'data/evaluations/pipeline-FaGsfCPD/' +
        id +
        '/data/traces/*/events.jsonl',
      { cwd: root },
    );
    if (paths.length !== 1) {
      counts.push({ id, unavailable: true });
      continue;
    }
    const events = readFileSync(join(root, paths[0]), 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s));
    const data = (name) =>
      events.filter((e) => e.name === name).map((e) => e.data);
    const plan = data('report.plan')[0].plan;
    const sent = data('searxng.request').map((x) => x.query);
    const matches = (items) => [
      items.filter((x) => sent.includes(x)).length,
      items.length,
    ];
    const rows = data('report.gaps').at(-1).coverage;
    const result = data('report.research.end').at(-1);
    const selected = data('report.evidence').at(-1).selected;
    const used = new Set(
      data('report.review')
        .at(-1)
        .facts.map((f) => f.sourceIndex),
    );
    const row = {
      id,
      stop: result.stop,
      round: result.round,
      count: sent.length,
      selected: selected.length,
      chapterQueries: matches(plan.design.chapters.map((c) => c.query)),
      filings: matches(plan.filings),
      checks: matches(plan.checks),
      withQuotes: rows.filter((r) => r.sourceIndex).length,
      withGaps: rows.filter((r) => r.gap.trim()).length,
      chapters: rows.length,
      factSourceIds: used.size,
      end: events.at(-1).name,
    };
    if (id === 'workweek') {
      // 仅重放最终选材过滤，不还原网络、抓取、历史轮次或后续写作。
      const subset = selectEvidence([selected], 'quality');
      const ids = [14, 20];
      const ranked = data('search.ranked').flatMap((batch) => batch.ranking);
      row.rankedEntries = ranked.length;
      row.studyHostEntries = ranked.filter((item) =>
        /(^|\.)(autonomy\.work|cam\.ac\.uk)$/i.test(new URL(item.url).hostname),
      ).length;
      row.ukOrAutonomyQueries = sent.filter((q) =>
        /\b(UK|Autonomy)\b/i.test(q),
      ).length;
      row.exampleTitles = ids.map((i) =>
        selected[i - 1].metadata.title.slice(0, 64),
      );
      row.reselectedExamples = ids.filter((n) =>
        subset.some(
          (item) => item.metadata.url === selected[n - 1].metadata.url,
        ),
      );
      row.examplesUsedByFacts = ids.filter((n) => used.has(n));
    }
    counts.push(row);
  }
  return counts;
}
console.log(
  JSON.stringify(
    {
      writing,
      calculations,
      retrieval,
      counter,
      rereads,
      ...(process.argv.includes('--archives') ? { archives: archives() } : {}),
    },
    null,
    2,
  ),
);
