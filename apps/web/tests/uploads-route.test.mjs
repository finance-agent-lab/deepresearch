import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hooks = registerHooks({
  resolve(s, c, next) {
    if (s.startsWith('@/'))
      return next(
        new URL('../src/' + s.slice(2) + '.ts', import.meta.url).href,
        c,
      );
    return next(s, c);
  },
});
const { POST } = await import('../src/app/api/uploads/route.ts');
hooks.deregister();
const { default: Manager } = await import('../src/lib/uploads/manager.ts');
const url = 'https://example.invalid/api/uploads';
const post = (body) => POST(new Request(url, { method: 'POST', body }));

async function isolated(t) {
  const dir = await mkdtemp(join(tmpdir(), 'vane-uploads-'));
  const previous = Manager.uploadsDir;
  const env = process.env;
  process.env = { ...env, DATA_DIR: dir, VANE_TRACE: '0', OPENAI_API_KEY: '' };
  Manager.uploadsDir = join(dir, 'uploads');
  t.after(async () => {
    process.env = env;
    Manager.uploadsDir = previous;
    await rm(dir, { recursive: true, force: true });
  });
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('unexpected model request'),
  );
  return dir;
}

test('multipart route preserves individual successes, reports every failed file and separates storage failures', async (t) => {
  const dir = await isolated(t);
  const form = new FormData();
  form.append('files', new File(['甲公司数据'], '材料.txt'));
  form.append('files', new File(['   '], '空白.txt'));
  const response = await post(form);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.files.length, 1);
  assert.equal(data.files[0].fileName, '材料.txt');
  assert.equal(data.failures.length, 1);
  assert.equal(data.failures[0].fileName, '空白.txt');
  assert.equal(Manager.getFiles([data.files[0].fileId]).size, 1);
  const failed = new FormData();
  failed.append('files', new File([' '], '甲.txt'));
  failed.append('files', new File(['\n'], '乙.txt'));
  const empty = await post(failed);
  assert.equal(empty.status, 422);
  assert.match((await empty.json()).message, /甲\.txt.*乙\.txt/s);
  Manager.uploadsDir = join(dir, 'occupied');
  await writeFile(Manager.uploadsDir, 'occupied');
  const unavailable = await post(form);
  assert.equal(unavailable.status, 500);
  const message = (await unavailable.json()).message;
  assert.match(message, /未能保存/);
  assert.ok(!message.includes(dir));
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test('multipart consent is unambiguous and cannot be inherited by a differently labeled file', async (t) => {
  await isolated(t);
  const form = new FormData();
  form.append('files', new File(['text'], 'note.txt'));
  form.append('vision', 'true');
  form.append('vision', 'false');
  assert.equal((await post(form)).status, 400);
  form.delete('vision');
  form.append('unsupported', 'field');
  assert.equal((await post(form)).status, 400);
  const result = await new Manager().processFiles(
    [new File(['%PDF-1.4\n'], 'private.txt')],
    AbortSignal.timeout(3000),
    async () => assert.fail('no vision on text file'),
  );
  assert.equal(result.files.length, 0);
  assert.match(result.failures[0].message, /扩展名/);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test('upload body size is bounded without a Content-Length header', async () => {
  const chunk = new Uint8Array(1024 * 1024);
  let sent = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (++sent > 80) controller.close();
      else controller.enqueue(chunk);
    },
  });
  const request = new Request(url, {
    method: 'POST',
    body: stream,
    duplex: 'half',
    headers: { 'Content-Type': 'multipart/form-data; boundary=boundary' },
  });
  assert.equal(request.headers.get('content-length'), null);
  const result = await POST(request);
  assert.equal(result.status, 413);
  assert.ok(sent < 80);
});
