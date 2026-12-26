import test from 'node:test';
import { readableGlyphs } from '../src/native.ts';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import { parsePdf, extractPdfText, hasPdfHeader } from '../src/index.ts';

function sample() {
  const pdf = new jsPDF();
  pdf.setProperties({ title: 'Annual results' });
  pdf.text('Electricity Market', 10, 20);
  pdf.addPage();
  pdf.addPage();
  pdf.text('PUE 1.25', 10, 20);
  return Buffer.from(pdf.output('arraybuffer'));
}

test('header check accepts whitespace and BOM but not an HTML page containing a PDF link', async () => {
  const buffer = sample();
  assert.ok(hasPdfHeader(Buffer.concat([Buffer.from('\ufeff \r\n'), buffer])));
  const html = Buffer.from('<script>const sig="%PDF-"</script>');
  assert.equal(hasPdfHeader(html), false);
  await assert.rejects(parsePdf(html), /signature/);
});

test('page numbers, title, empty pages and caller-owned bytes survive concurrent reads', async () => {
  const bytes = sample();
  const original = Buffer.from(bytes);
  const [web, upload] = await Promise.all([
    extractPdfText(bytes),
    parsePdf(bytes, { profile: 'upload' }),
  ]);
  assert.deepEqual(bytes, original);
  assert.equal(upload.title, 'Annual results');
  assert.deepEqual(
    upload.pages.map((page) => page.number),
    [1, 3],
  );
  assert.deepEqual(upload.summary.emptyPages, [2]);
  assert.equal(upload.summary.readablePages, 2);
  assert.equal(upload.summary.totalPages, 3);
  assert.deepEqual(upload.summary.ocr, []);
  assert.deepEqual(web.pdf, upload.summary);
  assert.match(web.content, /\[PDF 第 3 页\]\nPUE 1.25/);
});

test('truncation, cancellation and OCR-disabled failure are explicit', async () => {
  const bytes = sample();
  const first = await extractPdfText(bytes, { maxPages: 1 });
  assert.equal(first.pdf.truncated, 'pages');
  assert.match(first.content, /PDF 已截断/);
  assert.doesNotMatch(first.content, /PUE/);
  const limited = await extractPdfText(bytes, { maxChars: 20 });
  assert.equal(limited.pdf.truncated, 'characters');
  assert.doesNotMatch(limited.content, /PUE/);
  await assert.rejects(parsePdf(bytes, { signal: AbortSignal.abort() }), {
    name: 'AbortError',
  });
  await assert.rejects(parsePdf(bytes, { maxChars: -1 }), RangeError);
  const empty = new Uint8Array(new jsPDF().output('arraybuffer'));
  await assert.rejects(
    parsePdf(empty),
    (e) => /OCR/.test(e.message) && e.summary.emptyPages[0] === 1,
  );
});

test('only an explicit preview cuts off a report longer than 2.5 million characters', async () => {
  const pdf = new jsPDF();
  pdf.setFontSize(0.22);
  const lines = Array.from(
    { length: 100 },
    (_, i) => 'Record ' + i + ' ' + 'observations '.repeat(76),
  );
  for (let i = 0; i < 26; i++) {
    if (i) pdf.addPage();
    pdf.text(lines, 4, 4);
  }
  pdf.addPage();
  pdf.text('Individual endpoints: 1145', 10, 40);
  const bytes = Buffer.from(pdf.output('arraybuffer'));
  const preview = await extractPdfText(bytes, {
    maxChars: 2_500_000,
    nativeOnly: true,
  });
  assert.equal(preview.pdf.truncated, 'characters');
  assert.equal(preview.pdf.partialPage, preview.pdf.scannedPages);
  assert.doesNotMatch(preview.content, /Individual endpoints/);
  const full = await extractPdfText(bytes, { nativeOnly: true });
  assert.equal(full.pdf.truncated, undefined);
  assert.match(full.content, /\[PDF 第 27 页\]\nIndividual endpoints: 1145/);
});

test('default web and upload scans retain the physical tail beyond page 1000', async () => {
  const pdf = new jsPDF();
  pdf.text('Opening', 10, 20);
  for (let i = 0; i < 1000; i++) pdf.addPage();
  pdf.text('Closing adjustment', 10, 20);
  const bytes = Buffer.from(pdf.output('arraybuffer'));
  for (const profile of ['web', 'upload']) {
    const { pages, summary } = await parsePdf(bytes, {
      profile,
      nativeOnly: true,
    });
    assert.equal(summary.truncated, undefined);
    assert.equal(summary.scannedPages, 1001);
    assert.equal(summary.emptyPages.length, 999);
    assert.equal(pages.at(-1).number, 1001);
    assert.equal(pages.at(-1).text, 'Closing adjustment');
  }
});

async function pagePrototype(t) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(sample()) });
  t.after(() => task.destroy());
  return Object.getPrototypeOf(await (await task.promise).getPage(1));
}

test('joining PDF stream batches preserves adjacent digits and discards failed partial pages', async (t) => {
  const proto = await pagePrototype(t);
  const read = proto.streamTextContent;
  t.mock.method(proto, 'streamTextContent', function () {
    if (this.pageNumber === 3) return read.call(this);
    const failed = this.pageNumber === 2;
    let batch = 0;
    return new ReadableStream({
      pull(controller) {
        if (batch === 1 && failed) throw new Error('broken after first batch');
        if (batch === 2) return controller.close();
        const item = {
          str: batch ? '45' : '123',
          dir: 'ltr',
          hasEOL: false,
          transform: [10, 0, 0, 10, batch * 15, 20],
          width: 15,
        };
        controller.enqueue({ items: [item], styles: {}, lang: null });
        batch++;
      },
    });
  });
  const result = await parsePdf(sample(), { nativeOnly: true });
  assert.deepEqual(result.summary.errors, [{ page: 2, reason: 'Error' }]);
  assert.deepEqual(
    result.pages.map(({ number, text }) => [number, text]),
    [[1, '12345'], [3, 'PUE 1.25']],
  );
});

test('eight broken pages are recorded individually and do not hide subsequent evidence', async (t) => {
  const proto = await pagePrototype(t);
  const read = proto.streamTextContent;
  t.mock.method(proto, 'streamTextContent', function () {
    if (this.pageNumber <= 8) throw new Error('private page content');
    return read.call(this);
  });
  const pdf = new jsPDF();
  for (let i = 0; i < 8; i++) pdf.addPage();
  pdf.text('Amended conclusion', 10, 20);
  const bytes = Buffer.from(pdf.output('arraybuffer'));
  const { pages, summary } = await parsePdf(bytes);
  assert.equal(summary.truncated, undefined);
  assert.equal(summary.scannedPages, 9);
  assert.equal(pages[0].number, 9);
  assert.equal(pages[0].text, 'Amended conclusion');
  assert.deepEqual(
    summary.errors,
    Array.from({ length: 8 }, (_, i) => ({ page: i + 1, reason: 'Error' })),
  );
});

test('a page exceeding decoded memory rejects the PDF and releases the stream', async (t) => {
  const proto = await pagePrototype(t);
  const read = proto.streamTextContent;
  const cancel = t.mock.fn();
  t.mock.method(proto, 'streamTextContent', function () {
    if (this.pageNumber !== 2) return read.call(this);
    return new ReadableStream({
      start(controller) {
        controller.enqueue({ items: new Array(90000), styles: {}, lang: null });
      },
      cancel,
    });
  });
  await assert.rejects(parsePdf(sample()), (error) => {
    assert.equal(error.name, 'PdfResourceLimit');
    assert.equal(error.summary.truncated, 'resources');
    assert.equal(error.summary.partialPage, 2);
    assert.equal(error.summary.readablePages, 1);
    return true;
  });
  assert.equal(cancel.mock.callCount(), 1);
});

test('CJK compatibility radicals are searchable without altering units or numbers', () => {
  const example = '⼈⼯智能与中国电⼒市场，１２.３％、−２１ ㎾ ①';
  assert.equal(
    readableGlyphs(example),
    '人工智能与中国电力市场，１２.３％、−２１ ㎾ ①',
  );
});

test('document and recognition deadlines reject delays that Node could coerce to 1 ms', async () => {
  const input = sample();
  for (const key of ['timeoutMs', 'visionTimeoutMs']) {
    for (const delay of [0, -1, NaN, null, '500', 0.5, 2_147_483_648]) {
      await assert.rejects(parsePdf(input, { [key]: delay }), RangeError);
    }
  }
});

test('a stalled native page is interrupted, returning only completed pages and no extra vision calls', async (t) => {
  const proto = await pagePrototype(t);
  const read = proto.streamTextContent;
  const clock = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => clock.signal);
  t.mock.method(proto, 'streamTextContent', function () {
    if (this.pageNumber !== 2) return read.call(this);
    clock.abort(new DOMException('expired', 'TimeoutError'));
    return new ReadableStream();
  });
  const vision = t.mock.fn();
  const { summary, pages } = await parsePdf(sample(), { vision });
  assert.equal(summary.truncated, 'timeout');
  assert.deepEqual(
    pages.map((p) => p.number),
    [1],
  );
  assert.equal(vision.mock.callCount(), 0);
  assert.equal(summary.partialPage, 2);
  assert.equal(summary.vision[0].status, 'not_scanned');
});

test('a single slow native page is revisited after the tail with the same document deadline', async (t) => {
  const proto = await pagePrototype(t);
  const read = proto.streamTextContent;
  const document = new AbortController();
  let active;
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    if (ms === 120000) return document.signal;
    active = new AbortController();
    return active.signal;
  });
  const order = [];
  t.mock.method(proto, 'streamTextContent', function () {
    order.push(this.pageNumber);
    if (order.length !== 1) return read.call(this);
    active.abort(new DOMException('stalled', 'TimeoutError'));
    return new ReadableStream();
  });
  const result = await extractPdfText(sample(), {
    nativeOnly: true, resumeNativeTimeout: true, timeoutMs: 120000,
  });
  assert.deepEqual(order, [1, 2, 3, 1]);
  assert.equal(result.pdf.scannedPages, 3);
  assert.equal(result.pdf.truncated, undefined);
  assert.deepEqual(result.pdf.errors, []);
  assert.deepEqual(result.pdf.emptyPages, [2]);
  assert.deepEqual(result.pdfSegments.map((p) => [p.page, result.content.slice(p.body, p.end)]),
    [[1, 'Electricity Market'], [3, 'PUE 1.25']]);
});

test('an interrupted upload resumes at the unfinished page with a complete verified prefix only', async (t) => {
  const bytes = sample();
  const options = { profile: 'upload', nativeOnly: true, ocr: false };
  const { summary, pages } = await parsePdf(bytes, { ...options, maxPages: 2 });
  const resumeNative = {
    pages,
    summary: { ...summary, scannedPages: 3, partialPage: 3, truncated: 'timeout' },
  };
  const proto = await pagePrototype(t);
  const read = proto.streamTextContent;
  const scanned = [];
  t.mock.method(proto, 'streamTextContent', function () {
    scanned.push(this.pageNumber);
    return read.call(this);
  });
  const result = await parsePdf(bytes, { ...options, resumeNative });
  assert.deepEqual(scanned, [3]);
  assert.deepEqual(result.pages.map((p) => p.number), [1, 3]);
  assert.deepEqual(result.summary.emptyPages, [2]);
  assert.equal(result.summary.truncated, undefined);
  assert.equal(resumeNative.summary.truncated, 'timeout');
  for (const change of [{ emptyPages: [] }, { emptyPages: [1] }, { partialPage: 2 }]) {
    await assert.rejects(parsePdf(bytes, {
      ...options, resumeNative: { pages, summary: { ...resumeNative.summary, ...change } },
    }), /checkpoint/);
  }
  await assert.rejects(parsePdf(bytes, {
    ...options, resumeNative, vision: t.mock.fn(),
  }), /resume mode/);
});
