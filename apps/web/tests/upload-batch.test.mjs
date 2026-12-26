import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inspectBatch,
  uploadForm,
  mergeAttachments,
  attachmentSelection,
  restoreAttachments,
  uploadResult,
  visualNotice,
} from '../src/lib/hooks/uploadBatch.ts';

const file = (name, type = '') => new File(['fixture'], name, { type });

test('PDF vision is optional and explicit, including on a later batch', () => {
  const pdf = file('年报.PDF');
  const data = uploadForm([pdf], true, false);
  assert.deepEqual([...data.keys()], ['files']);
  assert.equal(
    uploadForm([pdf], { providerId: 'obsolete' }, true, false).has('vision'),
    false,
  );
  assert.equal(data.get('files').name, pdf.name);
  assert.equal(data.has('vision'), false);
  assert.equal(uploadForm([pdf], true, true).get('vision'), 'true');
  assert.equal(uploadForm([pdf], true, false).has('vision'), false);
  assert.equal(uploadForm([pdf], false, true).has('vision'), false);
  assert.equal(
    uploadForm([file('a.txt'), file('b.docx')], true, true).has('vision'),
    false,
  );
});

test('every image needs both a configured service and batch consent', () => {
  for (const image of [
    file('a.PNG'),
    file('b.JPG'),
    file('c.jpeg'),
    file('d.webp'),
    file('e.txt', 'image/png'),
  ]) {
    const mixed = [file('普通.pdf'), image];
    assert.throws(() => uploadForm([image], true, false), /视觉识别/);
    assert.throws(() => uploadForm(mixed, false, true), /视觉识别/);
    const data = uploadForm(mixed, true, true);
    assert.equal(data.get('vision'), 'true');
    assert.deepEqual([...data.keys()], ['files', 'files', 'vision']);
    assert.deepEqual(
      data.getAll('files').map((f) => f.name),
      ['普通.pdf', image.name],
    );
  }
});

test('size and count limits include the boundary without reading large files', () => {
  const MiB = 1024 * 1024;
  const image = { name: 'scan.webp', size: 12 * MiB };
  const report = { name: 'large.pdf', size: 52 * MiB };
  assert.equal(inspectBatch([image, report]).error, '');
  assert.match(
    inspectBatch([{ ...image, size: image.size + 1 }]).error,
    /12 MiB/,
  );
  assert.match(inspectBatch([report, image, file('more.txt')]).error, /64 MiB/);
  assert.equal(inspectBatch(Array(8).fill(file('a.txt'))).error, '');
  assert.match(inspectBatch(Array(9).fill(file('a.txt'))).error, /8 个/);
  assert.match(inspectBatch([new File([], 'empty.pdf')]).error, /空文件/);
  assert.match(inspectBatch([file('x.gif')]).error, /格式/);
});

test('partial failures keep only successful attachments, even with duplicate filenames', async () => {
  const selected = [file('图.png'), file('图.png'), file('bad.pdf')];
  const files = [
    {
      fileName: '图.png',
      fileId: 'one',
      contentId: 'abc',
      fileExtension: 'png',
      visual: { recognized: 1, skipped: 0 },
    },
  ];
  const failures = [
    { fileName: 'bad.pdf', message: '受密码保护' },
    { fileName: '图.png', message: '文件为空' },
  ];
  const result = await uploadResult(
    Response.json({ files, failures }),
    selected,
  );
  assert.deepEqual(result.files, files);
  assert.deepEqual(result.failures, [
    'bad.pdf（受密码保护）',
    '图.png（文件为空）',
  ]);
  for (const data of [
    { files },
    { files, failures: failures.slice(1) },
    { files: [...files, ...files], failures: failures.slice(0, 1) },
    { files, failures: [failures[0], { fileName: 'wrong', message: 'error' }] },
  ])
    await assert.rejects(
      uploadResult(Response.json(data), selected),
      /附件列表/,
    );
});

test('show server 422 reasons and reject invalid upload responses', async () => {
  await assert.rejects(
    uploadResult(
      Response.json({ message: '未识别到内容' }, { status: 422 }),
      [],
    ),
    /未识别到内容/,
  );
  for (const response of [
    new Response('not JSON'),
    Response.json({ files: [] }),
    Response.json({ files: [{}] }),
  ])
    await assert.rejects(uploadResult(response, []), /附件列表/);
});

test('vision notices distinguish pending review, skipped and absent results', () => {
  assert.match(
    visualNotice({ recognized: 2, skipped: 3 }),
    /2 项.*待核.*跳过 3 项/,
  );
  assert.match(
    visualNotice({ recognized: 0, skipped: 1 }),
    /未获得.*跳过 1 项/,
  );
  assert.equal(visualNotice(), '');
});

test('selection ignores a repeated upload but retains a new reading of the same filename', () => {
  const a = { fileId: 'a', contentId: 'one', fileName: '年报.pdf' };
  const b = { ...a, fileId: 'b' },
    c = { ...a, contentId: 'two', fileId: 'c' };
  assert.deepEqual(mergeAttachments([a], [b, c]), [a, c]);
  assert.throws(
    () =>
      mergeAttachments(
        [],
        Array.from({ length: 9 }, (_, i) => ({
          ...a,
          fileId: 'id' + i,
          contentId: String(i),
        })),
      ),
    /8/,
  );
  assert.throws(() => mergeAttachments([], [{ fileId: 'old' }]), /重新上传/);
});

test('restoring a malformed file never loses other valid selections or keeps conflicting grants', () => {
  const valid = { name: '清单.pdf', fileId: 'a', contentId: 'A' };
  const broken = { name: '旧文件.pdf', fileId: 'b' };
  const one = { ...valid, fileId: 'x', contentId: 'X' };
  const two = { ...one, contentId: 'Y' };
  const restored = restoreAttachments([
    null,
    valid,
    broken,
    { ...valid, fileId: 'also-a' },
    one,
    two,
    { ...valid, fileId: 'c', visual: {} },
  ]);
  assert.deepEqual(
    restored.files.map((f) => f.fileId),
    ['a'],
  );
  assert.equal(restored.rejected, 5);
  assert.equal(restoreAttachments('bad').rejected, 1);
  assert.throws(() => mergeAttachments([one], [two]), /多个版本/);
});

test('the eight-file limit counts distinct readings and a completed batch can be attached after making room', () => {
  const file = (i) => ({
    fileId: 'file' + i,
    contentId: 'reading' + i,
    fileName: i + '.pdf',
    fileExtension: 'pdf',
  });
  const existing = Array.from({ length: 8 }, (_, i) => file(i));
  const batch = [{ ...file(7), fileId: 'copy' }, file(8)];
  const selected = attachmentSelection(existing, batch);
  assert.equal(selected.excess, 1);
  assert.deepEqual(selected.files, [...existing, batch[1]]);
  const retry = attachmentSelection(existing.slice(1), batch);
  assert.equal(retry.excess, 0);
  assert.deepEqual(retry.files, [...existing.slice(1), batch[1]]);
  assert.equal(existing.length, 8);
});

test('malformed or inconsistent upload metadata never reaches the attachment list', async () => {
  const valid = {
    fileId: 'a',
    contentId: 'A',
    fileName: '图.pdf',
    fileExtension: 'pdf',
  };
  for (const field of [
    { fileId: '  ' },
    { contentId: '' },
    { visual: { recognized: 1, skipped: -1 } },
    { pdf: { totalPages: 2, readablePages: 1 } },
    { fileExtension: null },
  ]) {
    await assert.rejects(
      uploadResult(
        Response.json({ files: [{ ...valid, ...field }], failures: [] }),
        [file(valid.fileName)],
      ),
      /附件列表/,
    );
  }
});
