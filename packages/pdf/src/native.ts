// Adapted from pi-agent/packages/common/document-engine/src/writing/index.ts.
// Use the actual glyph gap for adjacent runs after a font change.
import type {
  TextContent as PdfPageTextContent,
  TextItem as PdfPageTextItem,
} from 'pdfjs-dist/types/src/display/api';

function pdfItemSeparator(
  item: PdfPageTextItem,
  next: PdfPageTextContent['items'][number] | undefined,
) {
  if (item.hasEOL) return '\n';
  if (next === undefined || !('str' in next)) return ' ';
  if (next.str === '' && next.hasEOL) return '';
  const [a, b, c, d, x, y] = item.transform;
  const [nextA, nextB, nextC, nextD, nextX, nextY] = next.transform;
  // A font change can split one written word into several PDF.js items.
  // Only suppress generated spaces between adjoining horizontal runs on the same baseline.
  if (
    item.dir === 'ltr' &&
    next.dir === 'ltr' &&
    /\S$/u.test(item.str) &&
    /^\S/u.test(next.str) &&
    a > 0 &&
    d > 0 &&
    b === 0 &&
    c === 0 &&
    a === nextA &&
    b === nextB &&
    c === nextC &&
    d === nextD &&
    Math.abs(nextY - y) <= d * 0.01 &&
    item.width > 0 &&
    next.width > 0 &&
    nextX > x
  ) {
    const gap = nextX - (x + item.width);
    if (gap >= -a * 0.05 && gap <= a * 0.015) return '';
  }
  return ' ';
}

export function pdfPageText(content: PdfPageTextContent) {
  const raw = content.items
    .map((item, index) => {
      if (!('str' in item)) return '';
      const separator = pdfItemSeparator(item, content.items[index + 1]);
      return item.str + separator;
    })
    .join('');
  return raw.trim();
}

// Some browser-generated CJK text maps common characters to visually identical
// Kangxi radicals. Normalize only those glyphs, never amounts, ratios or units.
export function readableGlyphs(text: string) {
  return text.replace(/[\u2e80-\u2fd5]/gu, (glyph) => glyph.normalize('NFKC'));
}
