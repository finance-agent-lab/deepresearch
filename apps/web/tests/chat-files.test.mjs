import test from 'node:test';
import assert from 'node:assert/strict';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { chatFiles, saveChat as persist } from '../src/lib/db/saveChat.ts';
import { chats } from '../src/lib/db/schema.ts';
import {
  restoreChatFile,
  uploadPdfNote,
  visualNotice,
} from '../src/lib/hooks/uploadBatch.ts';

test('follow-ups persist the current file selection without storage details or duplicate vision warnings', (t) => {
  const db = drizzle(':memory:');
  t.after(() => db.$client.close());
  db.$client.exec(`CREATE TABLE chats (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, createdAt TEXT NOT NULL,
    sources TEXT, files TEXT
  )`);
  const read = () => db.select().from(chats).get();
  const chat = { id: 'chat', title: '追问', sources: ['web'] };
  db.insert(chats)
    .values({
      ...chat,
      title: '原题',
      createdAt: 'initial',
      files: [{ fileId: 'old', name: '旧文件.txt', contentId: 'old-reading' }],
    })
    .run();
  assert.equal(restoreChatFile(read().files[0]).fileName, '旧文件.txt');
  const pdf = {
    name: '/tmp/图表.pdf',
    contentId: 'new-reading',
    filePath: 'private',
    contentPath: 'private',
    pdf: {
      totalPages: 4,
      readablePages: 3,
      damagedPages: [],
      ocr: [{ page: 1, status: 'ok' }],
      vision: [
        { page: 2, status: 'ok' },
        { page: 4, status: 'timeout' },
      ],
      errors: [{ page: 4, reason: 'private' }],
    },
    visual: { recognized: 1, skipped: 1, internal: 'private' },
  };
  saveChat(db, { ...chat, fileIds: ['old', 'new', 'new', 'copy'] }, (id) =>
    id === 'copy'
      ? { ...pdf, name: '同一份.pdf' }
      : id === 'new'
        ? pdf
        : { name: '旧文件.txt', contentId: 'old-reading' },
  );
  const { files, title, createdAt } = read();
  assert.equal(title, '原题');
  assert.equal(createdAt, 'initial');
  assert.deepEqual(
    files.map((f) => f.fileId),
    ['old', 'new'],
  );
  assert.doesNotMatch(
    JSON.stringify(files),
    /private|tmp|filePath|contentPath|errors|timeout/,
  );
  const file = restoreChatFile(files[1]);
  assert.equal(file.fileName, '图表.pdf');
  assert.deepEqual(file.visual, { recognized: 1, skipped: 1 });
  assert.equal(uploadPdfNote(file), uploadPdfNote(pdf));
  assert.match(file.pdfNote, /3\/4.*OCR/);
  assert.doesNotMatch(file.pdfNote, /视觉|图片/);
  assert.match(visualNotice(file.visual), /视觉识别 1 项.*跳过 1 项/);
  saveChat(db, { ...chat, fileIds: [] }, () =>
    assert.fail('clearing does not read uploads'),
  );
  assert.deepEqual(read().files, []);
});

function saveChat(db, { fileIds, ...chat }, read) {
  persist(db, { ...chat, files: chatFiles(fileIds, read) });
}
