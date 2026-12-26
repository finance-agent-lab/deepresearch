import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import SessionManager from '../src/lib/session.ts';
import { traceEvent, traceModel, withTrace } from '../src/lib/trace.ts';
import {
  reportDigest,
  verifiedReport,
} from '../src/lib/utils/reportIntegrity.ts';
import { reportMarkdown } from '../src/lib/utils/reportMarkdown.ts';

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

test('a long chat trace exports the same final text and late sources as the reviewed snapshot', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'vane-report-trace-'));
  const before = {
    DATA_DIR: process.env.DATA_DIR,
    VANE_TRACE: process.env.VANE_TRACE,
  };
  t.after(async () => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  process.env.DATA_DIR = root;
  process.env.VANE_TRACE = '1';
  const session = new SessionManager();
  const sources = ['opening', 'middle', 'closing'].map((name) => ({
    content: name,
    metadata: { title: name, url: 'https://example.org/' + name },
  }));
  const parts = [
    '# 观测\r\n\r\n第一站[1]。\r\n\r\n',
    '## 比较\r\n\r\n' + '跨季观测𠮷。'.repeat(5000) + '第二站[2]。\r\n\r\n',
    '## 边界\r\n\r\n最后一个站点不能外推[3]。',
  ];
  const text = parts.join('');
  const review = '核对完成';
  const digest = reportDigest(text, sources, review);
  const response = await withTrace(
    'chat',
    { message: { content: '观测' } },
    session,
    async () => {
      session.emitBlock({
        type: 'source',
        id: 'refs',
        data: sources.slice(0, 1),
        requiresReview: true,
      });
      session.updateBlock(
        'refs',
        sources.slice(1).map((value) => ({ op: 'add', path: '/data/-', value })),
      );
      await session.streamText(
        parts.map((contentChunk, index) => ({
          contentChunk,
          additionalInfo: {
            reportBlock: index + 1,
            ...(index === parts.length - 1 && {
              reportReview: review,
              reportDigest: digest,
            }),
          },
        })),
      );
      session.emit('end', {});
      return new Response();
    },
  );
  const id = response.headers.get('x-vane-trace-id');
  const read = (name) => readFile(join(root, 'data', 'traces', id, name), 'utf8');
  const saved = verifiedReport(JSON.parse(await read('blocks.json')));
  assert.equal(saved.text, text);
  assert.equal(await read('answer.md'), text);
  assert.deepEqual(JSON.parse(await read('sources.json')), saved.sources);
  assert.equal(JSON.parse(await read('run.json')).sources, sources.length);
  const markdown = await read('report.md');
  assert.equal(markdown, reportMarkdown(text, sources));
  assert.ok(
    markdown.includes('最后一个站点不能外推[[3]](<https://example.org/closing>)'),
  );
});
