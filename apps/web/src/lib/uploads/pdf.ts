import {
  nativeScanVersion,
  parsePdf,
  pdfMethodLabel,
  type PdfPage,
  type PdfSummary,
} from '@vane/pdf';
import { timeouts } from '../config/timeouts.ts';
import { traceEvent } from '../trace.ts';
import { IncompletePdfReading, pdfCoverage } from '../utils/pdfEvidence.ts';
import { failedPdfSummary } from '../vision/pdf.ts';
import { readUploadPdf, type Passage, type Reading } from './archive.ts';

// Layout rows render the same page. Never add them as a second original.
export function pdfPassages(pages: PdfPage[]): Passage[] {
  return pages.flatMap(({ number: page, text, rows, method, visual }) => {
    const content = text.trim() ? text : rows.join('\n');
    const label = pdfMethodLabel(method);
    return [
      ...(content.trim()
        ? [{ page, content: label ? label + '\n' + content : content }]
        : []),
      ...(visual ? [{ page, content: visual, method: 'vision' as const }] : []),
    ];
  });
}

const timedOutPage = (pdf: PdfSummary) =>
  pdf.errors.some((e) => e.reason === 'TimeoutError');

function checkpoint(pdf: PdfSummary, originals: Passage[]) {
  if (pdf.nativeScanVersion !== nativeScanVersion ||
      (pdf.truncated !== 'timeout' && (pdf.truncated !== undefined || !timedOutPage(pdf))) ||
      pdf.vision?.some((v) => v.status !== 'not_scanned') || pdf.ocr.length ||
      pdf.tableRows || originals.some((r) => r.method || !r.page))
    return;
  const damaged = new Set(pdf.damagedPages);
  const pages: PdfPage[] = originals.map(({ page, content }) => {
    const method = damaged.has(page!) ? 'damaged' : 'native';
    const label = pdfMethodLabel(method);
    if (label && !content.startsWith(label + '\n'))
      throw new Error('Invalid PDF damage marker');
    const text = label ? content.slice(label.length + 1) : content;
    return { number: page!, text, method, rows: [] };
  });
  return { summary: { ...pdf, vision: undefined }, pages };
}

async function readNative(bytes: Buffer, pdf: PdfSummary, originals: Passage[]) {
  try {
    return await parsePdf(bytes, {
      profile: 'upload',
      nativeOnly: true,
      resumeNativeTimeout: true,
      resumeNative: checkpoint(pdf, originals),
      ocr: false,
      timeoutMs: timeouts().uploadPdf,
    });
  } catch (error) {
    // A scan-only PDF can still have authorized, page-addressed transcripts.
    const summary = failedPdfSummary(error);
    if (
      !summary ||
      summary.truncated ||
      summary.errors.length ||
      summary.readablePages !== 0 ||
      summary.emptyPages.length !== summary.totalPages ||
      summary.scannedPages !== summary.totalPages
    )
      throw error;
    return { pages: [] as PdfPage[], summary };
  }
}

function checkVisuals(pdf: PdfSummary, visuals: Passage[]) {
  const expected = new Set<number>();
  for (const { page, status } of pdf.vision ?? []) {
    if (status !== 'ok') continue;
    if (expected.has(page) || page > pdf.scannedPages)
      throw new Error('Invalid PDF vision record');
    expected.add(page);
  }
  for (const { page } of visuals) {
    if (!page || page > pdf.totalPages || !expected.delete(page))
      throw new Error('Mismatched PDF vision page');
  }
  if (expected.size) throw new Error('Missing PDF vision page');
}

// Scope the native cache to the selected, integrity-checked documents. Each
// reading retains only its own explicit visual grants and physical page IDs.
export function resolveReadings(dir: string) {
  const refreshed = new Map<number, Awaited<ReturnType<typeof readNative>>>();
  return async ({ files, originals, document }: Reading) => {
    const stale = files.find(
      ({ pdf }) =>
        pdf &&
        (pdf.partialPage || pdf.scannedPages < pdf.totalPages ||
          ((pdf.nativeScanVersion ?? 0) < nativeScanVersion && pdf.truncated) ||
          timedOutPage(pdf)),
    );
    if (!stale?.pdf) {
      const readings = files.map((f) => pdfCoverage(f.pdf));
      const coverage =
        readings.find((c) => c?.truncated) ?? readings.find(Boolean);
      return { originals, coverage };
    }
    const old = stale.pdf;
    const visuals = originals.filter((row) => row.method === 'vision');
    for (const { pdf } of files) {
      if (!pdf || pdf.totalPages !== old.totalPages)
        throw new Error('Mismatched PDF reading');
      checkVisuals(pdf, visuals);
    }
    let native = refreshed.get(document);
    if (!native) {
      try {
        native = await readNative(readUploadPdf(dir, stale.id, stale.contentId), old, originals);
      } catch (error) {
        const summary = failedPdfSummary(error);
        traceEvent('upload.pdf.rescan.error', {
          document,
          pdf: summary,
        });
        if (summary?.totalPages === old.totalPages && (summary.truncated || timedOutPage(summary)))
          throw new IncompletePdfReading(summary);
        throw error;
      }
      refreshed.set(document, native);
    }
    const { pages, summary } = native;
    if (
      summary.totalPages !== old.totalPages ||
      summary.truncated ||
      summary.scannedPages !== summary.totalPages ||
      (!pages.length && !visuals.length)
    ) {
      traceEvent('upload.pdf.rescan.error', { document, pdf: summary });
      if (summary.totalPages === old.totalPages && (summary.truncated || timedOutPage(summary)))
        throw new IncompletePdfReading(summary);
      throw new Error('Incomplete PDF rescan');
    }
    const combined = [...pdfPassages(pages), ...visuals].sort(
      (a, b) => a.page! - b.page!,
    );
    const readable = new Set(combined.map(({ page }) => page));
    const vision = old.vision?.slice();
    if (vision && !vision.some((row) => row.status === 'not_scanned') &&
        (old.partialPage || old.scannedPages < summary.totalPages))
      vision.push({
        page: old.partialPage ?? old.scannedPages + 1,
        kind: 'inspection',
        status: 'not_scanned',
      });
    const pdf = {
      ...summary,
      vision,
      readablePages: readable.size,
      emptyPages: summary.emptyPages.filter((page) => !readable.has(page)),
    };
    traceEvent('upload.pdf.rescan', {
      document,
      previousScannedPages: old.scannedPages,
      previousTruncation: old.truncated,
      pdf,
    });
    return { originals: combined, coverage: pdfCoverage(pdf) };
  };
}
