import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  writeFile,
  readFile,
  readdir,
  rm,
  stat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bm25Scores, queryTerms } from '../src/lib/retrieval/bm25.ts';
import { indexPassages, readPassages } from '../src/lib/retrieval/indexFile.ts';
import { openPassages } from '../src/lib/retrieval/passages.ts';
import Manager from '../src/lib/uploads/manager.ts';

async function isolate(t) {
  const dir = await mkdtemp(join(tmpdir(), 'vane-ft-'));
  const { uploadsDir, uploadedFilesRecordPath } = Manager;
  t.after(async () => {
    Object.assign(Manager, { uploadsDir, uploadedFilesRecordPath });
    await rm(dir, { recursive: true, force: true });
  });
  Object.assign(Manager, {
    uploadsDir: dir,
    uploadedFilesRecordPath: join(dir, 'files.json'),
  });
  return dir;
}

test('Chinese adjacency, Latin codes, normalization and punctuation are handled without FTS operators', () => {
  const tokens = queryTerms('2024年电力市场 Ａ-317 "OR" NOT *');
  assert.ok(['2024', '电力', '市场', 'a317'].every((t) => tokens.includes(t)));
  assert.deepEqual(bm25Scores('missing', ['anything', ' ']), [0, 0]);
  const scores = bm25Scores('年度供电量', [
    '年度供电量统计',
    '供电量统计',
    '年鉴目录',
  ]);
  assert.equal(scores[0], 1);
  assert.ok(scores[1] > scores[2] && scores[1] < 1);
});

test('FTS5 publication is atomic and a failed build cannot replace the previous index', async (t) => {
  const dir = await isolate(t);
  const path = join(dir, 'sample.sqlite');
  indexPassages(path, [{ content: '容量为10兆瓦', page: 3, method: 'vision' }]);
  assert.throws(() =>
    indexPassages(path, [{ content: 'broken' }, { content: '  ' }]),
  );
  assert.deepEqual(await readdir(dir), ['sample.sqlite']);
  assert.equal((await stat(path)).mode & 0o077, 0);
  assert.deepEqual(readPassages(path), [
    { content: '容量为10兆瓦', page: 3, method: 'vision' },
  ]);
});

test('legacy JSON is preserved and reindexed without transmitting or persisting old vectors', async (t) => {
  const dir = await isolate(t);
  const path = join(dir, 'old.json');
  const original = JSON.stringify({
    chunks: Array.from({ length: 35 }, (_, i) => ({
      content:
        i === 28
          ? '交付编号 QZ-872 的承建方为青鹭公司。'
          : i === 32
            ? '青鹭公司供货量为三台。'
            : '其他记录' + i,
      page: i + 1,
      embedding: [0.173619, 1, 2, 3],
    })),
  });
  await writeFile(path, original);
  await writeFile(
    Manager.uploadedFilesRecordPath,
    JSON.stringify({
      files: [{ id: 'x', contentPath: path, name: 'note.pdf' }],
    }),
  );
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('network forbidden');
  });
  const db = openPassages(['x']);
  t.after(db.close);
  const first = db.search(['QZ-872'], 1, new Set());
  assert.equal(first[0].metadata.page, 29);
  const second = db.search(['青鹭公司'], 2, new Set([first[0].metadata.key]));
  assert.deepEqual(
    second.map((s) => s.metadata.page),
    [33],
  );
  assert.ok(!JSON.stringify(second).includes('embedding'));
  assert.equal(await readFile(path, 'utf8'), original);
  assert.ok(!(await readFile(path + '.fts5.sqlite')).includes('0.173619'));
  assert.throws(() => openPassages(['x', 'nonexistent']), /Unreadable/);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});

test('text ingestion does not call a model or expose unrelated documents', async (t) => {
  await isolate(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('network forbidden');
  });
  const manager = new Manager();
  const { files } = await manager.processFiles(
    [
      new File(['保密的其他项目'], 'a.txt'),
      new File(['公开项目 987'], 'b.txt'),
    ],
    AbortSignal.timeout(10000),
  );
  assert.equal(files.length, 2);
  const db = openPassages([files[1].fileId]);
  t.after(db.close);
  const hits = db.search(['保密 " AND (NEAR) *'], 4, new Set());
  assert.equal(hits.length, 1);
  assert.equal(hits[0].metadata.fileId, files[1].fileId);
  assert.equal(fetch.mock.callCount(), 0);
});
