// Page-by-page server adapter for pi-agent's document-engine writing parser.
// Network access and chat state deliberately stay in the consuming application.
import { dirname, join } from 'node:path';
import { setImmediate as yieldToIO } from 'node:timers/promises';
import type { PDFPageProxy, PDFDocumentProxy } from 'pdfjs-dist';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';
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
  /** Parser policy version, independent of the installed PDF.js version. */
  nativeScanVersion?: number;
  totalPages: number;
  scannedPages: number;
  readablePages: number;
  tableRows: number;
  damagedPages: number[];
  emptyPages: number[];
  ocr: { page: number; status: string }[];
  vision?: { page: number; kind: string; status: string }[];
  errors: { page: number; reason: string }[];
  truncated?: 'pages' | 'characters' | 'timeout' | 'errors' | 'resources';
  /** The native scan reached this page but could not read it through. */
  partialPage?: number;
};

export type PdfOptions = {
  profile?: 'web' | 'upload';
  /** Read the native text once without generating an alternate financial table. */
  nativeOnly?: boolean;
  ocr?: boolean;
  vision?: PdfVision;
  signal?: AbortSignal;
  /** Total document budget, including rendering queues. Web 10 min, upload 20 min. */
  timeoutMs?: number;
  /** Per recognition call after PDF rendering. Defaults to 3 min. */
  visionTimeoutMs?: number;
  /** Optional explicit preview limits. Without these, scan all physical pages. */
  maxPages?: number;
  maxChars?: number;
  /** Defer stalled independent pages and revisit them within the original deadline. */
  resumeNativeTimeout?: boolean;
  /** Completed native pages from an integrity-checked upload of these same bytes. */
  resumeNative?: { pages: PdfPage[]; summary: PdfSummary };
};

export const nativeScanVersion = 2;

// Restore only a complete partition of the physical prefix. The upload store
// authenticates the original bytes and immutable reading before calling us.
// Never transfer recognition grants or an unfinished page into a new scan.
function restoreNative(
  prior: NonNullable<PdfOptions['resumeNative']>,
  summary: PdfSummary,
  pages: PdfPage[],
  charge: (amount: number) => void,
) {
  const old = prior.summary;
  const count = old.partialPage === undefined ? old.scannedPages : old.partialPage - 1;
  const timedOut = old.errors.some((e) => e.reason === 'TimeoutError');
  if (
    old.nativeScanVersion !== nativeScanVersion || old.version !== summary.version ||
    old.totalPages !== summary.totalPages ||
    (old.truncated !== 'timeout' && (old.truncated !== undefined || !timedOut)) ||
    !Number.isSafeInteger(count) || count < 0 || count > summary.totalPages ||
    (count === summary.totalPages && !timedOut) ||
    (old.partialPage !== undefined && old.partialPage !== old.scannedPages) ||
    old.vision?.length || old.ocr.length || old.tableRows ||
    old.readablePages !== prior.pages.length
  ) throw new Error('Invalid PDF checkpoint');
  const seen = new Set<number>();
  const record = (n: number) => {
    if (!Number.isSafeInteger(n) || n < 1 || n > count || seen.has(n))
      throw new Error('Invalid PDF checkpoint');
    seen.add(n);
    charge(2048);
  };
  for (const n of old.emptyPages) record(n);
  for (const e of old.errors) record(e.page);
  const damaged = new Set(old.damagedPages);
  for (const n of old.emptyPages) damaged.delete(n);
  for (const page of prior.pages) {
    const { number, text, method } = page;
    record(number);
    if (!text.trim() || page.visual || page.rows.length ||
        method !== (damaged.delete(number) ? 'damaged' : 'native'))
      throw new Error('Invalid PDF checkpoint');
    charge(text.length * 2);
    pages.push({ number, text, method, rows: [] });
  }
  if (seen.size !== count || damaged.size) throw new Error('Incomplete PDF checkpoint');
  summary.scannedPages = count;
  summary.emptyPages = old.emptyPages.slice();
  summary.damagedPages = old.damagedPages.slice();
  summary.errors = old.errors.slice();
}

class PdfResourceLimit extends Error {
  name = 'PdfResourceLimit';

  constructor() {
    super('PDF decoded data exceeded its memory budget');
  }
}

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

function previewLimit(value: number | undefined) {
  if (value === undefined) return Infinity;
  if (!Number.isSafeInteger(value) || value < 1)
    throw new RangeError('Invalid PDF limit');
  return value;
}

// Bound the page under construction as PDF.js produces text runs. Charging
// for each transform and style also covers adversarial streams of empty runs.
// Keep all runs until the page closes so kerning and table geometry survive
// a stream chunk boundary.
async function pageContent(
  page: PDFPageProxy,
  signal: AbortSignal,
  workspace: number,
): Promise<TextContent> {
  const stream: ReadableStream<TextContent> = page.streamTextContent();
  const reader = stream.getReader();
  const raw: TextContent = { items: [], styles: Object.create(null), lang: null };
  let complete = false;
  let chunks = 0;
  try {
    while (true) {
      if (chunks && chunks % 64 === 0) await yieldToIO();
      const part = await boundedTask(() => reader.read(), signal);
      if (part.done) {
        complete = true;
        return raw;
      }
      chunks++;
      const { items, styles, lang } = part.value;
      workspace -= 256 * items.length;
      if (workspace < 0) throw new PdfResourceLimit();
      raw.lang ??= lang;
      for (const [key, style] of Object.entries(styles)) {
        workspace -= 256 + 2 * (key.length + (style.fontFamily?.length ?? 0));
        if (workspace < 0) throw new PdfResourceLimit();
        raw.styles[key] = style;
      }
      for (const item of items) {
        if ('str' in item) {
          workspace -= item.str.length * 2;
          if (workspace < 0) throw new PdfResourceLimit();
          item.str = readableGlyphs(item.str);
        }
        raw.items.push(item);
      }
    }
  } finally {
    if (!complete) {
      const reason =
        signal.reason instanceof Error
          ? signal.reason
          : new Error('PDF page interrupted');
      void reader.cancel(reason).catch(() => undefined);
    }
    reader.releaseLock();
  }
}

async function nativePage(
  page: PDFPageProxy,
  signal: AbortSignal,
  workspace: number,
  previous?: TableContext,
  nativeOnly = false,
) {
  const raw = await pageContent(page, signal, workspace);
  const text = pdfPageText(raw);
  // Never silently join digits on either side of an undecodable glyph.
  const cleaned = text.replace(
    /[\u0000-\u0008\u000b\u000e-\u001f\ufffd]/gu,
    '\ufffd',
  );
  const damaged = cleaned.includes('\ufffd');
  const table =
    !nativeOnly && !damaged && cleaned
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
  pages.length = 0;
  for (const record of retained.values()) pages.push(record);
  pages.sort((a, b) => a.number - b.number);
  summary.emptyPages = summary.emptyPages.filter((n) => !retained.has(n));
}

export async function parsePdf(bytes: Uint8Array, options: PdfOptions = {}) {
  const upload = options.profile === 'upload';
  if (
    ((options.resumeNativeTimeout || options.resumeNative) &&
      (!options.nativeOnly || options.maxPages !== undefined || options.maxChars !== undefined)) ||
    (options.resumeNative && (!upload || options.vision || options.ocr))
  ) throw new Error('Invalid PDF resume mode');
  for (const delay of [options.timeoutMs, options.visionTimeoutMs]) {
    // Node coerces larger timer delays to 1 ms.
    if (
      delay !== undefined &&
      (!Number.isInteger(delay) || delay < 1 || delay > 2_147_483_647)
    )
      throw new RangeError('Invalid PDF timeout');
  }
  const limit = previewLimit(options.maxPages);
  const maxChars = previewLimit(options.maxChars);
  const byteLimit = (upload ? 64 : 20) * 1024 * 1024;
  if (!hasPdfHeader(bytes)) throw new Error('Missing PDF signature');
  if (bytes.length > byteLimit) throw new Error('PDF too large');
  options.signal?.throwIfAborted();
  const timeoutMs = options.timeoutMs ?? (upload ? 1_200_000 : 600_000);
  const timer = AbortSignal.timeout(timeoutMs);
  const deadline = performance.now() + timeoutMs;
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
    // Otherwise PDF.js may close a failed text stream successfully after
    // flushing just the runs preceding the failure.
    stopAtErrors: true,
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
      nativeScanVersion,
      totalPages: pdf.numPages,
      scannedPages: 0,
      readablePages: 0,
      tableRows: 0,
      emptyPages: [],
      damagedPages: [],
      errors: [],
      ocr: [],
    };
    // Use separate bounds for compressed input, one live page and retained
    // decoded data. Charge page handles and bookkeeping even for blank or
    // failed pages. A resource failure rejects the document rather than
    // returning an arbitrary prefix as the full research source.
    let space = byteLimit;
    const charge = (amount: number) => {
      space -= amount;
      if (space < 0) throw new PdfResourceLimit();
    };
    if (options.resumeNative && options.resumeNative.summary.version === version) {
      try {
        restoreNative(options.resumeNative, summary, pages, charge);
      } catch (error) {
        if (error instanceof PdfResourceLimit)
          throw Object.assign(error, { summary: { ...summary, truncated: 'resources' } });
        throw error;
      }
    }
    const first = summary.scannedPages + 1;
    const last = Math.min(limit, pdf.numPages);
    const deferred = summary.errors
      .filter((e) => e.reason === 'TimeoutError')
      .map((e) => e.page);
    // Each page is charged once and retried at most once. Only native-only
    // reads have no cross-page table state. Mark every deferred page failed
    // until it closes, even if the document deadline interrupts the retry.
    for (let i = first; i <= last + deferred.length; i++) {
      const retry = i > last;
      const number = retry ? deferred[i - last - 1] : i;
      // PDF.js can satisfy many cached pages without yielding to timer I/O.
      if (i > first && (i - first) % 16 === 0) await yieldToIO();
      options.signal?.throwIfAborted();
      if (timer.aborted || remaining <= 0) {
        summary.truncated = timer.aborted ? 'timeout' : 'characters';
        break;
      }
      let page: PDFPageProxy | undefined;
      const pending = last + deferred.length - i + 1;
      const slice = options.resumeNativeTimeout && pending > 1
        ? AbortSignal.timeout(Math.max(1, Math.floor(
            (deadline - performance.now()) / Math.min(8, pending),
          )))
        : undefined;
      const pageSignal = slice ? AbortSignal.any([signal, slice]) : signal;
      try {
        if (!retry) {
          charge(2048);
          summary.scannedPages = number;
        }
        page = await boundedTask(() => pdf.getPage(number), pageSignal);
        const native = await nativePage(
          page,
          pageSignal,
          byteLimit,
          previous,
          options.nativeOnly,
        );
        if (retry) summary.errors = summary.errors.filter((e) => e.page !== number);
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
          summary.partialPage = number;
        }
        charge(text.length * 2);
        remaining -= text.length;
        const included: string[] = [];
        for (const row of rows) {
          if (summary.partialPage === number) break;
          if (row.length + 1 > remaining) {
            summary.truncated = 'characters';
            summary.partialPage = number;
            break;
          }
          charge(2 * row.length + 64);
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
        if (error instanceof PdfResourceLimit) {
          summary.truncated = 'resources';
          if (summary.scannedPages === number) summary.partialPage = number;
          summary.readablePages = pages.length;
          throw Object.assign(error, { summary });
        }
        if (timer.aborted) {
          summary.truncated = 'timeout';
          if (!retry) summary.partialPage = number;
          break;
        }
        previous = undefined;
        if (!retry && slice?.aborted) {
          deferred.push(number);
          summary.errors.push({ page: number, reason: 'TimeoutError' });
          continue;
        }
        if (retry) summary.errors = summary.errors.filter((e) => e.page !== number);
        if (page && options.vision)
          candidates.push({ page: number, native: 'damaged' });
        summary.errors.push({ page: number, reason: pdfErrorReason(error) });
      } finally {
        page?.cleanup();
      }
    }
    options.signal?.throwIfAborted();
    if (deferred.length || options.resumeNative) {
      pages.sort((a, b) => a.number - b.number);
      candidates.sort((a, b) => a.page - b.page);
      summary.damagedPages.sort((a, b) => a - b);
      summary.emptyPages.sort((a, b) => a - b);
      summary.errors.sort((a, b) => a.page - b.page);
    }
    if (!summary.truncated && summary.scannedPages < pdf.numPages)
      summary.truncated = 'pages';
    if (!timer.aborted && (options.vision || options.ocr))
      await recognizePages(
        pdf,
        candidates,
        pages,
        summary,
        options,
        Math.min(remaining, Math.floor(space / 2)),
        signal,
      );
    options.signal?.throwIfAborted();
    // A subsequent visual pass can time out after an earlier native cutoff.
    if (timer.aborted) summary.truncated ??= 'timeout';
    if (options.vision && !summary.vision && summary.truncated === 'timeout')
      summary.vision = [{ page: 1, kind: 'inspection', status: 'not_scanned' }];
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

// Addresses come from the decoder, never from marker-shaped lines in the
// document or a vision transcript. Offsets count UTF-16 code units.
export type PdfSegment = {
  start: number;
  body: number;
  end: number;
  page: number;
  method: PdfPage['method'] | 'vision';
};

export async function extractPdfText(bytes: Uint8Array, options?: PdfOptions) {
  const { title, pages, summary } = await parsePdf(bytes, options);
  const pdfSegments: PdfSegment[] = [];
  const rows: string[] = [];
  let length = 0;
  function append(page: number, method: PdfSegment['method'], text: string) {
    const label = method === 'vision' ? '[视觉识别 待核]' : pdfMethodLabel(method);
    const prefix = '[PDF 第 ' + page + ' 页]\n' + (label ? label + '\n' : '');
    const start = length + (rows.length ? 2 : 0);
    const body = start + prefix.length;
    length = body + text.length;
    rows.push(prefix + text);
    pdfSegments.push({ start, body, end: length, page, method });
  }
  for (const { number, text, method, rows, visual } of pages) {
    if (text) append(number, method, [text, ...rows].filter(Boolean).join('\n'));
    if (visual) append(number, 'vision', visual);
  }
  const content = rows.join('\n\n') + (summary.truncated ? '\n[PDF 已截断]' : '');
  return { title, content, pdf: summary, pdfSegments };
}
