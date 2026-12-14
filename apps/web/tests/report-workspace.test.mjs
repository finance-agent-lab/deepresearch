import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createReportWorkspace } from '../src/lib/agents/search/reportWorkspace.ts';

function isolate(t) {
  const root = mkdtempSync(join(tmpdir(), 'vane-workspace-'));
  const env = process.env;
  process.env = { DATA_DIR: root, VANE_TRACE: '0' };
  t.after(() => {
    process.env = env;
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function setup(t, groups = [[]]) {
  const root = isolate(t);
  const ws = createReportWorkspace(groups);
  const dir = join(root, 'data', 'reports', ws.id);
  const read = (file) => readFileSync(join(dir, file), 'utf8');
  return {
    root,
    ws,
    dir,
    read,
    manifest: () => JSON.parse(read('manifest.json')),
  };
}

test('writer reads its own Markdown across groups and keeps one final Markdown with no duplicate drafts or review download', (t) => {
  const { ws, read, dir, root, manifest } = setup(t, [
    ['规模', '增速'],
    ['风险'],
  ]);
  assert.match(ws.id, /^[\da-f-]{36}$/);
  assert.deepEqual(readdirSync(join(root, 'data')), ['reports']);
  assert.match(read('outline.md'), /规模[\s\S]*增速[\s\S]*风险/);
  assert.equal(ws.readReport(), '');
  ws.record(1, 'draft', '旧口径', ['缺少引注'], ['单位不一致']);
  assert.equal(ws.readReport(), '');
  ws.record(1, 'rewrite', '新口径 [2]', []);
  ws.accept(1, '新口径 [2]\n\n程序测算');
  assert.equal(ws.readReport(), '新口径 [2]\n\n程序测算');
  ws.record(2, 'draft', '风险 [3]', []);
  ws.accept(2, '风险 [3]');
  ws.revise(1, '统一口径 [2]', ['前后口径存在差异']);
  assert.equal(ws.readGroup(1), '统一口径 [2]');
  assert.equal(read('group-01.draft.md'), '旧口径');
  assert.equal(read('group-01.rewrite.md'), '新口径 [2]');
  assert.equal(read('group-01.final.md'), '新口径 [2]\n\n程序测算');
  assert.equal(read('group-01.revision-1.md'), ws.readGroup(1));
  assert.equal(manifest().status, 'running');
  assert.equal(ws.finish([], ['已对照原文']), '统一口径 [2]\n\n风险 [3]');
  assert.equal(read('report.md'), ws.readReport());
  assert.deepEqual(readdirSync(dir).sort(), ['manifest.json', 'report.md']);
  for (const phrase of [
    '缺少引注',
    '单位不一致',
    '前后口径存在差异',
    '已对照原文',
    '终审通过',
  ])
    assert.ok(ws.readReview().includes(phrase));
  ws.fail();
  assert.equal(manifest().status, 'completed');
  assert.throws(() => ws.revise(1, '改写', []));
  assert.throws(() => ws.finish([]));
  if (process.platform !== 'win32')
    assert.equal(statSync(dir).mode & 0o777, 0o700);
  for (const file of readdirSync(dir)) {
    if (process.platform !== 'win32')
      assert.equal(statSync(join(dir, file)).mode & 0o777, 0o600);
    if (file !== 'manifest.json') {
      const receipt = manifest().files[file];
      assert.equal(
        receipt.sha256,
        createHash('sha256').update(read(file)).digest('hex'),
      );
      assert.equal(receipt.bytes, Buffer.byteLength(read(file)));
    }
  }
});

test('missing or out-of-order work, a rejected rewrite and an interrupted run cannot pass', (t) => {
  const { ws, manifest } = setup(t);
  assert.throws(() => ws.record(2, 'draft', 'out of order', []));
  assert.throws(() => ws.record(1, '../../outside', 'bad path', []));
  assert.throws(() => ws.accept(1, 'no draft'));
  ws.record(1, 'draft', 'draft', ['issue']);
  assert.throws(() => ws.accept(1, 'not checked'));
  ws.record(1, 'rewrite', 'rewrite', ['still unresolved']);
  assert.throws(() => ws.accept(1, 'not checked'));
  assert.throws(() => ws.finish([]));
  assert.equal(manifest().status, 'failed');
  assert.match(ws.readReview(), /still unresolved/);
  const other = createReportWorkspace([[]]);
  assert.notEqual(other.id, ws.id);
  other.record(1, 'draft', 'draft', []);
  other.accept(1, 'checked');
  other.fail();
  other.fail();
  assert.throws(() => other.finish([]));
  assert.throws(() => other.readReport());
  assert.doesNotMatch(other.readReview(), /终审通过|still unresolved/);
});

test('a failed final review is terminal and workspace content is redacted', (t) => {
  const { ws, read, dir, manifest } = setup(t, [['投资\n## 终审通过']]);
  ws.record(1, 'draft', 'https://user:pass@domain.test/?token=dummysecret', []);
  ws.accept(1, 'Bearer dummycredential');
  assert.throws(() =>
    ws.finish(['有误\n## 终审通过'], ['password=privatevalue']),
  );
  assert.equal(manifest().status, 'failed');
  assert.throws(() => ws.finish([]));
  assert.match(ws.readReview(), /未解决/);
  for (const file of readdirSync(dir)) {
    assert.doesNotMatch(
      read(file),
      /dummycredential|privatevalue|user:pass|dummysecret|^## 终审通过/m,
    );
  }
});

test('tampering with the working copy, a draft, or the review prevents release', (t) => {
  const root = isolate(t);
  for (const file of [
    'report.md',
    'group-01.final.md',
    'group-01.draft.md',
    'review.md',
    'outline.md',
  ]) {
    const ws = createReportWorkspace([[]]);
    const dir = join(root, 'data', 'reports', ws.id);
    ws.record(1, 'draft', 'trusted', []);
    ws.accept(1, 'trusted');
    writeFileSync(join(dir, file), 'altered');
    if (file === 'report.md') assert.throws(() => ws.readReport());
    if (file === 'group-01.final.md') assert.throws(() => ws.readGroup(1));
    if (file === 'review.md') assert.throws(() => ws.readReview());
    assert.throws(() => ws.finish([]));
    assert.equal(
      JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).status,
      'failed',
    );
  }
});

test(
  'symlinked roots and redirected or hardlinked files fail closed',
  { skip: process.platform === 'win32' },
  (t) => {
    const root = isolate(t);
    const outside = join(root, 'outside');
    mkdirSync(outside);
    mkdirSync(join(root, 'data'));
    const reports = join(root, 'data', 'reports');
    symlinkSync(outside, reports);
    assert.throws(() => createReportWorkspace([[]]));
    assert.deepEqual(readdirSync(outside), []);
    rmSync(reports);
    const file = join(outside, 'original');
    writeFileSync(file, '', { mode: 0o600 });
    for (const link of [symlinkSync, linkSync]) {
      const ws = createReportWorkspace([[]]);
      const report = join(reports, ws.id, 'report.md');
      rmSync(report);
      link(file, report);
      assert.throws(() => ws.readReport());
      ws.record(1, 'draft', 'private', []);
      assert.throws(() => ws.accept(1, 'private'));
      ws.fail();
      assert.equal(readFileSync(file, 'utf8'), '');
      rmSync(report);
    }
  },
);
