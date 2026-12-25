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

test('long web reports can reach a late page without lifting the default PDF character limit', async () => {
  const pdf = new jsPDF();
  pdf.setFontSize(0.22);
  const lines = Array.from(
    { length: 100 },
    (_, i) => 'Record ' + i + ' ' + 'observations '.repeat(76),
  );
  for (let i = 0; i < 10; i++) {
    if (i) pdf.addPage();
    pdf.text(lines, 4, 4);
  }
  pdf.addPage();
  pdf.text('Individual endpoints: 1145', 10, 40);
  const bytes = Buffer.from(pdf.output('arraybuffer'));
  const usual = await extractPdfText(bytes);
  assert.equal(usual.pdf.truncated, 'characters');
  assert.equal(usual.pdf.scannedPages, 10);
  assert.doesNotMatch(usual.content, /Individual endpoints/);
  const full = await extractPdfText(bytes, { maxChars: 2_500_000 });
  assert.equal(full.pdf.truncated, undefined);
  assert.match(full.content, /\[PDF 第 11 页\]\nIndividual endpoints: 1145/);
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
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(sample()) });
  t.after(() => task.destroy());
  const page = await (await task.promise).getPage(1);
  const read = page.getTextContent;
  const clock = new AbortController();
  t.mock.method(AbortSignal, 'timeout', () => clock.signal);
  t.mock.method(Object.getPrototypeOf(page), 'getTextContent', function () {
    if (this.pageNumber !== 2) return read.call(this);
    clock.abort(new DOMException('expired', 'TimeoutError'));
    return new Promise(() => {});
  });
  const vision = t.mock.fn();
  const { summary, pages } = await parsePdf(sample(), { vision });
  assert.equal(summary.truncated, 'timeout');
  assert.deepEqual(
    pages.map((p) => p.number),
    [1],
  );
  assert.equal(vision.mock.callCount(), 0);
});
