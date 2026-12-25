// Page-by-page server adapter for pi-agent's document-engine writing parser.
// Network access and chat state deliberately stay in the consuming application.
import { dirname, join } from 'node:path';
import type { PDFPageProxy, PDFDocumentProxy } from 'pdfjs-dist';
import { hasPdfHeader } from './header.ts';
import { pdfPageText, readableGlyphs } from './native.ts';
import { financialTableRows, type TableContext } from './pdfTables.ts';
import { recognizePdfPage } from './pdfOcr.ts';
import { visionPage, type PdfVision } from './pdfVision.ts';
import { boundedTask } from './pdfRaster.ts';

export { hasPdfHeader, type PdfVision };

export type PdfPage = {
  number: number;
  text: string;
  rows: string[];
  visual?: string;
  method: 'native' | 'ocr' | 'damaged';
};

export type PdfSummary = {
  version: string;
  totalPages: number;
  scannedPages: number;
  readablePages: number;
  tableRows: number;
  damagedPages: number[];
  emptyPages: number[];
  ocr: { page: number; status: string }[];
  vision?: { page: number; kind: string; status: string }[];
  errors: { page: number; reason: string }[];
  truncated?: 'pages' | 'characters' | 'timeout';
};

export type PdfOptions = {
  profile?: 'web' | 'upload';
  ocr?: boolean;
  vision?: PdfVision;
  signal?: AbortSignal;
  /** Total document budget, including rendering queues. Web 10 min, upload 20 min. */
  timeoutMs?: number;
  /** Per recognition call after PDF rendering. Defaults to 3 min. */
  visionTimeoutMs?: number;
  maxPages?: number;
  maxChars?: number;
};

// Avoid putting raw exception messages, file paths or document content in logs.
export function pdfErrorReason(error: unknown) {
  if (!(error instanceof Error)) return 'PDF error';
  if (
    /^The API version "[\d.]+" does not match the Worker version "[\d.]+"\.$/.test(
      error.message,
    )
  )
    return error.message;
  if (
    /^(?:Missing PDF signature|PDF too large|PDF has no readable text layer \(OCR required\))$/.test(
      error.message,
    )
  )
    return error.message;
  return /^[A-Za-z]{1,64}$/.test(error.name) ? error.name : 'PDF error';
}

function bounded(value: number | undefined, fallback: number) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1)
    throw new RangeError('Invalid PDF limit');
  return Math.min(value, fallback);
}

async function nativePage(
  page: PDFPageProxy,
  signal: AbortSignal,
  previous?: TableContext,
) {
  const raw = await boundedTask(() => page.getTextContent(), signal);
  for (const item of raw.items) {
    if ('str' in item) item.str = readableGlyphs(item.str);
  }
  const text = pdfPageText(raw);
  // Never silently join digits on either side of an undecodable glyph.
  const cleaned = text.replace(
    /[\u0000-\u0008\u000b\u000e-\u001f\ufffd]/gu,
    '\ufffd',
  );
  const damaged = cleaned.includes('\ufffd');
  const table =
    !damaged && cleaned
      ? financialTableRows(
          raw,
          page.getViewport({ scale: 1 }),
          page.pageNumber,
          previous,
        )
      : { rows: [] };
  return { text: cleaned, damaged, ...table };
}

type Candidate = { page: number; native: 'empty' | 'damaged' | 'text' };

// Resolve all usable native text and table rows before spending any time or
// character budget on rendering. OCR and a vision callback are separate modes.
async function recognizePages(
  pdf: PDFDocumentProxy,
  candidates: Candidate[],
  pages: PdfPage[],
  summary: PdfSummary,
  options: PdfOptions,
  remaining: number,
  signal: AbortSignal,
) {
  const upload = options.profile === 'upload';
  const vision = options.vision;
  if (vision) summary.vision = [];
  const retained = new Map(pages.map((p) => [p.number, p]));
  let calls = vision ? (upload ? 12 : 4) : upload ? 24 : 4;
  let inspections = upload ? 200 : 80;
  // Prefer missing/damaged layers before spending the budget on mixed pages.
  candidates.sort(
    (a, b) => Number(a.native === 'text') - Number(b.native === 'text'),
  );
  for (const { page: number, native } of candidates) {
    options.signal?.throwIfAborted();
    if (!vision && native === 'text') continue;
    if (!calls || !inspections || signal.aborted || remaining <= 0) {
      summary.vision?.push({
        page: number,
        kind: 'inspection',
        status: signal.aborted ? 'timeout' : 'limit',
      });
      break;
    }
    inspections--;
    let page: PDFPageProxy | undefined;
    try {
      page = await boundedTask(() => pdf.getPage(number), signal);
      const record = retained.get(number) ?? {
        number,
        text: '',
        method: 'native' as const,
        rows: [],
      };
      if (vision) {
        const result = await visionPage(
          pdf,
          page,
          native,
          vision,
          signal,
          options.visionTimeoutMs,
        );
        options.signal?.throwIfAborted();
        if (!result) continue;
        if (result.called) calls--;
        const { kind, text } = result;
        const status =
          text.length > remaining ? 'character_limit' : result.status;
        summary.vision!.push({ page: number, kind, status });
        if (
          signal.aborted ||
          ['budget', 'http_401', 'http_403', 'http_429', 'busy'].includes(
            status,
          )
        )
          break;
        if (!text || status !== 'ok') continue;
        record.visual = text;
        remaining -= text.length;
      } else {
        const result = await recognizePdfPage(
          pdf,
          page,
          signal,
          options.visionTimeoutMs,
        );
        options.signal?.throwIfAborted();
        if (result.status !== 'blank') calls--;
        if (['missing_language', 'unavailable'].includes(result.status))
          calls = 0;
        const available = remaining + record.text.length;
        const status =
          result.text.length > available ? 'character_limit' : result.status;
        summary.ocr.push({ page: number, status });
        if (signal.aborted) break;
        if (!result.text || status !== 'ok') continue;
        record.text = readableGlyphs(result.text);
        record.method = 'ocr';
        remaining = available - record.text.length;
      }
      retained.set(number, record);
    } catch (error) {
      options.signal?.throwIfAborted();
      if (signal.aborted) {
        summary.vision?.push({
          page: number,
          kind: 'inspection',
          status: 'timeout',
        });
        break;
      }
      summary.errors.push({ page: number, reason: pdfErrorReason(error) });
    } finally {
      page?.cleanup();
    }
  }
  pages.splice(
    0,
    pages.length,
    ...[...retained.values()].sort((a, b) => a.number - b.number),
  );
  summary.emptyPages = summary.emptyPages.filter((n) => !retained.has(n));
}

export async function parsePdf(bytes: Uint8Array, options: PdfOptions = {}) {
  const upload = options.profile === 'upload';
  for (const delay of [options.timeoutMs, options.visionTimeoutMs]) {
    // Node coerces larger timer delays to 1 ms.
    if (
      delay !== undefined &&
      (!Number.isInteger(delay) || delay < 1 || delay > 2_147_483_647)
    )
      throw new RangeError('Invalid PDF timeout');
  }
  const limit = bounded(options.maxPages, upload ? 1000 : 500);
  // An explicit long-document read can use the upload character allowance.
  // Retain the smaller default, byte, page and time caps for web sources.
  const maxChars = bounded(
    options.maxChars ?? (upload ? 2500000 : 900000),
    2500000,
  );
  if (!hasPdfHeader(bytes)) throw new Error('Missing PDF signature');
  if (bytes.length > (upload ? 64 : 20) * 1024 * 1024)
    throw new Error('PDF too large');
  options.signal?.throwIfAborted();
  const timer = AbortSignal.timeout(
    options.timeoutMs ?? (upload ? 1_200_000 : 600_000),
  );
  const signal = options.signal
    ? AbortSignal.any([options.signal, timer])
    : timer;
  const { getDocument, version } = await boundedTask(
    () => import('pdfjs-dist/legacy/build/pdf.mjs'),
    signal,
  );
  signal.throwIfAborted();
  // Webpack rewrites a static require.resolve call to a numeric module id.
  // Ask Node for the worker's real asset directory in both ESM and Next's CJS output.
  const resolver = process
    .getBuiltinModule('module')
    .createRequire(
      typeof __filename === 'string' ? __filename : import.meta.url,
    );
  const root = dirname(resolver.resolve('pdfjs-dist/package.json'));
  const task = getDocument({
    // PDF.js transfers its input. Preserve callers' bytes, including Buffer slices.
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: false,
    maxImageSize: 16000000,
    cMapUrl: join(root, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: join(root, 'standard_fonts') + '/',
    wasmUrl: join(root, 'wasm') + '/',
  });
  const pages: PdfPage[] = [];
  const candidates: Candidate[] = [];
  let previous: TableContext | undefined;
  let remaining = maxChars;
  try {
    const pdf = await boundedTask(() => task.promise, signal);
    const meta = await boundedTask(
      () => pdf.getMetadata().catch(() => undefined),
      signal,
    );
    const title = (meta?.info as { Title?: unknown } | undefined)?.Title;
    const summary: PdfSummary = {
      version,
      totalPages: pdf.numPages,
      scannedPages: 0,
      readablePages: 0,
      tableRows: 0,
      emptyPages: [],
      damagedPages: [],
      errors: [],
      ocr: [],
    };
    for (let number = 1; number <= Math.min(limit, pdf.numPages); number++) {
      options.signal?.throwIfAborted();
      if (timer.aborted || remaining <= 0) {
        summary.truncated = timer.aborted ? 'timeout' : 'characters';
        break;
      }
      let page: PDFPageProxy | undefined;
      summary.scannedPages = number;
      try {
        page = await boundedTask(() => pdf.getPage(number), signal);
        const native = await nativePage(page, signal, previous);
        previous = native.continuation;
        let { text } = native;
        const { rows } = native;
        const method: PdfPage['method'] = native.damaged ? 'damaged' : 'native';
        if (native.damaged) summary.damagedPages.push(number);
        if (options.ocr || options.vision) {
          const empty =
            !text || /^\s*(?:第\s*)?\d+(?:\s*\/\s*\d+)?\s*页?\s*$/.test(text);
          candidates.push({
            page: number,
            native: native.damaged ? 'damaged' : empty ? 'empty' : 'text',
          });
        }
        if (!text || !text.replace(/[\s\ufffd]/g, '')) {
          summary.emptyPages.push(number);
          continue;
        }
        if (text.length > remaining) {
          // Keep complete lines only, never cut a financial figure in half.
          text = text.slice(0, Math.max(0, text.lastIndexOf('\n', remaining)));
          summary.truncated = 'characters';
        }
        remaining -= text.length;
        const included: string[] = [];
        for (const row of rows) {
          if (row.length + 1 > remaining) {
            summary.truncated = 'characters';
            break;
          }
          remaining -= row.length + 1;
          included.push(row);
        }
        if (text) {
          pages.push({ number, text, method, rows: included });
          summary.tableRows += included.length;
        }
        if (summary.truncated) break;
      } catch (error) {
        options.signal?.throwIfAborted();
        if (timer.aborted) {
          summary.truncated = 'timeout';
          break;
        }
        previous = undefined;
        if (page && options.vision)
          candidates.push({ page: number, native: 'damaged' });
        summary.errors.push({ page: number, reason: pdfErrorReason(error) });
        if (summary.errors.length >= 8) break;
      } finally {
        page?.cleanup();
      }
    }
    options.signal?.throwIfAborted();
    if (!summary.truncated && summary.scannedPages < pdf.numPages)
      summary.truncated = 'pages';
    if (!timer.aborted && (options.vision || options.ocr))
      await recognizePages(
        pdf,
        candidates,
        pages,
        summary,
        options,
        remaining,
        signal,
      );
    options.signal?.throwIfAborted();
    if (timer.aborted) summary.truncated = 'timeout';
    summary.readablePages = pages.length;
    if (!pages.length) {
      if (timer.aborted) throw Object.assign(timer.reason, { summary });
      const message =
        summary.errors[0]?.reason ||
        'PDF has no readable text layer (OCR required)';
      throw Object.assign(new Error(message), { summary });
    }
    const fallback = pages[0].text
      .split('\n')
      .find((line) => /[a-zA-Z\u4e00-\u9fff]/.test(line));
    return {
      title: (
        (typeof title === 'string' && readableGlyphs(title).trim()) ||
        fallback ||
        'PDF'
      ).slice(0, 200),
      pages,
      summary,
    };
  } finally {
    await task.destroy();
  }
}

export const pdfMethodLabel = (method: PdfPage['method']) =>
  method === 'ocr'
    ? '[OCR 待核]'
    : method === 'damaged'
      ? '[文字层损坏 待核]'
      : '';

export async function extractPdfText(bytes: Uint8Array, options?: PdfOptions) {
  const { title, pages, summary } = await parsePdf(bytes, options);
  const content =
    pages
      .flatMap(({ number, text, method, rows, visual }) => {
        const marker = '[PDF 第 ' + number + ' 页]';
        const native = text
          ? [
              [marker, pdfMethodLabel(method), text, ...rows]
                .filter(Boolean)
                .join('\n'),
            ]
          : [];
        if (visual) native.push([marker, '[视觉识别 待核]', visual].join('\n'));
        return native;
      })
      .join('\n\n') + (summary.truncated ? '\n[PDF 已截断]' : '');
  return { title, content, pdf: summary };
}
