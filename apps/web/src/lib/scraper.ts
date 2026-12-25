import { downloadSource, type DownloadedSource } from './pdfSource';
import { timeouts } from './config/timeouts.ts';
import { traceEvent } from '@/lib/trace';
import {
  figureUrls,
  readWebImage,
  webVision,
  withFigures,
} from './vision/web.ts';
import { imageType } from './vision/image.ts';
import { failedPdfSummary, pdfVisionFailure } from './vision/pdf.ts';
import { extractPdfText, pdfErrorReason, type PdfSummary } from '@vane/pdf';
import { JSDOM, VirtualConsole } from 'jsdom';
import { Readability } from '@mozilla/readability';
import { Semaphore } from 'async-mutex';
import { joinAnnualHeaders } from './agents/search/financialHeaders.ts';

const reads = new Semaphore(4);
const renderers = new Semaphore(2);
const maxHtmlBytes = 4 * 1024 * 1024;

// The last scanned page can itself be partial. Report only pages that were
// never reached here, and retain the truncation cause in the PDF summary.
function unscannedPages(pdf?: PdfSummary) {
  if (pdf && pdf.scannedPages < pdf.totalPages)
    return { from: pdf.scannedPages + 1, to: pdf.totalPages };
}

function decode(source: DownloadedSource) {
  // Chinese filings often declare GBK in the page rather than the HTTP headers.
  const charset =
    /charset\s*=\s*["']?([\w-]+)/i.exec(source.contentType)?.[1] ??
    /<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(
      source.bytes.toString('latin1', 0, 4096),
    )?.[1];
  return new TextDecoder(charset || 'utf-8').decode(source.bytes);
}

// textContent alone concatenates adjacent cells, turning "12 | 34" into "1234".
function articleText(root: Element) {
  joinAnnualHeaders(root);
  for (const row of root.querySelectorAll('tr')) {
    // Some disclosure portals put the entire article in one layout cell.
    // Flattening the parent first discards *all* nested row boundaries.
    // Leave its descendants in the tree for the data-row and block passes.
    if (row.querySelector('table')) {
      for (const cell of Array.from(row.cells)) {
        cell.before('\n');
        cell.after('\n');
      }
      continue;
    }
    const values = Array.from(
      row.cells,
      (cell) => cell.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    );
    // A literal double pipe inside a cell cannot stand in for two checked
    // header levels. Retain the complete text within outer row delimiters.
    const line = values.join(' | ');
    const conflict =
      line.includes(' || ') && /^(?:项目|指标(?:名称)?) \| /.test(line);
    row.replaceWith(conflict ? '\n| ' + line + ' |\n' : '\n' + line + '\n');
  }
  for (const node of root.querySelectorAll(
    'p,div,li,section,h1,h2,h3,h4,h5,h6,br,caption,table',
  )) {
    node.before('\n');
    node.after('\n');
  }
  return (root.textContent || '')
    .split('\n')
    .map((line) => line.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join('\n');
}

// On some journal pages a long bibliography wins Readability's scoring
// over the study itself. Preserve only a unique, visible, labelled abstract
// in the document body. Metadata and summaries of related articles are not
// substitutes for an abstract printed on this page.
function visibleAbstract(root: Element) {
  const sections = Array.from(
    root.querySelectorAll('section, [role="doc-abstract"], [id="abstract" i]'),
  ).filter((section) => {
    if (
      section.closest(
        'aside, [style*="display:none" i], [style*="display: none" i]',
      )
    )
      return false;
    const heading = section.querySelector('h1,h2,h3,h4,[role="heading"]');
    return (
      !!heading &&
      /^(?:abstract|摘要)$/i.test(heading.textContent?.trim() ?? '') &&
      !!section.querySelector('p')
    );
  });
  const outer = sections.filter(
    (section) =>
      !sections.some((other) => other !== section && other.contains(section)),
  );
  if (outer.length !== 1) return;
  const text = articleText(outer[0].cloneNode(true) as Element);
  if (
    text.length < 80 ||
    text.length > 6000 ||
    !/^(?:abstract|摘要)\n/i.test(text)
  )
    return;
  return text;
}

export function extractHtmlSource(
  html: string,
  url: string,
  retainArticle = false,
) {
  const dom = new JSDOM(html, { url, virtualConsole: new VirtualConsole() });
  try {
    const doc = dom.window.document;
    const title = doc.title.trim();
    const published = doc
      .querySelector(
        'meta[property="article:published_time"],meta[name="pubdate" i],meta[itemprop="datePublished" i]',
      )
      ?.getAttribute('content');
    doc
      .querySelectorAll(
        'nav,aside,footer,noscript,form,iframe,style,svg,[hidden],[aria-hidden="true"]',
      )
      .forEach((el) => el.remove());
    if (retainArticle) {
      // Readability can drop study limitations, appendices and table notes
      // by CSS class alone. Keep the delimited article, excluding hidden text.
      for (const node of doc.querySelectorAll<HTMLElement>('[style]'))
        if (
          node.style?.display === 'none' ||
          node.style?.visibility === 'hidden'
        )
          node.remove();
    }
    const main =
      doc.querySelector('main,[role="main"]') ??
      (doc.querySelectorAll('article').length === 1
        ? doc.querySelector('article')
        : null) ??
      doc.body;
    // Readability may drop short statistical bulletins or tables. Preserve a
    // script-free text fallback before its destructive document traversal.
    const figures = figureUrls(main, url);
    const fallback = main.cloneNode(true) as Element;
    fallback.querySelectorAll('script').forEach((el) => el.remove());
    const hasTable = !!fallback.querySelector('tr');
    const keepBody = hasTable || (retainArticle && main !== doc.body);
    const abstract = keepBody ? undefined : visibleAbstract(fallback);
    const parsed = new Readability(doc, {
      maxElemsToParse: 60000,
      serializer: (node) => articleText(node as Element),
    }).parse();
    let content =
      keepBody || !parsed?.content?.trim()
        ? articleText(fallback)
        : parsed.content;
    if (abstract && parsed?.content?.trim()) {
      const compact = (s: string) => s.replace(/\s+/g, '');
      const body = compact(abstract.slice(abstract.indexOf('\n') + 1));
      if (!compact(content).includes(body)) {
        // Avoid mixing partial duplicates. Preserve the visible original
        // ordering if the parser retained only a portion of the abstract.
        content = compact(content).includes(body.slice(0, 60))
          ? articleText(fallback)
          : abstract + '\n\n' + content;
      }
    }
    if (
      /^(?:just a moment|access denied|captcha|安全验证|访问验证|请输入验证码|登录[ -])/i.test(
        title,
      )
    )
      throw new Error('Source requires verification');
    return {
      figures,
      content,
      title: parsed?.title?.trim() || title,
      publishedDate: published || parsed?.publishedTime || undefined,
    };
  } finally {
    dom.window.close();
  }
}

// Rendering is a last resort for JS-only pages. Serve the original download
// locally and proxy a bounded set of same-origin GETs through downloadSource.
async function render(
  source: DownloadedSource,
  timeoutMs: number,
  retainArticle: boolean,
) {
  const { chromium } = await import('playwright');
  // Launch, navigation, proxied resources and DOM readiness share one budget.
  const started = Date.now();
  const remaining = () => Math.max(1, timeoutMs - (Date.now() - started));
  const deadline = AbortSignal.timeout(timeoutMs);
  const browser = await chromium.launch({
    timeout: timeoutMs,
    headless: true,
    args: [
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ],
  });
  const controller = new AbortController();
  const signal = AbortSignal.any([deadline, controller.signal]);
  const stop = () => void browser.close().catch(() => undefined);
  deadline.addEventListener('abort', stop, { once: true });
  try {
    deadline.throwIfAborted();
    const context = await browser.newContext({
      acceptDownloads: false,
      serviceWorkers: 'block',
    });
    let navigation = true;
    let requests = 0;
    await context.routeWebSocket(/.*/, (socket) => socket.close());
    await context.route(/.*/, async (route) => {
      const request = route.request();
      const target = new URL(request.url());
      try {
        if (target.origin !== source.url.origin || request.method() !== 'GET')
          return await route.abort();
        let resource = source;
        if (navigation && request.resourceType() === 'document') {
          navigation = false;
        } else {
          if (
            !['script', 'xhr', 'fetch'].includes(request.resourceType()) ||
            ++requests > 8
          )
            return await route.abort();
          resource = await downloadSource(
            target,
            signal,
            1024 * 1024,
            source.url.origin,
          );
        }
        await route.fulfill({
          body: resource.bytes,
          contentType: resource.contentType || 'text/html',
        });
      } catch {
        await route.abort().catch(() => undefined);
      }
    });
    const page = await context.newPage();
    await page.goto(source.url.href, {
      waitUntil: 'domcontentloaded',
      timeout: remaining(),
    });
    await page
      .waitForFunction(
        () => document.body.innerText.trim().length >= 120,
        undefined,
        { timeout: Math.min(remaining(), Math.ceil(timeoutMs / 4)) },
      )
      .catch((error) => {
        // Short articles can be complete without meeting the length heuristic.
        if (!(error instanceof Error && error.name === 'TimeoutError'))
          throw error;
      });
    const html = await page.content();
    deadline.throwIfAborted();
    if (html.length > maxHtmlBytes) throw new Error('Rendered page too large');
    return extractHtmlSource(html, source.url.href, retainArticle);
  } catch (error) {
    deadline.throwIfAborted();
    throw error;
  } finally {
    deadline.removeEventListener('abort', stop);
    controller.abort();
    await browser.close().catch(() => undefined);
  }
}

// Avoid upstream exception messages, which may contain response bodies or secrets.
function failureReason(error: unknown) {
  if (!(error instanceof Error)) return 'unknown';
  if (
    /^(?:Source HTTP \d{3}|Private destination|Invalid source URL or redirect|Source too large|Page too large|Source requires verification|Unsupported source type|Page could not be rendered|Rendered page too large|PDF has no readable text layer \(OCR required\))$/.test(
      error.message,
    )
  )
    return error.message;
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === 'string' && /^E[A-Z_]+$/.test(code)
    ? code
    : error.name;
}

export default class Scraper {
  static async scrape(url: string, session?: object, longDocument = false) {
    const vision = webVision(session);
    const limits = timeouts();
    const started = Date.now();
    const readId = crypto.randomUUID();
    let finalUrl: string | undefined;
    let stage = 'download';
    traceEvent('scrape.start', { readId, url });
    try {
      const document = await reads.runExclusive(async () => {
        const source = await downloadSource(
          new URL(url),
          AbortSignal.timeout(limits.page),
        );
        finalUrl = source.url.href;
        traceEvent('scrape.download', {
          readId,
          finalUrl,
          bytes: source.bytes.length,
          durationMs: Date.now() - started,
        });
        if (source.pdf) {
          stage = 'pdf';
          const pdf = await extractPdfText(source.bytes, {
            vision,
            ocr: false,
            ...(longDocument && { maxChars: 2_500_000 }),
            timeoutMs: limits.webPdf,
            visionTimeoutMs: limits.vision,
          });
          if (pdfVisionFailure(pdf.pdf))
            throw new Error('OpenAI vision failed');
          return pdf;
        }
        if (vision && imageType(source.bytes)) {
          stage = 'image';
          const content = await readWebImage(
            source,
            vision,
            AbortSignal.timeout(limits.vision),
          );
          if (!content) throw new Error('Image not readable');
          return {
            title: source.url.pathname.split('/').pop() || source.url.hostname,
            content,
          };
        }
        stage = 'decode';
        if (source.bytes.length > maxHtmlBytes)
          throw new Error('Page too large');
        const mime = source.contentType.split(';')[0].trim().toLowerCase();
        if (mime === 'text/plain' || mime === 'text/csv') {
          return { title: '', content: decode(source).trim() };
        }
        if (mime && mime !== 'text/html' && mime !== 'application/xhtml+xml')
          throw new Error('Unsupported source type');
        const html = decode(source);
        stage = 'html';
        const page = extractHtmlSource(html, source.url.href, longDocument);
        if (
          page.content.length >= 120 ||
          !/<script\b/i.test(html) ||
          (vision && page.figures.length)
        )
          return withFigures(page, source.url.origin, vision);
        stage = 'render';
        const renderStarted = Date.now();
        traceEvent('scrape.render.start', {
          readId,
          finalUrl,
          characters: page.content.length,
        });
        const rendered = await renderers
          .runExclusive(() => render(source, limits.render, longDocument))
          .catch((error) => {
            traceEvent('scrape.render.error', {
              readId,
              finalUrl,
              durationMs: Date.now() - renderStarted,
              reason: failureReason(error),
            });
            throw error;
          });
        if (rendered && rendered.content.length > page.content.length)
          return withFigures(rendered, source.url.origin, vision);
        if (rendered)
          traceEvent('scrape.render.discarded', {
            readId,
            finalUrl,
            durationMs: Date.now() - renderStarted,
            characters: rendered.content.length,
          });
        if (
          page.content.length < 30 ||
          /enable javascript|loading\.{3}|正在加载/i.test(page.content)
        )
          throw new Error('Page could not be rendered');
        stage = 'html_static';
        return withFigures(page, source.url.origin, vision);
      });
      traceEvent('scrape.document', {
        readId,
        url,
        finalUrl,
        stage,
        durationMs: Date.now() - started,
        characters: document.content?.length,
        ...('pdf' in document && {
          pdf: document.pdf,
          unscannedPages: unscannedPages(document.pdf),
        }),
      });
      return document;
    } catch (error) {
      const pdf = stage === 'pdf' ? failedPdfSummary(error) : undefined;
      traceEvent('scrape.error', {
        readId,
        url,
        finalUrl,
        stage,
        durationMs: Date.now() - started,
        reason: stage === 'pdf' ? pdfErrorReason(error) : failureReason(error),
        pdf,
        unscannedPages: unscannedPages(pdf),
      });
      if (pdfVisionFailure(pdf))
        throw new Error('OpenAI vision failed', { cause: error });
      throw error;
    }
  }
}
