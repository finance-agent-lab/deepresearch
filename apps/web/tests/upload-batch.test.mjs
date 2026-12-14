import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inspectBatch,
  uploadForm,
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
      fileExtension: 'png',
      visual: { recognized: 1, skipped: 0 },
    },
  ];
  const failures = [{ fileName: 'bad.pdf', message: '受密码保护' }];
  const result = await uploadResult(
    Response.json({ files, failures }),
    selected,
  );
  assert.deepEqual(result.files, files);
  assert.deepEqual(result.failures, ['bad.pdf（受密码保护）', '图.png']);
  const legacy = await uploadResult(Response.json({ files }), selected);
  assert.deepEqual(legacy.failures, ['图.png', 'bad.pdf']);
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

test('vision notices distinguish pending review, skipped and legacy results', () => {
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
