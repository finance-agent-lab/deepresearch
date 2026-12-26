import type { PdfSegment, PdfSummary } from '@vane/pdf';
import type { Chunk } from '../types';

const warning = /\[(?:OCR|文字层损坏|视觉识别) 待核\]/;
export const reviewLabel = (line: string) => line.match(warning)?.[0];
export const pdfNeedsReview = (content: string) => warning.test(content);

type Passage = {
  content: string;
  text: string;
  page?: number;
  needsReview: boolean;
  offset?: number;
};

// webVisualStart is an absolute UTF-16 offset in the immutable web reading.
// A continuation can be entirely inside a transcript and contain no label.
export function webVisualOffset({ content, metadata }: Chunk) {
  const at = metadata?.webVisualStart;
  if (
    !metadata?.plainBody ||
    metadata.fileId ||
    metadata.retrievalMethod === 'original' ||
    !Number.isSafeInteger(at) ||
    at < 0
  )
    return;
  const start = metadata.revision ? metadata.start : 0;
  if (!Number.isSafeInteger(start) || start < 0) return;
  return Math.max(0, Math.min(content.length, at - start));
}

// Applies only to the literal body before an optional image suffix. Current
// web readers identify the producer, and unpaged uploads have a separate
// method for image transcriptions. Older reads without that distinction and
// uploaded PDF pages may still carry a warning in their text.
export function literalNeedsReview(source: Chunk) {
  const m = source.metadata;
  if (m.needsReview) return true;
  if (m.method) return m.method !== 'native';
  if (webVisualOffset(source) !== undefined) return false;
  if (m.retrievalMethod === 'original' && m.fileId && !m.page) return false;
  return pdfNeedsReview(source.content);
}

// Aggregate warning for presentation and ranking. Citation eligibility is
// resolved below for each actual passage, not for the entire mixed document.
export function sourceNeedsReview(source: Chunk) {
  const { metadata: m, content } = source;
  if (m?.needsReview || (m?.method && m.method !== 'native')) return true;
  const segments: PdfSegment[] | undefined = m?.pdfSegments;
  if (segments) return segments.some((s) => s.method !== 'native');
  if (m?.plainBody || m?.retrievalMethod === 'original') {
    const at = webVisualOffset(source);
    return literalNeedsReview(source) || (at !== undefined && at < content.length);
  }
  return pdfNeedsReview(content);
}

// Literal and segmented originals keep their line endings. Legacy marked
// passages rebuild lines with LF. Preserve both exact forms without folding
// other whitespace, deleting row breaks or combining passages.
export function containsPassageQuote(text: string, quote: string) {
  return text.includes(quote) ||
    (quote.includes('\r\n') && text.includes(quote.replaceAll('\r\n', '\n')));
}

// Markers scope to a block, not the entire file. A visual transcript can
// follow native text on the same page or several web paragraphs.
export function evidencePassages({ content, metadata }: Chunk): Passage[] {
  const forced = metadata?.method === 'vision' ? '[视觉识别 待核]' : '';
  const partialPage = metadata?.pdfCoverage?.partialPage;
  const incomplete = (page?: number) =>
    page !== undefined && page === partialPage;
  const segments: PdfSegment[] | undefined = metadata?.pdfSegments;
  if (segments && !metadata.fileId && !metadata.plainBody) {
    return segments.flatMap(({ start, body, end, page, method }) => {
      const from = Math.max(body, 0);
      const raw = content.slice(from, end);
      const text = raw.trim();
      if (!text) return [];
      return [{
        text,
        offset: from + raw.length - raw.trimStart().length,
        content: content.slice(Math.max(start, 0), end).trim(),
        page,
        needsReview: !!(metadata.needsReview || incomplete(page) || method !== 'native'),
      }];
    });
  }
  // The upload store already provides the trusted physical address. Its
  // body may itself contain arbitrary strings resembling our location tags.
  if (metadata?.retrievalMethod === 'original' || metadata?.plainBody) {
    const at = webVisualOffset({ content, metadata });
    const review = literalNeedsReview({ content, metadata });
    const segments =
      at === undefined ? [content] : [content.slice(0, at), content.slice(at)];
    return segments.flatMap((text, index) =>
      text.trim()
        ? [
            {
              content: text,
              text,
              page: metadata.page,
              needsReview: !!(index || review || incomplete(metadata.page)),
            },
          ]
        : [],
    );
  }
  const parts: Passage[] = [];
  let location = metadata?.webParagraph
    ? '[网页 第 ' + metadata.webParagraph + ' 段]'
    : '';
  let page: number | undefined = metadata?.page;
  let label = forced;
  let body: string[] = [];
  function flush() {
    const text = body.join('\n').trim();
    body = [];
    if (!text) return;
    parts.push({
      content: [location, label, text].filter(Boolean).join('\n'),
      text,
      page,
      needsReview:
        !!label ||
        !!metadata?.needsReview ||
        incomplete(page) ||
        pdfNeedsReview(text),
    });
  }
  // extractPdfText appends this diagnostic outside the last native page.
  // Keep it in the immutable parser output, never as a citable observation.
  const lines = content.split(/\r?\n/);
  if (metadata?.pdfCoverage?.truncated && lines.at(-1) === '[PDF 已截断]')
    lines.pop();
  for (const line of lines) {
    const marker = line.trim();
    const review = reviewLabel(marker);
    const header = marker.match(
      /^\[(?:PDF 第 (\d+) 页|文件 第 \d+ 块|网页 第 \d+ 段)\]$/,
    );
    if (header) {
      flush();
      location = marker;
      page = header[1] ? Number(header[1]) : undefined;
      label = forced;
    } else if (review && marker.startsWith(review)) {
      flush();
      label = review;
      body.push(marker.slice(review.length));
    } else {
      body.push(line);
    }
  }
  flush();
  return parts;
}

const incompleteVision = (pdf: PdfSummary) =>
  pdf.vision?.some(({ status }) => status !== 'ok' && status !== 'blank');

export function pdfPartial(pdf?: PdfSummary) {
  return (
    pdf &&
    !!(
      pdf.truncated ||
      pdf.scannedPages < pdf.totalPages ||
      pdf.readablePages < pdf.totalPages ||
      pdf.errors.length ||
      pdf.emptyPages.length ||
      incompleteVision(pdf)
    )
  );
}

// Document coverage is independent of the windows chosen for a particular
// prompt. A scan may reach the last physical page yet stop midway through it.
export function pdfCoverage(pdf?: PdfSummary) {
  if (!pdf || !pdfPartial(pdf)) return;
  const { totalPages, scannedPages, readablePages, truncated, partialPage } = pdf;
  return {
    totalPages,
    scannedPages,
    readablePages,
    truncated,
    partialPage,
    unscannedPages:
      scannedPages < totalPages
        ? { from: scannedPages + 1, to: totalPages }
        : undefined,
    failedPages: pdf.errors?.length
      ? [...new Set(pdf.errors.map(({ page }) => page))]
      : undefined,
    emptyPageCount: pdf.emptyPages?.length || undefined,
    incompleteVision: incompleteVision(pdf) || undefined,
  };
}

// A stalled page can precede a later partial page and an unscanned suffix.
// Compress consecutive page numbers without hiding any intervening failures.
export function failedPdfPages(pages?: number[]) {
  if (!pages?.length) return;
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const ranges: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    while (sorted[i + 1] === sorted[i] + 1) i++;
    ranges.push(start === sorted[i] ? String(start) : start + '–' + sorted[i]);
  }
  return '第 ' + ranges.join('、') + ' 页解析出错';
}

// Do not expose parser errors, file paths or raw document text in the UI.
// Only describe coverage that came from the current verified decoding.
export class IncompletePdfReading extends Error {
  readonly notice: string;
  constructor(summary: PdfSummary) {
    super('Incomplete PDF rescan');
    this.notice = [
      '附件 PDF 续读未完成，已停止本次调研',
      pdfNotice(summary, true),
    ].filter(Boolean).join('。') + '。';
  }
}

export function pdfNotice(pdf?: PdfSummary, listPages = false) {
  if (!pdf) return;
  const notes = [];
  if (pdf.readablePages < pdf.totalPages || pdf.truncated)
    notes.push(
      '已提取 ' +
        pdf.readablePages +
        '/' +
        pdf.totalPages +
        ' 页，空白页或未解析部分未收录',
    );
  if (pdf.truncated) {
    const reason = {
      pages: '达到页数上限',
      characters: '达到字符上限',
      timeout: '解析超时',
      errors: '多页解析失败',
      resources: 'PDF 解码超出安全内存预算',
    }[pdf.truncated];
    notes.push(
      reason + (pdf.partialPage ? '，第 ' + pdf.partialPage + ' 页未读完' : ''),
    );
    if (pdf.scannedPages < pdf.totalPages)
      notes.push('从第 ' + (pdf.scannedPages + 1) + ' 页起未扫描');
  }
  if (pdf.errors?.length) {
    const failed = pdf.errors.map((e) => e.page);
    notes.push(listPages ? failedPdfPages(failed) : new Set(failed).size + ' 页解析出错');
  }
  if (pdf.damagedPages.length) notes.push('部分文字编码异常');
  if (pdf.ocr.some((item) => item.status === 'ok'))
    notes.push('OCR 识别结果需核对原页');
  if (pdf.vision?.some((item) => item.status === 'ok'))
    notes.push('视觉识别结果需核对原页');
  if (incompleteVision(pdf)) notes.push('部分图片未完成识别');
  return notes.join('。');
}
