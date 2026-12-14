import { lookup } from 'node:dns/promises';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';
import { BlockList } from 'node:net';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type {
  TextContent as PdfPageTextContent,
  TextItem as PdfPageTextItem,
} from 'pdfjs-dist/types/src/display/api';

const maxBytes = 20 * 1024 * 1024;
const maxPages = 100;
const maxChars = 80000;

// Pin each connection to the address checked, including redirect destinations.
const local = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 3],
  ['::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const)
  local.addSubnet(address, prefix, address.includes(':') ? 'ipv6' : 'ipv4');

async function download(
  url: URL,
  signal: AbortSignal,
  redirects = 0,
): Promise<Uint8Array> {
  if (
    redirects > 5 ||
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new Error('Invalid PDF URL or redirect');
  const { address, family } = await lookup(
    url.hostname.replace(/^\[|\]$/g, ''),
  );
  if (local.check(address, family === 6 ? 'ipv6' : 'ipv4'))
    throw new Error('Private PDF destination');
  const get = url.protocol === 'https:' ? httpsGet : httpGet;
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    get(
      url,
      {
        signal,
        agent: false,
        family,
        lookup: (_host, _options, done) => done(null, address, family),
        headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/pdf,*/*' },
      },
      resolve,
    ).on('error', reject);
  });
  try {
    if (
      [301, 302, 303, 307, 308].includes(res.statusCode ?? 0) &&
      res.headers.location
    )
      return download(
        new URL(res.headers.location, url),
        signal,
        redirects + 1,
      );
    if (res.statusCode !== 200) throw new Error('PDF HTTP ' + res.statusCode);
    let size = 0;
    const parts: Buffer[] = [];
    if (Number(res.headers['content-length']) > maxBytes)
      throw new Error('PDF too large');
    for await (const part of res) {
      size += part.length;
      if (size > maxBytes) throw new Error('PDF too large');
      parts.push(part);
    }
    const bytes = Buffer.concat(parts);
    if (!bytes.subarray(0, 1024).includes('%PDF-'))
      throw new Error('Missing PDF signature');
    return new Uint8Array(bytes);
  } finally {
    res.destroy();
  }
}

// Adapted from pi-agent/packages/common/document-engine/src/writing/index.ts.
// Search keeps the page text, without the editor's glyph selection offsets.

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

function pdfPageText(content: PdfPageTextContent) {
  const raw = content.items
    .map((item, index) => {
      if (!('str' in item)) return '';
      const separator = pdfItemSeparator(item, content.items[index + 1]);
      return item.str + separator;
    })
    .join('');
  return raw.trim();
}

export async function readPdfSource(url: string) {
  const bytes = await download(new URL(url), AbortSignal.timeout(20000));
  return extractPdfText(bytes);
}

export async function extractPdfText(bytes: Uint8Array) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const root = dirname(
    createRequire(import.meta.url).resolve('pdfjs-dist/package.json'),
  );
  const task = getDocument({
    data: bytes,
    isEvalSupported: false,
    useSystemFonts: false,
    cMapUrl: join(root, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: join(root, 'standard_fonts') + '/',
  });
  try {
    const pdf = await task.promise;
    const meta = await pdf.getMetadata().catch(() => undefined);
    const info = meta?.info as { Title?: string } | undefined;
    let content = '';
    let title = info?.Title?.trim();
    for (let n = 1; n <= Math.min(maxPages, pdf.numPages); n++) {
      const page = await pdf.getPage(n);
      try {
        const text = pdfPageText(await page.getTextContent());
        if (!text) continue;
        title ||= text
          .split('\n')
          .find((line) => /[a-zA-Z\u4e00-\u9fff]/.test(line))
          ?.slice(0, 120);
        content += '\n\n[PDF 第 ' + n + ' 页]\n' + text;
        if (content.length > maxChars || (n === maxPages && n < pdf.numPages)) {
          content = content.slice(0, maxChars) + '\n[PDF 已截断]';
          break;
        }
      } finally {
        page.cleanup();
      }
    }
    if (!content)
      throw new Error('PDF has no readable text layer (OCR required)');
    return { title: title || 'PDF', content };
  } finally {
    await task.destroy();
  }
}
