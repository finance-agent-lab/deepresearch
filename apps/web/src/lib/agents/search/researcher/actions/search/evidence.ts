import { pdfPartial, reviewLabel } from '../../../../../utils/pdfEvidence.ts';
import type { SearxngSearchResult } from '@/lib/searxng';
import type { Chunk } from '@/lib/types';
import type { PdfSummary } from '@vane/pdf';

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
    const title = item.title.trim().slice(0, 300);
    const key = sourceKey(item.url);
    if (!title || seen.has(key)) continue;
    seen.add(key);
    const content = typeof item.content === 'string' ? item.content.trim() : '';
    results.push({
      content:
        content.length > 1000
          ? content.slice(0, 1000).replace(/[0-9.,+−-]+$/, '') + '…'
          : content || title,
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

// A ranking hint only. Neither a domain nor the presence of a PDF verifies a claim.
function disclosureWeight({ metadata }: Chunk) {
  const { hostname } = new URL(metadata.url);
  const official =
    /(?:^|\.)(?:gov(?:\.cn|\.hk|\.uk)?|cninfo\.com\.cn|sse\.com\.cn|szse\.cn|bse\.cn|hkexnews\.hk)$/i.test(
      hostname,
    );
  const filing =
    /年度报告|季度报告|半年度报告|招股说明书|财务报表|annual report|\b10-[kq]\b/i.test(
      metadata.title,
    );
  return (official ? 0.15 : 0) + (filing ? 0.06 : 0);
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
        1 / (i + 4) + scores[i] * 0.5 + (report ? disclosureWeight(item) : 0),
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
) {
  const urls = new Set(known);
  const host = (url: string) => new URL(url).hostname.replace(/^www\./, '');
  const hosts = new Set([...known].filter(isWebUrl).map(host));
  const texts = new Set<string>();
  const output: Chunk[] = [];
  const queues = groups.map((group) =>
    group.map((source) => ({
      source,
      key: sourceKey(source.metadata.url),
      host: host(source.metadata.url),
      text: source.content.replace(/\s+/g, ' ').trim(),
    })),
  );
  while (output.length < limit) {
    const before = output.length;
    for (const queue of queues) {
      const available = queue.filter(
        ({ key, text }) => !urls.has(key) && !texts.has(text),
      );
      const next =
        available.slice(0, 3).find(({ host }) => !hosts.has(host)) ??
        available[0];
      if (!next) continue;
      output.push(next.source);
      hosts.add(next.host);
      urls.add(next.key);
      if (next.text.length >= 60) texts.add(next.text);
      if (output.length === limit) break;
    }
    if (before === output.length) break;
  }
  return output;
}

type Passage = { text: string; location: string; order: number; score: number };

function queryTerms(question: string) {
  const words = new Set<string>();
  const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
  for (const word of segmenter.segment(question.toLowerCase().slice(0, 1200))) {
    if (word.isWordLike && word.segment.length > 1) words.add(word.segment);
    if (words.size === 48) break;
  }
  // Financial query wording and the precise row labels used in filings differ.
  if (/现金流|回款|cash flow/i.test(question)) {
    words.add('经营活动产生的现金流量净额');
    words.add('应收账款');
  }
  if (/分部|产品收入|segment/i.test(question)) {
    words.add('分产品');
    words.add('分行业');
    words.add('营业收入');
    words.add('毛利率');
  }
  return [...words];
}

// Select text verbatim. Never ask another model to transcribe financial figures.
// Reattach the page number even when an excerpt starts in the middle of a PDF page.
export function selectExcerpt(
  content: string,
  question: string,
  maxChars: number,
) {
  const terms = queryTerms(question);
  const asksVisual =
    /读图|看图|图中|图示|配图|截图|图片|图例|坐标轴|图像|(?:解读|识别|提取|分析).{0,6}图表|\b(?:image|screenshot|figure|diagram|legend)s?\b/i.test(
      question,
    );
  const passages: Passage[] = [];
  const seen = new Set<string>();
  let page = '';
  let review = '';
  let buffer = '';
  let start = 1;
  function flush() {
    const text = buffer.trim();
    buffer = '';
    if (!text || text.length > maxChars) return;
    const key = page + '\n' + review + '\n' + text;
    if (seen.has(key)) return;
    seen.add(key);
    const lower = text.toLowerCase();
    const matches = terms.filter((term) => lower.includes(term)).length;
    const numeric =
      /\d[\d.,]*\s*(?:%|％|万|亿|元|吨|美元|million|billion)|\d\s*\|/i.test(
        text,
      );
    passages.push({
      text,
      location: [page || '[网页 第 ' + start + ' 段]', review]
        .filter(Boolean)
        .join('\n'),
      order: passages.length,
      score:
        matches +
        (asksVisual && review.startsWith('[视觉识别 待核]') ? 1 : 0) +
        (numeric && matches ? 0.5 : 0) +
        (matches && /^(?:表格 |续表 \[PDF 第 \d+ 页\] 表头 )\|/m.test(text)
          ? 0.6
          : 0),
    });
  }
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (/^\[PDF 第 \d+ 页\]$/.test(line)) {
      flush();
      page = line;
      review = '';
      continue;
    }
    if (reviewLabel(line) === line) {
      flush();
      review = line;
      continue;
    }
    // Keep the figure number when only a later row in a long image survives.
    if (
      review === '[视觉识别 待核]' &&
      !buffer &&
      /^网页配图 \d+$/.test(line)
    ) {
      review += '\n' + line;
      continue;
    }
    if (line === '[PDF 已截断]') continue;
    if (page && line.startsWith('表格 |') && !buffer.startsWith('表格 |'))
      flush();
    if (
      buffer &&
      buffer.length + line.length >
        Math.min(600, maxChars - page.length - review.length - 4)
    )
      flush();
    if (!buffer) start = i + 1;
    if (line.length <= 650) {
      buffer += line + '\n';
      continue;
    }
    // Oversized paragraphs may not have any punctuation. Avoid splitting numbers.
    let rest = line;
    while (rest.length > 650) {
      let end =
        rest.slice(0, 600).search(/[。！？；.!?]\s*[^。！？；.!?]*$/u) + 1;
      if (end < 320) end = 600;
      while (end < rest.length && /[\d.,%％]/.test(rest[end])) end++;
      if (/^[\uDC00-\uDFFF]$/.test(rest[end])) end++;
      buffer = rest.slice(0, end);
      flush();
      rest = rest.slice(end);
    }
    buffer = rest + '\n';
  }
  flush();
  let remaining = maxChars;
  const selected = passages
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .filter(({ text, location }) => {
      const size = text.length + location.length + 3;
      if (size > remaining) return false;
      remaining -= size;
      return true;
    });
  return selected
    .sort((a, b) => a.order - b.order)
    .map(({ location, text }) => location + '\n' + text)
    .join('\n\n');
}

type PageReader = (url: string) => Promise<{
  title: string;
  content: string;
  publishedDate?: string;
  pdf?: PdfSummary;
}>;

export async function readEvidence(
  source: Chunk,
  read: PageReader,
  limit: number,
  question = '',
  failed?: (reason: 'unavailable' | 'blocked' | 'empty' | 'timeout') => void,
): Promise<Chunk | undefined> {
  try {
    const page = await read(source.metadata.url);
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
    const content = selectExcerpt(
      page.content,
      question || source.metadata.query || '',
      limit,
    );
    if (content) {
      return {
        content,
        metadata: {
          ...source.metadata,
          title: page.title.trim().slice(0, 300) || source.metadata.title,
          evidenceType: 'excerpt',
          pdfPartial: pdfPartial(page.pdf),
          publishedDate:
            publicationDate(page.publishedDate) ??
            source.metadata.publishedDate,
        },
      };
    }
    failed?.('empty');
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
