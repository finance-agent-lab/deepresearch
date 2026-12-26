import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import OpenAI from 'openai';
import { z } from 'zod';
import OpenAILLM from '../src/lib/models/providers/openai/openaiLLM.ts';
import { searchError } from '../src/lib/agents/search/errors.ts';
import { ModelRecovery } from '../src/lib/models/providers/openai/recovery.ts';
import {
  rememberInterrupted,
  takeInterrupted,
} from '../src/lib/agents/search/reportRetry.ts';

const input = { messages: [{ role: 'user', content: 'research' }] };
const draft = { ...input, atomic: true };
const model = () =>
  new OpenAILLM({ apiKey: 'fixture-only', model: 'gpt-6.2-sol' });
const reset = (code = 'ECONNRESET') =>
  new TypeError('fetch failed', {
    cause: Object.assign(new Error(), { code }),
  });
const connectTimeout = () =>
  new TypeError('fetch failed', {
    cause: Object.assign(new Error('Connect Timeout Error'), {
      code: 'UND_ERR_CONNECT_TIMEOUT',
    }),
  });

function stream(parts, broken = false) {
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (!parts.length) {
          if (broken) controller.error(new TypeError('terminated'));
          else controller.close();
          return;
        }
        const [content, finish_reason = null] = parts.shift();
        const choices = [{ index: 0, delta: { content }, finish_reason }];
        const data = 'data: ' + JSON.stringify({ choices }) + '\n\n';
        controller.enqueue(new TextEncoder().encode(data));
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );
}

test('one research run recovers a lost plan and interrupted private draft, then stops retrying', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    requests.push(JSON.parse(body));
    switch (requests.length) {
      case 2:
        return Response.json({
          choices: [
            { message: { content: '{"ok":true}' }, finish_reason: 'stop' },
          ],
        });
      case 3:
        return stream([['discard this draft']], true);
      case 4:
        return stream([['final'], [' answer'], ['', 'length']]);
      default:
        throw reset();
    }
  });
  const llm = model();
  const result = await llm.generateObject({
    ...input,
    schema: z.object({ ok: z.boolean() }),
  });
  assert.deepEqual(result, { ok: true });
  const parts = await Array.fromAsync(llm.streamText(draft));
  assert.deepEqual(
    parts.map((p) => p.contentChunk),
    ['final answer'],
  );
  assert.equal(parts[0].additionalInfo.finishReason, 'length');
  assert.equal(parts[0].done, true);
  assert.equal(requests[0].response_format.json_schema.strict, true);
  assert.deepEqual(requests[0], requests[1]);
  assert.deepEqual(requests[2], requests[3]);
  assert.equal(requests[2].stream, true);
  assert.equal('atomic' in requests[2] || 'signal' in requests[2], false);
  await assert.rejects(llm.generateText(input));
  assert.equal(requests.length, 5);
});

test('persistent stream failure preserves prior groups but never the interrupted draft', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    stream([['private']], true),
  );
  const parts = [];
  const session = { id: 'broken', getAllBlocks: () => [] };
  const research = {
    report: { sections: ['背景', '机制'] },
    searchFindings: [],
  };
  const saved = { groups: ['已核验的背景'] };
  await assert.rejects(
    async () => {
      for await (const part of model().streamText(draft)) parts.push(part);
    },
    (error) => {
      assert.ok(error instanceof OpenAI.APIConnectionError);
      assert.equal(error.cause.message, 'terminated');
      rememberInterrupted(session, 'same', research, saved, error);
      return true;
    },
  );
  assert.deepEqual(takeInterrupted(session, 'same').draft, saved);
  assert.deepEqual(parts, []);
  assert.equal(fetch.mock.callCount(), 2);
});

test('an early SDK connection timeout can replay a private rewrite before the first chunk', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    requests.push(body);
    if (requests.length === 1) throw connectTimeout();
    return stream([['revised'], ['', 'stop']]);
  });

  const parts = await Array.fromAsync(model().streamText(draft));
  assert.deepEqual(
    parts.map((part) => part.contentChunk),
    ['revised'],
  );
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
});

test('structured requests share a retry limit across SDK and native socket timeouts', async (t) => {
  let attempt = 0;
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    attempt++;
    if (attempt === 3) throw reset('ETIMEDOUT');
    if (attempt !== 2) throw connectTimeout();
    return Response.json({
      choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }],
    });
  });
  const llm = model();
  const run = () =>
    llm.generateObject({ ...input, schema: z.object({ ok: z.boolean() }) });
  assert.deepEqual(await run(), { ok: true });
  await assert.rejects(run(), OpenAI.APIConnectionTimeoutError);
  assert.equal(fetch.mock.callCount(), 4);
  await assert.rejects(run(), OpenAI.APIConnectionTimeoutError);
  assert.equal(fetch.mock.callCount(), 5);
});

test('a timeout before the first chunk still cannot replay public chat', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw connectTimeout();
  });
  await assert.rejects(
    Array.fromAsync(model().streamText(input)),
    OpenAI.APIConnectionTimeoutError,
  );
  assert.equal(fetch.mock.callCount(), 1);
});

test('an already public stream cannot replay or duplicate a prefix', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    stream([['published']], true),
  );
  const parts = [];
  await assert.rejects(async () => {
    for await (const part of model().streamText(input))
      parts.push(part.contentChunk);
  }, /terminated/);
  assert.deepEqual(parts, ['published']);
  assert.equal(fetch.mock.callCount(), 1);
});

test('retry only model tool selection, returning one validated action list', async (t) => {
  const requests = [];
  const tool = { name: 'done', description: 'done', schema: z.object({}) };
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    requests.push(JSON.parse(body));
    if (requests.length === 1) throw reset('UND_ERR_SOCKET');
    return Response.json({
      status: 'completed',
      output: [
        { type: 'function_call', call_id: 'A', name: 'done', arguments: '{}' },
      ],
    });
  });
  const result = await model().generateText({ ...input, tools: [tool] });
  assert.deepEqual(result.toolCalls, [
    { id: 'A', name: 'done', arguments: {} },
  ]);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0], requests[1]);
});

test('HTTP failures on drafts, TLS errors, redirects, cancellation, refusals and invalid streams never retry', async (t) => {
  const queue = [
    ...[401, 429, 503, 524].map(
      (status) => () =>
        Response.json(
          { error: { code: 'ECONNRESET', message: 'terminated' } },
          { status },
        ),
    ),
    () => {
      throw reset('CERT_HAS_EXPIRED');
    },
    () => {
      throw new TypeError('fetch failed', {
        cause: new Error('unexpected redirect'),
      });
    },
    () => {
      throw new DOMException('aborted', 'AbortError');
    },
    () => stream([['no', 'content_filter']]),
    () => stream([['incomplete']]),
    () => stream([['ok', 'stop'], ['unexpected']]),
  ];
  const count = queue.length;
  const fetch = t.mock.method(globalThis, 'fetch', async () => queue.shift()());
  const llm = model();
  for (let i = 1; i <= count; i++) {
    await assert.rejects(Array.fromAsync(llm.streamText(draft)));
    assert.equal(fetch.mock.callCount(), i);
  }
});

test('an expired budget or cancellation before a request or during backoff prevents another call', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw reset();
  });
  await assert.rejects(
    model().generateText({ ...input, signal: AbortSignal.abort() }),
    { name: 'AbortError' },
  );
  assert.equal(fetch.mock.callCount(), 0);
  const controller = new AbortController();
  const pending = model().generateText({ ...input, signal: controller.signal });
  setImmediate(() => controller.abort());
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 1);

  let attempts = 0;
  await assert.rejects(
    new ModelRecovery().run('completion', 200, undefined, async () => {
      attempts++;
      throw reset();
    }),
    /fetch failed/,
  );
  assert.equal(attempts, 1);
});

test('the model deadline includes the response body and cancels in-flight work', async () => {
  let attempts = 0;
  await assert.rejects(
    new ModelRecovery().run('stream', 40, undefined, async (signal) => {
      attempts++;
      await delay(2_000, undefined, { signal });
    }),
    OpenAI.APIConnectionTimeoutError,
  );
  assert.equal(attempts, 1);
});

test('SDK timeouts cannot override caller cancellation or the original deadline', async () => {
  const timeout = new OpenAI.APIConnectionTimeoutError();
  const cancel = new AbortController();
  const reason = new Error('cancelled');
  const recovery = new ModelRecovery();
  let attempts = 0;
  await assert.rejects(
    recovery.run('completion', 600_000, cancel.signal, async () => {
      attempts++;
      cancel.abort(reason);
      throw timeout;
    }),
    (error) => error === reason,
  );
  await assert.rejects(
    recovery.run('stream', 200, undefined, async () => {
      attempts++;
      throw timeout;
    }),
    (error) => error === timeout,
  );
  assert.equal(attempts, 2);
});

test('a late private draft cannot escape when the deadline timer is delayed', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let attempts = 0;
  await assert.rejects(
    new ModelRecovery().run('stream', 600_000, undefined, async () => {
      attempts++;
      now += 600_001;
      return 'late draft';
    }),
    OpenAI.APIConnectionTimeoutError,
  );
  assert.equal(attempts, 1);
});

test('a private structured gateway timeout retries the exact high-effort request once within the shared budget', async (t) => {
  const sent = [];
  const client = model();
  const check = () =>
    client.generateObject({ ...input, schema: z.object({ ok: z.boolean() }) });
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    sent.push(body);
    if (sent.length === 2)
      return Response.json({
        choices: [
          { message: { content: '{"ok":true}' }, finish_reason: 'stop' },
        ],
      });
    return new Response('<html>timeout</html>', { status: 524 });
  });
  assert.deepEqual(await check(), { ok: true });
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  assert.equal(JSON.parse(sent[1]).reasoning_effort, 'high');
  const session = { id: 'web-report', getAllBlocks: () => [] };
  const research = {
    report: { sections: ['背景', '检验'] },
    searchFindings: [],
  };
  const saved = { groups: ['已核验的背景'] };
  await assert.rejects(check(), (e) => {
    rememberInterrupted(session, 'same', research, saved, e);
    return e.status === 524 && searchError(e).includes('网关');
  });
  assert.deepEqual(takeInterrupted(session, 'same').draft, saved);
  assert.equal(takeInterrupted(session, 'same'), undefined);
  assert.equal(sent.length, 4);
  await assert.rejects(check(), (e) => e.status === 524);
  assert.equal(sent.length, 5);
});

test('structured gateway recovery respects explicit refusal to retry and other HTTP statuses', async (t) => {
  const statuses = [524, 503, 429, 401];
  const client = model();
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    const status = statuses.shift();
    return new Response('failure', {
      status,
      headers: status === 524 ? { 'x-should-retry': 'false' } : {},
    });
  });
  for (const status of [...statuses]) {
    await assert.rejects(
      client.generateObject({
        ...input,
        schema: z.object({ ok: z.boolean() }),
      }),
      (e) => e.status === status,
    );
  }
  assert.equal(fetch.mock.callCount(), 4);
});
