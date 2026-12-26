import { pdfCoverage, pdfPartial } from '../../../../../utils/pdfEvidence.ts';
import {
  annualRelease,
  authority,
  publicationHint,
  statisticalRelease,
  storyTitle,
} from './webQuality.ts';
import type { SearxngSearchResult } from '@/lib/searxng';
import type { Chunk } from '@/lib/types';
import type { PdfSegment, PdfSummary } from '@vane/pdf';

export function isWebUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !URL.canParse(url)) return false;
  const target = new URL(url);
  return (
    /^https?:$/.test(target.protocol) && !target.username && !target.password
  );
}

// Use a normalized key only for comparisons. Rewriting a download URL can break signatures.
export function sourceKey(url: string) {
  const target = new URL(url);
  if (!target.hash.startsWith('#/')) target.hash = '';
  for (const name of Array.from(target.searchParams.keys())) {
    if (/^(?:utm_.*|fbclid|gclid)$/i.test(name))
      target.searchParams.delete(name);
  }
  return target.href;
}

function publicationDate(value?: string) {
  // Preserve the publisher's calendar date rather than converting to local time.
  if (typeof value !== 'string') return;
  const day = value.trim().match(/^(\d{4}-\d\d-\d\d)(?:$|[T ])/i)?.[1];
  if (
    day &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().startsWith(day)
  )
    return day;
}

export function snippets(query: string, hits: SearxngSearchResult[]): Chunk[] {
  const results: Chunk[] = [];
  const seen = new Set<string>();
  for (const item of hits) {
    if (!isWebUrl(item?.url) || typeof item.title !== 'string') continue;
    const title = item.title.trim();
    const key = sourceKey(item.url);
    if (!title || seen.has(key)) continue;
    seen.add(key);
    const content = typeof item.content === 'string' ? item.content.trim() : '';
    results.push({
      content: content || title,
      metadata: {
        url: item.url,
        title,
        query,
        evidenceType: 'snippet',
        publishedDate: publicationDate(item.publishedDate),
      },
    });
    // Bound local ranking work per query before mixing independent sources.
    if (results.length === 30) break;
  }
  return results;
}

const disclosure =
  /年度报告|年报|季度报告|季报|半年度报告|财务报表|招股说明书|annual report|\b(?:10-[kq]|20-f)\b/i;
// A ranking hint only. Neither a domain nor the presence of a PDF verifies a claim.
function disclosureWeight({ metadata, content }: Chunk) {
  const { pathname } = new URL(metadata.url);
  const official = authority(metadata.url);
  const filing = disclosure.test(metadata.title);
  const base = (official ? 0.15 : 0) + (filing ? 0.06 : 0);
  // One dated search should not fill up with the same month of previous
  // years. Keep historical results eligible for explicitly comparative work.
  const years = metadata.query?.match(/\b(?:19|20)\d{2}\b/g) ?? [];
  const dates = [
    metadata.title,
    metadata.publishedDate,
    content.match(/^\s*(?:19|20)\d{2}(?=年|[-/.]\d)/)?.[0],
  ].join(' ');
  if (
    years.length === 1 &&
    /\b(?:19|20)\d{2}\b/.test(dates) &&
    !dates.includes(years[0]) &&
    !content.includes(years[0])
  )
    return base - 0.25;
  if (statisticalRelease(metadata)) return base + 0.22;
  if (/解读|点评|研报|预警|commentary|analysis/i.test(metadata.title))
    return base - 0.2;
  if (!/\.pdf$/i.test(pathname) || !filing) return base;
  return base + (/摘要|summary/i.test(metadata.title) ? 0.12 : 0.48);
}

export function rankSnippets(
  items: Chunk[],
  scores: number[],
  report: boolean,
) {
  // Local term relevance chooses which pages to read. The engine rank keeps
  // informative ordering for translations and queries with no literal match.
  return items
    .map((item, i) => ({
      item,
      score:
        1 / (i + 4) +
        scores[i] * 0.5 +
        (report ? disclosureWeight(item) + publicationHint(item) : 0),
    }))
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);
}

// Give every query a turn before taking another result for the same question.
// Prefer an unseen host when ranks are close, without dropping multiple filings
// from one exchange or excluding an explicitly requested site.
export function mixSources(
  groups: Chunk[][],
  limit: number,
  known = new Set<string>(),
  report = false,
) {
  const urls = new Set(known);
  const host = (url: string) => new URL(url).hostname.replace(/^www\./, '');
  const hosts = new Set([...known].filter(isWebUrl).map(host));
  const texts = new Set<string>();
  const titles = new Set<string>();
  const output: Chunk[] = [];
  const queues = groups.map((group) =>
    group.map((source) => {
      const release = report ? annualRelease(source.metadata) : undefined;
      return {
        source,
        release,
        key: sourceKey(source.metadata.url),
        host: host(source.metadata.url),
        text: source.content.replace(/\s+/g, ' ').trim(),
        title: report
          ? release?.sharedTitle || storyTitle(source.metadata.title)
          : '',
        primary:
          report &&
          (release?.primary ||
            statisticalRelease(source.metadata) ||
            (disclosure.test(source.metadata.title) &&
              /\.pdf$/i.test(new URL(source.metadata.url).pathname))),
      };
    }),
  );
  while (output.length < limit) {
    const before = output.length;
    for (const queue of queues) {
      // Search engines routinely repeat the same excerpt on different
      // documents. Prefer diverse snippets but keep distinct URLs available
      // when the first candidate fails or the full documents disagree.
      const unread = queue.filter(({ key }) => !urls.has(key));
      const fresh = unread.filter(({ text }) => !texts.has(text));
      const available = fresh.length ? fresh : unread;
      // Another story on the same site can be the actual data release.
      // Diversity only breaks ties between secondary hits. Keep mirrors
      // available as fallbacks when the original site is unreadable.
      // Do not demote the only remaining dated release below unrelated
      // pages just because a portal supplied another copy of its headline.
      const freshRelease = available.some(
        ({ release }) =>
          release?.primary &&
          release.sharedTitle &&
          !titles.has(release.sharedTitle),
      );
      const distinct = available.filter(
        ({ title, release }) =>
          !title ||
          !titles.has(title) ||
          (release?.primary && release.sharedTitle && !freshRelease),
      );
      const peers = (distinct.length ? distinct : available).slice(0, 3);
      const next = peers[0]?.primary
        ? peers[0]
        : (peers.find(({ host }) => !hosts.has(host)) ?? peers[0]);
      if (!next) continue;
      output.push(next.source);
      hosts.add(next.host);
      urls.add(next.key);
      if (next.title) titles.add(next.title);
      if (next.text.length >= 60) texts.add(next.text);
      if (output.length === limit) break;
    }
    if (before === output.length) break;
  }
  return output;
}

export type OriginalPage = {
  title: string;
  content: string;
  publishedDate?: string;
  method?: 'native' | 'vision';
  tableFormat?: 'csv';
  pdf?: PdfSummary;
  pdfSegments?: PdfSegment[];
  webVisualStart?: number;
};

export type PageReader = (url: string) => Promise<OriginalPage>;
type Failure = (
  reason: 'unavailable' | 'blocked' | 'empty' | 'timeout',
) => void;

// Only a completed scan with an accounted-for set of blank pages can tell
// the audit which *other* native pages are eligible for per-page checks.
function pdfExcludedPages(pdf?: PdfSummary) {
  if (
    !pdf ||
    pdf.truncated ||
    pdf.errors.length ||
    !Number.isSafeInteger(pdf.totalPages) ||
    pdf.totalPages < 1 ||
    pdf.scannedPages !== pdf.totalPages ||
    pdf.readablePages + new Set(pdf.emptyPages).size !== pdf.totalPages ||
    !Array.isArray(pdf.damagedPages) ||
    !Array.isArray(pdf.ocr)
  )
    return;
  const pages = [
    ...pdf.emptyPages,
    ...pdf.damagedPages,
    ...pdf.ocr.map((item) => item.page),
    ...(pdf.vision ?? [])
      .filter((item) => item.status !== 'ok' && item.status !== 'blank')
      .map((item) => item.page),
  ];
  if (
    !pages.length ||
    pages.some((n) => !Number.isSafeInteger(n) || n < 1 || n > pdf.totalPages)
  )
    return;
  return [...new Set(pages)].sort((a, b) => a - b);
}

export function excerptFromPage(
  source: Chunk,
  page: OriginalPage,
  failed?: Failure,
): Chunk | undefined {
  // A successful HTTP response can still be a challenge or consent page.
  if (
    /^(?:just a moment|access denied|verify (?:that )?you are human|attention required!.*cloudflare|安全验证|访问验证|请完成安全验证|验证码验证)/i.test(
      page.title.trim(),
    ) ||
    /(?:enable javascript and cookies to continue|checking your browser before accessing|请拖动滑块完成验证)/i.test(
      page.content.slice(0, 600),
    )
  ) {
    failed?.('blocked');
    return;
  }
  const content = page.content;
  if (content.trim()) {
    // A string inside arbitrary HTML cannot declare its own provenance.
    // Require the producer's offset and the actual generated suffix.
    const boundary = page.webVisualStart;
    const mixed =
      !page.pdf &&
      boundary !== undefined &&
      Number.isSafeInteger(boundary) &&
      boundary >= 0 &&
      content.startsWith(
        (boundary ? '\n\n' : '') + '[视觉识别 待核]\n网页配图 ',
        boundary,
      );
    return {
      content,
      metadata: {
        ...source.metadata,
        ...(!page.pdf && { plainBody: true }),
        ...(page.method && { method: page.method }),
        ...(page.tableFormat && { tableFormat: page.tableFormat }),
        // Never convert a malformed image boundary into native evidence.
        ...(boundary !== undefined && !mixed && { needsReview: true }),
        ...(page.pdfSegments && { pdfSegments: page.pdfSegments }),
        webVisualStart: mixed ? boundary : undefined,
        title: page.title.trim() || source.metadata.title,
        evidenceType: 'excerpt',
        pdfPartial: pdfPartial(page.pdf),
        pdfCoverage: pdfCoverage(page.pdf),
        pdfExcludedPages: pdfExcludedPages(page.pdf),
        publishedDate:
          publicationDate(page.publishedDate) ?? source.metadata.publishedDate,
      },
    };
  }
  failed?.('empty');
}

export async function readEvidence(
  source: Chunk,
  read: PageReader,
  failed?: Failure,
): Promise<Chunk | undefined> {
  try {
    const page = await read(source.metadata.url);
    return excerptFromPage(source, page, failed);
  } catch (error) {
    // Node wraps the page's AbortSignal.timeout() in a stream AbortError.
    // A caller cancellation or model failure still ends the entire operation.
    if (
      error instanceof Error &&
      (error.name === 'TimeoutError' ||
        (error.name === 'AbortError' &&
          error.cause instanceof Error &&
          error.cause.name === 'TimeoutError'))
    ) {
      failed?.('timeout');
      return;
    }
    if (
      error instanceof Error &&
      (error.name === 'AbortError' || error.message === 'OpenAI vision failed')
    )
      throw error;
    failed?.('unavailable');
  }
}
