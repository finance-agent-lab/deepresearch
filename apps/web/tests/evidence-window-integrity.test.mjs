import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import {
  approvedAgenda,
  fixtureInput,
  fullArchive,
  intent,
  requiredBody,
  selectWindows,
  unresolved,
} from './research-fixtures.mjs';
import {
  checkedSearchOutput,
  evidenceTokens,
} from '../src/lib/agents/search/evidence.ts';
import { originalReader } from '../src/lib/agents/search/sourceWindows.ts';
import { reportBudget } from '../src/lib/agents/search/reportBudget.ts';
import { countTokens, modelCapacity } from '../src/lib/models/context.ts';
import { writerLookup } from '../src/lib/agents/search/reportFollowup.ts';
import {
  decline,
  proposalIssue,
} from '../src/lib/agents/search/semanticCalculations.ts';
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
const { researchReport, reassessReport } =
  await import('../src/lib/agents/search/reportResearch.ts');
hooks.deregister();

const lead = '门店抽样记录显示本月订单增加。';
const objection = '同地区撤单率也同时上升。';
const counterTo = '同地区本月订单增加且撤单率没有上升。';
const privateText = '专有观测记录提到邻近门店临时闭店。';
const section = '需求变化';
const plan = {
  topic: '零售需求',
  market: '零售 需求 订单',
  industry: '库存 变化 样本',
  checks: [],
  filings: [],
  sections: [section],
  design: {
    question: '需求是否增加？',
    scope: '门店',
    method: 'empirical',
    chapters: [
      {
        question: '订单是否增加？',
        comparison: '撤单率',
        alternative: '周边门店闭店',
        evidence: '订单明细',
        query: '订单 数据',
      },
    ],
  },
};
const file = (content, id = 'f', index = 0) => ({
  content,
  metadata: {
    fileId: id,
    url: 'file_id://' + id,
    chunkIndex: index,
    retrievalMethod: 'original',
    evidenceType: 'excerpt',
  },
});
const web = (content, url = 'https://example.org/report') => ({
  content,
  metadata: { url, evidenceType: 'excerpt', plainBody: true },
});
const result = (results) => ({ type: 'search_results', results });
const input = (generateObject, policy = 'local', fileIds = ['f']) =>
  fixtureInput({
    followUp: '## ' + section + '\n核对附件和可比记录',
    decision: {
      policy,
      ...requiredBody(section),
      requireFiles: true,
      requirePublic: policy === 'open',
    },
    config: {
      mode: 'quality',
      deepResearch: true,
      sources: ['web'],
      fileIds,
      llm: { modelId: 'gpt-4', generateObject },
    },
    chatHistory: [],
  });
const audit = (quote = '', gap = '缺少订单记录') => ({
  coverage: [{ sectionIndex: 1, sourceIndex: quote ? 1 : 0, quote, gap }],
  tests: [unresolved()],
});
const session = { emitBlock() {} };

const orders = '两家门店本月分别收到 12 件和 14 件订单。';
function orderAnalysis(quote = orders) {
  return {
    reason: '合并订单',
    inputs: ['12', '14'].map((literal, i) => ({
      id: 'x' + i,
      sourceIndex: 1,
      page: 0,
      quote,
      literal,
      decimal: literal,
      unit: '件',
      subject: '门店' + i,
      period: '本月',
      metric: '订单',
      scope: '门店',
    })),
    steps: [
      {
        id: 'total',
        sectionIndex: 1,
        metric: '总订单',
        unit: '件',
        operation: 'add',
        left: 'x0',
        right: 'x1',
        precision: 0,
        rationale: '合计',
      },
    ],
  };
}

test('a calculation ban applies to searches, final audit and reassessment even if a valid proposal is injected', async () => {
  const quote = orders;
  const source = web(quote);
  const injected = orderAnalysis();
  assert.equal(proposalIssue(injected, [source], [section]), undefined);
  let allowed = false;
  const audits = [];
  const request = {
    followUp: '## ' + section + '\n只列原文，禁止计算。',
    chatHistory: [],
    config: {
      mode: 'speed',
      deepResearch: true,
      sources: ['web'],
      fileIds: [],
      llm: {
        modelId: 'gpt-4o',
        generateObject({ schema, messages }) {
          const { shape } = schema;
          if (shape.firstRelevantTurn)
            return intent({ ...requiredBody(section), allowCalculation: allowed });
          if (shape.agendaChecks) return approvedAgenda(messages);
          if (shape.sections) {
            const { chapters, ...design } = plan.design;
            return {
              ...plan,
              design,
              sections: [{ heading: section, chapter: chapters[0] }],
            };
          }
          assert.ok(
            shape.coverage,
            'no confirmation or calculation tool may run',
          );
          assert.equal(!!shape.analysis, allowed);
          if (!allowed) {
            assert.doesNotMatch(
              messages[0].content,
              /growthPct|fresh proposal/,
            );
            const payload = JSON.parse(messages[1].content.split('\n')[0]);
            assert.equal(payload.priorReview?.calculations, undefined);
          }
          audits.push(!!shape.queries);
          const response = audit(quote);
          if (shape.queries) {
            response.tests[0].next = 'original';
            response.queries = ['门店 订单 记录'];
          }
          // First omit analysis entirely. Then try to inject a usable plan.
          if (!allowed && audits.length > 1) response.analysis = injected;
          return response;
        },
      },
    },
  };
  const run = () =>
    researchReport(session, request, async () => result([source]));
  const { report } = await run();
  const refreshed = await reassessReport(
    request,
    report,
    [source, web(objection, 'https://example.org/b')],
    1,
  );
  assert.deepEqual(audits, [true, false, false]);
  for (const { analysis } of [report, refreshed]) {
    assert.deepEqual(analysis.plan, decline());
    assert.deepEqual(analysis.results, []);
    assert.equal(analysis.confirmation, null);
  }
  assert.notEqual(report.analysis.basis, refreshed.analysis.basis);
  allowed = true;
  request.followUp = '## ' + section + '\n可以计算。';
  await assert.rejects(run(), { stage: 'report.gaps' });
  await assert.rejects(
    reassessReport(request, { ...report, intent: intent() }, [source], 1),
    { stage: 'report.reassess' },
  );
});

test('subsequent audits retain the full gap and all leads but need current originals and fresh calculation approval', async () => {
  const gap = '缺少分店撤单记录。'.repeat(150) + '仅限周日，节假日除外。';
  const source = web(orders + objection);
  const counter = { sourceIndex: 1, quote: objection };
  const { chapters, ...design } = plan.design;
  let confirmations = 0;
  const notes = [];
  const request = {
    followUp: '## ' + section + '\n合计门店订单并评估撤单影响。',
    chatHistory: [],
    config: {
      mode: 'speed',
      deepResearch: true,
      sources: ['web'],
      fileIds: [],
      llm: {
        modelId: 'gpt-4',
        generateObject({ schema, messages }) {
          const { shape } = schema;
          if (shape.firstRelevantTurn) return intent(requiredBody(section));
          if (shape.agendaChecks) return approvedAgenda(messages);
          if (shape.sections)
            return {
              ...plan,
              design,
              sections: [{ heading: section, chapter: chapters[0] }],
            };
          if (shape.authorized) {
            confirmations++;
            return {
              authorized: true,
              reason: '两店可比',
              readings: orderAnalysis().inputs.map(({ id, decimal }) => ({
                id,
                decimal,
                valid: true,
              })),
            };
          }
          if (shape.reopen) return { reopen: [] };
          assert.ok(shape.coverage);
          const { priorReview, newSourcesAfter, question } = JSON.parse(
            messages[1].content.split('\n')[0],
          );
          assert.equal(question, request.followUp);
          if (priorReview) {
            assert.match(messages[0].content, /fresh proposal/);
            assert.doesNotMatch(
              JSON.stringify(priorReview),
              /sourceIndex|passageIndex|inputs|steps/,
            );
            assert.ok(countTokens(JSON.stringify(priorReview), modelCapacity('gpt-4')) > 512);
            assert.ok(priorReview.tests[0].missing.includes(gap));
          }
          notes.push(priorReview);
          const response = audit(orders, gap);
          if (shape.queries) response.queries = ['门店 撤单 记录'];
          response.tests[0] = {
            ...unresolved(),
            counter: true,
            counterTo,
            contrast: counter,
            rival: 'supported',
            next: 'original',
          };
          // New records invalidate the earlier comparability assumption.
          response.analysis = newSourcesAfter ? decline() : orderAnalysis();
          return response;
        },
      },
    },
  };
  const { report } = await researchReport(session, request, async () =>
    result([source]),
  );
  const refreshed = await reassessReport(
    request,
    report,
    [source, web('两店记录包含重复调拨订单。', 'https://example.org/b')],
    1,
  );
  assert.equal(notes.length, 3);
  assert.equal(notes[0], undefined);
  for (const note of notes.slice(1)) {
    assert.equal(note.tests[0].question, chapters[0].question);
    assert.deepEqual(note.tests[0].counterexamples, [
      {
        observation: objection,
        recheck: {
          question: chapters[0].question,
          scope: unresolved().scope,
          proposition: counterTo,
        },
      },
    ]);
    assert.deepEqual(note.calculations, [
      {
        sectionIndex: 1,
        metric: '总订单',
        operation: 'add',
        display: '26',
        unit: '件',
      },
    ]);
  }
  assert.equal(confirmations, 2);
  assert.equal(report.analysis.results[0].display, '26');
  assert.deepEqual(refreshed.analysis.results, []);
  assert.equal(refreshed.analysis.confirmation, null);
});

test('a new calculation gap preserves the original dispute and targets the evidence actually missing', async () => {
  const sources = [web(orders), web(objection, 'https://example.org/b')];
  const originalGap = '撤单口径有冲突。';
  const newGap = '尚缺跨店调拨明细。';
  const assessment = {
    sectionIndex: 1,
    resultIds: ['total'],
    gap: newGap,
    impact: '订单合计可能含调拨。',
    priority: 'secondary',
    next: 'original',
    superseded: [],
  };
  const reassess = (change) =>
    reassessReport(
      {
        followUp: '核对订单。',
        chatHistory: [],
        config: {
          llm: {
            modelId: 'gpt-4o',
            generateObject({ schema: { shape }, messages }) {
              if (shape.authorized)
                return {
                  authorized: true,
                  reason: '订单数',
                  readings: orderAnalysis().inputs.map(({ id, decimal }) => ({
                    id, decimal, valid: true,
                  })),
                };
              if (shape.reopen) {
                const payload = JSON.parse(messages[1].content.split('\n')[0]);
                assert.equal(payload.prior[0].status, 'conflict');
                assert.equal(payload.prior[0].objections[0].counterIndex, 1);
                assert.equal(payload.results[0].id, 'total');
                assert.doesNotMatch(messages[1].content, /Report every required/);
                return { reopen: [{ ...assessment, ...change }] };
              }
              const review = audit(orders, originalGap);
              review.analysis = orderAnalysis();
              review.tests[0] = {
                ...unresolved(),
                status: 'conflict',
                next: 'comparison',
                contrast: { sourceIndex: 2, quote: objection },
                counter: true,
                counterTo,
                rival: 'supported',
              };
              return review;
            },
          },
        },
      },
      { ...plan, intent: intent(), limitations: [] },
      sources,
      1,
    );
  const current = await reassess({});
  const [question] = current.questions;
  assert.equal(question.status, 'conflict');
  assert.equal(question.next, 'original');
  assert.equal(question.priority, 'secondary');
  assert.equal(question.missing, originalGap + ' ' + newGap);
  assert.equal(question.counter[0].challenge.proposition, counterTo);
  assert.ok(!question.counter[0].challenge.historical);
  for (const change of [
    { resultIds: ['x0'] },
    { superseded: [2] },
    { next: undefined },
  ]) {
    await assert.rejects(reassess(change), { stage: 'report.reconsider' });
  }
});

test('tool provenance also gates every attachment alias before it can enter planning', () => {
  const alias = { fileId: 'other', name: '另一件材料' };
  const upload = file(lead);
  upload.metadata.aliases = [alias];
  const page = web(lead);
  page.metadata.aliases = [alias];
  for (const [record, tool] of [
    [upload, 'uploads_search'],
    [page, 'web_search'],
  ]) {
    assert.throws(
      () => checkedSearchOutput(result([record]), tool, ['f'], []),
      /Invalid research action/,
    );
  }
  checkedSearchOutput(result([upload]), 'uploads_search', ['f', 'other'], []);
});

test('a local corpus with no initially selected windows is revisited without reloading or asking for public queries', async () => {
  const calls = [],
    reviews = [];
  const request = input(({ schema, messages }) => {
    if (schema.shape.sections) return plan;
    if (schema.shape.priority)
      return selectWindows(
        messages,
        (text, need) => need.includes('missing') && text === lead,
      );
    reviews.push(Boolean(schema.shape.queries));
    return audit(messages[1].content.includes(lead) ? lead : '');
  });
  const response = await researchReport(session, request, async (_, tool) => {
    calls.push(tool);
    return result(fullArchive(file(lead)));
  });
  assert.deepEqual(calls, ['uploads_search']);
  assert.deepEqual(reviews, [false, false]);
  assert.deepEqual(
    response.searchFindings.map((s) => s.content),
    [lead],
  );
});

test('verified public observations still trigger a local revisit for a missed required attachment', async () => {
  const calls = [];
  let privateSeen = false;
  const request = input(({ schema, messages }) => {
    if (schema.shape.sections) return plan;
    if (messages[1].content.includes(privateText)) privateSeen = true;
    if (schema.shape.priority)
      return selectWindows(
        messages,
        (text, need) =>
          text === lead ||
          text === objection ||
          (text === privateText && need.includes('missingFiles')),
      );

    return {
      coverage: [{ sectionIndex: 1, sourceIndex: 1, quote: lead, gap: '' }],
      tests: [
        {
          ...unresolved(),
          status: 'verified',
          rival: 'weakened',
          next: 'none',
          contrast: { sourceIndex: 2, quote: objection },
        },
      ],
      queries: [],
    };
  }, 'open');
  const response = await researchReport(session, request, async (_, tool) => {
    assert.equal(privateSeen, false);
    calls.push(tool);
    return result(
      tool === 'uploads_search'
        ? fullArchive(file(privateText))
        : [web(lead), web(objection, 'https://example.org/other')],
    );
  });
  assert.ok(response.searchFindings.some((s) => s.content === privateText));
  assert.equal(calls.filter((c) => c === 'uploads_search').length, 1);
  assert.equal(response.report.questions[0].status, 'verified');
});

test('bounded rereading favors the requested publication over copies of the same field in unrelated files', async () => {
  const budget = { ...reportBudget('gpt-4o', '核对'), evidenceTokens: 2048 };
  const reader = originalReader(
    {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        return selectWindows(
          messages,
          (text, need) => need.includes('对照') && text.includes('撤单率'),
        );
      },
    },
    budget,
    '订单',
  );
  const wanted = file(objection, 'target', 3);
  const other = file(objection, 'others', 3);
  const rows = [other, ...fullArchive(file(lead, 'filler')), wanted];
  assert.deepEqual(await reader.select([rows]), []);
  const space = evidenceTokens([wanted], budget);
  const selected = await reader.supplement([], [], '对照', space, [
    'file_id://target',
  ]);
  assert.deepEqual(selected, [wanted]);
  const remainder = await reader.supplement(selected, [], '对照', space);
  assert.deepEqual(remainder, [other]);
});

test('the same windows are reranked only when the requested observation changes', async () => {
  const budget = { ...reportBudget('gpt-4o', '订单'), evidenceTokens: 2048 };
  const rows = fullArchive(file(lead), objection);
  let calls = 0;
  const reader = originalReader(
    {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        calls++;
        return selectWindows(
          messages,
          (text, need) => text === (need.includes('撤单') ? objection : lead),
        );
      },
    },
    budget,
    '订单',
  );
  const first = await reader.select([rows]);
  assert.deepEqual(first, [rows[0]]);
  const initial = calls;
  const repeat = () =>
    reader.select(
      [rows, rows],
      [{ source: first[0], quote: lead, required: true }],
      [],
      '撤单',
    );
  const next = await repeat();
  assert.deepEqual(next, [rows[0], rows.at(-1)]);
  assert.ok(initial > 1);
  assert.equal(calls, initial * 2);
  assert.deepEqual(await repeat(), next);
  assert.equal(calls, initial * 2);
  assert.ok(evidenceTokens(next, budget) <= budget.evidenceTokens);
});

for (const deepResearch of [false, true])
  test(
    'window selection follows the latest ' +
      (deepResearch ? 'calculation' : 'coverage') +
      ' gap before the last audit',
    async () => {
      const missing =
        '已确认订单量。'.repeat(deepResearch ? 16 : 150) +
        '不包含门店调拨，不得当作实际销售。仍缺逐店撤单明细。';
      const { chapters, ...design } = plan.design;
      let audits = 0;
      const llm = {
        modelId: 'gpt-4',
        generateObject({ schema: { shape }, messages }) {
          if (shape.firstRelevantTurn) return intent(requiredBody(section));
          if (shape.agendaChecks) return approvedAgenda(messages);
          if (shape.sections)
            return deepResearch
              ? {
                  ...plan,
                  design,
                  sections: [{ heading: section, chapter: chapters[0] }],
                }
              : plan;
          if (shape.priority) {
            const need = messages[1].content.split('\n')[1];
            if (need) {
              assert.doesNotMatch(need, /sourceIndex|passageIndex/);
              const hints = JSON.parse(need);
              if (deepResearch) {
                const [gap] = hints.needs;
                assert.equal(gap.question, chapters[0].question);
                assert.equal(gap.alternative, chapters[0].alternative);
                assert.equal(gap.missing, '待核初步订单 ' + missing);
                assert.match(gap.missing, /不得当作实际销售/);
              } else {
                assert.ok(countTokens(need, modelCapacity('gpt-4')) > 512);
                assert.deepEqual(hints.needs, [{ question: section, missing }]);
              }
            }
            return selectWindows(
              messages,
              (text) =>
                (text === orders && (!need || !deepResearch)) ||
                (text === objection && !!need),
            );
          }
          if (shape.authorized)
            return {
              authorized: true,
              reason: '两店可比',
              readings: orderAnalysis().inputs.map(({ id, decimal }) => ({
                id,
                decimal,
                valid: true,
              })),
            };
          if (shape.reopen)
            return {
              reopen: [
                {
                  sectionIndex: 1,
                  resultIds: ['total'],
                  gap: missing,
                  impact: '需排除撤单',
                  priority: 'decisive',
                  next: 'original',
                  superseded: [],
                },
              ],
            };
          assert.ok(shape.coverage);
          const records = messages[1].content
            .split('\n')
            .slice(1)
            .map(JSON.parse);
          if (++audits === 1) {
            assert.deepEqual(
              records.map((s) => s.content),
              [orders],
            );
            return {
              ...audit(orders, deepResearch ? '待核初步订单' : missing),
              analysis: deepResearch ? orderAnalysis() : decline(),
              queries: ['门店 订单 对照 样本'],
            };
          }
          // The new window must be visible before the fallback supplement.
          // In the calculation case the first window survives only via its pin.
          assert.deepEqual(
            records.map((s) => s.content),
            [orders, objection],
          );
          return {
            ...audit(orders, ''),
            tests: [
              {
                ...unresolved(),
                status: 'verified',
                next: 'none',
                rival: 'supported',
                counter: true,
                counterTo,
                contrast: { sourceIndex: 2, quote: objection },
              },
            ],
            analysis: decline(),
          };
        },
      };
      const request = {
        followUp: '## ' + section + '\n核实订单变化',
        chatHistory: [],
        config: {
          mode: 'balanced',
          deepResearch,
          sources: ['web'],
          fileIds: [],
          llm,
        },
      };
      const calls = [];
      const response = await researchReport(
        session,
        request,
        async (_, tool, args) => {
          calls.push(tool);
          assert.doesNotMatch(JSON.stringify(args), /逐店撤单明细|反例 原始数据/);
          return result(fullArchive(web(orders), objection));
        },
      );
      assert.deepEqual(calls, ['web_search', 'web_search']);
      assert.equal(audits, 2);
      assert.deepEqual(
        response.searchFindings.map((s) => s.content),
        [orders, objection],
      );
    },
  );

test('large source labels may exceed the preferred window without exhausting the entire budget', async () => {
  const budget = { ...reportBudget('gpt-4o', '目标'), evidenceTokens: 2048 };
  const long = web(lead);
  long.metadata.title = '试验'.repeat(150);
  const reader = originalReader(
    {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        return selectWindows(messages, (text) => text.includes(lead));
      },
    },
    budget,
    '核实',
  );
  assert.ok(evidenceTokens([long], budget) < budget.evidenceTokens);
  const selected = await reader.select([
    [long, ...fullArchive(file(objection))],
  ]);
  assert.deepEqual(selected, [long]);
});

test('a writer lookup names a publication, spends remaining space on its pages and never reloads the archive', async () => {
  const calls = [];
  const record = file(objection, 'f', 2);
  const request = input(
    ({ schema, messages }) => {
      if (schema.shape.sections) return plan;
      if (schema.shape.priority)
        return selectWindows(messages, (text, need) => {
          if (need.includes('对照字段')) return true;
          return text === lead;
        });
      return audit(lead, '缺少对照');
    },
    'local',
    ['f', 'other'],
  );
  const { report, searchFindings } = await researchReport(
    session,
    request,
    async (_, tool) => {
      calls.push(tool);
      return result([
        file(lead),
        ...fullArchive(file('同名记录', 'other')),
        record,
      ]);
    },
  );
  assert.deepEqual(
    searchFindings.map((s) => s.content),
    [lead],
  );
  assert.match(report.limitations.join(' '), /incomplete coverage/);
  const lookup = writerLookup(report);
  const need = [{ sectionIndex: 1, sourceIndex: 1, query: '对照字段' }];
  const extra = await lookup(need, searchFindings);
  assert.ok(extra.some((s) => s.content === objection));
  assert.equal(extra.filter((s) => s.content === objection).length, 1);
  const refreshed = await reassessReport(
    request,
    report,
    [...searchFindings, ...extra],
    searchFindings.length,
  );
  assert.doesNotMatch(refreshed.limitations.join(' '), /incomplete coverage/);
  assert.match(report.limitations.join(' '), /incomplete coverage/);
  assert.notDeepEqual(
    report.limitations.filter((l) => l.includes('未纳入')),
    refreshed.limitations.filter((l) => l.includes('未纳入')),
  );
  assert.deepEqual(await lookup(need, [...searchFindings, ...extra]), []);
  assert.deepEqual(calls, ['uploads_search']);
});

test('overlapping retained quotes can share a larger intact window within the actual prompt allowance', async () => {
  const budget = { ...reportBudget('gpt-4o', '核实'), evidenceTokens: 2048 };
  const content = Array.from({ length: 170 }, (_, i) => '样本' + i + '。').join(
    '',
  );
  const first = web(content);
  const reader = originalReader(
    {
      modelId: 'gpt-4o',
      generateObject({ messages }) {
        return selectWindows(messages, () => false);
      },
    },
    budget,
    '检查',
  );
  assert.deepEqual(await reader.select([[first]]), [first]);
  const anchors = [
    content.slice(0, 213),
    content.slice(203, 390),
    content.slice(378, 560),
  ].map((quote) => ({ source: first, quote, required: true }));
  const selected = await reader.select(
    [[first, ...fullArchive(file(lead))]],
    anchors,
  );
  assert.ok(
    anchors.every(({ quote }) =>
      selected.some((s) => s.content.includes(quote)),
    ),
  );
  assert.ok(evidenceTokens(selected, budget) <= budget.evidenceTokens);
});

test('draft status declared on a cover survives later windows and separate uploaded pages', async () => {
  const { locateQuote } =
    await import('../src/lib/agents/search/reportQuestions.ts');
  const { partitionOriginal, originalRecords } =
    await import('../src/lib/agents/search/sourceWindows.ts');
  const draft = web(
    '本办法为征求意见稿。\n' + '其他事项。'.repeat(600) + '\n' + lead,
  );
  const budget = reportBudget('gpt-4o', '核实');
  const spans = partitionOriginal(draft, budget, 320);
  assert.ok(spans.length > 1);
  const cover = file('本办法为征求意见稿。');
  const records = originalRecords([
    [cover, file(lead, 'f', 1), file(lead, 'independent')],
  ]);
  for (const s of [draft, spans.at(-1), records[1]]) {
    assert.equal(
      locateQuote({ sourceIndex: 1, quote: lead }, [s]).needsReview,
      true,
    );
  }
  assert.equal(
    locateQuote({ sourceIndex: 1, quote: lead }, [records[2]]).needsReview,
    false,
  );
});

test('links are never silently truncated or dropped when the web is disabled', async () => {
  const { checkedLinks } = await import('../src/lib/agents/search/errors.ts');
  const urls = Array.from({ length: 33 }, (_, i) => 'https://example.org/' + i);
  assert.throws(
    () => checkedLinks(urls.slice(0, 1), false, 3),
    /未启用网页访问/,
  );
  assert.throws(
    () => checkedLinks(urls.slice(0, 4), true, 3),
    /3 条指定链接.*4 条/,
  );
  for (const [deepResearch, mode, max] of [
    [true, 'quality', 32],
    [true, 'speed', 12],
    [false, 'quality', 3],
  ]) {
    const links = urls.slice(0, max + 1);
    const request = {
      config: {
        deepResearch,
        mode,
        fileIds: [],
        sources: ['web'],
        llm: {
          generateObject() {
            assert.fail('must stop before planning');
          },
        },
      },
      chatHistory: [],
      followUp: links.join(' '),
    };
    const context = {
      policy: 'links',
      history: [],
      previous: [],
      intent: intent({ policy: 'links', approvedLinks: links }),
    };
    await assert.rejects(
      researchReport(
        session,
        request,
        async () => assert.fail('unexpected tool call'),
        context,
      ),
      new RegExp(max + ' 条指定链接'),
    );
  }
});

test('a warning in the middle of a visual page never taints native evidence on the next physical page', async () => {
  const { locateQuote } =
    await import('../src/lib/agents/search/reportQuestions.ts');
  const { partitionOriginal } =
    await import('../src/lib/agents/search/sourceWindows.ts');
  const source = {
    content:
      '[PDF 第 1 页]\n[视觉识别 待核]\n' +
      '受损'.repeat(106) +
      '\n[PDF 第 2 页]\n' +
      lead,
    metadata: { url: 'https://example.org/log.pdf', evidenceType: 'excerpt' },
  };
  const spans = partitionOriginal(source, reportBudget('gpt-4o', '任务'), 280);
  const last = locateQuote({ sourceIndex: spans.length, quote: lead }, spans);
  assert.equal(last.page, 2);
  assert.equal(last.needsReview, false);
  assert.equal(spans.map((r) => r.content).join(''), source.content);
  for (const [i, s] of spans.entries())
    if (s.content.includes('受损'.repeat(8)))
      assert.equal(
        locateQuote({ sourceIndex: i + 1, quote: '受损'.repeat(8) }, spans)
          .needsReview,
        true,
      );
});
