import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recentHistory } from '../src/lib/agents/search/evidence.ts';
import { financialResearch } from '../src/lib/agents/search/financialResearch.ts';
import {
  reportContext,
  reportFormat,
  reportQuestion,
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
const { researchReport } =
  await import('../src/lib/agents/search/reportResearch.ts');
const { writeReport } =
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
  const { history } = reportContext(request(undefined, chain));
  assert.equal(history[0].content, brief);
  assert.equal(history.at(-2).content, '继续补充11');
  assert.match(history.at(-1).content, /## 验收分期/);
  assert.doesNotMatch(
    JSON.stringify(history),
    /旧文|旅游|842|42|PDF 第|sourceIndices|invalid.example/,
  );
  assert.ok(history.reduce((s, m) => s + m.content.length, 0) <= 5000);
  for (const budget of [0, 1, 2, 3, 4, 5, 6, 17, 4000]) {
    const result = recentHistory(
      [user('🌱数据🌱'.repeat(1000)), assistant('a')],
      budget,
    );
    assert.ok(result.reduce((s, m) => s + m.content.length, 0) <= budget);
    assert.ok(result.every((m) => m.content.isWellFormed()));
  }
});

test('user scope reaches verification without promoting an assistant answer or changing the original request', () => {
  const input = request();
  const { history, previous } = reportContext(input);
  const question = reportQuestion({ ...input, chatHistory: history });
  assert.ok(question.includes(brief));
  assert.ok(question.endsWith(input.followUp));
  assert.doesNotMatch(question, /验收分期|842/);
  assert.equal(input.chatHistory[1].content, reply);
  assert.match(reportFormat(input, previous), /纯文字/);
  assert.deepEqual(reportContext(request('新话题，研究城市热岛')).history, []);
  for (const fileIds of [['f'], []]) {
    const local = request('继续，改用公开来源', [
      user('仅使用附件调研'),
      assistant('内部原文'),
    ]);
    local.config.fileIds = fileIds;
    assert.deepEqual(reportContext(local).history, [user('仅使用附件调研')]);
  }
});

test('latest scope controls the information cutoff, output format and length independently', () => {
  const old = ['估值报告。' + brief + '最多500字。'];
  const today = '2026-10-11';
  const finance = (q, p = old) =>
    financialResearch(q, { method: 'industry' }, today, p);
  assert.equal(finance('继续').cutoff, '2024-06-30');
  assert.equal(finance('继续').kind, 'valuation');
  assert.equal(finance('继续，改做信用分析').kind, 'credit');
  assert.equal(finance('继续，截止日改为2025年3月2日').cutoff, '2025-03-02');
  assert.equal(finance('更新到今天').cutoff, today);
  assert.equal(finance('继续', ['2024年年报']).cutoff, today);
  assert.equal(finance('继续', ['2024年年报']).current, false);
  assert.match(reportFormat(request(), old), /纯文字\n不超过500字/);
  assert.equal(
    reportFormat(request('改成800字，增加图表'), old),
    '改成800字，增加图表',
  );
  assert.doesNotMatch(reportFormat(request('继续，取消字数限制'), old), /500/);
  const custom = request('城市热岛');
  custom.config.systemInstructions = '默认纯文字';
  assert.match(reportFormat(custom, []), /纯文字/);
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

test('a restricted follow-up reaches only upload search, even if the planner asks for a forecast', async () => {
  const input = request('再深入一点', [
    user('只看附件，' + brief),
    assistant('上轮私有原文'),
  ]);
  input.config.fileIds = ['f'];
  const tools = [];
  input.config.llm = {
    async generateObject({ messages, schema }) {
      assert.doesNotMatch(JSON.stringify(messages), /上轮私有原文/);
      if (schema.shape.sections) {
        assert.match(JSON.stringify(messages), /长三角/);
        return plan;
      }
      assert.ok(!schema.shape.queries);
      assert.match(messages[1].content, /"forecastRequested":false/);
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
  assert.equal(result.report.forecastRequested, false);
  for (const restriction of ['只用附件', '只查链接 https://example.org/old']) {
    const unavailable = request('继续分析', [
      user(restriction),
      assistant('https://example.org/other'),
    ]);
    await assert.rejects(
      researchReport(session, unavailable, assert.fail),
      /No enabled research source/,
    );
  }
});

test('the evidence review, both draft groups and independent editor all receive the same user scope', async () => {
  const input = request();
  input.config.deepResearch = true;
  const stages = [];
  const scoped = (messages) => {
    const text = JSON.stringify(messages);
    assert.match(text, /长三角/);
    assert.match(text, /继续展开第二章/);
    assert.doesNotMatch(text, /842亿元|sourceIndices|无关正文/);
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
      assert.doesNotMatch(question, /验收分期/);
      stages.push('editor');
      return { edits: [], notes: ['按季度结算。'], blockers: [] };
    },
    async *streamText({ messages }) {
      scoped(messages);
      assert.match(messages.at(-2).content, /验收分期/);
      assert.match(messages.at(-1).content, /纯文字/);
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
  const { history } = reportContext(request('再深入一点', earlier));
  assert.match(history[0].content, /只看工作日，排除节假日。/);
  assert.match(history[1].content, /只看晚高峰/);
  assert.ok(history.reduce((s, m) => s + m.content.length, 0) <= 4000);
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

test('a generic chapter title retains a qualitative lead for a challenge, but no old citations or numeric claims', () => {
  const earlier = [
    user('研究晶圆代工回款'),
    assistant(
      '## 结论\n\n应收减少可能只是老订单集中结算[9]。\n\n## 反例\n\n增速达到25%[7]。',
    ),
  ];
  const input = request('继续，怎么验证上面的结论？', earlier);
  const { history } = reportContext(input);
  assert.match(history.at(-1).content, /老订单集中结算/);
  assert.doesNotMatch(history.at(-1).content, /\[9\]|25%|\[7\]/);
  assert.doesNotMatch(
    reportQuestion({ ...input, chatHistory: history }),
    /老订单集中结算/,
  );
});
