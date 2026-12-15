import assert from 'node:assert/strict';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { reportMarkdown } from '../src/lib/utils/reportMarkdown.ts';

// Seed only the smoke test's isolated database. No external site or model
// needs to supply a multi-page document for a real Chromium print test.
export async function verifyReportLinks(dir, post) {
  const url = 'https://source.example/report.pdf';
  const sources = [
    { metadata: { url }, content: '[PDF 第 2 页]\n甲\n[PDF 第 9 页]\n乙' },
    {
      metadata: {
        url: 'file_id://hidden',
        fileName: '/private/test.pdf',
        page: 4,
      },
      content: '附件',
    },
  ];
  const text = '甲[1](第2页)，乙[1] (PDF p. 9)。附件[2]（第4页）。';
  const md = reportMarkdown(text, sources);
  const expected = [url + '#page=2', url + '#page=9'];
  for (const href of expected) assert.ok(md.split('---')[0].includes(href));
  assert.doesNotMatch(md, /private|file_id|hidden/);
  const blocks = [
    { type: 'source', data: sources },
    { type: 'text', data: text },
  ];
  const id = crypto.randomUUID();
  const db = new Database(join(dir, 'data/db.sqlite'), { fileMustExist: true });
  try {
    db.prepare(
      `INSERT INTO messages (chatId,messageId,backendId,query,createdAt,status,responseBlocks)
      VALUES (?, ?, ?, 'report', CURRENT_TIMESTAMP, 'completed', ?)`,
    ).run(id, id, id, JSON.stringify(blocks));
  } finally {
    db.close();
  }
  const response = await post('/api/report', { chatId: id, messageId: id });
  const task = getDocument({
    data: new Uint8Array(await response.arrayBuffer()),
  });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const links = (await page.getAnnotations()).filter(
      (a) => a.subtype === 'Link',
    );
    assert.deepEqual(
      links.slice(0, 2).map((a) => a.url),
      expected,
    );
    assert.equal(links[2].dest, 'source-2');
    assert.ok(await doc.getDestination('source-2'));
    const printed = (await page.getTextContent()).items
      .map((s) => s.str)
      .join('');
    assert.match(printed, /test\.pdf/);
    assert.doesNotMatch(
      printed + links.map((a) => a.unsafeUrl || a.url).join(''),
      /private|file_id|hidden/,
    );
  } finally {
    await task.destroy();
  }
}
