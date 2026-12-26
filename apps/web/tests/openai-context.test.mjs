import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { searchError } from '../src/lib/agents/search/errors.ts';
import { countTokens, modelCapacity } from '../src/lib/models/context.ts';
import OpenAILLM from '../src/lib/models/providers/openai/openaiLLM.ts';

const model = 'gpt-4o-mini';
const llm = () => new OpenAILLM({ model, apiKey: 'fixture-only' });
const prompt = [{ role: 'user', content: '核对原文。' }];
const large = ' evidence'.repeat(520);
const tool = { name: 'read', description: 'read', schema: z.object({}) };

function windowSize(t, tokens) {
  const previous = process.env.OPENAI_MODEL_CONTEXT_WINDOWS;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENAI_MODEL_CONTEXT_WINDOWS;
    else process.env.OPENAI_MODEL_CONTEXT_WINDOWS = previous;
  });
  process.env.OPENAI_MODEL_CONTEXT_WINDOWS = JSON.stringify({
    [model]: tokens,
  });
}

function exhausted(error) {
  assert.equal(error.message, 'Report context exhausted');
  assert.match(searchError(error), /超出所选模型的上下文窗口/);
  return true;
}

test('preflight rejects oversized chat, review, stream and tool requests before transport', async (t) => {
  windowSize(t, 512);
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail());
  const client = llm();
  const system = { role: 'system', content: large };
  const prior = { role: 'assistant', content: large };
  await assert.rejects(
    client.generateText({ messages: [system, ...prompt] }),
    exhausted,
  );
  await assert.rejects(
    client.generateObject({
      messages: prompt,
      schema: z.object({ result: z.string().describe(large) }),
    }),
    exhausted,
  );
  for (const atomic of [true, false])
    await assert.rejects(
      Array.fromAsync(
        client.streamText({
          messages: [...prompt, prior, ...prompt],
          atomic,
        }),
      ),
      exhausted,
    );
  await assert.rejects(
    client.generateText({
      messages: prompt,
      tools: [{ ...tool, description: large }],
    }),
    exhausted,
  );
  await assert.rejects(
    client.generateText({
      messages: [...prompt, { role: 'tool', id: 'A', content: large }],
      tools: [tool],
    }),
    exhausted,
  );
  await assert.rejects(
    client.generateText({
      messages: prompt,
      tools: [tool],
      options: { maxTokens: 500 },
    }),
    exhausted,
  );
  assert.equal(fetch.mock.callCount(), 0);
});

test('an explicit output limit reserves exactly its tokens and never shortens history', async (t) => {
  const messages = [
    { role: 'system', content: '仅核实记录。' },
    { role: 'user', content: ' data'.repeat(400) },
    { role: 'assistant', content: '保留原始观察。' },
    ...prompt,
  ];
  const wire = { model, messages, store: false, max_completion_tokens: 32 };
  const tokens = countTokens(JSON.stringify(wire), modelCapacity(model, ''));
  windowSize(t, tokens + 32);
  const fetch = t.mock.method(globalThis, 'fetch', async (_, options) => {
    assert.deepEqual(JSON.parse(options.body), wire);
    return Response.json({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
    });
  });
  const client = llm();
  await assert.rejects(client.generateText({ messages }), exhausted);
  await assert.rejects(
    client.generateText({ messages, options: { maxTokens: 33 } }),
    exhausted,
  );
  assert.equal(
    (await client.generateText({ messages, options: { maxTokens: 32 } }))
      .content,
    'ok',
  );
  assert.equal(fetch.mock.callCount(), 1);
});

test('reasoning models request high effort on text calls and other models omit the option', async (t) => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const body = JSON.parse(options.body);
    sent.push([body.model, body.reasoning_effort]);
    return Response.json({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
    });
  });
  for (const id of [
    'gpt-6.2-sol',
    'gpt-5.4-2026-03-05',
    'o3',
    'gpt-4.1',
    'gpt-4o-mini',
  ]) {
    const instance = new OpenAILLM({ model: id, apiKey: 'fixture-only' });
    await instance.generateText({ messages: prompt });
  }
  assert.deepEqual(sent, [
    ['gpt-6.2-sol', 'high'],
    ['gpt-5.4-2026-03-05', 'high'],
    ['o3', 'high'],
    ['gpt-4.1', undefined],
    ['gpt-4o-mini', undefined],
  ]);
});
