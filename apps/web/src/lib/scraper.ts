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
import { Semaphore } from 'async-mutex';
import { setTimeout as delay } from 'node:timers/promises';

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

// A form can wrap an entire publication. Remove controls before inspecting
// metadata, images, pending content or table text. Form-associated controls
// can also live outside that wrapper. Separate adjacent runs across a field.
function removeFormControls(doc: Document) {
  const controls = [
    'input,button,textarea,select,option,optgroup,datalist,output,keygen',
    'form object,object[form]',
    '[contenteditable]:not([contenteditable="false" i])',
    '[role~="textbox" i],[role~="searchbox" i],[role~="spinbutton" i]',
    '[role~="combobox" i],[role~="listbox" i],[role~="option" i]',
  ];
  const controlTables = new WeakSet<HTMLTableElement>();
  for (const control of doc.querySelectorAll(controls.join(','))) {
    const table = control.closest('table');
    if (table) controlTables.add(table);
    control.replaceWith(' ');
  }
  return controlTables;
}

function prose(text: string) {
  return text
    .split('\n')
    .map((line) => line.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join('\n');
}

// Preserve preformatted columns, including empty fields at both ends of a
// row. Normalizing all whitespace would destroy tab-separated observations.
function articleBlocks(root: Element) {
  if (!root.querySelector('pre') && root.querySelectorAll('table').length < 2)
    return prose(root.textContent || '');
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(
    root,
    doc.defaultView!.NodeFilter.SHOW_TEXT,
  );
  const blocks: string[] = [];
  const runs: string[] = [];
  let formatted = false;
  let table: Element | null = null;
  let previousTable: Element | null = null;
  const flush = () => {
    const text = runs.join('');
    if (text.trim()) {
      // Preserve a real separator between independent tables even when
      // they share a layout cell. A wrapper and its nested rows can still
      // belong to one publication with a unit or caption above the rows.
      if (
        previousTable &&
        table &&
        !previousTable.contains(table) &&
        !table.contains(previousTable)
      )
        blocks.push('');
      blocks.push(formatted ? text : prose(text));
      previousTable = table;
    }
    runs.length = 0;
  };
  let parent: Element | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement !== parent) {
      parent = node.parentElement;
      const preserve = !!parent?.closest('pre');
      const owner = parent?.closest('table') ?? null;
      if (preserve !== formatted || owner !== table) flush();
      formatted = preserve;
      table = owner;
    }
    runs.push(node.nodeValue ?? '');
  }
  flush();
  return blocks.join('\n');
}

// Establish boundaries inside cells before replacing whole rows. A line
// break between 12 and 34 must not produce a new measured value of 1234.
function articleText(root: Element) {
  for (const br of root.querySelectorAll('br')) br.replaceWith('\n');
  for (const node of root.querySelectorAll(
    'p,div,li,section,article,aside,footer,h1,h2,h3,h4,h5,h6,caption,table,form,fieldset,legend,pre,dl,dt,dd,blockquote,header,main,figure,figcaption,details,summary,hr',
  )) {
    node.before('\n');
    node.after('\n');
  }
  // Preserve a lone pair of cells as a table row. Once flattened, a
  // single unframed pipe is indistinguishable from punctuation in prose.
  // Snapshot before replacing nodes, since table.rows is a live collection.
  const pairs = new Set<HTMLTableRowElement>();
  for (const table of root.querySelectorAll('table')) {
    const rows = Array.from(table.rows).filter((row) => row.textContent?.trim());
    if (rows.length === 1 && rows[0].cells.length === 2) pairs.add(rows[0]);
  }
  for (const row of root.querySelectorAll('tr')) {
    // Some disclosure portals put the entire article in one layout cell.
    // Keep the descendants for nested rows and preformatted observations.
    if (
      row.querySelector('table') ||
      (row.cells.length === 1 && row.querySelector('pre'))
    ) {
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
    if (!values.some(Boolean)) {
      row.remove();
      continue;
    }
    // A literal double pipe inside a cell cannot stand in for two checked
    // header levels. Retain the complete text within outer row delimiters.
    const line = values.join(' | ');
    const conflict =
      line.includes(' || ') && /^(?:项目|指标(?:名称)?) \| /.test(line);
    row.replaceWith(conflict || pairs.has(row) ? '\n| ' + line + ' |\n' : '\n' + line + '\n');
  }
  return articleBlocks(root);
}

// An article footer may contain corrections. A referenced note may be an
// aside outside the article, including one associated with a table cell.
function removeSidebars(doc: Document) {
  const asides = doc.querySelectorAll('aside');
  if (!asides.length) return;
  const references = new Set<string>();
  const address = doc.URL.split('#')[0];
  for (const link of doc.querySelectorAll<HTMLAnchorElement>('a[href*="#"]')) {
    if (!link.hash || link.href.split('#')[0] !== address) continue;
    const fragment = link.hash.slice(1);
    references.add(fragment);
    try {
      references.add(decodeURIComponent(fragment));
    } catch {
      // A literal percent sign in an HTML identifier need not be an escape.
    }
  }
  for (const link of doc.querySelectorAll('[aria-describedby],[aria-details]'))
    for (const name of ['aria-describedby', 'aria-details'])
      for (const ref of link.getAttribute(name)?.split(/\s+/) ?? [])
        if (ref) references.add(ref);
  const notes =
    '[role="doc-footnote"],[role="doc-endnote"],[role="doc-endnotes"],[role="note"],[itemprop="correction"],.footnote,.footnotes,.endnote,.endnotes,#footnotes,#endnotes';
  for (const aside of asides) {
    if (aside.closest(notes) || aside.querySelector(notes)) continue;
    if (aside.id && references.has(aside.id)) continue;
    if (
      Array.from(aside.querySelectorAll('[id]')).some((n) =>
        references.has(n.id),
      )
    )
      continue;
    aside.remove();
  }
}

function renderSignal(
  scripts: HTMLScriptElement[],
  pending: string | undefined,
  dataSource: Element | null,
) {
  if (!scripts.length) return;
  if (pending) return pending;
  if (dataSource) return 'data';
  // Inline DOM updates can append after a complete-looking introduction.
  // A tracker, JSON-LD block or a generic external script alone is insufficient.
  for (const script of scripts) {
    const code = script.text;
    const readsData =
      /\bawait\s+(?:window\.)?fetch\s*\(|\bXMLHttpRequest\b/.test(code) ||
      (/\bfetch\s*\(/.test(code) && /\.then\s*\(/.test(code));
    const writesDom =
      /\.(?:append|appendChild|insertAdjacentHTML|insertAdjacentText|replaceChildren|replaceWith|insertRow|write)\s*\(|\.(?:innerHTML|textContent|innerText)\s*\+?=(?!=)/.test(
        code,
      );
    if (
      readsData ||
      (writesDom &&
        /\b(?:setTimeout|requestAnimationFrame|querySelector|getElementById|document\.write)\s*\(/.test(
          code,
        ))
    )
      return 'script';
  }
}

export function inspectHtmlSource(html: string, url: string) {
  const dom = new JSDOM(html, { url, virtualConsole: new VirtualConsole() });
  try {
    const doc = dom.window.document;
    const controlTables = removeFormControls(doc);
    const title = doc.title.trim();
    const published = doc
      .querySelector(
        'meta[property="article:published_time"],meta[name="pubdate" i],meta[itemprop="datePublished" i]',
      )
      ?.getAttribute('content');
    const scripts = Array.from(doc.scripts).filter((script) => {
      const type = script.type.split(';')[0].trim().toLowerCase();
      return (
        !type ||
        type === 'module' ||
        /^(text|application)\/(java|ecma)script$/.test(type)
      );
    });
    doc
      .querySelectorAll(
        'nav,noscript,iframe,style,svg,[hidden],[aria-hidden="true" i]',
      )
      .forEach((el) => el.remove());
    for (const node of doc.querySelectorAll<HTMLElement>('[style]'))
      if (node.style?.display === 'none' || node.style?.visibility === 'hidden')
        node.remove();
    const main = doc.body;
    removeSidebars(doc);
    const figures = figureUrls(main, url);
    main.querySelectorAll('script').forEach((el) => el.remove());
    // Inspect markup before flattening tables. An article can already have
    // thousands of characters while its results table is still empty.
    const busy = main.querySelector(
      '[aria-busy="true"],[data-loading="true"],[data-state="loading"],[role="progressbar"]:not([aria-valuenow])',
    );
    const emptyTable = Array.from(main.querySelectorAll('table')).some(
      (table) => {
        // Removing a login or filter widget can leave its layout table
        // empty. Waiting for those controls to become text never succeeds.
        if (!table.textContent?.trim())
          return !controlTables.has(table) || !table.rows.length;
        return (
          Array.from(table.tBodies).some((body) => !body.rows.length) ||
          (!table.tBodies.length && !!table.tHead) ||
          (table.rows.length === 1 &&
            !!table.querySelector('th') &&
            !table.querySelector('td'))
        );
      },
    );
    const emptyRoot = Array.from(
      main.querySelectorAll('main,article,[role="main"],#root,#app,#__next'),
    ).some((node) => !node.textContent?.trim() && !node.querySelector('img'));
    const dataSource = main.querySelector(
      'table[data-url],table[data-src],tbody[data-url],[hx-get][hx-trigger="load"]',
    );
    const content = articleText(main);
    if (
      /^(?:just a moment|access denied|captcha|安全验证|访问验证|请输入验证码|登录[ -])/i.test(
        title,
      )
    )
      throw new Error('Source requires verification');
    const placeholder =
      /^(?:loading|正在加载|加载中)[.…\s]*$/im.test(content) ||
      /^(?:please enable javascript|javascript is required|请启用\s*javascript)[^\n]*$/i.test(
        content,
      );
    let pending: string | undefined;
    if (busy || placeholder) pending = 'loading';
    else if (emptyTable) pending = 'table';
    else if (emptyRoot || (!content && !figures.length)) pending = 'shell';
    return {
      page: {
        figures,
        content,
        title,
        publishedDate: published || undefined,
        method: 'native' as const,
      },
      pending,
      signal: renderSignal(scripts, pending, dataSource),
    };
  } finally {
    dom.window.close();
  }
}

export function extractHtmlSource(html: string, url: string) {
  return inspectHtmlSource(html, url).page;
}

type HtmlSnapshot = ReturnType<typeof inspectHtmlSource>;

// A fetch starting and finishing between two DOM reads also restarts the
// quiet window. Compare text itself, including equal-length corrections.
export function renderReadiness(initial: HtmlSnapshot) {
  let previous: HtmlSnapshot['page'] | undefined;
  let generation = -1;
  let since = 0;
  let updated = initial.signal !== 'script' && initial.signal !== 'data';
  return (
    snapshot: HtmlSnapshot,
    now: number,
    requests: number,
    active: number,
  ) => {
    const { page, pending } = snapshot;
    if (
      !updated &&
      (initial.page.content !== page.content ||
        initial.page.figures.join('\n') !== page.figures.join('\n'))
    )
      updated = true;
    if (!updated || pending || active) {
      previous = undefined;
      return false;
    }
    if (
      !previous ||
      generation !== requests ||
      previous.content !== page.content ||
      previous.title !== page.title ||
      previous.publishedDate !== page.publishedDate ||
      previous.figures.join('\n') !== page.figures.join('\n')
    ) {
      previous = page;
      generation = requests;
      since = now;
      return false;
    }
    return now - since >= 1200;
  };
}

// Serve the original download locally and proxy only bounded same-origin GETs.
async function render(
  source: DownloadedSource,
  timeoutMs: number,
  initial: HtmlSnapshot,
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
    let active = 0;
    let incomplete = false;
    await context.routeWebSocket(/.*/, (socket) => socket.close());
    await context.route(/.*/, async (route) => {
      const request = route.request();
      const target = new URL(request.url());
      const type = request.resourceType();
      let tracked = false;
      try {
        if (target.origin !== source.url.origin || request.method() !== 'GET') {
          // A stable first page can be waiting for the rest of a data set.
          // Record denied reads before aborting, even between two DOM polls.
          // An absent image or font makes no claim about missing article text.
          if (type === 'fetch' || type === 'xhr') incomplete = true;
          return await route.abort();
        }
        let resource = source;
        if (navigation && type === 'document') {
          navigation = false;
        } else {
          if (!['script', 'xhr', 'fetch'].includes(type))
            return await route.abort();
          if (requests >= 8) {
            incomplete = true;
            return await route.abort();
          }
          requests++;
          active++;
          tracked = true;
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
        if (tracked) incomplete = true;
        await route.abort().catch(() => undefined);
      } finally {
        if (tracked) active--;
      }
    });
    const page = await context.newPage();
    await page.goto(source.url.href, {
      waitUntil: 'domcontentloaded',
      timeout: remaining(),
    });
    const ready = renderReadiness(initial);
    let lastHtml: string | undefined;
    let snapshot: HtmlSnapshot | undefined;
    while (true) {
      deadline.throwIfAborted();
      const html = await page.content();
      if (Buffer.byteLength(html) > maxHtmlBytes)
        throw new Error('Rendered page too large');
      if (!snapshot || html !== lastHtml) {
        snapshot = inspectHtmlSource(html, source.url.href);
        lastHtml = html;
      }
      deadline.throwIfAborted();
      if (incomplete) throw new Error('Page data request failed');
      if (ready(snapshot, Date.now(), requests, active)) return snapshot.page;
      await delay(200, undefined, { signal });
    }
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
    /^(?:Source HTTP \d{3}|Private destination|Invalid source URL or redirect|Source too large|Page too large|Source requires verification|Unsupported source type|Page could not be rendered|Page data request failed|Rendered page too large|PDF has no readable text layer \(OCR required\))$/.test(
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
  static async scrape(url: string, session?: object) {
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
            nativeOnly: true,
            // Continue an interrupted native scan on these same checked
            // bytes before caching or handing any pages to the reviewer.
            resumeNativeTimeout: true,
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
            method: 'vision' as const,
          };
        }
        stage = 'decode';
        if (source.bytes.length > maxHtmlBytes)
          throw new Error('Page too large');
        const mime = source.contentType.split(';')[0].trim().toLowerCase();
        if (mime === 'text/plain' || mime === 'text/csv') {
          return {
            title: '',
            content: decode(source),
            method: 'native' as const,
            ...(mime === 'text/csv' && { tableFormat: 'csv' as const }),
          };
        }
        if (mime && mime !== 'text/html' && mime !== 'application/xhtml+xml')
          throw new Error('Unsupported source type');
        const html = decode(source);
        stage = 'html';
        const initial = inspectHtmlSource(html, source.url.href);
        const { page, signal, pending } = initial;
        if (!signal) {
          if (pending === 'loading')
            throw new Error('Page could not be rendered');
          return withFigures(page, source.url.origin, vision);
        }
        stage = 'render';
        const renderStarted = Date.now();
        traceEvent('scrape.render.start', {
          readId,
          finalUrl,
          characters: page.content.length,
          signal,
        });
        const rendered = await renderers
          .runExclusive(() => render(source, limits.render, initial))
          .catch((error) => {
            traceEvent('scrape.render.error', {
              readId,
              finalUrl,
              durationMs: Date.now() - renderStarted,
              reason: failureReason(error),
            });
            throw error;
          });
        return withFigures(rendered, source.url.origin, vision);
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
