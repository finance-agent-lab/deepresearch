import { reportDigest } from '../src/lib/utils/reportIntegrity.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fitsModelContext,
  modelCapacity,
} from '../src/lib/models/context.ts';
import { ModelConfigError } from '../src/lib/config/openai.ts';
import { intent } from './research-fixtures.mjs';
import { reportBudget } from '../src/lib/agents/search/reportBudget.ts';
import OpenAILLM from '../src/lib/models/providers/openai/openaiLLM.ts';

const model = 'gpt-6.2-sol';
test('the selected API client and deployment-specific model windows drive the budget', () => {
  const client = new OpenAILLM({ apiKey: 'test', model: 'gpt-4.1' });
  assert.equal(client.modelId, 'gpt-4.1');
  assert.equal(modelCapacity(client.modelId).windowTokens, 1047576);
  assert.equal(modelCapacity(model).windowTokens, 1050000);
  assert.equal(modelCapacity('gpt-5.4-mini').windowTokens, 400000);
  assert.equal(modelCapacity('gpt-4o-2024-08-06').windowTokens, 128000);
  const options = '{"gpt-4o":64000,"gpt-4o-2024-08-06":40000}';
  assert.equal(modelCapacity('gpt-4o-2024-08-06', options).windowTokens, 40000);
  assert.equal(modelCapacity('gpt-4o-2024-08-07', options).windowTokens, 64000);
  assert.equal(modelCapacity(model, options).source, 'catalog');
  for (const invalid of ['invalid', '[]', '{"gpt-4o":"8000"}', '{"gpt-4o":-2}'])
    assert.throws(
      () => modelCapacity(model, invalid),
      /OPENAI_MODEL_CONTEXT_WINDOWS/,
    );
});
test('unknown models require both limits and empty model IDs are rejected', () => {
  const custom = 'gpt-6.9-sol';
  for (const id of [custom, '', ' ', undefined, 'constructor', '__proto__'])
    assert.throws(() => modelCapacity(id, ''), ModelConfigError);
  for (const raw of [
    ' ',
    '{"":100}',
    '{"constructor":100}',
    '{"gpt-6.9-sol":64000}',
    '{"gpt-6.9-sol":{"windowTokens":64000}}',
    '{"gpt-6.9-sol":{"maxOutput":8192}}',
    '{"gpt-6.9-sol":{"windowTokens":64000,"maxOutput":0}}',
    '{"gpt-6.9-sol":{"windowTokens":64000,"maxOutput":42.5}}',
    '{"gpt-6.9-sol":{"windowTokens":64000,"maxOutput":64001}}',
    '{"gpt-6.9-sol":{"windowTokens":64000,"maxOutput":8192,"other":10}}',
  ])
    assert.throws(() => modelCapacity(model, raw), ModelConfigError);
  const snapshot = custom + '-2026-10-16';
  const settings = JSON.stringify({
    [custom]: { windowTokens: 64000, maxOutput: 8192 },
    [snapshot]: { windowTokens: 42000, maxOutput: 4096 },
  });
  const inherited = modelCapacity(custom + '-2026-10-17', settings);
  assert.equal(inherited.source, 'configured');
  assert.equal(inherited.windowTokens, 64000);
  assert.equal(inherited.maxOutput, 8192);
  assert.equal(modelCapacity(snapshot, settings).windowTokens, 42000);
  assert.equal(modelCapacity(snapshot, settings).maxOutput, 4096);
});
test('capacity is checked before dispatch and limits explicit output requests', (t) => {
  const env = process.env;
  const before = env.OPENAI_MODEL_CONTEXT_WINDOWS;
  t.after(() => {
    if (before === undefined) delete env.OPENAI_MODEL_CONTEXT_WINDOWS;
    else env.OPENAI_MODEL_CONTEXT_WINDOWS = before;
  });
  const model = 'gpt-6.9-sol';
  env.OPENAI_MODEL_CONTEXT_WINDOWS = '{}';
  assert.throws(
    () => new OpenAILLM({ model, apiKey: 'fixture-only' }),
    ModelConfigError,
  );
  env.OPENAI_MODEL_CONTEXT_WINDOWS = JSON.stringify({
    [model]: { windowTokens: 64000, maxOutput: 8192 },
  });
  assert.equal(reportBudget(model, {}).outputReserve, 8192);
  assert.ok(fitsModelContext({ model, max_completion_tokens: 8192 }));
  assert.ok(!fitsModelContext({ model, max_output_tokens: 8193 }));
});
test('request, history and revision headroom are charged once per run', () => {
  const a = reportBudget(model, { request: '研究' }, 2);
  const b = reportBudget(
    model,
    { request: '研究', history: ['保持上次的公司范围。'.repeat(3000)] },
    2,
  );
  assert.ok(b.evidenceTokens < a.evidenceTokens);
  assert.ok(b.evidenceTokens > 500000);
  assert.ok(b.totalEvidenceTokens > b.evidenceTokens);
  assert.equal(b.outputReserve, 128000);
  assert.equal(
    b.totalEvidenceTokens + b.promptTokens + b.outputReserve + b.reviewReserve,
    b.windowTokens,
  );
  assert.throws(
    () => reportBudget('gpt-4', '资料范围。'.repeat(4000)),
    /context exhausted/,
  );
});
import {
  composeBlocks,
  publishedBlocks,
  streamApprovedReport,
  writingTasks,
} from '../src/lib/agents/search/reportBlocks.ts';
import SessionManager from '../src/lib/session.ts';
import { readChatStream, answerText } from '../src/lib/hooks/chatStream.ts';
test('writing is sized by overall intent and model output and refuses an unchanged continuation', async () => {
  assert.equal(
    writingTasks(intent({ writing: { target: 10000 } }).writing, model),
    4,
  );
  assert.equal(writingTasks(intent({ writing: {} }).writing, model), 1);
  assert.equal(
    writingTasks(intent({ writing: { target: 10000 } }).writing, model),
    4,
  );
  assert.ok(
    writingTasks(intent({ writing: { target: 10000 } }).writing, 'gpt-4') > 4,
  );
  assert.equal(
    writingTasks(
      intent({ writing: { concise: true, maximum: 300 } }).writing,
      model,
    ),
    1,
  );
  assert.equal(
    writingTasks(intent({ writing: { split: true } }).writing, model),
    2,
  );
  await assert.rejects(
    composeBlocks([], 2, async () => '重复的段落。'),
    /incomplete/,
  );
});
test('verified chunks preserve markdown structures, paragraph and sentence boundaries, chat updates and final replay', async () => {
  const table =
    '项目 | 金额\n--- | ---\n' + '样本 | 注释见原表[1]。\n'.repeat(120);
  const chart = '~~~echart\n{\n\n"legend": "标注"\n}\n~~~';
  const math = '$$\na=b\n\n## 公式内\n\nc=d\n$$';
  const raw = [
    '# 研究\r\n\r\n## 起点',
    '可复核的原始证据[1]（PDF 第 2 页）。'.repeat(200),
    '## 对比',
    table,
    chart,
    math,
    '## 结论',
    '仍需验证[1]。',
  ].join('\n\n');
  const result = publishedBlocks(raw);
  assert.ok(result.length >= 5);
  assert.equal(result.join(''), raw);
  for (const unit of [table, chart, math])
    assert.ok(result.some((p) => p.includes(unit)));
  const sources = [
    {
      content: '可复核的原始证据',
      metadata: {
        url: 'https://example.org/record',
        page: 2,
        evidenceType: 'excerpt',
      },
    },
  ];
  async function* writer() {
    yield {
      contentChunk: raw,
      toolCallChunk: [],
      additionalInfo: {
        reportReview: '核验记录',
        reportDigest: reportDigest(raw, sources, '核验记录'),
      },
    };
  }
  const chunks = await Array.fromAsync(streamApprovedReport(writer()));
  assert.equal(chunks.filter((c) => c.additionalInfo.reportReview).length, 1);
  assert.equal(chunks.at(-1).additionalInfo.reportReview, '核验记录');
  const session = new SessionManager(),
    events = [],
    history = [];
  session.subscribe((event, data) =>
    events.push(
      JSON.stringify(event === 'end' ? { type: 'messageEnd' } : data),
    ),
  );
  session.emitBlock({ id: 'refs', type: 'source', data: sources });
  for (const block of [1, 1, 2])
    session.reportProgress({
      stage: 'draft',
      group: 1,
      total: 1,
      block,
      blocks: 2,
    });
  await session.streamText(streamApprovedReport(writer()));
  session.emit('end', {});
  const frames = [];
  const final = await readChatStream(
    new Response(events.join('\n')),
    [],
    (blocks) => frames.push(answerText(blocks)),
    () => {},
    (step) => history.push(step.block),
  );
  assert.equal(answerText(final), raw);
  assert.deepEqual(history, [1, 2]);
  assert.ok(frames.includes(chunks[0].contentChunk));
  assert.equal(session.getAllBlocks().length, 3);
  assert.equal(session.getAllBlocks()[2].data, '核验记录');
});
