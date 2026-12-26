import { downloadSource, type DownloadedSource } from '../pdfSource.ts';
import { timeouts } from '../config/timeouts.ts';
import { traceEvent } from '../trace.ts';
import { imageType, maxImageBytes, normalizeImage } from './image.ts';
import { createVisionReader, type VisionReader } from './reader.ts';

// A search can run several actions and crawl many documents concurrently.
// Keep the paid-call budget on the session, not the individual URL.
const readers = new WeakMap<object, VisionReader>();
export function webVision(session?: object) {
  if (!session || process.env.VANE_WEB_VISION !== '1') return;
  let reader = readers.get(session);
  if (!reader) {
    reader = createVisionReader(4);
    if (!reader) throw new Error('OpenAI vision failed');
    readers.set(session, reader);
  }
  return reader;
}

export function figureUrls(article: Element, base: string) {
  const urls = new Set<string>();
  const origin = new URL(base).origin;
  for (const img of article.querySelectorAll('img')) {
    const caption =
      img.closest('figure')?.querySelector('figcaption')?.textContent || '';
    const description = [img.alt, img.title, caption].join(' ');
    if (
      !/(图表|图[\s\d一二三四五六七八九十]|趋势图|分布图|曲线图|柱状图|折线图|饼图|统计图|数据图|同比|占比|\b(?:chart|graph|figure|fig\.|histogram|plot|infographic)\b)/i.test(
        description,
      )
    )
      continue;
    if (/logo|avatar|广告|二维码/i.test(description)) continue;
    if ((img.width && img.width < 240) || (img.height && img.height < 120))
      continue;
    const src = img.getAttribute('data-src') || img.getAttribute('src');
    if (!src || !URL.canParse(src, base)) continue;
    const url = new URL(src, base);
    if (
      url.origin !== origin ||
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password
    )
      continue;
    url.hash = '';
    urls.add(url.href);
    if (urls.size >= 2) break;
  }
  return [...urls];
}

export async function readWebImage(
  source: DownloadedSource,
  vision: VisionReader,
  signal: AbortSignal,
  inline = false,
) {
  signal.throwIfAborted();
  const mime = source.contentType.split(';')[0].trim().toLowerCase();
  const png = await normalizeImage(
    source.bytes,
    mime === 'application/octet-stream' || !mime
      ? (imageType(source.bytes) ?? '')
      : mime,
  );
  // Skip small decorative thumbnails even when the publisher has omitted dimensions.
  if (inline && (png.readUInt32BE(16) < 240 || png.readUInt32BE(20) < 120))
    return '';
  const reading = await vision({ png, kind: 'web', signal });
  if (signal.aborted && signal.reason?.name !== 'TimeoutError')
    signal.throwIfAborted();
  traceEvent('scrape.image', { url: source.url.href, status: reading.status });
  if (
    /^(http_|timeout|busy|unavailable|invalid_response|incomplete)/.test(
      reading.status,
    )
  )
    throw new Error('OpenAI vision failed');
  return reading.status === 'ok' && reading.text
    ? '[视觉识别 待核]\n' + reading.text
    : '';
}

export async function withFigures<
  T extends { content: string; figures: string[] },
>(page: T, origin: string, vision?: VisionReader) {
  const { figures, ...article } = page;
  if (!vision || !figures.length) return article;
  const limits = timeouts();
  const visual = await Promise.all(
    figures.map(async (src, index) => {
      // A slow sibling or download must not consume this image's model budget.
      const download = AbortSignal.timeout(limits.page);
      try {
        const image = await downloadSource(
          new URL(src),
          download,
          maxImageBytes,
          origin,
        );
        const text = await readWebImage(
          image,
          vision,
          AbortSignal.timeout(limits.vision),
          true,
        );
        if (text) return text.replace('\n', '\n网页配图 ' + (index + 1) + '\n');
      } catch (error) {
        const timedOut =
          download.aborted &&
          (error === download.reason ||
            (error instanceof Error && error.cause === download.reason));
        if (
          error instanceof Error &&
          (error.message === 'OpenAI vision failed' ||
            (error.name === 'AbortError' && !timedOut))
        )
          throw error;
        traceEvent('scrape.image', {
          url: src,
          status: timedOut ? 'timeout' : 'unreadable',
        });
      }
    }),
  );
  const captions = visual.filter(Boolean).join('\n\n');
  if (!captions) return article;
  return {
    ...article,
    // Only the producer knows this boundary. The separator belongs to the
    // provisional suffix, so the native prefix remains byte-for-byte intact.
    webVisualStart: article.content.length,
    content: [article.content, captions].filter(Boolean).join('\n\n'),
  };
}
