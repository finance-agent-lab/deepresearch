import {
  pdfNeedsReview,
  pdfPartial,
  reviewLabel,
} from '../../../../../utils/pdfEvidence.ts';
import { filingContinuations } from '../../../financialTables.ts';
import {
  authority,
  publicationHint,
  statisticalRelease,
  storyTitle,
  webTableExtract,
} from './webQuality.ts';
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

const disclosure =
  /年度报告|年报|季度报告|季报|半年度报告|财务报表|招股说明书|annual report|\b(?:10-[kq]|20-f)\b/i;
const segment =
  /分部|分(?:行业|产品|业务|板块)|业务分拆|产品收入|segment|by product/i;
const cashFlow = /现金流|回款|cash flow/i;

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
  if (!disclosure.test(metadata.query ?? '')) {
    if (statisticalRelease(metadata)) return base + 0.22;
    return base;
  }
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
    group.map((source) => ({
      source,
      key: sourceKey(source.metadata.url),
      host: host(source.metadata.url),
      text: source.content.replace(/\s+/g, ' ').trim(),
      title: report ? storyTitle(source.metadata.title) : '',
      primary:
        report &&
        (statisticalRelease(source.metadata) ||
          (disclosure.test(source.metadata.title) &&
            /\.pdf$/i.test(new URL(source.metadata.url).pathname))),
    })),
  );
  while (output.length < limit) {
    const before = output.length;
    for (const queue of queues) {
      const available = queue.filter(
        ({ key, text }) => !urls.has(key) && !texts.has(text),
      );
      // Another story on the same site can be the actual data release.
      // Diversity only breaks ties between secondary hits. Keep mirrors
      // available as fallbacks when the original site is unreadable.
      const distinct = available.filter(
        ({ title }) => !title || !titles.has(title),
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

type Passage = {
  text: string;
  location: string;
  order: number;
  score: number;
  header?: Passage;
};

// Keep each native part at its original position. Use the same checks as
// the audit, so a second budget pass can select the heading and row again.
function filingSpans(lines: string[], maxChars: number) {
  const spans = new Map<
    number,
    { length: number; prior?: number; row?: boolean }
  >();
  const parts: {
    start: number;
    text: string;
    page: number;
    needsReview: boolean;
  }[] = [];
  for (let i = 0; i < lines.length;) {
    const marker = lines[i++].trim().match(/^\[PDF 第 (\d+) 页\]$/);
    if (!marker) continue;
    while (i < lines.length && !lines[i].trim()) i++;
    const start = i;
    while (i < lines.length && !/^\s*\[PDF 第 \d+ 页\]/.test(lines[i])) i++;
    const text = lines.slice(start, i).join('\n').trim();
    parts.push({
      start,
      text,
      page: Number(marker[1]),
      needsReview: pdfNeedsReview(text),
    });
  }
  for (const pair of filingContinuations(parts)) {
    const title = parts[pair.first].start;
    let start = pair.start;
    const previous = parts[pair.previous].text.split('\n');
    // Keep a short statement of operating results with the analysis
    // that immediately follows it, including the original section title.
    const results = previous
      .slice(0, start)
      .findLastIndex((line) => /报告期内主要经营情况$/.test(line.trim()));
    if (results >= 0 && previous.slice(results, start).join('\n').length <= 200)
      start = results;
    const header = parts[pair.previous].start + start;
    const row = parts[pair.index].start;
    const length = pair.stop - start;
    const cost = [
      [title, 2, pair.first],
      [header, length, pair.previous],
      [row, pair.end, pair.index],
    ].reduce(
      (sum, [i, n, part]) =>
        sum +
        lines.slice(i, i + n).join('\n').length +
        ('[PDF 第 ' + parts[part].page + ' 页]').length +
        3,
      0,
    );
    if (cost > maxChars || header < title + 2) continue;
    spans.set(title, { length: 2 });
    spans.set(header, { length, prior: title });
    spans.set(row, { length: pair.end, prior: header, row: true });
  }
  // The half-year panel often follows a long block of contact details.
  // Preserve the running title and denomination, including on a second
  // pass where the intervening prose may already have been removed.
  let title: (typeof parts)[number] | undefined;
  for (const part of parts) {
    if (part.page !== title?.page || part.needsReview) title = undefined;
    if (part.needsReview) continue;
    const body = part.text.split('\n').map((s) => s.trim());
    if (/公司\s*\d{4}\s*年半年度报告(?:全文|摘要)?$/.test(body[0]))
      title =
        body[1]?.replace(/\s/g, '').split('/')[0] === String(part.page)
          ? part
          : undefined;
    if (!title) continue;
    const unit = body.findIndex(
      (line, i) =>
        /^单位[:：]\s*(?:千|万|百万|亿)?元\s*币种[:：]\s*人民币$/.test(line) &&
        /^主要会计数据\s+本报告期/.test(body[i + 1] ?? ''),
    );
    if (unit < 0) continue;
    const end = body.findIndex(
      (line, i) =>
        i > unit &&
        /^(?:本报告期末|主要财务指标|[（(]二[）)]|表格 \|)/.test(line),
    );
    const panel = body.slice(unit, end < 0 ? undefined : end);
    const text = panel.join('\n');
    if (
      !/营业收入/.test(text) ||
      !/经营活动产生的现金流量净额/.test(text.replace(/\s/g, '')) ||
      text.length + title.text.split('\n', 2).join('\n').length + 36 > maxChars
    )
      continue;
    spans.set(title.start, { length: 2 });
    spans.set(part.start + unit, {
      length: panel.length,
      prior: title.start,
      row: true,
    });
  }
  return spans;
}

// A first pass can end a native excerpt immediately after the table header.
// Keep the explicit unit and year columns with the following same-page row.
const tableHeader =
  /(?:^|\n)单位[：:][ \t]*(?:人民币)?(?:万|亿|千|百万)?元(?:\n(?:项目|指标|科目)?[ \t|]*(?:(?:19|20)\d\d[ \t]*年[ \t|]*){2,})?$/;

// Require a dated operating scale in the same sentence as the business it
// describes. A nationwide total or a planned deployment is not an issuer count.
function hasOperatingCount(text: string) {
  return text.split(/[。！？；|]/).some((sentence) => {
    const snapshot = sentence.match(
      /(?:报告期末|\d{4}年(?:底|末|\d{1,2}月(?:底|末|\d{1,2}日)))[，,]?(.{1,120})/,
    )?.[1];
    return (
      snapshot &&
      !/^(?:全国|我国|全球|全行业)|预计|规划|计划|目标|拟建/.test(snapshot) &&
      /公司|集团|本行|平台/.test(snapshot) &&
      /用户|客户|会员|门店|网点|站点|场站|电站|基站|设备|终端|机柜|装机|充电桩/.test(
        snapshot,
      ) &&
      /\d[\d,.]*(?:余|多)?(?:[万亿]?(?:家|名|户|个(?!月)|座|人|间|台|套|处|架|辆|[千兆吉]瓦)|[万亿](?=[，,、]|$)|[kmgt]w)/i.test(
        snapshot,
      )
    );
  });
}

function queryTerms(question: string) {
  const words = new Set<string>();
  const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
  for (const word of segmenter.segment(question.toLowerCase().slice(0, 1200))) {
    if (word.isWordLike && word.segment.length > 1) words.add(word.segment);
    if (words.size === 48) break;
  }
  // Financial query wording and the precise row labels used in filings differ.
  if (cashFlow.test(question)) {
    words.add('经营活动产生的现金流量净额');
    words.add('应收账款');
  }
  if (segment.test(question)) {
    words.add('主营业务');
    words.add('分产品');
    words.add('分行业');
    words.add('营业收入');
    words.add('毛利率');
  }
  return [...words];
}

// In an investor Q&A the cover sheet repeats the issuer, record type and
// date. Rank the requested topics instead, retaining complete search terms
// even when word segmentation splits a technical name into single letters.
function investorTopics(question: string, content: string) {
  const record = /投资者关系活动记录表?|投资者调研记录表?|调研纪要/;
  if (
    !record.test(question) ||
    !content.includes('[PDF 第 ') ||
    !/^\s*问\s*\d{1,3}\s*[:：]/m.test(content) ||
    !/^\s*答\s*[:：]/m.test(content)
  )
    return [];
  return [
    ...new Set(
      question
        .toLowerCase()
        .replace(record, ' ')
        .replace(/(?:19|20)\d\d年?(?:\d{1,2}月(?:\d{1,2}日)?)?/g, ' ')
        .split(/[^\p{L}\d]+/u)
        .filter(
          (term) =>
            term.length > 1 &&
            term.length <= 32 &&
            !/^\d+$|股份|公司|集团|证券代码/.test(term),
        )
        .slice(0, 16),
    ),
  ];
}

// Select text verbatim. Never ask another model to transcribe financial figures.
// Reattach the page number even when an excerpt starts in the middle of a PDF page.
export function selectExcerpt(
  content: string,
  question: string,
  maxChars: number,
) {
  const terms = queryTerms(question);
  const topics = investorTopics(question, content);
  const annual = disclosure.test(question);
  const wantsSegment = segment.test(question) || annual;
  const wantsCash = cashFlow.test(question) || annual;
  const filing = wantsSegment || wantsCash;
  const asksVisual =
    /读图|看图|图中|图示|配图|截图|图片|图例|坐标轴|图像|(?:解读|识别|提取|分析).{0,6}图表|\b(?:image|screenshot|figure|diagram|legend)s?\b/i.test(
      question,
    );
  const passages: Passage[] = [];
  const highlights = new Map<string, Passage>();
  function nominate(topic: string, passage: Passage) {
    const current = highlights.get(topic);
    if (!current || passage.score > current.score)
      highlights.set(topic, passage);
  }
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
    const focused = !!page && !review && topics.length > 0;
    const searchable = focused ? lower.replace(/\s/g, '') : lower;
    const matches = focused
      ? topics.filter((term) => searchable.includes(term)).length
      : terms.filter((term) => lower.includes(term)).length;
    const numeric =
      /\d[\d.,]*\s*(?:%|％|万|亿|元|吨|美元|million|billion)|\d\s*\|/i.test(
        text,
      );
    const filingText = filing && page && !review ? text.replace(/\s/g, '') : '';
    const rowLabels = filingText && /\d[,.]\d/.test(text) ? filingText : '';
    // The income panel can share a unit with year-end balances. Its final
    // earnings label may wrap onto the next page, while the reconstructed
    // revenue row alone has neither the denomination nor that context.
    const annualRevenue =
      annual &&
      /单位[:：](?:人民币)?(?:千|万|百万|亿)?元/.test(rowLabels) &&
      /(?:(?:19|20)\d{2}年(?:度)?){2}/.test(rowLabels) &&
      /营业收入[\d,.]/.test(rowLabels);
    // Keep the issuer's short identification block when the query includes
    // its trading code. Repeated running titles need no such preference.
    const ticker =
      annual && filingText.match(/证券代码[:：](\d{6})(?!\d)/)?.[1];
    // Repeated filing headers otherwise outscore the tables inside them.
    const tableScore =
      (wantsSegment &&
      /分产品|分行业|分业务|分部/.test(rowLabels) &&
      /毛利率|营业收入/.test(rowLabels)
        ? 6
        : 0) +
      (wantsCash && /经营活动产生的现金流量净额/.test(rowLabels) ? 5 : 0) +
      (annualRevenue || (/营业收入/.test(rowLabels) && /净利润/.test(rowLabels))
        ? 4
        : 0) +
      (/营业收入[\d,.]+(?:万|亿)?元/.test(rowLabels) &&
      /归母净利润/.test(rowLabels)
        ? 4
        : 0);
    const passage: Passage = {
      text,
      location: [page || '[网页 第 ' + start + ' 段]', review]
        .filter(Boolean)
        .join('\n'),
      order: passages.length,
      score:
        matches +
        tableScore +
        (ticker && terms.includes(ticker) ? 2 : 0) +
        (asksVisual && review.startsWith('[视觉识别 待核]') ? 1 : 0) +
        (numeric && matches ? 0.5 : 0) +
        (matches && /^(?:表格 |续表 \[PDF 第 \d+ 页\] 表头 )\|/m.test(text)
          ? 0.6
          : 0),
    };
    const previous = passages.at(-1);
    if (
      filingText &&
      previous?.location === page &&
      tableHeader.test(previous.text) &&
      /^(?:表格\s*\||经营活动|营业收入|归属于|净利润|研发)/.test(text)
    )
      passage.header = previous;
    passages.push(passage);
    if (focused && matches && /^答\s*[:：]/m.test(text))
      nominate('answer', passage);
    if (annual && filingText) {
      if (hasOperatingCount(filingText)) nominate('operations', passage);
      if (
        /主要会计数据/.test(rowLabels) &&
        /营业收入/.test(rowLabels) &&
        /净利润/.test(rowLabels) &&
        !/季度/.test(rowLabels)
      )
        nominate('earnings', passage);
      if (
        /分产品|分行业|分业务/.test(rowLabels) &&
        /毛利率|占营业收入比重/.test(rowLabels) &&
        /单位[:：]/.test(rowLabels)
      )
        nominate('business', passage);
      if (/经营活动产生的现金流量净额/.test(rowLabels))
        nominate('cash', passage);
      if (
        /研发(?:投入金额|费用)(?:[（(][万亿]?元[）)])?[：:]?\d/.test(rowLabels)
      )
        nominate('research', passage);
    }
  }
  const lines = content.split(/\r?\n/);
  const spans =
    filing && content.includes('[PDF 第 ')
      ? filingSpans(lines, maxChars)
      : undefined;
  const anchors = new Map<number, Passage>();
  // Put the strongest complete table extract before narrative text so a
  // second, narrower context budget retains the measurements and units.
  const table =
    (content.length > Math.min(maxChars, 600) || content.includes('绝对量')) &&
    (content.includes(' | ') || content.includes('规模以上工业主要产品产量')) &&
    !/^\[(?:PDF 第 |网页 第 |文件 第 |OCR |视觉识别 |文字层损坏 )/m.test(
      content,
    )
      ? webTableExtract(
          lines,
          question,
          Math.min(maxChars, Math.max(600, Math.floor(maxChars / 2))),
        )
      : '';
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
    if (topics.length && page && !review && /^问\s*\d{1,3}\s*[:：]/.test(line))
      flush();
    const span = spans?.get(i);
    if (span && !review && page) {
      flush();
      buffer = lines
        .slice(i, i + span.length)
        .map((s) => s.trim())
        .join('\n');
      const index = passages.length;
      flush();
      const passage = passages[index];
      if (passage) {
        anchors.set(i, passage);
        if (span.prior !== undefined) passage.header = anchors.get(span.prior);
        if (span.row && wantsCash) passage.score += 6;
      }
      i += span.length - 1;
      continue;
    }
    if (page && line.startsWith('表格 |') && !buffer.startsWith('表格 |'))
      flush();
    // Keep the denomination and first data rows together when the table
    // starts late on a page. Never carry labels over a page or OCR boundary.
    if (
      filing &&
      page &&
      !review &&
      buffer.length > 380 &&
      (/^(?:单位[:：]|主要会计数据)/.test(line) ||
        (/分产品|分行业|分业务|分部/.test(line) &&
          /^\s*单位[:：]/.test(lines[i + 1] ?? '')))
    )
      flush();
    if (
      buffer &&
      buffer.length + line.length >
        Math.min(
          filing &&
            page &&
            !review &&
            /分产品|分行业|分业务|分部|项目\s+本报告期/.test(buffer)
            ? 1100
            : 600,
          maxChars - page.length - review.length - 4,
        )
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
  let remaining = maxChars - (table ? table.length + 2 : 0);
  // Promote one operating disclosure alongside the strongest core tables.
  // Keep whole passages so their units, periods and row labels travel together.
  const preferred = new Set(
    highlights.has('operations') ? highlights.values() : [],
  );
  const cash = highlights.get('cash');
  if (cash && cashFlow.test(question)) preferred.add(cash);
  const answer = highlights.get('answer');
  if (answer) preferred.add(answer);
  const selected = new Set<Passage>();
  const size = (p: Passage) => p.text.length + p.location.length + 3;
  for (const passage of passages.sort(
    (a, b) =>
      Number(preferred.has(b)) - Number(preferred.has(a)) ||
      b.score - a.score ||
      a.order - b.order,
  )) {
    if (selected.has(passage)) continue;
    const group = [passage];
    for (
      let header = passage.header;
      header && !selected.has(header);
      header = header.header
    )
      group.push(header);
    const cost = group.reduce((sum, part) => sum + size(part), 0);
    if (cost > remaining) continue;
    remaining -= cost;
    for (const part of group) selected.add(part);
  }
  const text = [...selected]
    .sort((a, b) => a.order - b.order)
    .map(({ location, text }) => location + '\n' + text)
    .join('\n\n');
  return [table, text].filter(Boolean).join('\n\n');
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
