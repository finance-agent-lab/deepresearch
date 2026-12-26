import {
  approvedAgenda,
  fixtureInput,
  fixtureBrief,
  decline,
  intent,
  checked,
  unresolved,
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
import assert from 'node:assert/strict';
import { zodResponseFormat } from 'openai/helpers/zod';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  reportContext,
  reportQuestion,
  resolveReportContext,
} from '../src/lib/agents/search/reportContext.ts';

const oldDataDir = process.env.DATA_DIR;
const temp = mkdtempSync(join(tmpdir(), 'vane-context-'));
process.env.DATA_DIR = temp;
after(() => {
  if (oldDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = oldDataDir;
  rmSync(temp, { recursive: true, force: true });
});

const hooks = registerHooks({
  resolve(s, c, next) {
    if (s.startsWith('@/'))
      return next(
        new URL('../src/' + s.slice(2) + '.ts', import.meta.url).href,
        c,
      );
    if (
      s.startsWith('.') &&
      !s.endsWith('.ts') &&
      c.parentURL?.includes('/src/lib/agents/search/')
    )
      return next(s + '.ts', c);
    return next(s, c);
  },
});
const { researchReport: runresearchReport } =
  await import('../src/lib/agents/search/reportResearch.ts');
const { writeReport: runwriteReport } =
  await import('../src/lib/agents/search/reportWriter.ts');
hooks.deregister();

const user = (content) => ({ role: 'user', content });
const assistant = (content) => ({ role: 'assistant', content });
const brief =
  '比较长三角两家零部件企业，研究回款，资料截至2024年6月，不做预测，纯文字。';
const reply = [
  '# 回款与需求',
  '## 订单',
  '无关正文'.repeat(2000),
  '## 验收分期 [42]（PDF 第 8 页）',
  '旧结论为842亿元[42]。https://invalid.example/private',
  '```echart\n{"sourceIndices":[42]}\n```',
  '## 结尾',
  '冗长旧文'.repeat(2000),
].join('\n');
const request = (
  followUp = '继续展开第二章',
  previous = [user(brief), assistant(reply)],
) => ({
  chatHistory: previous,
  followUp,
  config: {
    mode: 'quality',
    sources: ['web'],
    fileIds: [],
    systemInstructions: '',
  },
});

test('retain the original task and chapter map through long reports within the real character budget', () => {
  const chain = [user('无关的旅游咨询'), user(brief)];
  for (let i = 0; i < 12; ++i)
    chain.push(assistant(reply), user('继续补充' + i));
  chain.push(assistant(reply));
  const { history } = reportContext(
    request(undefined, chain),
    intent({ firstRelevantTurn: 2, allowPriorAnswers: true }),
  );
  assert.equal(history[0].content, brief);
  assert.equal(history.at(-2).content, '继续补充11');
  assert.equal(history[1].content, reply);
  assert.equal(history.filter((m) => m.content === reply).length, 1);
  assert.equal(
    history.at(-1).content,
    '[Identical to previous assistant turn 2]',
  );
  assert.doesNotMatch(JSON.stringify(history), /旅游/);
});

test('user scope reaches verification without promoting an assistant answer or changing the original request', () => {
  const input = request();
  const { history } = reportContext(
    input,
    intent({ firstRelevantTurn: 1, allowPriorAnswers: true }),
  );
  const question = reportQuestion({ ...input, chatHistory: history });
  assert.ok(question.includes(brief));
  assert.ok(question.endsWith(input.followUp));
  assert.match(question, /Earlier turns \(unverified\)/);
  assert.match(question, /验收分期/);
  assert.equal(input.chatHistory[1].content, reply);
  assert.deepEqual(
    reportContext(request('新话题，研究城市热岛'), intent()).history,
    [],
  );
  for (const fileIds of [['f'], []]) {
    const local = request('继续，改用公开来源', [
      user('仅使用附件调研'),
      assistant('内部原文'),
    ]);
    local.config.fileIds = fileIds;
    assert.deepEqual(
      reportContext(local, intent({ firstRelevantTurn: 1 })).history,
      [user('仅使用附件调研')],
    );
  }
});
const source = {
  metadata: {
    url: 'file_id://f',
    fileId: 'f',
    title: '调研记录',
    evidenceType: 'excerpt',
  },
  content: '合同约定通过验收后再按季度支付货款。',
};
const plan = {
  topic: '回款',
  market: '企业 回款',
  industry: '企业 验收',
  sections: ['验收'],
  checks: [],
  filings: [],
  forecastRequested: true,
};
const session = { emitBlock() {} };

test('effective cross-language intent cannot grant access to a restricted earlier answer', async () => {
  for (const [policy, fileIds, allowed] of [
    ['local', [], false],
    ['links', [], false],
    ['open', ['f'], false],
    ['open', [], true],
  ]) {
    const input = request('Continue in French with the other region.', [
      user('研究两地的订单'),
      assistant('上轮回答'),
    ]);
    input.config.fileIds = fileIds;
    input.config.llm = {
      modelId: 'gpt-4o',
      generateObject: async () =>
        intent({
          policy,
          firstRelevantTurn: 1,
          allowPriorAnswers: true,
          chinese: false,
        }),
    };
    const result = await resolveReportContext(input);
    assert.equal(result.intent.allowPriorAnswers, allowed);
    assert.equal(result.intent.chinese, false);
    assert.equal(result.policy, policy);
    assert.deepEqual(
      result.history,
      input.chatHistory.slice(0, allowed ? 2 : 1),
    );
  }
});

for (const deepResearch of [true, false])
test('explicit report tasks retain their investigation and evidence, deepResearch=' + deepResearch, async () => {
  const headings = ['封面', '二、验收与结算'];
  const followUp = '只查附件。付款什么时候开始？\n## ' + headings.join('\n## ');
  const input = request(followUp, []);
  input.config.deepResearch = deepResearch;
  input.config.fileIds = ['f'];
  const chapter = {
    question: '验收对付款起点有何约束？',
    comparison: '签约日期',
    alternative: '预付款',
    evidence: '合同中的验收条件和付款条款',
    query: '合同 验收 条款',
  };
  const blank = Object.fromEntries(Object.keys(chapter).map((k) => [k, '']));
  const design = {
    question: '付款什么时候开始？',
    scope: '合同条款',
    method: 'explanatory',
  };
  let plans = 0,
    agendaReviews = 0,
    audits = 0;
  input.config.llm = {
    modelId: 'gpt-4o',
    async generateObject({ schema, messages }) {
      const { properties } = zodResponseFormat(schema, 'report').json_schema
        .schema;
      if (properties.firstRelevantTurn)
        return intent({
          policy: 'local',
          requireFiles: true,
          customOutline: true,
          requestScope: {
            title: null,
            sectionCount: 2,
            headings: [
              { text: headings[0], role: 'format', children: [] },
              { text: headings[1], role: 'body', children: [] },
            ],
            tasks: [{ wording: '付款什么时候开始？', question: '付款义务从何时开始？' }],
            challenges: [],
          },
        });
      if (properties.agendaChecks) {
        agendaReviews++;
        const proposal = JSON.parse(messages[1].content);
        assert.equal(proposal.currentRequest, followUp);
        assert.deepEqual(proposal.sections, headings);
        assert.deepEqual(proposal.challenges, []);
        return approvedAgenda(messages);
      }
      if (properties.sections) {
        assert.equal(messages[1].content, followUp);
        assert.deepEqual(properties.sections.items.required, [
          'heading',
          'chapter',
        ]);
        assert.ok(!properties.design.properties.chapters);
        return {
          ...plan,
          design,
          sections: [
            { heading: headings[0], chapter: blank },
            { heading: ++plans === 1 ? '改名' : headings[1], chapter },
          ],
        };
      }
      assert.ok(properties.coverage);
      const payload = JSON.parse(messages[1].content.split('\n')[0]);
      assert.equal(payload.question, followUp);
      assert.deepEqual(payload.requestedTasks, [{
        wording: '付款什么时候开始？',
        question: '付款义务从何时开始？',
        taskIndex: 1,
        sectionIndex: 2,
      }]);
      assert.deepEqual(payload.sections, headings);
      assert.deepEqual(payload.design, {
        ...design,
        chapters: [blank, chapter],
      });
      const check = unresolved(2);
      if (++audits === 1) {
        // Deliberately malformed first response. A nested counter flag
        // contradicts the test itself and cannot be used as a challenge.
        check.rival = 'uncertain';
        check.contrast = {
          sourceIndex: 1,
          quote: source.content,
          counter: true,
        };
      }
      return {
        coverage: [
          { sectionIndex: 1, sourceIndex: 0, quote: '', gap: '' },
          {
            sectionIndex: 2,
            sourceIndex: deepResearch ? 1 : 0,
            quote: deepResearch ? source.content : '',
            gap: '未见实际付款时间',
          },
        ],
        tests: [check],
        taskEvidence: [{
          taskIndex: 1, sourceIndex: 1, page: 0, quote: source.content, gap: '未见实际付款时间',
        }],
        analysis: decline(),
      };
    },
  };
  const { report } = await runresearchReport(session, input, async () => ({
    type: 'search_results',
    results: [source],
  }));
  assert.equal(plans, 2);
  assert.equal(agendaReviews, 1);
  assert.deepEqual(report.taskSections, [2]);
  assert.equal(report.taskEvidence[0].quote, source.content);
  assert.equal(report.sectionEvidence[1].supporting[0].quote, source.content);
  assert.equal(report.sectionEvidence[1].gap, '未见实际付款时间');
  if (!deepResearch) assert.equal(report.questions[0].status, 'missing');
  assert.equal(audits, 2);
  assert.deepEqual(report.sections, headings);
  assert.deepEqual(report.design, { ...design, chapters: [blank, chapter] });
  assert.deepEqual(
    report.questions.map((q) => q.question),
    [chapter.question],
  );
  assert.equal(report.questions[0].rival, 'untested');
});

test('a model can recover implicit follow-ups across languages without disclosing earlier private answers or changing permissions', async () => {
  const input = request('Is the decline mostly due to timing?', [
    user('另一个无关话题'),
    user('新话题，仅看附件。' + brief),
    assistant('上轮私有原文'),
    user('收款比预计少了将近一半'),
    assistant('内部复核记录'),
  ]);
  input.config.fileIds = ['f'];
  let resolutions = 0;
  input.config.llm = {
    modelId: 'gpt-4o',
    async generateObject({ schema, messages }) {
      const transcript = JSON.stringify(messages);
      assert.match(transcript, /长三角/);
      if (schema.shape.firstRelevantTurn) {
        resolutions++;
        return resolutions === 1
          ? intent({
              firstRelevantTurn: 2,
              policy: 'local',
              requireFiles: true,
            })
          : intent();
      }
      assert.doesNotMatch(transcript, /无关话题|上轮私有原文|内部复核记录/);
      if (schema.shape.agendaChecks) return approvedAgenda(messages);
      if (schema.shape.sections) return plan;
      return {
        analysis: { reason: '仅核对', inputs: [], steps: [] },
        coverage: [
          { sectionIndex: 1, sourceIndex: 1, quote: source.content, gap: '' },
        ],
      };
    },
  };
  const result = await runresearchReport(session, input, async (_, tool) => {
    assert.equal(tool, 'uploads_search');
    return { type: 'search_results', results: [source] };
  });
  assert.equal(resolutions, 1);
  assert.equal(result.report.intent.firstRelevantTurn, 2);
  const replay = reportContext(input, result.report.intent);
  assert.equal(replay.policy, 'local');
  assert.deepEqual(replay.history, [
    input.chatHistory[1],
    input.chatHistory[3],
  ]);
  const reset = await resolveReportContext({
    ...input,
    followUp: '新话题，研究新能源',
  });
  assert.deepEqual(reset.history, []);
  assert.equal(resolutions, 2);
});

test('a restricted follow-up reaches only upload search, even if the planner asks for a forecast', async () => {
  const input = request('再深入一点', [
    user('只看附件，' + brief),
    assistant('上轮私有原文'),
  ]);
  input.config.fileIds = ['f'];
  input.decision = {
    policy: 'local',
    requireFiles: true,
    firstRelevantTurn: 1,
  };
  const tools = [];
  input.config.llm = {
    async generateObject({ messages, schema }) {
      assert.doesNotMatch(JSON.stringify(messages), /上轮私有原文/);
      if (schema.shape.sections) {
        assert.match(JSON.stringify(messages), /长三角/);
        return plan;
      }
      assert.ok(!schema.shape.queries);
      return {
        coverage: [
          { sectionIndex: 1, sourceIndex: 1, quote: source.content, gap: '' },
        ],
      };
    },
  };
  const result = await researchReport(session, input, async (_, tool) => {
    tools.push(tool);
    return { type: 'search_results', results: [source] };
  });
  assert.deepEqual(tools, ['uploads_search']);
  assert.equal(result.report.intent.forecastRequested, false);
  for (const restriction of ['只用附件', '只查链接 https://example.org/old']) {
    const unavailable = request('继续分析', [
      user(restriction),
      assistant('https://example.org/other'),
    ]);
    unavailable.decision = {
      policy: restriction === '只用附件' ? 'local' : 'links',
      requireFiles: restriction === '只用附件',
      firstRelevantTurn: 1,
    };
    await assert.rejects(
      researchReport(session, unavailable, assert.fail),
      /No enabled research source/,
    );
  }
});

test('the evidence review, both draft groups and independent editor all receive the same user scope', async () => {
  const input = request();
  input.decision = {
    firstRelevantTurn: 1,
    allowPriorAnswers: true,
    textOnly: true,
  };
  input.config.deepResearch = true;
  const stages = [];
  const scoped = (messages) => {
    const text = JSON.stringify(messages);
    assert.match(text, /长三角/);
    assert.match(text, /继续展开第二章/);
    assert.match(text, /842亿元/);
    assert.match(text, /unverified/);
  };
  input.config.llm = {
    async generateObject({ messages, schema }) {
      scoped(messages);
      if (schema.shape.facts) {
        stages.push('facts');
        return { facts: [], forecast: null };
      }
      const { question, manuscript } = JSON.parse(messages[1].content);
      assert.ok(manuscript.length);
      assert.match(question, /验收分期/);
      stages.push('editor');
      return { edits: [], notes: ['按季度结算。'], blockers: [] };
    },
    async *streamText({ messages }) {
      scoped(messages);
      assert.match(messages.at(-2).content, /验收分期/);
      assert.match(JSON.stringify(messages), /纯文字/);
      const first = stages.length === 1;
      stages.push('draft');
      yield {
        contentChunk: first
          ? '## 结论\n\n先验收再按季度回款[1]。'
          : '## 业务\n\n支付受验收时点影响[1]。\n\n## 风险\n\n回款条款不能替代实际到账凭证[1]。',
      };
    },
  };
  const publicSource = {
    ...source,
    metadata: { url: 'https://example.org', evidenceType: 'excerpt' },
  };
  const result = await Array.fromAsync(
    writeReport(input, [publicSource], {
      sections: ['结论', '业务', '风险'],
      forecastRequested: false,
      limitations: [],
    }),
  );
  assert.deepEqual(stages, ['facts', 'draft', 'draft', 'editor']);
  assert.match(result[0].contentChunk, /实际到账凭证/);
});

test('a middle scope clause and a later correction survive intervening continue turns', () => {
  const task =
    '城市夜间交通。' +
    '研究材料。'.repeat(900) +
    '只看工作日，排除节假日。' +
    '相关背景。'.repeat(900) +
    '末尾说明。';
  const earlier = [
    user(task),
    user('改为只看晚高峰。'),
    ...Array(9).fill(user('继续')),
  ];
  const { history } = reportContext(
    request('再深入一点', earlier),
    intent({ firstRelevantTurn: 1 }),
  );
  assert.match(history[0].content, /只看工作日，排除节假日。/);
  assert.match(history[1].content, /只看晚高峰/);
  assert.deepEqual(history, earlier);
});

test('provenance for fact selection retains dates and caveats without including URL parameters or file IDs', async () => {
  const { passageSource } =
    await import('../src/lib/agents/search/evidence.ts');
  const record = passageSource({
    metadata: {
      title: '公报',
      url: 'https://example.org/a?key=private',
      publishedDate: '2025-07-08',
      pdfPartial: true,
      evidenceRole: 'conflict',
    },
  });
  assert.equal(record.host, 'example.org');
  assert.equal(record.publishedDate, '2025-07-08');
  assert.equal(record.pdfPartial, true);
  assert.equal(record.retrievalRole, 'conflict');
  assert.equal(passageSource(source).uploaded, true);
  assert.doesNotMatch(
    JSON.stringify([record, passageSource(source)]),
    /private|fileId|file_id/,
  );
});

test('a generic chapter title retains a qualitative lead for a challenge, including untrusted old citations and numeric claims', () => {
  const earlier = [
    user('研究晶圆代工回款'),
    assistant(
      '## 结论\n\n应收减少可能只是老订单集中结算[9]。\n\n## 反例\n\n增速达到25%[7]。',
    ),
  ];
  const input = request('继续，怎么验证上面的结论？', earlier);
  const { history } = reportContext(
    input,
    intent({ firstRelevantTurn: 1, allowPriorAnswers: true }),
  );
  assert.match(history.at(-1).content, /老订单集中结算/);
  assert.deepEqual(history, earlier);
  assert.match(
    reportQuestion({ ...input, chatHistory: history }),
    /never a source/,
  );
});
