import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import SessionManager from '../src/lib/session.ts';
import { withTrace } from '../src/lib/trace.ts';
import OpenAILLM from '../src/lib/models/providers/openai/openaiLLM.ts';
import { researchTools } from '../src/lib/models/providers/openai/researchTools.ts';
import { searchError } from '../src/lib/agents/search/errors.ts';

const apiKey = 'fixture-only';
const model = 'gpt-6.2-sol';
const embed = 'text-embedding-3-small';
const input = { messages: [{ role: 'user', content: 'test' }] };
const stream = (frames) =>
  new Response(
    frames
      .map(
        ([delta, finish_reason]) =>
          'data: ' +
          JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) +
          '\n\n',
      )
      .join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );
test('SDK constructors reject redirected endpoints and crossed model roles', () => {
  for (const baseURL of [
    'http://localhost:8080/v1',
    'https://api.openai.com/v1/chat',
    'https://api.openai.com.evil/v1',
    '',
  ]) {
    assert.throws(() => new OpenAILLM({ baseURL, apiKey, model }));
  }
  assert.throws(() => new OpenAILLM({ apiKey, model: embed }));
});

test('only complete structured answers are accepted and errors cannot trigger a weaker second request', async (t) => {
  const replies = [
    ['stop', { content: '{"ok":true}' }],
    ['stop', { content: '{"ok": "yes"}' }],
    ['length', { content: '{"ok":true}' }],
    ['stop', { content: '{"ok":true}', refusal: 'refused' }],
    ['stop', { content: '{"ok":true,}' }],
  ];
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), 'https://api.openai.com/v1/chat/completions');
    const body = JSON.parse(options.body);
    assert.equal(body.response_format.json_schema.strict, true);
    assert.equal(body.reasoning_effort, 'high');
    assert.equal(body.store, false);
    assert.equal(body.model, model);
    assert.equal(options.redirect, 'error');
    if (!replies.length)
      return Response.json(
        { error: { message: 'do-not-log' } },
        { status: 429 },
      );
    const [finish_reason, message] = replies.shift();
    return Response.json({ choices: [{ message, finish_reason }] });
  });
  const llm = new OpenAILLM({ apiKey, model });
  const run = () =>
    llm.generateObject({ ...input, schema: z.object({ ok: z.boolean() }) });
  assert.deepEqual(await run(), { ok: true });
  for (let i = 0; i < 4; i++) await assert.rejects(run());
  await assert.rejects(
    run(),
    (e) => e.status === 429 && !searchError(e).includes('do-not-log'),
  );
  assert.equal(fetch.mock.callCount(), 6);
});

test('private traces distinguish truncated plans and tools without saving their rejected output', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vane-limit-'));
  const before = { ...process.env };
  t.after(async () => {
    for (const key of ['DATA_DIR', 'VANE_TRACE']) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
    await rm(dir, { recursive: true, force: true });
  });
  process.env.DATA_DIR = dir;
  process.env.VANE_TRACE = '1';
  const session = new SessionManager();
  const requests = t.mock.method(globalThis, 'fetch', async (url) =>
    Response.json(
      String(url).endsWith('/responses')
        ? {
            status: 'incomplete',
            incomplete_details: { reason: 'max_output_tokens' },
            output: [{ type: 'function_call', arguments: 'discard-this' }],
          }
        : {
            choices: [
              { finish_reason: 'length', message: { content: 'discard-this' } },
            ],
          },
    ),
  );
  const response = await withTrace('chat', {}, session, async () => {
    const llm = new OpenAILLM({ apiKey, model });
    await assert.rejects(
      llm.generateObject({ ...input, schema: z.object({ ok: z.boolean() }) }),
      /Incomplete OpenAI response/,
    );
    await assert.rejects(
      llm.generateText({
        ...input,
        tools: [{ name: 'done', description: 'done', schema: z.object({}) }],
      }),
      /Incomplete research tool response/,
    );
    session.emit('error', { data: 'failed' });
    return new Response();
  });
  const id = response.headers.get('x-vane-trace-id');
  const raw = await readFile(
    join(dir, 'data', 'traces', id, 'events.jsonl'),
    'utf8',
  );
  assert.equal(requests.mock.callCount(), 2);
  assert.doesNotMatch(raw, /discard-this/);
  assert.deepEqual(
    raw
      .trim()
      .split('\n')
      .map(JSON.parse)
      .filter((e) => e.name === 'model.error')
      .map((e) => e.data.response.finishReason),
    ['length', 'max_output_tokens'],
  );
});

test('truncated SSE, refusal, content filter, blank and post-terminal text fail even with tracing disabled', async (t) => {
  const frames = [
    [[{ content: 'visible' }, null]],
    [[{ refusal: 'no' }, 'stop']],
    [[{ content: 'blocked' }, 'content_filter']],
    [[{ content: ' ' }, 'stop']],
    [
      [{ content: 'ok' }, 'stop'],
      [{ content: 'extra' }, null],
    ],
    [
      [{ content: 'ok' }, null],
      [{}, 'stop'],
    ],
  ];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    assert.equal(JSON.parse(options.body).reasoning_effort, 'high');
    return stream(frames.shift());
  });
  const llm = new OpenAILLM({ apiKey, model });
  const run = () => Array.fromAsync(llm.streamText(input));
  for (let i = 0; i < 5; i++) await assert.rejects(run());
  const result = await run();
  assert.equal(result[0].contentChunk, 'ok');
  assert.equal(result.at(-1).done, true);
});

test('the whole action batch fails for duplicate IDs, extra arguments, missing tools or a refusal', async () => {
  const valid = {
    type: 'function_call',
    name: 'done',
    call_id: 'A',
    arguments: '{}',
  };
  for (const output of [
    [],
    [valid, valid],
    [{ ...valid, arguments: '{"untrusted":"ignored"}' }],
    [{ ...valid, status: 'in_progress' }],
    [valid, { type: 'message', content: [{ type: 'refusal' }] }],
  ]) {
    let calls = 0;
    await assert.rejects(
      researchTools(
        {
          responses: {
            create: async (req) => {
              calls++;
              assert.equal(req.tool_choice, 'required');
              return { status: 'completed', output };
            },
          },
        },
        model,
        {
          ...input,
          tools: [
            { name: 'done', description: 'finish', schema: z.object({}) },
          ],
        },
      ),
    );
    assert.equal(calls, 1);
  }
});

test('model budget is set on both SDK and dispatcher without hidden retry or redirection', async (t) => {
  const { timeouts } = await import('../src/lib/config/timeouts.ts');
  const { officialTransport } =
    await import('../src/lib/models/providers/openai/transport.ts');
  const defaults = timeouts({});
  assert.deepEqual(defaults, {
    page: 90000,
    render: 45000,
    search: 60000,
    model: 600000,
    vision: 180000,
    webPdf: 600000,
    uploadPdf: 1200000,
    report: 7200000,
  });
  for (const bad of ['-1', '0', '1.5', '2m', '2147483648', 'NaN'])
    assert.throws(
      () => timeouts({ VANE_MODEL_TIMEOUT_MS: bad }),
      /VANE_MODEL_TIMEOUT_MS/,
    );
  const expected = officialTransport(defaults.model);
  assert.equal(expected.maxRetries, 0);
  assert.equal(expected.fetchOptions.redirect, 'error');
  assert.equal(typeof expected.fetchOptions.dispatcher.dispatch, 'function');
  const previous = process.env.VANE_MODEL_TIMEOUT_MS;
  t.after(() => {
    if (previous === undefined) delete process.env.VANE_MODEL_TIMEOUT_MS;
    else process.env.VANE_MODEL_TIMEOUT_MS = previous;
  });
  process.env.VANE_MODEL_TIMEOUT_MS = '740000';
  const custom = officialTransport(740000);
  assert.notEqual(
    custom.fetchOptions.dispatcher,
    expected.fetchOptions.dispatcher,
  );
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    assert.equal(options.dispatcher, custom.fetchOptions.dispatcher);
    return Response.json({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
    });
  });
  const configured = new OpenAILLM({ apiKey, model });
  assert.equal(configured.client.timeout, 740000);
  assert.equal((await configured.generateText(input)).content, 'ok');
  assert.match(
    searchError(new Error('SearXNG search timed out')),
    /VANE_SEARCH_TIMEOUT_MS/,
  );
  assert.match(
    searchError(
      Object.assign(new Error('timeout'), {
        name: 'APIConnectionTimeoutError',
      }),
    ),
    /VANE_MODEL_TIMEOUT_MS/,
  );
});

test('only the exact undeclared JSON Schema dialect echo is metadata', async (t) => {
  let reply;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { $schema } = JSON.parse(options.body).response_format.json_schema
      .schema;
    assert.equal(typeof $schema, 'string');
    const message = { content: JSON.stringify({ $schema, ...reply }) };
    return Response.json({ choices: [{ message, finish_reason: 'stop' }] });
  });
  const llm = new OpenAILLM({ apiKey, model });
  const run = (fields = {}) =>
    llm.generateObject({
      ...input,
      schema: z.strictObject({ ok: z.boolean(), ...fields }),
    });
  reply = { ok: true };
  assert.deepEqual(await run(), { ok: true });
  assert.equal(typeof (await run({ $schema: z.string() })).$schema, 'string');
  for (reply of [
    { ok: true, $schema: 'other' },
    { ok: true, extra: 1 },
    { ok: 'yes' },
    {},
  ])
    await assert.rejects(run(), z.ZodError);
});
