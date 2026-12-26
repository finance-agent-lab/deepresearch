import {
  fixtureInput,
  requiredBody,
  fixtureBrief,
  intent,
  checked,
} from './research-fixtures.mjs';
const researchReport = (session, input, ...args) =>
  runresearchReport(session, fixtureInput(input), ...args);
const prepareAnswer = (input, results, widgets = []) =>
  runprepareAnswer(
    fixtureInput(input),
    results,
    widgets,
    results?.report?.intent ?? intent(input.decision),
  );
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zodResponseFormat } from 'openai/helpers/zod';
import {
  validateDesign,
  initialPlanIssue,
} from '../src/lib/agents/search/reportDesign.ts';
import {
  followupFor,
  readRequests,
} from '../src/lib/agents/search/reportFollowup.ts';
import { publicFollowup } from '../src/lib/agents/search/reportQueries.ts';
import { readReportEvidence } from '../src/lib/agents/search/researcher/actions/search/originals.ts';
const root = mkdtempSync(join(tmpdir(), 'vane-reopen-'));
const prior = process.env.DATA_DIR;
process.env.DATA_DIR = root;
after(() => {
  if (prior === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = prior;
  rmSync(root, { recursive: true, force: true });
});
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
const { researchReport: runresearchReport, validateCoverage } =
  await import('../src/lib/agents/search/reportResearch.ts');
const { prepareAnswer: runprepareAnswer } =
  await import('../src/lib/agents/search/answer.ts');
hooks.deregister();
const first = '路面观测比较了同一时段遮阴区与无遮阴区的表面温度。';
const extra = '传感器另外测量了同一街段的风速，林下的风速较低。';
const url = 'https://example.org/log';
const source = (content, index = 0) => ({
  content,
  metadata: {
    url: index ? url + '/' + index : url,
    title: '成对观测记录',
    evidenceType: 'excerpt',
    query: '道路 温度',
  },
});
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
function request(
  llm,
  followUp = '## 路面温度\n纯文字',
  decision = { ...requiredBody('路面温度'), textOnly: true },
) {
  return {
    decision,
    config: {
      llm,
      deepResearch: true,
      mode: 'quality',
      sources: ['web'],
      fileIds: [],
      systemInstructions: '',
    },
    followUp,
    chatHistory: [],
  };
}
const review = {
  coverage: [
    { sectionIndex: 1, sourceIndex: 1, quote: first, gap: '缺少风速' },
  ],
  queries: [],
};
const result = (results) => ({ type: 'search_results', results });
const session = () => ({ emitBlock() {} });
test('renumbering observations cannot conceal a repeated investigation', () => {
  const headings = ['收入', '竞争', '市场', '增长'];
  const design = {
    ...plan.design,
    chapters: headings.map((question, i) => ({
      ...chapter,
      question,
      evidence: '年报第' + (i + 1) + '项',
    })),
  };
  assert.match(
    validateDesign(
      design,
      headings,
      '行业研究',
      () => false,
      () => true,
    ),
    /same comparison/,
  );
});
test('adapt a generated outline to evidence, preserve chapter indices and label a repeated lead', async () => {
  const names = ['实测', '基准', '机制', '外推'];
  const chapters = names.map((question, i) => ({
    ...chapter,
    question,
    query: '温度 街道 ' + i,
  }));
  const generated = {
    ...plan,
    sections: names,
    design: { ...plan.design, chapters },
  };
  const rec = {
    coverage: names.map((_, i) => ({
      ...review.coverage[0],
      sectionIndex: i + 1,
      gap: '',
    })),
    queries: [],
    revisions: [
      {
        sectionIndex: 1,
        heading: '海外钢材进口',
        chapter: {
          ...chapters[0],
          question: '钢材进口量如何变化',
          query: '钢材 进口 需求',
        },
      },
      {
        sectionIndex: 3,
        heading: '风速差异',
        chapter: { ...chapters[2], question: '林下风速如何影响判断' },
      },
    ],
  };
  const llm = {
    async generateObject({ schema }) {
      assert.doesNotThrow(() => zodResponseFormat(schema, 'output'));
      return schema.shape.coverage ? rec : generated;
    },
  };
  const { report } = await researchReport(
    session(),
    request(llm, '分析路树降温的依据', {}),
    async () => result([source(first)]),
  );
  assert.deepEqual(report.sections, ['实测', '基准', '风速差异', '外推']);
  assert.equal(
    report.design.chapters[2].question,
    rec.revisions[1].chapter.question,
  );
  assert.match(report.sectionEvidence[2].gap, /缺少独立/);
});
test('deep writer sees the end of a complete links-only original immediately under one stable ID', async () => {
  const job = session();
  let reads = 0,
    drafts = 0,
    updates = 0;
  const llm = {
    async generateObject({ messages, schema }) {
      if (schema.shape.sections) return plan;
      if (schema.shape.checkedLines)
        return {
          checkedLines: JSON.parse(
            messages[1].content.split('\n')[0],
          ).lines.map((l) => l.line),
          quantities: [],
          problems: [],
        };
      if (schema.shape.coverage) return review;
      if (schema.shape.synthesis)
        return {
          facts: [
            {
              subject: '道路',
              quote: first,
              metric: '地表温度',
              sourceIndex: 1,
              passageIndex: 1,
              sectionIndex: 1,
              role: 'supporting',
            },
          ],
          forecast: null,
          synthesis: {
            answer: '区分热暴露和表面温度',
            tension: '两个终点不同',
            chapters: [
              {
                sectionIndex: 1,
                finding: '配对记录',
                explanation: '遮阴',
                challenge: '材料差异',
                implication: '另需行人测量',
                sourceIndices: [1],
              },
            ],
          },
        };
      const req = JSON.parse(messages[1].content);
      assert.ok(req.numberedEvidence.includes('林下的风速较低'));
      return {
        integration: null,
        contrast: null,
        evidenceChecks: [
          {
            id: 1,
            line: 3,
            claim: '同一时段有树荫与没有树荫的区域配对',
            quote: first,
          },
        ],
        chapterChecks: [
          {
            argument: {
              judgment: '不能把它直接解释为行人体感改善',
              reason: '行人实际承受的热量还取决于周围气流和湿度',
              challenge: '不能排除测点材质的差异',
            },
            line: 3,
            finding: '配对',
            limitation: '样本',
            interpretation: '不能外推',
            treatment: 'analysis',
            interpretationLine: 5,
          },
        ],
        blockers: [],
        notes: ['复核终点'],
        edits: [],
      };
    },
    async *streamText({ messages }) {
      drafts++;
      const block = drafts % 2 === 1 ? 1 : 2;
      assert.match(
        messages.at(-1).content,
        new RegExp('only block ' + block + ' of 2'),
      );
      assert.equal(messages[0].content.split(extra).length, 2);
      assert.ok(!messages[0].content.includes('"index":2'));
      yield {
        contentChunk: [
          '## 路面温度',
          '测量对象是地表温度。记录将同一时段有树荫与没有树荫的区域配对[1]。林下的风速较低[1]。比较时间一致可以减少日照随时段变化带来的干扰，不能排除测点材质的差异。',
          '即使两处路面受热程度不同，也不能把它直接解释为行人体感改善。树冠会改变入射辐射，行人实际承受的热量还取决于周围气流和湿度。若要区分这些解释，应同步测量同高度的辐射与风速，比较植树前后相似街段的变动。',
        ]
          .slice(block === 1 ? 0 : 2, block === 1 ? 2 : 3)
          .join('\n\n'),
      };
    },
  };
  const input = {
    ...request(llm, '## 路面温度\n纯文字，仅参考以下链接 ' + url, {
      ...requiredBody('路面温度'),
      textOnly: true,
      policy: 'links',
      approvedLinks: [url],
    }),
    onReportSources(s) {
      updates++;
      assert.equal(s.length, 2);
    },
  };
  const research = await researchReport(job, input, async (_, name) => {
    assert.equal(name, 'scrape_url');
    const original = await readReportEvidence(job, source(first), async () => {
      reads++;
      return {
        title: '成对观测记录',
        content:
          first +
          '\n' +
          Array.from(
            { length: 45 },
            (_, i) => '街区' + i + '路面观测记录。'.repeat(24),
          ).join('\n') +
          '\n' +
          extra,
      };
    });
    assert.ok(original.content.includes(extra));
    return result([original]);
  });
  const { sources, answerStream } = prepareAnswer(input, research, []);
  const chunks = await Array.fromAsync(answerStream);
  assert.equal(chunks.length, 2);
  const final = chunks.map((c) => c.contentChunk).join('');
  assert.match(final, /林下的风速较低\[1\]/);
  assert.doesNotMatch(final, /RESEARCH|缺少风速|缺少实测/);
  assert.deepEqual([reads, drafts, updates], [1, 2, 0]);
  assert.deepEqual(research.searchFindings, sources);
  assert.equal(sources.length, 1);
});

test('public gap retrieval preserves all authorized terms in order or sends nothing', () => {
  const used = new Set(['甲 收购 乙', '并购 交易 2024 2025', '气象局 风速']);
  const build = publicFollowup(used);
  const anchor = '投资 备忘录';
  for (const requested of ['甲 收购 乙 2024 交易', '乙 收购 甲 2025 交易']) {
    const query = anchor + ' ' + requested;
    assert.deepEqual(build(anchor, requested), { query });
    assert.deepEqual(build(anchor, query), { query });
  }
  used.add('未获批准');
  for (const keyword of ['气象', '未获批准', '不含', '私密']) {
    assert.deepEqual(build(anchor, '风速 ' + keyword), {
      reason: 'outside_public_vocabulary',
    });
  }
  assert.deepEqual(build('甲'.repeat(119), '风速'), { reason: 'too_long' });
  assert.deepEqual(build(anchor, '风速 password＝value'), {
    reason: 'sensitive_or_link',
  });
});

test('public gap retrieval dispatches only planned keywords, appends novel evidence once and respects the request budget', async () => {
  const calls = [];
  const job = session();
  const llm = {
    async generateObject({ schema }) {
      return schema.shape.coverage ? review : plan;
    },
  };
  const { report, searchFindings } = await researchReport(
    job,
    request(llm),
    async (_, name, args) => {
      assert.equal(name, 'web_search');
      calls.push(args.queries);
      return result([
        args.queries.some((q) => q.includes('公园') && q.includes('风速'))
          ? {
              ...source(extra, 1),
              metadata: {
                ...source(extra, 1).metadata,
                query: args.queries[0],
              },
            }
          : source(first),
      ]);
    },
  );
  const run = followupFor(report);
  const previous = calls.length;
  const need = {
    sectionIndex: 1,
    sourceIndex: 1,
    query: '林下 风速 私密标记甲零',
  };
  assert.deepEqual(
    await run([{ ...need, query: 'token=do_not_send' }], searchFindings),
    [],
  );
  assert.equal(calls.length, previous);
  assert.deepEqual(await run([need], searchFindings), []);
  assert.equal(calls.length, previous);
  const authorized = { ...need, query: '风速' };
  const added = await run([authorized], searchFindings);
  assert.equal(calls.length, previous + 1);
  assert.ok(!calls.flat().join('').includes('私密'));
  assert.deepEqual(calls.at(-1), ['公园 降温 风速']);
  assert.equal(added[0].content, extra);
  assert.deepEqual(await run([authorized], searchFindings), []);
  assert.deepEqual(
    await run([{ ...need, query: '降温对照' }], [...searchFindings, ...added]),
    [],
  );
  assert.deepEqual(
    await run([{ ...need, query: '降温对照与样本' }], searchFindings),
    [],
  );
  assert.ok(calls.length <= previous + 2);
});
test('a draft cannot create a task capability or send full private text to a search provider', async () => {
  const { requests } = readRequests(
    '## 路面温度\n现有证据不足以回答具体问题[1]，未公开附件信息。',
    plan,
    plan.sections,
    1,
  );
  assert.deepEqual(requests, []);
  assert.equal(
    readRequests('初稿\n[[RESEARCH 1 1 风速]]', plan, plan.sections, 1)
      .requests[0].query,
    '风速',
  );
  for (const draft of [
    '初稿\n[[RESEARCH 1 1 ' + '样本'.repeat(51) + ']]',
    '初稿\n[[RESEARCH 1 1 风速]]\n[[RESEARCH 1 1 温度]]\n[[RESEARCH 1 1 风向]]',
  ]) {
    assert.deepEqual(readRequests(draft, plan, plan.sections, 1), {
      requests: [],
      content: draft,
    });
  }
  assert.equal(followupFor(structuredClone(plan)), undefined);
  const input = request(
    {
      async generateObject({ schema }) {
        return schema.shape.coverage ? review : plan;
      },
    },
    '## 路面温度\n仅基于附件，纯文字',
  );
  input.decision.policy = 'local';
  input.config.fileIds = ['f'];
  const { report } = await researchReport(session(), input, async (_, name) => {
    assert.equal(name, 'uploads_search');
    return result([
      {
        content: first,
        metadata: { url: 'file_id://f', fileId: 'f', evidenceType: 'excerpt' },
      },
    ]);
  });
  assert.equal(followupFor(report), undefined);
});
test('a repeated quote or unreadable transcription cannot close a second question', () => {
  const rows = [1, 2].map((n) => ({
    sectionIndex: n,
    sourceIndex: n,
    quote: first,
    gap: '',
  }));
  const items = [source(first), source(first, 2)];
  const validate = () =>
    validateCoverage({ coverage: rows }, ['气温', '风速'], items);
  assert.match(validate(), /Section 2.*independent/);
  rows[1].gap = '缺少独立观测';
  assert.equal(validate(), undefined);
  items[0].metadata.unverified = true;
  assert.match(validate(), /Section 1/);
});
test('a supplemental timeout keeps earlier findings, whereas an invalid tool response stops the report', async () => {
  const llm = {
    async generateObject({ schema }) {
      return schema.shape.coverage
        ? structuredClone(review)
        : structuredClone(plan);
    },
  };
  for (const error of [true, false]) {
    let late = false;
    const { report, searchFindings } = await researchReport(
      session(),
      request(llm),
      async () => {
        if (!late) return result([source(first)]);
        if (error) throw new Error('network timeout');
        return result([
          {
            ...source(extra),
            metadata: { ...source(extra).metadata, url: 'file_id://private' },
          },
        ]);
      },
    );
    late = true;
    const lookup = followupFor(report)(
      [{ sectionIndex: 1, sourceIndex: 0, query: '风速' }],
      searchFindings,
    );
    if (error) assert.deepEqual(await lookup, []);
    else await assert.rejects(lookup, /Invalid research action/);
    assert.deepEqual(
      searchFindings.map((r) => r.content),
      [first],
    );
  }
});
test('two consecutive audits of the same lead stop repetitive rounds despite new query wording', async () => {
  let audits = 0,
    calls = 0;
  const llm = {
    async generateObject({ schema }) {
      if (!schema.shape.coverage) return structuredClone(plan);
      audits++;
      return { ...structuredClone(review), queries: ['风速 对照 ' + audits] };
    },
  };
  const { report } = await researchReport(session(), request(llm), async () => {
    calls++;
    return result([source(first)]);
  });
  assert.equal(audits, 3);
  assert.equal(calls, 3);
  assert.equal(report.sectionEvidence[0].gap, '缺少风速');
});

test('a pre-retrieval plan cannot publish guessed measurements or reuse URL digits as evidence', () => {
  const requests = [
    '核对2024年用电量，来源 https://example.org/63821亿',
    '比较旧假设 15％ 和 2,500 万元',
  ];
  for (const phrase of [
    '用电量63821亿千瓦时',
    '同比5.1%',
    '提高了 5 个百分点',
    '下降5%',
    'spent $4,200',
  ]) {
    assert.match(initialPlanIssue([phrase], requests), /No source/);
  }
  assert.equal(
    initialPlanIssue(
      [
        '核对2023年与2024年结构、ISO 12345、5G 和 15% 假设',
        '核实2500万元的口径',
      ],
      requests,
    ),
    undefined,
  );
});

test('a percentage conversion in the plan exempts only the scale factor of a ratio', () => {
  const formula = '（2025年单票净利润÷2024年单票净利润－1）×100%';
  for (const field of [
    '变化率统一按“' + formula + '”复算',
    'Compare (current value / prior value − 1) * 100 %',
    '按有效件数 / 总件数 × １００％ 核算',
    '复核（本期－上期）÷上期×100%',
  ]) {
    assert.equal(initialPlanIssue([field], ['核对变化率和占比']), undefined);
  }
  for (const field of [
    '利润增长100%',
    '核对（增长率）×100%',
    '复算（本期÷上期－1）×99%',
    '复算（本期÷上期－1）×100‰',
    '复算（250万元÷上期金额－1）×100%',
    '复算（增长5%的本期值÷上期－1）×100%',
    formula + '=100%',
    formula + '，预计增长3.5%',
  ]) {
    assert.match(initialPlanIssue([field], []), /No source/);
  }
  for (const request of [
    formula,
    '用比率 * 100 % 换算',
    '按100%×（甲÷乙）计算',
  ]) {
    assert.match(
      initialPlanIssue([formula, '增幅为100%'], [request]),
      /No source/,
    );
  }
  assert.equal(initialPlanIssue(['核对100%假设'], ['核对100%假设']), undefined);
});
