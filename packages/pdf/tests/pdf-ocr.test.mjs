import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { recognizePdfPage } from '../src/pdfOcr.ts';

const signal = () => new AbortController().signal;
const word = (value, line = 1, x = 0) =>
  [5, 1, 1, 1, line, 1, x, 0, 12, 12, 93, value].join('\t');

function fakeCli(t, languages, result = '') {
  const calls = [];
  t.mock.method(childProcess, 'execFile', (file, args, options, done) => {
    const stdin = new PassThrough();
    const chunks = [];
    stdin.on('data', (chunk) => chunks.push(chunk));
    stdin.on('end', () => {
      calls.push({ file, args, options, input: Buffer.concat(chunks) });
      const out = args[0] === '--list-langs' ? languages : result;
      if (out instanceof Error) done(out, '');
      else done(null, out);
    });
    return { stdin };
  });
  return calls;
}

// One rotated image page with no text. All bytes and process interactions stay in memory.
function imagePdf() {
  const stream = 'q 60 0 0 40 0 0 cm BI /W 2 /H 2 /BPC 8 /CS /G ID 0123 EI Q';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 60 40] /Rotate 90 /Resources << >> /Contents 4 0 R >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
  ];
  let raw = '%PDF-1.4\n';
  let xref = 'xref\n0 5\n0000000000 65535 f \n';
  for (const [i, object] of objects.entries()) {
    xref += String(raw.length).padStart(10, '0') + ' 00000 n \n';
    raw += i + 1 + ' 0 obj\n' + object + '\nendobj\n';
  }
  return new TextEncoder().encode(
    raw +
      xref +
      'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' +
      raw.length +
      '\n%%EOF',
  );
}

test('renders a rotated scan as PNG and joins Han words without merging number columns', async (t) => {
  const calls = fakeCli(
    t,
    'other\neng\nchi_sim\neng;invalid',
    [word('电'), word('力'), word('AI'), word('12.5', 2), word('20', 2)].join(
      '\n',
    ),
  );
  const task = getDocument({
    data: imagePdf(),
    useSystemFonts: false,
    isEvalSupported: false,
  });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    assert.deepEqual(await recognizePdfPage(pdf, page, signal()), {
      status: 'ok',
      text: '电力 AI\n12.5 20',
    });
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].args, ['--list-langs']);
    assert.deepEqual(calls[1].args, [
      'stdin',
      'stdout',
      '-l',
      'chi_sim+eng',
      'tsv',
    ]);
    const { file, input, options } = calls[1];
    assert.equal(file, 'tesseract');
    assert.equal(options.shell, false);
    assert.ok(
      Object.keys(options.env).every((key) =>
        [
          'NODE_ENV',
          'PATH',
          'TESSDATA_PREFIX',
          'SystemRoot',
          'OMP_THREAD_LIMIT',
        ].includes(key),
      ),
    );
    assert.equal(input.toString('ascii', 1, 4), 'PNG');
    assert.equal(input.readUInt32BE(16), 120);
    assert.equal(input.readUInt32BE(20), 180);
    page.cleanup();
  } finally {
    await task.destroy();
  }
});

function fixture() {
  const state = { created: 0, destroyed: 0 };
  const pdf = {
    canvasFactory: {
      create(width, height) {
        state.created++;
        state.size = [width, height];
        return { context: {}, canvas: { toBuffer: () => Buffer.from('test') } };
      },
      destroy() {
        state.destroyed++;
      },
    },
  };
  const page = {
    getViewport: ({ scale }) => ({ width: 8000 * scale, height: 4000 * scale }),
    getOperatorList: async () => ({ fnArray: [OPS.showText], argsArray: [] }),
    render: () => ({ promise: Promise.resolve() }),
  };
  return { pdf, page, state };
}

test('a blank page does not probe OCR, and missing binaries or language packs skip rasterization', async (t) => {
  const calls = fakeCli(t, 'osd\nfra');
  const { pdf, page, state } = fixture();
  const blank = { ...page, getOperatorList: async () => ({ fnArray: [] }) };
  assert.equal((await recognizePdfPage(pdf, blank, signal())).status, 'blank');
  assert.equal(calls.length, 0);
  assert.equal(
    (await recognizePdfPage(pdf, page, signal())).status,
    'missing_language',
  );
  t.mock.restoreAll();
  fakeCli(t, new Error('ENOENT'));
  assert.equal(
    (await recognizePdfPage({}, page, signal())).status,
    'unavailable',
  );
  assert.equal(state.created, 0);
});

test('explicit OCR respects the supplied recognition budget without shorter subprocess timers', async (t) => {
  const calls = fakeCli(t, 'eng', word('read'));
  const { pdf, page } = fixture();
  const timeouts = t.mock.method(AbortSignal, 'timeout', () => signal());
  const result = await recognizePdfPage(pdf, page, signal(), 310_000);
  assert.equal(result.status, 'ok');
  assert.deepEqual(
    timeouts.mock.calls.map((call) => call.arguments[0]),
    [310_000, 310_000],
  );
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.ok(call.options.signal instanceof AbortSignal);
    assert.equal(call.options.timeout, undefined);
  }
});

test('bounds raster size, discards malformed words and releases canvases on render failure', async (t) => {
  const calls = fakeCli(t, 'eng', word('bad', 1, 2400));
  const { pdf, page, state } = fixture();
  assert.deepEqual(await recognizePdfPage(pdf, page, signal()), {
    status: 'ocr_failed',
    text: '',
  });
  assert.deepEqual(state.size, [2400, 1200]);
  assert.equal(calls[1].args[3], 'eng');
  page.render = () => ({ promise: Promise.reject(new Error('failed')) });
  assert.equal(
    (await recognizePdfPage(pdf, page, signal())).status,
    'render_failed',
  );
  assert.equal(state.destroyed, 2);
  assert.equal(calls.length, 2);
});

test('aborting a render cancels the task, releases the canvas and sends no pixels', async (t) => {
  const calls = fakeCli(t, 'chi_sim');
  const { pdf, page, state } = fixture();
  const controller = new AbortController();
  page.render = () => {
    const { promise, reject } = Promise.withResolvers();
    queueMicrotask(() => controller.abort());
    return { promise, cancel: () => reject(new Error('cancelled')) };
  };
  assert.equal(
    (await recognizePdfPage(pdf, page, controller.signal)).status,
    'aborted',
  );
  assert.equal(state.destroyed, 1);
  assert.equal(calls.length, 1);
});

test('stalled PDF inspection honors deadlines and caps simultaneous pages', async (t) => {
  const calls = fakeCli(t, 'chi_sim');
  const { pdf, page } = fixture();
  const first = new AbortController();
  const second = new AbortController();
  let started = 0;
  const ready = Promise.withResolvers();
  page.getOperatorList = () => {
    if (++started === 2) ready.resolve();
    return new Promise(() => {});
  };
  const a = recognizePdfPage(pdf, page, first.signal);
  const b = recognizePdfPage(pdf, page, second.signal);
  await ready.promise;
  assert.equal((await recognizePdfPage(pdf, page, signal())).status, 'busy');
  first.abort(new DOMException('expired', 'TimeoutError'));
  second.abort();
  assert.equal((await a).status, 'timeout');
  assert.equal((await b).status, 'aborted');
  assert.equal(calls.length, 0);
});
