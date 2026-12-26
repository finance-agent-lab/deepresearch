import type { Chunk } from '../../types';

// A missing locator means the whole source can be checked. A malformed
// explicit locator must never silently fall back to that broader scope.
export function citedWebParagraphs(text: string, ref: { end: number }) {
  const suffix = text.slice(ref.end, ref.end + 256).normalize('NFKC');
  if (!/^[ \t]*\([ \t]*网页[ \t]*第/.test(suffix)) return;
  const match = suffix.match(
    /^[ \t]*\([ \t]*网页[ \t]*第[ \t]*(\d+(?:[ \t]*[,、][ \t]*\d+){0,31})[ \t]*段[ \t]*\)/,
  );
  if (!match) return [];
  const ids = match[1].split(/[,、]/).map(Number);
  return ids.every((id) => Number.isSafeInteger(id) && id > 0)
    ? [...new Set(ids)]
    : [];
}

// Group references to one source in the reviewed sentence (or the reviewed
// line for a financial check). A bare repeat cannot erase a specific locator.
export function webScope(text: string, refs: { end: number }[]) {
  const ids = new Set<number>();
  for (const ref of refs) {
    const paragraphs = citedWebParagraphs(text, ref);
    if (!paragraphs) continue;
    if (!paragraphs.length) return [];
    paragraphs.forEach((n) => ids.add(n));
  }
  return ids.size ? [...ids] : undefined;
}

// A continued table carries its header in the same evidence passage, but
// an explicit citation to the header alone cannot borrow a later data row.
const marker = /^(?:同表 )?\[网页 第 (\d+) 段\][ \t]*$/gm;
export function webParagraphParts(content: string, source?: Chunk) {
  return webParagraphEntries(content, source).map(({ paragraph, text }) => ({ paragraph, text }));
}

export function webParagraphEntries(content: string, source?: Chunk) {
  // Only the paragraph reader assigns these addresses. A literal body
  // can itself discuss or reproduce a tag without changing its address.
  if (source?.metadata.plainBody || source?.metadata.retrievalMethod === 'original')
    return [];
  const markers = [...content.matchAll(marker)];
  return markers.flatMap((m, i) => {
    const paragraph = Number(m[1]);
    const text = content
      .slice(m.index + m[0].length, markers[i + 1]?.index)
      .trim()
      .replace(/^\[(?:OCR|文字层损坏|视觉识别) 待核\]\s*/, '');
    return text && paragraph > 0 && Number.isSafeInteger(paragraph)
      ? [{ paragraph, text, continuation: m[0].startsWith('同表 ') }]
      : [];
  });
}

export function webParagraphs(content: string) {
  return webParagraphParts(content).map((p) => p.paragraph);
}

// Apply after page and transcription checks. Keep separate excerpts
// separate, including repeats of the same web paragraph number.
export function locatedTexts(
  passages: { content: string; text: string }[],
  paragraphs?: number[],
  source?: Chunk,
) {
  if (!paragraphs) return passages.map((p) => p.text);
  const parts = passages.flatMap((p) => webParagraphParts(p.content, source));
  if (paragraphs.some((n) => !parts.some((p) => p.paragraph === n))) return [];
  return parts
    .filter((p) => paragraphs.includes(p.paragraph))
    .map((p) => p.text);
}
