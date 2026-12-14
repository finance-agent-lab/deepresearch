import type { PdfSummary } from '@vane/pdf';
import type { Chunk } from '../types';

const warning = /\[(?:OCR|文字层损坏|视觉识别) 待核\]/;
export const reviewLabel = (line: string) => line.match(warning)?.[0];
export const pdfNeedsReview = (content: string) => warning.test(content);

type Passage = {
  content: string;
  text: string;
  page?: number;
  needsReview: boolean;
};

// Markers scope to a block, not the entire file. A visual transcript can
// follow native text on the same page or several web paragraphs.
export function evidencePassages({ content, metadata }: Chunk) {
  const forced = metadata?.method === 'vision' ? '[视觉识别 待核]' : '';
  const parts: Passage[] = [];
  let location = '';
  let page: number | undefined;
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
      needsReview: !!label || pdfNeedsReview(text),
    });
  }
  for (const line of content.split(/\r?\n/)) {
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

export function calculationText(source: Chunk) {
  return evidencePassages(source)
    .filter((part) => !part.needsReview)
    .map((part) => part.text)
    .join('\n\n');
}

const incompleteVision = (pdf: PdfSummary) =>
  pdf.vision?.some(({ status }) => status !== 'ok' && status !== 'blank');

export function pdfPartial(pdf?: PdfSummary) {
  return (
    pdf &&
    !!(
      pdf.truncated ||
      pdf.errors.length ||
      pdf.emptyPages.length ||
      incompleteVision(pdf)
    )
  );
}

export function pdfNotice(pdf?: PdfSummary) {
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
  if (pdf.damagedPages.length) notes.push('部分文字编码异常');
  if (pdf.ocr.some((item) => item.status === 'ok'))
    notes.push('OCR 识别结果需核对原页');
  if (pdf.vision?.some((item) => item.status === 'ok'))
    notes.push('视觉识别结果需核对原页');
  if (incompleteVision(pdf)) notes.push('部分图片未完成识别');
  return notes.join('。');
}
