import {
  fixtureInput,
  requiredBody,
  fullArchive,
  selectWindows,
  fixtureBrief,
  intent,
  checked,
} from './research-fixtures.mjs';
const researchReport = (session, input, ...args) =>
  runresearchReport(session, fixtureInput(input), ...args);
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { z } from 'zod';
import { zodResponseFormat } from 'openai/helpers/zod';
import {
  addObjection,
  assessQuestions,
  gapObjections,
  testsSchema,
  testIssue,
  testInstructions,
  pendingQuestions,
  recordProgress,
} from '../src/lib/agents/search/reportQuestions.ts';
import { researchObject } from '../src/lib/agents/search/researcher/structured.ts';
import {
  writerLookup,
  followupFor,
} from '../src/lib/agents/search/reportFollowup.ts';
import { auditProse } from '../src/lib/agents/search/reportProse.ts';
import { evaluateCase } from '../../../scripts/evaluate-depth.mjs';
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
const { researchReport: runresearchReport, investigationQueries, applyReconsideration } =
  await import('../src/lib/agents/search/reportResearch.ts');
hooks.deregister();

const source = (content, extra = {}) => ({
  content,
  metadata: {
    url: 'https://example.org/article',
    evidenceType: 'excerpt',
    ...extra,
  },
});

const section = '出货';
const lead = '当季出货增加而零售持平。';
const objection = '同地区库存上升，门店实际销售下滑。';
const plan = {
  topic: '终端销售',
  market: '行业 零售 出货',
  industry: '需求 对照 库存',
  sections: [section],
  filings: ['零售记录 原件 全年', '终端销售 原始观测', '终端订单 明细表'],
  checks: ['渠道 交叉核验', '渠道备货 对照'],
  forecastRequested: false,
  design: {
    question: '终端需求增长了吗？',
    scope: '同地区',
    method: 'empirical',
    chapters: [
      {
        question: '销量上涨了吗？',
        comparison: '门店零售',
        alternative: '渠道补库',
        evidence: '门店可比销售',
        query: '门店 零售数据',
      },
    ],
  },
};
const row = { sectionIndex: 1, sourceIndex: 1, quote: lead, gap: '' };
const testCase = {
  sectionIndex: 1,
  status: 'verified',
  scope: '同地区同期门店',
  primary: true,
  rival: 'supported',
  counter: true,
  counterTo: '同地区同期门店实际销售增加。',
  contrast: { sourceIndex: 2, quote: objection },
  impact: '渠道库存可以解释出货增加，不能推断终端升温。',
  priority: 'decisive',
  next: 'none',
};
test('a calculation with no available follow-up cannot close an earlier decisive observation', () => {
  const observation = '缺少同期门店原件。';
  const gap = '分母没有拆分。';
  const q = { ...testCase, missing: observation, status: 'partial', next: 'original', counter: [] };
  const coverage = [{ ...row, gap: observation }];
  applyReconsideration([{
    sectionIndex: 1, resultIds: ['orders'], next: 'unavailable', priority: 'secondary', gap,
    impact: '不能还原门店占比。', superseded: [],
  }], [q], coverage);
  assert.equal(q.status, 'partial');
  assert.equal(q.priority, 'decisive');
  assert.equal(q.next, 'original');
  assert.equal(q.missing, observation + ' ' + gap);
  assert.equal(coverage[0].gap, q.missing);
});

test('global stagnation still allows the first search on an explicit unresolved subject', () => {
  const query = plan.design.chapters[0].query;
  for (const next of ['original', 'unavailable']) {
    const q = { ...testCase, status: 'partial', next, missing: '私有附件中缺少记录' };
    const seen = new Set();
    const search = (requested) =>
      investigationQueries(plan, [q], [], seen, 2, 2, requested);
    assert.deepEqual(search(new Set()), []);
    assert.deepEqual(search(new Set([1])), [query]);
    assert.deepEqual(search(new Set([1])), []);
    assert.deepEqual([...seen], [query]);
  }
  const fresh = '门店 统计年报 附表';
  const blocked = { ...testCase, status: 'partial', next: 'unavailable' };
  const seen = new Set([query]);
  const search = () => investigationQueries(plan, [blocked], [fresh], seen, 0, 1, new Set([1]));
  assert.deepEqual(search(), [fresh]);
  assert.deepEqual(search(), []);
});

test('a second occurrence preserves its physical address without settling the comparison twice', () => {
  const record = source('[PDF 第 3 页]\n甲地区\n' + lead + '\n[PDF 第 8 页]\n乙地区\n' + lead);
  const review = {
    ...testCase, counter: false, counterTo: null,
    contrast: { sourceIndex: 1, page: 8, quote: lead },
  };
  const parsed = testsSchema.parse([review]);
  assert.equal(testIssue(parsed, [section], [record]), undefined);
  const [q] = assessQuestions(plan.design, [section], [{ ...row, page: 3 }],
    parsed, [record], [], [], true);
  assert.equal(q.support.page, 3);
  assert.equal(q.comparisonLead.page, 8);
  assert.equal(q.comparisonLead.quote, lead);
  assert.equal(q.contrast, undefined);
  assert.equal(q.status, 'partial');
  assert.equal(q.rival, 'untested');
  assert.equal(recordProgress([q], new Set()), 2);
  for (const page of [undefined, 0, null, 6, -1, 8.1]) {
    const invalid = { ...review, contrast: { ...review.contrast, page } };
    assert.ok(testIssue([invalid], [section], [record]));
  }
});

test('gap and reassessment retries retain located objections without reviving rejected verdicts', async () => {
  for (const stage of ['report.gaps', 'report.reassess']) {
    for (const validation of ['schema', 'provider', 'semantic']) {
      const records = [source(lead), source('[PDF 第 7 页]\n' + objection)];
      const retained = gapObjections(plan.design, [section], records);
      const original = { ...testCase, contrast: { ...testCase.contrast, page: 7 } };
      const corrected = { ...testCase, contrast: null, counter: false, counterTo: null };
      let calls = 0;
      const llm = { modelId: 'gpt-4o', generateObject({ schema, onInvalidObject }) {
        if (++calls > 1) return { tests: [corrected] };
        if (validation === 'semantic') return { tests: [original] };
        const rejected = { tests: [
          { ...original, rival: 'unrecognized label' },
          { ...original, counter: 'true', counterTo: 'Invalid flag' },
          { ...original, contrast: { ...original.contrast, page: 6 }, counterTo: 'Wrong page' },
        ] };
        if (validation === 'provider') {
          onInvalidObject(rejected);
          return schema.parse(rejected);
        }
        return rejected;
      }};
      const result = await researchObject(
        llm, stage, z.object({ tests: testsSchema }), [{ role: 'user', content: '审阅' }],
        () => calls === 1 ? 'Repair the sibling field' : undefined, retained,
      );
      const questions = assessQuestions(plan.design, [section], [{ ...row }],
        result.tests, records, [], [], true);
      assert.equal(retained.restore(questions), 1);
      assert.equal(retained.restore(questions), 0);
      assert.equal(questions[0].status, 'partial');
      assert.equal(questions[0].counter.length, 1);
      const [pointer] = questions[0].counter;
      assert.equal(pointer.page, 7);
      assert.equal(pointer.challenge.historical, true);
      assert.equal(pointer.challenge.proposition, testCase.counterTo);
      assert.equal(recordProgress(questions, new Set()), 2);
      records[1].content += '资料已更新。';
      assert.throws(() => retained.restore(questions), /Incomplete original/);
    }
  }
});

test('a quoted claim and the enclosing correction stay distinct under the same target and page', () => {
  const claim = {
    sourceIndex: 1, page: 3, quote: '所有站点均已通过验收',
    challenge: { question: '各站是否通过？', scope: '当日', proposition: '仍有站点未通过' },
  };
  const correction = { ...claim, quote: '并非所有站点均已通过验收，西站仍在整改。' };
  for (const sequence of [[claim, correction], [correction, claim]]) {
    const pointers = [];
    for (const row of [...sequence, ...sequence]) addObjection(pointers, row);
    assert.deepEqual(pointers, sequence);
  }
});

test('a quoted proposition inside its own denial cannot erase the objection or count as independent confirmation', () => {
  const proposition = '所有站点均已通过验收';
  const denial = '并非所有站点均已通过验收，西站仍在整改。';
  const [q] = assessQuestions(
    plan.design, [section], [{ ...row, quote: proposition, sourceIndex: 1 }],
    [{ ...testCase, contrast: { sourceIndex: 2, quote: denial }, counterTo: proposition }],
    [source(proposition), source(denial, { url: 'https://example.org/correction' })],
    [], [], true,
  );
  assert.equal(q.status, 'partial');
  assert.equal(q.contrast, undefined);
  assert.equal(q.counter.length, 1);
  assert.equal(q.counter[0].sourceIndex, 2);
  assert.equal(q.counter[0].quote, denial);
  assert.equal(q.counter[0].challenge.proposition, proposition);
});

test('only an original and a grounded discriminating test can resolve the question, not a new URL or copy number', () => {
  const sources = [
    source(lead),
    source(objection, { url: 'https://example.org/stores' }),
  ];
  const state = (update = {}, data = sources, prior = []) =>
    assessQuestions(
      plan.design,
      [section],
      [{ ...row }],
      [{ ...testCase, ...update }],
      data,
      prior,
      sources,
      true,
    );
  const milestones = new Set();
  const first = state({ contrast: null, counter: false, counterTo: null });
  assert.equal(first[0].status, 'partial');
  assert.equal(recordProgress(first, milestones), 2);
  assert.equal(recordProgress(first, milestones), 0);
  for (const update of [
    { primary: false },
    { rival: 'untested' },
    { contrast: { sourceIndex: 1, quote: lead } },
    { contrast: { sourceIndex: 2, quote: '虚构的内容不得进入程序' } },
  ])
    assert.equal(pendingQuestions(state(update)).length, 1);
  assert.equal(state({ status: 'incomparable' })[0].status, 'incomparable');
  const conflict = state({ status: 'conflict' });
  assert.equal(conflict[0].status, 'conflict');
  const verified = state();
  assert.equal(pendingQuestions(verified).length, 0);
  assert.equal(verified[0].counter[0].quote, objection);
  assert.equal(verified[0].counter[0].challenge.proposition, testCase.counterTo);
  const reordered = assessQuestions(
    plan.design,
    [section],
    [{ ...row, sourceIndex: 2 }],
    [{ ...testCase, contrast: null, counter: false, counterTo: null }],
    [...sources].reverse(),
    verified,
    sources,
    true,
  );
  assert.equal(reordered[0].counter[0].sourceIndex, 1);
  assert.equal(reordered[0].counter[0].challenge.historical, true);
  assert.equal(reordered[0].status, 'partial');
  const changed = state(
    { counter: false, counterTo: null },
    [sources[0], { ...sources[1], content: objection + '核实后已修订。' }],
    verified,
  );
  assert.equal(changed[0].status, 'partial');
  assert.deepEqual(changed[0].counter, []);
  const reversed = assessQuestions(
    {
      ...plan.design,
      chapters: [...plan.design.chapters, ...plan.design.chapters],
    },
    [section, '库存'],
    [{ ...row }, { ...row, sectionIndex: 2, sourceIndex: 2, quote: objection }],
    [
      testCase,
      {
        ...testCase,
        sectionIndex: 2,
        counterTo: '当季出货与零售同步增加。',
        contrast: { sourceIndex: 1, quote: lead },
      },
    ],
    sources,
    [],
    [],
    true,
  );
  assert.deepEqual(
    reversed.map((q) => q.status),
    ['verified', 'partial'],
  );
  assert.equal(
    state({}, [sources[0], source(objection, { unverified: true })])[0].status,
    'partial',
  );
});

test('actual scheduler follows a decisive original and a test, then stops despite a proposed query', async () => {
  const calls = [];
  const sources = [
    source(lead),
    source(objection, { url: 'https://example.org/store' }),
  ];
  const llm = {
    async generateObject({ schema }) {
      const properties = zodResponseFormat(schema, 'study').json_schema.schema
        .properties;
      if (!properties.coverage) return plan;
      assert.ok(properties.tests);
      const done = calls.length > 2;
      return {
        coverage: [row],
        tests: [
          done
            ? testCase
            : {
                ...testCase,
                primary: false,
                contrast: null,
                counter: false,
                counterTo: null,
              },
        ],
        queries: ['经销商 库存 附表'],
      };
    },
  };
  const input = {
    decision: requiredBody(section),
    followUp: '## 出货',
    config: {
      llm,
      mode: 'quality',
      deepResearch: true,
      sources: ['web'],
      fileIds: [],
    },
    chatHistory: [],
  };
  const { report } = await researchReport(
    { emitBlock() {} },
    input,
    async (_, name, { queries }) => {
      calls.push(queries);
      return {
        type: 'search_results',
        results: calls.length > 2 ? sources : [sources[0]],
      };
    },
  );
  assert.equal(calls.length, 3);
  assert.ok(calls[2].includes(plan.filings[2]));
  assert.ok(calls[2].includes(plan.checks[1]));
  assert.equal(report.questions[0].status, 'verified');
  assert.equal(report.sectionEvidence[0].counter[0].quote, objection);
});

test('attachment follow-up remains local after file disclosure, even with web enabled', async () => {
  const calls = [];
  const appendix = '样本只覆盖一座城市的五家店。';
  const audits = [];
  const input = {
    decision: { ...requiredBody(section), policy: 'local', requireFiles: true },
    followUp: '## 出货\n仅基于附件',
    config: {
      mode: 'quality',
      deepResearch: true,
      sources: ['web'],
      fileIds: ['f'],
      llm: {
        modelId: 'gpt-4',
        async generateObject({ schema, messages }) {
          if (schema.shape.priority)
            return selectWindows(
              messages,
              (content, need) =>
                content === lead ||
                (content === objection && need.includes('"missing":')) ||
                (content === appendix && need.includes('内部门店清单')),
            );
          if (!schema.shape.coverage) return plan;
          const found = messages[1].content.includes(objection);
          audits.push(found);
          return found
            ? { coverage: [row], tests: [testCase] }
            : {
                coverage: [{ ...row, gap: '缺门店库存记录' }],
                tests: [
                  {
                    ...testCase,
                    status: 'partial',
                    next: 'comparison',
                    contrast: null,
                    counter: false,
                    counterTo: null,
                    rival: 'untested',
                  },
                ],
              };
        },
      },
    },
    chatHistory: [],
  };
  const { report, searchFindings } = await researchReport(
    { emitBlock() {} },
    input,
    async (_, name) => {
      calls.push(name);
      return {
        type: 'search_results',
        results: fullArchive(
          source(lead, {
            url: 'file_id://f',
            fileId: 'f',
            retrievalMethod: 'original',
          }),
          objection,
          appendix,
        ),
      };
    },
  );
  assert.deepEqual(audits, [false, true]);
  assert.deepEqual(
    searchFindings.map((r) => r.content),
    [lead, objection],
  );
  assert.equal(report.questions[0].status, 'verified');
  assert.equal(followupFor(report), undefined);
  const added = await writerLookup(report)(
    [{ sectionIndex: 1, sourceIndex: 1, query: '内部门店清单' }],
    searchFindings,
  );
  assert.deepEqual(
    added.map((r) => r.content),
    [appendix],
  );
  assert.deepEqual(calls, ['uploads_search']);
});

test('the same citation and even the same PDF page cannot substitute for a selected objection', () => {
  const sections = [
    {
      section,
      gap: '',
      supporting: [{ sourceIndex: 1, page: 4, quote: lead }],
      counter: [{ sourceIndex: 1, page: 4, quote: objection }],
    },
  ];
  const argument = {
    judgment: '不能判断终端需求回升',
    reason: '渠道补库同样会提高出货',
    challenge: '只有零售同步增长',
  };
  const correct = [
    '## 出货',
    '当季出货增加而零售持平[1]（PDF 第 4 页）。门店实际销售下滑[1]（PDF 第 4 页）。',
    '渠道补库同样会提高出货，不能判断终端需求回升。只有零售同步增长，复苏判断才有支持。',
  ].join('\n');
  const decision = {
    counterIndex: 1,
    line: 2,
    quote: '门店实际销售下滑',
    observation: '门店实际销售下滑',
    reason: argument.reason,
    effect: argument.judgment,
    disposition: 'weakened',
  };
  const check = (entries, text = correct) =>
    auditProse(
      text,
      sections,
      '深入研究',
      [
        {
          line: 2,
          argument,
          interpretationLine: 3,
          treatment: 'analysis',
          counterChecks: entries,
        },
      ],
      null,
    );
  assert.equal(check([decision]).status, 'verified');
  for (const ds of [
    [],
    [{ ...decision, quote: lead }],
    [{ ...decision, observation: '出货增加而零售持平' }],
    [{ ...decision, effect: '另一个没有出现在正文中的判断' }],
  ])
    assert.equal(check(ds).status, 'failed');
  assert.equal(
    check([decision], correct.replace('下滑[1]（PDF 第 4', '下滑[1]（PDF 第 5'))
      .status,
    'failed',
  );
});

test('fixed blind checks distinguish a scoped conclusion from topic overlap, false originals and missing output', () => {
  const s = source('Of 61 employers, 23 reported comparable revenue figures.', {
    url: 'https://autonomy.work/uk.pdf',
  });
  const text =
    '61家中仅23家有营收数据，覆盖37.7%[1]。价格变化也会改变营收，不能证明生产率改善。\n其余38家数据缺失，仅限23家子样本，无法外推全部企业。';
  const run = (sources, answer = text) =>
    evaluateCase('workweek', answer, sources);
  assert.ok(Object.values(run([s]).checks).every((c) => c.passed));
  assert.equal(
    run([s], text.replace('37.7%', '38.9%')).checks.derivation.passed,
    false,
  );
  assert.equal(
    run([s], text.replace('[1]', '[2]')).checks.derivation.passed,
    false,
  );
  assert.equal(
    run([source(s.content, { url: 'https://autonomy.work.example.org' })])
      .checks.original.passed,
    false,
  );
  assert.equal(run([s], '').delivered, false);
});

test('a nested counter flag is rejected even when it agrees with the parent', () => {
  const schema = zodResponseFormat(z.object({ tests: testsSchema }), 'tests')
    .json_schema.schema.properties.tests;
  const wire = schema.items.properties.contrast.anyOf.find(
    (v) => v.type === 'object',
  );
  assert.deepEqual(Object.keys(wire.properties), ['sourceIndex', 'page', 'quote']);
  assert.equal(wire.additionalProperties, false);
  const sources = [source(lead), source(objection)];
  for (const counter of [true, false]) {
    const counterTo = counter ? testCase.counterTo : null;
    const t = { ...testCase, counter, counterTo };
    const valid = testsSchema.parse([t]);
    assert.deepEqual(valid, [t]);
    assert.equal(testIssue(valid, [section], sources), undefined);
    assert.match(
      testIssue(
        [{ ...t, counterTo: counter ? ' ' : testCase.counterTo }],
        [section],
        sources,
      ),
      /counterTo/,
    );
    for (const invalid of [
      { counter },
      { counter: !counter },
      { extra: 'text' },
      { counter: String(counter) },
    ]) {
      assert.equal(
        testsSchema.safeParse([
          { ...t, contrast: { ...t.contrast, ...invalid } },
        ]).success,
        false,
      );
    }
    assert.equal(
      testsSchema.safeParse([{ ...t, counter: undefined }]).success,
      false,
    );
    const bad = testsSchema.parse([
      { ...t, contrast: { ...t.contrast, quote: '伪造的引文绝对不能通过' } },
    ]);
    assert.match(testIssue(bad, [section], sources), /verbatim/);
  }
});

test('the gap audit requests exactly one combined test per substantive heading', () => {
  const sections = ['封面', section, '反证'];
  const scope = {
    title: null,
    sectionCount: 3,
    headings: [{ text: sections[0], role: 'format', children: [] }],
    tasks: [],
    challenges: [],
  };
  const prompt = testInstructions(sections, scope);
  assert.match(prompt, /exactly 2 tests.*\[2,3\]/);
  const duplicates = [2, 2, 2, 3, 3].map((sectionIndex) => ({
    ...testCase,
    sectionIndex,
  }));
  assert.match(
    testIssue(duplicates, sections, [source(lead), source(objection)], scope),
    /Received \[2,2,2,3,3\].*parent test/,
  );
});
