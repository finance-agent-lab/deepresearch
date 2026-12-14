import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import SessionManager from '../src/lib/session.ts';
import { traceEvent, traceModel, withTrace } from '../src/lib/trace.ts';

test('trace opt-in, concurrent streaming lifecycle, redaction, partial answers and usage', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'vane-trace-'));
  const before = { ...process.env };
  t.after(async () => {
    for (const field of ['DATA_DIR', 'VANE_TRACE', 'OPENAI_API_KEY']) {
      if (before[field] === undefined) delete process.env[field];
      else process.env[field] = before[field];
    }
    await rm(root, { recursive: true, force: true });
  });
  process.env.DATA_DIR = root;
  process.env.OPENAI_API_KEY = 'sample-secret-123';
  process.env.VANE_TRACE = '0';
  const off = await withTrace(
    'search',
    { query: 'hello' },
    new SessionManager(),
    async () => Response.json({}),
  );
  assert.equal(off.headers.get('x-vane-trace-id'), null);
  assert.deepEqual(await readdir(root), []);
  process.env.VANE_TRACE = '1';
  const run = async (name, fail) => {
    const session = new SessionManager();
    let background;
    const res = await withTrace(
      'search',
      { query: name },
      session,
      async () => {
        background = (async () => {
          await delay(fail ? 3 : 10);
          const record = traceModel('stream', { query: name });
          const secret = 'sk-' + 'sampletoken123';
          traceEvent('test', {
            cookie: 'do-not-log',
            url: 'https://a:pass@site.test/test?token=private123&x=1',
            apiKey: secret,
            content: secret + ' Bearer token123 sample-secret-123',
            nested: { headers: { key: 'unsafe' } },
          });
          record(
            { content: name },
            { prompt_tokens: 27, completion_tokens: 13 },
          );
          session.emit('data', {
            type: 'searchResults',
            data: [{ content: name }],
          });
          session.emit('data', { type: 'response', data: name });
          session.emit(fail ? 'error' : 'end', fail ? { data: 'partial' } : {});
        })();
        return new Response();
      },
    );
    const id = res.headers.get('x-vane-trace-id');
    const dir = join(root, 'data', 'traces', id);
    const read = async (file) => readFile(join(dir, file), 'utf8');
    await background;
    const summary = JSON.parse(await read('run.json'));
    assert.equal(summary.status, fail ? 'failed' : 'completed');
    assert.equal(summary.writeErrors, 0);
    assert.equal(summary.usage.prompt, 27);
    assert.equal(summary.usage.completion, 13);
    assert.equal(await read('answer.md'), name);
    assert.deepEqual(JSON.parse(await read('sources.json')), [
      { content: name },
    ]);
    const events = await read('events.jsonl');
    assert.doesNotMatch(
      events,
      /do-not-log|private123|a:pass|unsafe|sampletoken123|token123|sample-secret-123/,
    );
    assert.equal(
      events
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)).length,
      summary.events,
    );
    assert.equal((await stat(join(dir, 'events.jsonl'))).mode & 0o077, 0);
    return id;
  };
  const [a, b] = await Promise.all([run('first', false), run('second', true)]);
  assert.notEqual(a, b);
});
