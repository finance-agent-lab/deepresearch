import assert from 'node:assert/strict';
import test from 'node:test';
import childProcess from 'node:child_process';
import { jsPDF } from 'jspdf';
import { parsePdf, extractPdfText } from '../src/index.ts';
import { visionPage } from '../src/pdfVision.ts';

const bytes = (pdf) => new Uint8Array(pdf.output('arraybuffer'));
function bitmap(pdf, width = 120, height = 160, value = 35) {
  const data = new Uint8ClampedArray(16).fill(value);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  pdf.addImage({ data, width: 2, height: 2 }, 'RGBA', 20, 60, width, height);
}
function mixedPdf() {
  const pdf = new jsPDF();
  bitmap(pdf);
  pdf.addPage();
  pdf.text('Revenue 2025', 20, 15);
  bitmap(pdf);
  pdf.addPage();
  pdf.text('Quarterly results', 20, 15);
  pdf.setFillColor(40, 60, 190);
  for (let i = 0; i < 4; i++) pdf.rect(25 + i * 28, 50, 18, 70 + i * 5, 'F');
  pdf.addPage();
  pdf.text('Revenue \x01 12345.67 / Profit and losses', 20, 20);
  return bytes(pdf);
}

test('retains physical page references and keeps visual evidence separate from native text', async () => {
  const input = mixedPdf();
  const native = await parsePdf(input);
  assert.equal(native.summary.vision, undefined);
  const calls = [];
  const vision = async (args) => {
    calls.push(args);
    return { status: 'ok', text: ' Read ' + args.page + ' ' };
  };
  const { pages, summary } = await parsePdf(input, { vision });
  assert.deepEqual(
    calls.map(({ page, kind }) => [page, kind]),
    [
      [1, 'scan'],
      [4, 'damaged'],
      [2, 'image'],
      [3, 'vector'],
    ],
  );
  for (const { png, signal } of calls) {
    assert.ok(signal instanceof AbortSignal);
    assert.equal(Buffer.from(png).toString('ascii', 1, 4), 'PNG');
    assert.ok(Buffer.from(png).readUInt32BE(20) <= 1600);
  }
  assert.equal(summary.readablePages, 4);
  assert.deepEqual(summary.emptyPages, []);
  assert.deepEqual(summary.damagedPages, [4]);
  assert.equal(pages[0].text, '');
  assert.deepEqual(
    pages.map((p) => p.visual),
    ['Read 1', 'Read 2', 'Read 3', 'Read 4'],
  );
  assert.deepEqual(
    pages.slice(1).map(({ visual, ...rest }) => rest),
    native.pages,
  );
  const { content } = await extractPdfText(input, { vision });
  assert.match(
    content,
    /^\[PDF 第 1 页\]\n\[视觉识别 待核\]\nRead 1\n\n\[PDF 第 2 页\]\nRevenue 2025\n\n\[PDF 第 2 页\]\n\[视觉识别 待核\]\nRead 2/,
  );
  assert.match(content, /\[PDF 第 4 页\]\n\[文字层损坏 待核\]/);
});

test('skips blank sheets, page-sized white scans, small logos and ordinary text with grid lines', async () => {
  const pdf = new jsPDF();
  pdf.addPage();
  bitmap(pdf, 150, 180, 255);
  pdf.addPage();
  pdf.text('A page with a logo', 20, 15);
  bitmap(pdf, 10, 12);
  pdf.addPage();
  pdf.text('Text layer', 20, 15);
  for (let i = 0; i < 9; i++) pdf.rect(10, 40 + i * 12, 150, 12);
  let calls = 0;
  const { summary } = await parsePdf(bytes(pdf), {
    vision: async () => {
      calls++;
      return { status: 'ok', text: 'unexpected' };
    },
  });
  assert.equal(calls, 0);
  assert.deepEqual(summary.emptyPages, [1, 2]);
  assert.deepEqual(summary.vision, [
    { page: 2, kind: 'scan', status: 'blank' },
  ]);
});

test('failed callbacks keep all native pages, respect the web limit and never launch OCR', async (t) => {
  const pdf = new jsPDF();
  for (let i = 0; i < 6; i++) {
    bitmap(pdf);
    pdf.addPage();
  }
  pdf.text('Last native line', 10, 20);
  const cli = t.mock.method(childProcess, 'execFile', () => {
    throw new Error('unexpected OCR');
  });
  const calls = [];
  const { summary, pages } = await parsePdf(bytes(pdf), {
    ocr: true,
    vision: async ({ page }) => {
      calls.push(page);
      if (page === 1) throw new Error('private context');
      if (page === 2) return { status: 'unavailable', text: 'discard' };
      if (page === 3) return { status: 'ok', text: ' ' };
      return { status: 'ok', text: 'x'.repeat(16001) };
    },
  });
  assert.equal(cli.mock.callCount(), 0);
  assert.deepEqual(summary.ocr, []);
  assert.deepEqual(calls, [1, 2, 3, 4]);
  assert.deepEqual(
    summary.vision.map((v) => v.status),
    ['callback_failed', 'unavailable', 'empty', 'oversized', 'limit'],
  );
  assert.deepEqual(
    pages.map((p) => [p.number, p.text]),
    [[7, 'Last native line']],
  );
});

test('native text wins the shared character budget over earlier visual pages', async () => {
  const pdf = new jsPDF();
  bitmap(pdf);
  pdf.addPage();
  pdf.text('Later', 20, 20);
  const { summary, pages } = await parsePdf(bytes(pdf), {
    maxChars: 8,
    vision: async () => ({ status: 'ok', text: '1234' }),
  });
  assert.equal(summary.vision[0].status, 'character_limit');
  assert.deepEqual(
    pages.map((p) => p.text),
    ['Later'],
  );
});

test('caller abort reaches an unresponsive callback and releases the parser', async () => {
  const controller = new AbortController();
  let callbackSignal;
  await assert.rejects(
    parsePdf(mixedPdf(), {
      signal: controller.signal,
      vision: ({ signal }) => {
        callbackSignal = signal;
        controller.abort();
        return new Promise(() => {});
      },
    }),
    { name: 'AbortError' },
  );
  assert.ok(callbackSignal.aborted);
});

test('terminal provider and quota statuses stop only the current visual pass', async () => {
  const input = mixedPdf();
  for (const status of ['budget', 'http_401', 'http_403', 'http_429']) {
    const { summary, pages } = await parsePdf(input, {
      vision: async () => ({ status }),
    });
    assert.deepEqual(summary.vision, [{ page: 1, kind: 'scan', status }]);
    assert.deepEqual(
      pages.map((p) => p.number),
      [2, 3, 4],
    );
  }
});

function deadlines(t) {
  const timers = [];
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    const controller = new AbortController();
    timers.push({
      ms,
      expire: () =>
        controller.abort(new DOMException('expired', 'TimeoutError')),
    });
    return controller.signal;
  });
  return timers;
}

test('web and upload have one shared document deadline and a separate recognition deadline', async (t) => {
  const input = mixedPdf();
  const timers = deadlines(t);
  const vision = async () => ({ status: 'ok', text: 'recognized' });
  await extractPdfText(input, { maxPages: 1, vision });
  await parsePdf(input, { profile: 'upload', maxPages: 1, vision });
  assert.deepEqual(
    timers.map((timer) => timer.ms),
    [600_000, 180_000, 1_200_000, 180_000],
  );
});

test('a single page can time out without consuming the remaining document budget', async (t) => {
  const timers = deadlines(t);
  const result = await extractPdfText(mixedPdf(), {
    timeoutMs: 2_000_000,
    visionTimeoutMs: 310_000,
    vision: async ({ page, signal }) => {
      if (page !== 1) return { status: 'ok', text: 'recognized' };
      timers.at(-1).expire();
      assert.ok(signal.aborted);
      return new Promise(() => {});
    },
  });
  assert.deepEqual(
    timers.map((timer) => timer.ms),
    [2_000_000, 310_000, 310_000, 310_000, 310_000],
  );
  assert.deepEqual(
    result.pdf.vision.map((v) => v.status),
    ['timeout', 'ok', 'ok', 'ok'],
  );
  assert.equal(result.pdf.truncated, undefined);
  assert.match(result.content, /Quarterly results/);
});

test('a document deadline interrupts a running callback and stops new work without losing native text', async (t) => {
  const timers = deadlines(t);
  let callbackSignal;
  const { pdf, content } = await extractPdfText(mixedPdf(), {
    timeoutMs: 20_000,
    visionTimeoutMs: 50_000,
    vision: ({ signal }) => {
      callbackSignal = signal;
      timers[0].expire();
      return new Promise(() => {});
    },
  });
  assert.equal(callbackSignal.aborted, true);
  assert.deepEqual(
    timers.map((timer) => timer.ms),
    [20_000, 50_000],
  );
  assert.equal(pdf.truncated, 'timeout');
  assert.deepEqual(pdf.vision, [{ page: 1, kind: 'scan', status: 'timeout' }]);
  assert.match(content, /Quarterly results/);
  assert.match(content, /PDF 已截断/);
});

test('waiting for a render slot and rasterizing do not start the recognition deadline', async (t) => {
  const timers = deadlines(t);
  const full = Promise.withResolvers();
  const release = Promise.withResolvers();
  let started = 0;
  const pdf = {
    canvasFactory: {
      create: () => ({
        context: {
          getImageData: () => ({ data: new Uint8Array(64).fill(120) }),
        },
        canvas: { toBuffer: () => Buffer.from('test') },
      }),
      destroy() {},
    },
  };
  const page = {
    pageNumber: 1,
    getViewport: () => ({ width: 4, height: 4 }),
    render: () => {
      if (++started === 2) full.resolve();
      return { promise: release.promise };
    },
  };
  const read = (signal = new AbortController().signal) =>
    visionPage(
      pdf,
      page,
      'damaged',
      async () => ({ status: 'ok', text: 'read' }),
      signal,
      123_000,
    );
  const work = [read(), read()];
  await full.promise;
  const queued = new AbortController();
  const cancelled = read(queued.signal);
  work.push(read());
  queued.abort();
  assert.equal((await cancelled).called, false);
  assert.equal(timers.length, 0);
  release.resolve();
  assert.ok(
    (await Promise.all(work)).every((result) => result.status === 'ok'),
  );
  assert.deepEqual(
    timers.map((timer) => timer.ms),
    [123_000, 123_000, 123_000],
  );
});

test(
  'slow model calls do not monopolize the render slots of concurrent PDFs',
  { timeout: 4000 },
  async () => {
    const input = mixedPdf();
    const ready = Promise.withResolvers();
    let started = 0;
    const vision = async () => {
      if (++started === 4) ready.resolve();
      await ready.promise;
      return { status: 'ok', text: 'scan' };
    };
    const docs = await Promise.all(
      Array.from({ length: 4 }, () => parsePdf(input, { vision, maxPages: 1 })),
    );
    for (const { pages } of docs) assert.equal(pages[0].visual, 'scan');
  },
);
