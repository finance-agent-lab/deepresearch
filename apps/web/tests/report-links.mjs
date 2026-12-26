import { reportDigest } from '../src/lib/utils/reportIntegrity.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { reportMarkdown } from '../src/lib/utils/reportMarkdown.ts';

// Keep the first-page link scenario independent. This second report must
// survive both horizontal table bands and ordinary vertical pagination.
async function verifyCompletePages(store, post, payload, sources) {
  const columns = Array.from({ length: 13 }, (_, i) => 'C' + i);
  const row = (cells) => '|' + cells.join('|') + '|';
  const body = [
    row(columns),
    row(columns.map(() => '---')),
    ...Array.from({ length: 64 }, (_, i) =>
      row(columns.map((column) => 'R' + i + column)),
    ),
    '',
    '\\[' + 'a+'.repeat(250) + 'FORMULAEND\\]',
    '',
    '```echart',
    JSON.stringify({
      basis: 'estimate',
      xAxis: { data: ['FIRST', 'LAST'] },
      series: [{ type: 'line', name: 'Projected', data: [1, 0.123456789] }],
    }),
    '```',
    '',
    'LASTPARAGRAPHEND',
  ].join('\n');
  function replace(text) {
    const review = '通过';
    store.run(
      JSON.stringify([
        { type: 'source', data: sources },
        { type: 'text', data: text },
        {
          type: 'reportReview',
          data: review,
          digest: reportDigest(text, sources, review),
        },
      ]),
      payload.messageId,
    );
  }
  replace(body);
  const response = await post('/api/report', payload);
  const task = getDocument({
    data: new Uint8Array(await response.arrayBuffer()),
  });
  try {
    const doc = await task.promise;
    assert.ok(doc.numPages > 1);
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const text = await page.getTextContent();
      pages.push(text.items.map((item) => item.str).join(''));
    }
    const printed = pages.join('').replace(/\s/g, '');
    for (const marker of [
      'R0C0',
      'R63C6',
      'R63C12',
      'FORMULAEND',
      '0.123456789',
      'LASTPARAGRAPHEND',
    ])
      assert.ok(printed.includes(marker), 'Missing PDF content ' + marker);
  } finally {
    await task.destroy();
  }
  replace(body.replace('0.123456789', 'null'));
  await assert.rejects(post('/api/report', payload), /HTTP 422/);
}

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
    {
      type: 'reportReview',
      data: '通过',
      digest: reportDigest(text, sources, '通过'),
    },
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
  const payload = { chatId: id, messageId: id };
  const response = await post('/api/report', payload);
  await assert.rejects(
    post('/api/report', { ...payload, digest: 'a'.repeat(64) }),
    /HTTP 422/,
  );
  const storage = new Database(join(dir, 'data/db.sqlite'), {
    fileMustExist: true,
  });
  try {
    const update = storage.prepare(
      'UPDATE messages SET responseBlocks=? WHERE messageId=?',
    );
    await verifyCompletePages(update, post, payload, sources);
    for (const changed of [
      blocks.slice(0, 2),
      [blocks[0], blocks[1], { ...blocks[2], data: '另一个审稿版本' }],
      [...blocks, blocks[2]],
      [blocks[0], { type: 'text', data: text + '篡改' }, blocks[2]],
      [{ type: 'source', data: sources.slice(1) }, ...blocks.slice(1)],
    ]) {
      update.run(JSON.stringify(changed), id);
      await assert.rejects(post('/api/report', payload), /HTTP 422/);
    }
  } finally {
    storage.close();
  }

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
