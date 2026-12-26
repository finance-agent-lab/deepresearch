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
import { saveUpload, readUploads } from '../src/lib/uploads/archive.ts';
import Store from '../src/lib/uploads/store.ts';
import Database from 'better-sqlite3';
import { jsPDF } from 'jspdf';
import Manager from '../src/lib/uploads/manager.ts';
import { parsePdf } from '@vane/pdf';

async function isolate(t) {
  const dir = await mkdtemp(join(tmpdir(), 'vane-ft-'));
  const { uploadsDir } = Manager;
  t.after(async () => {
    Manager.uploadsDir = uploadsDir;
    await rm(dir, { recursive: true, force: true });
  });
  Manager.uploadsDir = dir;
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

const sample = { id: 'sample', name: 'sample.pdf', uploadedAt: '2026-12-25' };
test('an invalid row or colliding ID rolls back the complete upload, including its payload', async (t) => {
  const dir = await isolate(t);
  const path = join(dir, 'attachments.sqlite');
  const original = { content: '容量为10兆瓦', page: 3, method: 'vision' };
  saveUpload(dir, sample, Buffer.from('a'), [original]);
  assert.throws(() =>
    saveUpload(dir, sample, Buffer.from('b'), [original, { content: ' ' }]),
  );
  assert.throws(() =>
    saveUpload(dir, sample, Buffer.from('c'), [{ content: 'different' }]),
  );
  assert.deepEqual(await readdir(dir), ['attachments.sqlite']);
  assert.equal((await stat(path)).mode & 0o077, 0);
  assert.deepEqual(readUploads(dir, ['sample'])[0].originals, [original]);
  const db = new Database(path, { readonly: true });
  try {
    for (const table of ['originals', 'readings', 'uploads'])
      assert.equal(
        db
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get(),
        1,
      );
    assert.deepEqual(db.pragma('foreign_key_check'), []);
  } finally {
    db.close();
  }
});

test('one immutable binary supports independent readings without merging distinct pages or disclosing unselected names', async (t) => {
  const dir = await isolate(t),
    raw = Buffer.from('binary');
  const rows = [
    { content: '重复的金额', page: 1 },
    { content: '重复的金额', page: 2 },
  ];
  const publish = (id, pages) =>
    saveUpload(dir, { ...sample, id, name: id + '.pdf' }, raw, pages);
  const a = publish('a', rows),
    b = publish('b', rows),
    c = publish('c', [
      ...rows,
      { content: 'third', page: 2, method: 'vision' },
    ]);
  assert.equal(a, b);
  assert.notEqual(c, b);
  const combined = await new Store(['a', 'a', 'b']).originals();
  assert.deepEqual(
    combined.map((s) => s.metadata.page),
    [1, 2],
  );
  assert.deepEqual(combined[0].metadata.aliases, [
    { fileId: 'b', name: 'b.pdf' },
  ]);
  const isolated = await new Store(['b']).originals();
  assert.equal(isolated[0].metadata.aliases, undefined);
  assert.ok(!JSON.stringify(isolated).includes('a.pdf'));
  assert.equal((await new Store(['c']).originals()).length, 3);
  await assert.rejects(new Store([a]).originals());
  const db = new Database(join(dir, 'attachments.sqlite'));
  try {
    assert.equal(db.prepare('select count(*) from originals').pluck().get(), 1);
    assert.equal(db.prepare('select count(*) from readings').pluck().get(), 2);
    db.prepare('update readings set pages=? where contentId=?').run(
      JSON.stringify(rows.slice(1)),
      a,
    );
    await assert.rejects(new Store(['c', 'a']).originals(), /Unreadable/);
    db.prepare('update originals set bytes=?').run(Buffer.from('X'));
    await assert.rejects(new Store(['c']).originals(), /Unreadable/);
  } finally {
    db.close();
  }
});

test('old PDF prefixes are reread locally without changing stored readings or mixing visual grants', async (t) => {
  const dir = await isolate(t);
  const pdf = new jsPDF();
  pdf.text('Reconstructed original', 10, 20);
  pdf.addPage();
  pdf.addPage();
  pdf.text('Late revision', 10, 20);
  const bytes = Buffer.from(pdf.output('arraybuffer'));
  const summary = {
    version: 'old',
    totalPages: 3,
    scannedPages: 2,
    readablePages: 2,
    tableRows: 0,
    damagedPages: [],
    emptyPages: [],
    errors: [],
    ocr: [],
    truncated: 'pages',
    vision: [{ page: 2, kind: 'scan', status: 'ok' }],
  };
  const publish = (id, page, content) =>
    saveUpload(dir, { ...sample, id, pdf: summary }, bytes, [
      { page: 1, content: 'Stale prefix' },
      { page, method: 'vision', content },
    ]);
  publish('a', 2, 'Visual A');
  publish('b', 2, 'Visual B');
  publish('invalid', 1, 'Wrong page');
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('No visual reauthorization');
  });
  const result = await new Store(['a']).originals();
  assert.deepEqual(
    result.map((s) => [s.metadata.page, s.metadata.method, s.content]),
    [
      [1, undefined, 'Reconstructed original'],
      [2, 'vision', 'Visual A'],
      [3, undefined, 'Late revision'],
    ],
  );
  const coverage = result[0].metadata.pdfCoverage;
  assert.equal(coverage.scannedPages, 3);
  assert.equal(coverage.readablePages, 3);
  assert.equal(coverage.truncated, undefined);
  assert.equal(coverage.incompleteVision, true);
  const both = await new Store(['a', 'b']).originals();
  assert.deepEqual(
    both.filter((s) => s.metadata.method).map((s) => s.content),
    ['Visual A', 'Visual B'],
  );
  await assert.rejects(new Store(['invalid']).originals(), /Unreadable/);
  assert.equal(fetch.mock.callCount(), 0);
  const [saved] = readUploads(dir, ['a']);
  assert.equal(saved.files[0].pdf.truncated, 'pages');
  assert.equal(saved.originals[0].content, 'Stale prefix');
});

test('current parser uploads interrupted on the last page do not replay a cached prefix', async (t) => {
  const dir = await isolate(t);
  const pdf = new jsPDF();
  pdf.text('First record', 10, 20);
  pdf.addPage();
  pdf.text('Amendment after interruption', 10, 20);
  const bytes = Buffer.from(pdf.output('arraybuffer'));
  const { summary, pages } = await parsePdf(bytes, {
    profile: 'upload', nativeOnly: true, maxPages: 1,
  });
  const interrupted = { ...summary, scannedPages: 2, partialPage: 2, truncated: 'timeout' };
  saveUpload(dir, { ...sample, pdf: interrupted }, bytes, [{ page: 1, content: pages[0].text }]);
  const output = await new Store([sample.id]).originals();
  assert.deepEqual(output.map(({ content }) => content),
    ['First record', 'Amendment after interruption']);
  assert.equal(output[0].metadata.pdfPartial, undefined);
  assert.equal(readUploads(dir, [sample.id])[0].originals.length, 1);
});

test('an isolated page timeout is retried even after scanning the physical tail', async (t) => {
  const dir = await isolate(t);
  const pdf = new jsPDF();
  pdf.text('Opening', 10, 20);
  pdf.addPage();
  pdf.text('Revised denominator', 10, 20);
  pdf.addPage();
  pdf.text('Closing', 10, 20);
  const bytes = Buffer.from(pdf.output('arraybuffer'));
  const { summary, pages } = await parsePdf(bytes, { profile: 'upload', nativeOnly: true });
  const partial = { ...summary, readablePages: 2, errors: [{ page: 2, reason: 'TimeoutError' }] };
  saveUpload(dir, { ...sample, pdf: partial }, bytes, pages
    .filter((p) => p.number !== 2).map((p) => ({ page: p.number, content: p.text })));
  const result = await new Store([sample.id]).originals();
  assert.deepEqual(result.map((s) => s.metadata.page), [1, 2, 3]);
  assert.equal(result[1].content, 'Revised denominator');
  assert.equal(result[0].metadata.pdfPartial, undefined);
});

test('UTF-8 decoding is lossless and rejects malformed byte sequences', async (t) => {
  await isolate(t);
  const utf = '\ufeff原文\r\n\r\n原文。';
  const { files, failures } = await new Manager().processFiles(
    [
      new File([utf], 'bom.txt'),
      new File([Uint8Array.of(0xfe, 0x80)], 'bad.txt'),
    ],
    AbortSignal.timeout(5000),
  );
  assert.equal(files.length, 1);
  assert.match(failures[0].message, /UTF-8/);
  assert.equal(
    (await new Store([files[0].fileId]).originals())[0].content,
    utf,
  );
});

test('refuses legacy JSON without rewriting or transmitting its contents', async (t) => {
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
    join(dir, 'files.json'),
    JSON.stringify({
      files: [{ id: 'x', contentPath: path, name: 'note.pdf' }],
    }),
  );
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('network forbidden');
  });
  await assert.rejects(new Store(['x']).originals(), /Unreadable/);
  assert.equal(await readFile(path, 'utf8'), original);
  assert.deepEqual((await readdir(dir)).sort(), ['files.json', 'old.json']);
  await assert.rejects(new Store(['nonexistent']).originals(), /Unreadable/);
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
  const hits = await new Store([files[1].fileId]).originals();
  assert.equal(hits[0].content, '公开项目 987');
  await assert.rejects(
    new Store([files[0].fileId, 'missing']).originals(),
    /Unreadable/,
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].metadata.fileId, files[1].fileId);
  assert.equal(fetch.mock.callCount(), 0);
});

test('a report reads the unchanged complete attachment once and never interprets literal page markers', async (t) => {
  await isolate(t);
  const { evidencePassages } = await import('../src/lib/utils/pdfEvidence.ts');
  const content =
    '  开始\r\n' +
    '同一行合法重复。\r\n'.repeat(2100) +
    '[PDF 第 199 页]\r\n末注为壹佰万元整。  ';
  const { files } = await new Manager().processFiles(
    [new File([content], '中文.txt')],
    AbortSignal.timeout(10000),
  );
  const id = files[0].fileId;
  const reads = await new Store([id, id]).originals();
  assert.equal(reads.length, 1);
  assert.equal(reads[0].content, content);
  assert.equal(reads[0].metadata.retrievalMethod, 'original');
  assert.equal(evidencePassages(reads[0])[0].page, undefined);
});
test('a chunk-only database is refused even when a separate file exists', async (t) => {
  const dir = await isolate(t);
  const filePath = join(dir, 'old.txt'),
    contentPath = join(dir, 'old.fts5.sqlite');
  const original = '重复。重复。\r\n中间一行。\r\n结尾。';
  await writeFile(filePath, original);
  const old = new Database(contentPath);
  old.exec(
    "create table passages(content text); insert into passages values ('重叠片段')",
  );
  old.close();
  const before = await readFile(contentPath);
  await writeFile(
    join(dir, 'files.json'),
    JSON.stringify({
      files: [{ name: 'old.txt', id: 'old', filePath, contentPath }],
    }),
  );
  await assert.rejects(new Store(['old']).originals(), /Unreadable/);
  assert.equal(await readFile(filePath, 'utf8'), original);
  assert.deepEqual(await readFile(contentPath), before);
});

test('concurrent processes preserve every grant and share a single intact original', async (t) => {
  const dir = await isolate(t);
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execute = promisify(execFile);
  const uri = new URL('../src/lib/uploads/archive.ts', import.meta.url).href;
  const ids = Array.from({ length: 5 }, (_, i) => 'upload' + i);
  await Promise.all(
    ids.map((id) =>
      execute(process.execPath, [
        '--input-type=module',
        '-e',
        `
   import {saveUpload} from ${JSON.stringify(uri)};
   const [dir,id]=process.argv.slice(1);
   const content='并发写入测试'.repeat(1024);
   saveUpload(dir,{id,name:id+'.txt',uploadedAt:new Date().toISOString()},Buffer.from(content),[{content}]);
 `,
        dir,
        id,
      ]),
    ),
  );
  const [group, ...left] = readUploads(dir, ids);
  assert.deepEqual(left, []);
  assert.deepEqual(
    group.files.map((f) => f.id),
    ids,
  );
  assert.deepEqual(group.originals, [
    {
      content: '并发写入测试'.repeat(1024),
      page: undefined,
      method: undefined,
    },
  ]);
  const db = new Database(join(dir, 'attachments.sqlite'), { readonly: true });
  try {
    assert.equal(db.prepare('SELECT count(*) n FROM originals').get().n, 1);
    assert.equal(db.prepare('SELECT count(*) n FROM readings').get().n, 1);
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
  } finally {
    db.close();
  }
});

test('chat preflight checks every alias and payload and a verified re-upload repairs the damaged reading', async (t) => {
  const dir = await isolate(t);
  const raw = Buffer.from('document bytes');
  const rows = [{ page: 2, content: '原始观测记录。' }];
  const publish = (id) => saveUpload(dir, { ...sample, id }, raw, rows);
  const a = publish('a');
  assert.equal(publish('b'), a);
  assert.equal(Manager.getFiles(['a', 'b']).size, 2);
  assert.equal(Manager.getFiles(['a', 'missing']).size, 0);
  const db = new Database(join(dir, 'attachments.sqlite'));
  t.after(() => db.close());
  db.prepare('update originals set bytes=?').run(Buffer.from('damaged'));
  assert.equal(Manager.getFiles(['a']).size, 0);
  assert.throws(() => publish('a'));
  assert.equal(
    Manager.getFiles(['a']).size,
    0,
    'a colliding grant rolls back even a repair',
  );
  assert.equal(publish('c'), a);
  assert.equal(Manager.getFiles(['a', 'b', 'c']).size, 3);
  db.prepare('update readings set pages=?').run('[]');
  assert.equal(Manager.getFiles(['c', 'a']).size, 0);
  assert.equal(publish('d'), a);
  assert.equal(
    (await new Store(['c', 'a']).originals())[0].content,
    rows[0].content,
  );
  db.prepare('update uploads set info=? where id=?').run('{}', 'b');
  assert.equal(Manager.getFiles(['a', 'b']).size, 0);
  assert.equal(Manager.getFiles(['a', 'c']).size, 2);
  await assert.rejects(new Store(['a', 'b']).originals(), /Unreadable/);
});

test('joint readings of a single PDF share only matching page observations and keep distinct visual readings', async (t) => {
  const dir = await isolate(t);
  const native = (page) => ({ page, content: '同一项披露。' });
  const visual = (content) => ({ page: 1, method: 'vision', content });
  const write = (id, rows, bytes = 'raw') =>
    saveUpload(
      dir,
      { ...sample, id, name: id + '.pdf' },
      Buffer.from(bytes),
      rows,
    );
  write('a', [native(1), native(2)]);
  write('b', [native(1), visual('三十'), native(2)]);
  write('c', [native(1), visual('三十一'), native(2)]);
  write('d', [native(1)], 'different');
  write('private', [native(1), native(2)]);
  for (const ids of [
    ['a', 'b', 'c', 'd'],
    ['c', 'a', 'b', 'd'],
  ]) {
    const actual = await new Store(ids).originals();
    assert.equal(actual.length, 5);
    const nativeRows = actual.filter((s) => !s.metadata.method);
    assert.deepEqual(
      nativeRows.map((s) => s.metadata.page),
      [1, 2, 1],
    );
    assert.deepEqual(
      nativeRows[0].metadata.aliases.map((f) => f.fileId),
      ids.slice(1, 3),
    );
    assert.deepEqual(
      nativeRows[1].metadata.aliases,
      nativeRows[0].metadata.aliases,
    );
    assert.equal(nativeRows[2].metadata.aliases, undefined);
    assert.deepEqual(
      new Set(actual.filter((s) => s.metadata.method).map((s) => s.content)),
      new Set(['三十', '三十一']),
    );
    assert.ok(!JSON.stringify(actual).includes('private'));
  }
});
