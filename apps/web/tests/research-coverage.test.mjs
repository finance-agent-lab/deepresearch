import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const hooks = registerHooks({
  resolve(s, c, next) {
    if (s.startsWith('@/'))
      return next(
        new URL('../src/' + s.slice(2) + '.ts', import.meta.url).href,
        c,
      );
    if (
      s.startsWith('./') &&
      !s.endsWith('.ts') &&
      c.parentURL?.includes('/lib/agents/search/')
    )
      return next(s + '.ts', c);
    return next(s, c);
  },
});
import { fixtureInput } from './research-fixtures.mjs';
const researchReport = (s, input, exec) => run(s, fixtureInput(input), exec);
const {
  cleanQueries,
  researchReport: run,
  validateCoverage,
} = await import('../src/lib/agents/search/reportResearch.ts');
hooks.deregister();

test('deferred sources compete with repetitive searches and the gap audit receives requested subtopics', async () => {
  const quote = '样本服务2024年已有正式结算。';
  const qualified =
    '### ' + '各地实际销售及结算情况，'.repeat(15) + '不含未验收订单';
  const plan = {
    topic: '样本服务',
    market: '行业 收入 历史',
    industry: '服务 设备 存量',
    filings: ['甲厂 年度报告 2025', '乙厂 年度报告 2025', '丙厂 年度报告 2025'],
    checks: [
      '松林 车站 检修 合同 结算 数据',
      '样本服务 每台 价格 合同期限',
      'password=secret',
    ],
    sections: ['规模'],
    forecastRequested: true,
  };
  const calls = [];
  const llm = {
    async generateObject({ messages, schema }) {
      if (!schema.shape.coverage) return plan;
      const payload = JSON.parse(messages.at(-1).content.split('\n')[0]);
      for (const topic of [
        '1.1 设备数与年费',
        '### 复购率',
        qualified,
        '甲'.repeat(520),
      ])
        assert.ok(payload.question.includes(topic));
      assert.doesNotMatch(JSON.stringify(payload), /password=|private.test/);
      return {
        coverage: [{ sectionIndex: 1, sourceIndex: 1, quote, gap: '缺口' }],
        queries:
          calls.length === 2
            ? [
                '车站 松林 检修 结算 合同 数据',
                '样本服务 复购率',
                '样本服务 结算机构',
              ]
            : [],
      };
    },
  };
  const result = await researchReport(
    { emitBlock() {} },
    {
      config: { llm, mode: 'quality', fileIds: [], sources: ['web'] },
      chatHistory: [],
      followUp: [
        '## 规模',
        '1.1 设备数与年费',
        '### 复购率',
        '1.2 user@private.test',
        qualified,
        '### ' + '甲'.repeat(520),
      ].join('\n'),
    },
    async (_id, tool, { queries }) => {
      assert.equal(tool, 'web_search');
      calls.push(queries);
      return {
        type: 'search_results',
        results: [
          {
            content: quote,
            metadata: { url: 'https://example.org/a', evidenceType: 'excerpt' },
          },
        ],
      };
    },
  );
  assert.equal(calls.length, 3);
  assert.doesNotMatch(result.report.limitations.join(' '), /omitted.*size/);
  assert.ok(calls.every((batch) => batch.length <= 3));
  assert.deepEqual(calls[2], [
    '样本服务 复购率',
    plan.checks[1],
    '样本服务 结算机构',
  ]);
});

test('a cover needs no invented evidence or empty-gap correction, while factual sections still require support', () => {
  const quote = '公司年度报告全文披露经营情况。';
  const sources = [{ content: quote, metadata: { evidenceType: 'excerpt' } }];
  const empty = { sectionIndex: 1, sourceIndex: 0, quote: '', gap: '' };
  const supported = { sectionIndex: 2, sourceIndex: 1, quote, gap: '' };
  for (const title of ['封面页', '封面', '扉页', 'Cover page', 'Title page']) {
    const scope = {
      title: null,
      sectionCount: 2,
      headings: [{ text: title, role: 'format', children: [] }],
      tasks: [],
      challenges: [],
    };
    const check = (a, b) =>
      validateCoverage({ coverage: [a, b] }, [title, '公司'], sources, scope);
    assert.equal(check(empty, supported), undefined);
    assert.match(
      validateCoverage(
        { coverage: [empty, supported] },
        [title, '公司'],
        sources,
      ),
      /Section 1/,
    );
    assert.match(
      check({ ...empty, quote: '表面数据' }, supported),
      /Section 1/,
    );
    assert.match(check(empty, { ...empty, sectionIndex: 2 }), /Section 2/);
    assert.match(
      check(empty, { ...supported, quote: '拼凑不存在的内容' }),
      /Section 2/,
    );
  }
  assert.match(
    validateCoverage({ coverage: [empty] }, ['封面公司分析'], sources),
    /Section 1/,
  );
});

test('only formatting duplicates collapse, with attribution and direction preserved in every language', () => {
  const seen = new Set();
  const first = '样本 甲 2025 销量 原始数据';
  const second = '样本 乙 2025 销量 原始数据';
  const period = '样本 甲 2024 销量 原始数据';
  const metric = '样本 甲 2025 收入 原始数据';
  assert.deepEqual(
    cleanQueries(
      [first, '样本  甲 ２０２５ 销量 原始数据', second, period],
      seen,
    ),
    [first, second, period],
  );
  assert.deepEqual(cleanQueries([second, metric], seen), [metric]);
  const ordered = [
    'exports from China to Brazil',
    'exports from Brazil to China',
  ];
  assert.deepEqual(cleanQueries(ordered), ordered);
  for (const pair of [
    ['甲 收购 乙', '乙 收购 甲'],
    ['A inhibits B', 'B inhibits A'],
    ['uno precede dos', 'dos precede uno'],
  ]) {
    const used = new Set();
    assert.deepEqual(cleanQueries([pair[0]], used), [pair[0]]);
    assert.deepEqual(cleanQueries(pair, used), [pair[1]]);
  }
});

test('planned chapter searches survive repeated gap proposals, including later chapters with no source', async () => {
  const topics = [
    '北京',
    '上海',
    '深圳',
    '广州',
    '成都',
    '武汉',
    '杭州',
    '南京',
  ];
  const chapters = topics.map((city) => ({
    question: city + '的降温是否与树冠相关？',
    comparison: '相邻街区',
    alternative: '风速差异',
    evidence: '同一季节的观测记录',
    query: city + ' 夏季 地表温度 树冠 覆盖率 实测',
  }));
  const quote = '按相邻街区的气温记录开展配对比较。';
  const gap = '缺其他街区的同口径记录。'.repeat(33) + '因此不能外推全市。';
  const calls = [];
  const plan = {
    topic: '行道树降温',
    market: '气象局 监测站 城市热岛',
    industry: '树冠 遮阴 机制 实验',
    sections: topics,
    checks: ['气象局   监测站 城市热岛', '城区 绿化率 统计'],
    filings: ['夏季 卫星 观测记录'],
    forecastRequested: false,
    design: {
      question: '行道树如何影响街区气温？',
      scope: '城市街区夏季地表温度',
      method: 'empirical',
      chapters,
    },
  };
  const llm = {
    async generateObject({ schema }) {
      if (schema.shape.design) return plan;
      return {
        revisions: [],
        coverage: chapters.map((_, i) => ({
          sectionIndex: i + 1,
          sourceIndex: i === 7 ? 0 : 1,
          quote: i === 7 ? '' : quote,
          gap: i === 7 ? gap : '缺风速数据',
        })),
        queries: ['风速 观测', '热应激 调查', '树种 区别'].map(
          (q) => q + ' ' + calls.length,
        ),
      };
    },
  };
  const { report } = await researchReport(
    { emitBlock() {} },
    {
      followUp: '行道树降温',
      chatHistory: [],
      config: {
        deepResearch: true,
        mode: 'quality',
        fileIds: [],
        sources: ['web'],
        llm,
      },
    },
    async (_id, tool, { queries }) => {
      calls.push(queries);
      return {
        type: 'search_results',
        results: [
          {
            content: quote + '第' + calls.length + '次记录',
            metadata: {
              url: 'https://example.org/' + calls.length,
              evidenceType: 'excerpt',
            },
          },
        ],
      };
    },
  );
  assert.ok(!calls.flat().includes(plan.checks[0]));
  assert.ok(calls[2].includes(chapters.at(-1).query));
  assert.ok(
    calls.length < 7,
    'stagnant results must stop before exhausting every possible lead',
  );
  assert.ok(calls.length <= 7 && calls.every((batch) => batch.length <= 3));
  assert.ok(
    calls.slice(2).every((batch) => batch.some((q) => q.startsWith('风速'))),
  );
  assert.equal(report.sectionEvidence.at(-1).gap, gap);
  assert.ok(report.limitations.at(-1).endsWith(gap));
});
