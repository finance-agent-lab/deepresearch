import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { requestTimeout, requestVane, timeoutEnv } from './client-http.mjs';
import { answerText, readChatStream } from '../src/lib/hooks/chatStream.ts';

async function fixture(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return 'http://127.0.0.1:' + server.address().port;
}

test('API clients use the configured full-operation deadlines, forwarding only timeout overrides', () => {
  const env = {
    VANE_REPORT_TIMEOUT_MS: '8000000',
    VANE_UPLOAD_PDF_TIMEOUT_MS: '900000',
    VANE_VISION_TIMEOUT_MS: '600000',
    VANE_SEARCH_TIMEOUT_MS: '90000',
  };
  for (const path of ['/api/chat', '/api/search', '/api/report']) {
    assert.equal(requestTimeout(path, 'POST', {}), 7200000);
    assert.equal(requestTimeout(path, 'POST', env), 8000000);
  }
  assert.equal(requestTimeout('/api/search/preview', 'POST', env), 90000);
  assert.equal(requestTimeout('/api/uploads', 'POST', env), 900000);
  assert.equal(
    requestTimeout('/api/uploads', 'POST', {
      ...env,
      VANE_VISION_TIMEOUT_MS: '1500000',
    }),
    1500000,
  );
  assert.deepEqual(
    timeoutEnv({
      ...env,
      UNRELATED: 'hidden',
      VANE_UNKNOWN_TIMEOUT_MS: 'unrelated',
    }),
    env,
  );
});

test('HTTP client keeps trace headers, multipart files, non-2xx statuses and streaming end validation', async (t) => {
  const base = await fixture(t, async (req, res) => {
    if (req.url === '/api/uploads') {
      const data = await new Response(req, { headers: req.headers }).formData();
      res.writeHead(422, {
        'Content-Type': 'application/json',
        'x-vane-trace-id': 'sample',
      });
      res.end(JSON.stringify({ message: await data.get('files').text() }));
      return;
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/api/uploads' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(
      JSON.stringify({
        type: 'block',
        block: { type: 'text', id: 'b', data: '证据[1]' },
      }) + '\n',
    );
    if (req.url === '/api/chat') res.write('{"type":"messageEnd"}\n');
    res.end();
  });
  const form = new FormData();
  form.append('files', new File(['保留正文'], 'report.txt'));
  const upload = await requestVane(base + '/api/uploads', {
    method: 'POST',
    body: form,
  });
  assert.equal(upload.status, 422);
  assert.equal(upload.headers.get('x-vane-trace-id'), 'sample');
  assert.equal((await upload.json()).message, '保留正文');
  const read = async (path) =>
    readChatStream(
      await requestVane(base + path),
      [],
      () => {},
      () => {},
    );
  assert.equal(answerText(await read('/api/chat')), '证据[1]');
  await assert.rejects(read('/incomplete'), /中断/);
  await assert.rejects(requestVane(base + '/redirect'), /redirect/);
});

test('configured deadline aborts waiting for headers, cancellation remains effective during body reads', async (t) => {
  const base = await fixture(t, (req, res) => {
    if (req.url === '/api/chat') res.write('pending');
  });
  const old = process.env.VANE_REPORT_TIMEOUT_MS;
  try {
    process.env.VANE_REPORT_TIMEOUT_MS = '100';
    await assert.rejects(requestVane(base + '/api/search'), {
      name: 'AbortError',
    });
    process.env.VANE_REPORT_TIMEOUT_MS = '30000';
    const controller = new AbortController();
    const response = await requestVane(base + '/api/chat', {
      signal: controller.signal,
    });
    const reading = response.text();
    controller.abort();
    await assert.rejects(reading, /abort|reset|terminated/i);
  } finally {
    if (old === undefined) delete process.env.VANE_REPORT_TIMEOUT_MS;
    else process.env.VANE_REPORT_TIMEOUT_MS = old;
  }
});
