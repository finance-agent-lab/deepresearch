import { unrelatedPages } from './researchRelevance.ts';
import { evidencePassages, pdfNeedsReview } from '../../utils/pdfEvidence.ts';
import {
  isWebUrl,
  selectExcerpt,
  sourceKey,
} from './researcher/actions/search/evidence.ts';
import type { ChatTurnMessage, Chunk } from '@/lib/types';
import {
  authority,
  createDispatchFilter,
  dispatchPriority,
  isEmbeddedPreview,
  topicWords,
  unusablePage,
} from './researcher/actions/search/webQuality.ts';
import type { ActionOutput, SearchAgentConfig } from './types';

// Enforce provenance before any excerpt can enter a planner prompt, including
// the case of a public tool returning a file-shaped record.
export function checkedSearchOutput(
  output: ActionOutput,
  tool: string,
  fileIds: string[],
  urls: string[],
) {
  if (
    output.type !== 'search_results' ||
    !Array.isArray(output.results) ||
    !output.results.every(({ metadata: m }) =>
      tool === 'uploads_search'
        ? fileIds.includes(m.fileId) && m.url === 'file_id://' + m.fileId
        : !m.fileId &&
          isWebUrl(m.url) &&
          (tool !== 'scrape_url' || urls.includes(m.url)),
    )
  )
    throw new Error('Invalid research action');
  return output;
}

export function historyExcerpt(text: string, size: number) {
  if (text.length <= size) return text;
  if (size < 5)
    return text.slice(0, Math.max(0, size)).replace(/[\uD800-\uDBFF]$/, '');
  const half = Math.floor((size - 3) / 2);
  const head = text.slice(0, half).replace(/[\uD800-\uDBFF]$/, '');
  const tail = text.slice(-(size - 3 - half)).replace(/^[\uDC00-\uDFFF]/, '');
  return head + '\n…\n' + tail;
}

export function recentHistory(history: ChatTurnMessage[], remaining = 12000) {
  const selected: ChatTurnMessage[] = [];
  for (const msg of history.slice(-10).reverse()) {
    if (remaining <= 0) break;
    const size = Math.min(remaining, msg.role === 'user' ? 4000 : 3000);
    const content = historyExcerpt(msg.content, size);
    if (!content.trim()) continue;
    selected.unshift({ role: msg.role, content });
    remaining -= content.length;
  }
  return selected;
}

function clip(text: string, size: number) {
  if (text.length <= size) return text;
  const head = text.slice(0, size - 1);
  let boundary = -1;
  for (const match of head.matchAll(/[\n。！？]|[.!?](?=\s)/g))
    boundary = match.index;
  if (boundary >= size * 0.65) {
    // A cut immediately after a new location must not leave an empty page.
    return (
      head
        .slice(0, boundary + 1)
        .replace(
          /\n+\[(?:PDF 第 \d+ 页|文件 第 \d+ 块|网页 第 \d+ 段)\](?:\n\[(?:OCR|视觉识别|文字层损坏) 待核\])?\n$/,
          '',
        ) + '…'
    );
  }
  return head.replace(/(?:[+−-]?[\d,.，]+|[\uD800-\uDBFF])$/, '') + '…';
}

// Ignore layout spaces around Han text only. Keep the boundary between
// adjacent numeric cells and between words in running English text.
export function quoteKey(text: string) {
  return text
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, '');
}

type MatchesQuote = (text: string) => boolean;

// Web excerpts already have physical paragraph labels. Re-running selectExcerpt
// would number them again and could separate a table row from its header.
// Study descriptions with a sample and outcomes often sit between a
// keyword-rich introduction and commentary. Keep the actual denominator
// and study design available for source review. Never infer an effect here.
const studySample = (s: string) =>
  /\b(?:stud(?:y|ied|ies)|trials?|survey(?:ed)?|research(?:ers)?|compar(?:ed|ison)|enrolled|recruited|participants?)\b/i.test(
    s,
  ) &&
  /\b\d[\d,]*\s+(?:(?:participating|control|eligible|full.time|adult)\s+)?(?:workers|employees|participants|organi[sz]ations|companies|students|subjects|people|respondents|households|patients|schools|teams)\b/i.test(
    s,
  );
const abstractHeading = /^(?:abstract|摘要)(?:\s*$|\n)/im;

function fitWebPassages(
  source: Chunk,
  query: string,
  size: number,
  quoted?: MatchesQuote,
) {
  const parts = evidencePassages(source);
  if (
    parts.length < 2 ||
    parts.some((p) => !/^\[网页 第 [1-9]\d* 段\]\n/.test(p.content))
  )
    return;
  const words = topicWords(query);
  const score = (value: string) => {
    const text = value.normalize('NFKC').toLowerCase();
    return words.filter((word) => text.includes(word)).length;
  };
  const scholarly = abstractHeading.test(source.content);
  const ranked = parts.map((part, index) => ({
    index,
    matches: score(part.text),
    study:
      scholarly &&
      /^(?:Results?|Findings|Conclusions?|结果|结论)\s*[:：]/im.test(part.text)
        ? 3
        : studySample(part.text)
          ? 2
          : abstractHeading.test(part.text)
            ? 1
            : 0,
    quoted: !!quoted?.(part.text),
    // webTableExtract pairs the matching row and header in one passage.
    table: /^同表 \[网页 第 \d+ 段\]$/m.test(part.text),
  }));
  ranked.sort(
    (a, b) =>
      Number(b.quoted) - Number(a.quoted) ||
      Number(b.table) - Number(a.table) ||
      b.study - a.study ||
      b.matches - a.matches,
  );
  const selected = new Set<number>();
  let remaining = size;
  for (const { index, matches, table, quoted, study } of ranked) {
    if (!selected.size && !matches && !table && !quoted && !study) return;
    const cost = parts[index].content.length + (selected.size ? 2 : 0);
    if (cost > remaining) continue;
    selected.add(index);
    remaining -= cost;
  }
  if (!selected.size) return;
  let excerpt = parts
    .filter((_, i) => selected.has(i))
    .map((part) => part.content)
    .join('\n\n');
  // A release often states its date and population in the lead. Fit complete
  // sentences alongside the later result, without splicing them into it.
  if (!selected.has(0) && remaining > 2 && !parts[0].text.includes(' | ')) {
    const lead = parts[0].content
      .slice(0, remaining - 2)
      .match(/^[\s\S]*(?:[。！？]|[.!?](?=\s))/)?.[0];
    if (lead && score(lead)) excerpt = lead + '\n\n' + excerpt;
  }
  // Keep an informative opening when the alternative covers no more of the
  // query. A paired table is the exception: never cut through its data row.
  const opening = clip(source.content, size);
  return ranked.some(
    (p) => (p.table || p.quoted || p.study) && selected.has(p.index),
  ) || score(excerpt) > score(opening)
    ? excerpt
    : opening;
}

function fitEvidence(source: Chunk, size: number, quotes?: string[]) {
  const { content, metadata } = source;
  if (content.length <= size) return content;
  const { query, method, unverified } = metadata;
  const keys = quotes?.map(quoteKey);
  const quoted = keys?.length
    ? (text: string) => {
        const part = quoteKey(text);
        return keys.some((q) => part.includes(q));
      }
    : undefined;
  // Search already ranked these passages, then put them back in page order.
  // A smaller budget needs a fresh ranking, not just the first few pages.
  if (
    typeof query === 'string' &&
    query.trim() &&
    (!method || method === 'native') &&
    !unverified &&
    !pdfNeedsReview(content)
  ) {
    if (
      /^\[PDF 第 [1-9]\d* 页\]\n/.test(content) &&
      !/^\[(?:文件 第 \d+ 块|网页 第 \d+ 段)\]$/m.test(content)
    ) {
      const excerpt = selectExcerpt(content, query, size, quoted);
      if (excerpt) return excerpt;
    } else if (
      !metadata.fileId &&
      isWebUrl(metadata.url) &&
      content.startsWith('[网页 第 ')
    ) {
      const excerpt = fitWebPassages(source, query, size, quoted);
      if (excerpt) return excerpt;
    }
  }
  return clip(content, size);
}

// Budgeting complete passages can leave unused space. Expand an excerpt only
// when it preserves the original passages at their physical locations. For a
// reviewed source, spend the extra space on missing verified quotations first.
function extendExcerpt(
  source: Chunk,
  current: string,
  limit: number,
  quotes?: string[],
) {
  if (limit <= current.length) return current;
  if (
    quotes &&
    (!quotes.length ||
      source.metadata.fileId ||
      source.metadata.unverified ||
      pdfNeedsReview(source.content) ||
      (source.metadata.method && source.metadata.method !== 'native'))
  )
    return current;
  const kept = evidencePassages({ ...source, content: current });
  const missing = quotes
    ?.map(quoteKey)
    .filter(
      (quote) => !kept.some((part) => quoteKey(part.text).includes(quote)),
    );
  if (missing && !missing.length) return current;
  const expanded = fitEvidence(source, limit, quotes);
  if (expanded.length <= current.length || expanded.length > limit)
    return current;
  if (!missing && expanded.startsWith(current.replace(/…$/, '')))
    return expanded;
  const parts = evidencePassages({ ...source, content: expanded });
  return kept.every((part) =>
    parts.some((p) => p.content.startsWith(part.content)),
  ) &&
    (!missing ||
      missing.some((quote) =>
        parts.some((part) => quoteKey(part.text).includes(quote)),
      ))
    ? expanded
    : current;
}

// The same disclosure can be hosted by both the exchange and a news site.
// When slots run out, prefer a new record over a mirror. Keep the original
// URL and order of each selected record, including distinct local files.
function evidencePool(
  ranked: Chunk[],
  mode: SearchAgentConfig['mode'],
  { prior, requested }: SelectionOptions,
) {
  const limit = evidenceLimits[mode];
  if (ranked.length <= limit) return ranked;
  const seen = new Set<string>();
  const filings = new Map<string, string[]>();
  const mirrors = new Set<Chunk>();
  // Check originals before copies without changing final source order.
  const ordered = requested?.size
    ? [...ranked].sort(
        (a, b) =>
          Number(requested.has(b.metadata.url)) -
          Number(requested.has(a.metadata.url)),
      )
    : ranked;
  for (const source of ordered) {
    const { metadata, content } = source;
    if (
      !isWebUrl(metadata.url) ||
      metadata.evidenceRole ||
      metadata.unverified ||
      pdfNeedsReview(content) ||
      content.length < 60
    )
      continue;
    if (seen.has(content) && !requested?.has(metadata.url)) mirrors.add(source);
    seen.add(content);
    if (!metadata.title || !content.startsWith('[PDF 第 ')) continue;
    const earlier = filings.get(metadata.title) ?? [];
    const prefix = content.replace(/…$/, '').trimEnd();
    if (
      !requested?.has(metadata.url) &&
      earlier.some((text) => text.startsWith(prefix))
    )
      mirrors.add(source);
    earlier.push(content);
    filings.set(metadata.title, earlier);
  }
  const spare = Math.max(0, limit - (ranked.length - mirrors.size));
  const deferred = new Set([...mirrors].slice(spare));
  const candidates = ranked.filter((record) => !deferred.has(record));
  // Keep round-robin order within each priority and restore that order for
  // citation IDs. A late original table must not lose the final slot to news.
  const originalQueries = new Set<string>();
  const rankedCandidates = candidates
    .map((record) => {
      const weight = evidenceWeight(record, requested);
      const { query, url } = record.metadata;
      // Repeated filings from one question should not displace the only
      // filing for a different question or an already reviewed observation.
      const first =
        weight === 2 &&
        mode === 'quality' &&
        (prior?.has(url) || (query && !originalQueries.has(query)));
      if (weight === 2 && query) originalQueries.add(query);
      return { record, weight, first: !!first };
    })
    .sort((a, b) => b.weight - a.weight || Number(b.first) - Number(a.first));
  // After protecting original tables, conflicts and attachments, reserve
  // one result per search before taking more results for the same question.
  const represented = new Set<string>();
  const wanted = new Set<Chunk>();
  if (requested?.size) {
    // One native record per supplied document before secondary matches or
    // extra OCR variants. Preserve at least one link in a mixed request.
    const documents = new Map<string, Chunk>();
    const unverified = (record: Chunk) =>
      record.metadata.unverified ||
      record.metadata.method === 'ocr' ||
      pdfNeedsReview(record.content);
    for (const record of candidates) {
      const { url, fileId } = record.metadata;
      if (!fileId && !requested.has(url)) continue;
      const other = documents.get(url);
      if (!other || (unverified(other) && !unverified(record)))
        documents.set(url, record);
    }
    const links = [...requested].filter((url) => documents.has(url));
    for (const record of documents.values()) {
      if (wanted.size === limit - Number(links.length > 0)) break;
      if (record.metadata.fileId) wanted.add(record);
    }
    for (const url of links) {
      if (wanted.size === limit) break;
      wanted.add(documents.get(url)!);
    }
  }
  for (const { record, weight } of rankedCandidates) {
    if (wanted.size === limit) break;
    const query = record.metadata.query;
    if (
      weight < 2 &&
      (!query || represented.has(query)) &&
      !(prior?.has(record.metadata.url) && !pdfNeedsReview(record.content))
    )
      continue;
    wanted.add(record);
    if (query) represented.add(query);
  }
  for (const { record } of rankedCandidates) {
    if (wanted.size === limit) break;
    wanted.add(record);
  }
  return candidates.filter((item) => wanted.has(item));
}

function evidenceWeight({ content, metadata }: Chunk, requested?: Set<string>) {
  if (
    metadata.fileId ||
    metadata.evidenceRole === 'conflict' ||
    requested?.has(metadata.url)
  )
    return 3;
  if (/^\[网页 第 \d+ 段\]\n(?:Abstract|摘要)\n[^\n]{80,}/im.test(content))
    return 2;
  const table =
    /营业收入|经营活动产生的现金流量净额|毛利率|表格 \||cash flows?|gross margin|\|\s*[+-]?[\d,.]+\s*\|/i.test(
      content,
    );
  const filing = /年度报告|季度报告|招股说明书|annual report|20-f|10-k/i.test(
    metadata.title ?? '',
  );
  const original = isWebUrl(metadata.url) && authority(metadata.url);
  if ((filing || original) && table && !pdfNeedsReview(content)) return 2;
  return original ||
    table ||
    abstractHeading.test(content) ||
    studySample(content)
    ? 1
    : 0;
}

// A table with a printed denomination and several numeric rows needs room
// for column headers, preceding units and sometimes a continuation page.
// This is a space reservation, never a finding that the figures are valid.
function budgetTier(
  item: Chunk,
  mode: SearchAgentConfig['mode'],
  options: SelectionOptions,
) {
  const weight = evidenceWeight(item, options.requested);
  if (mode !== 'quality' || weight < 2) return weight;
  if (weight === 3) return 5;
  const { content, metadata } = item;
  if (
    !metadata.unverified &&
    !pdfNeedsReview(content) &&
    (/^\[PDF 第 /.test(content) || /^同表 \[网页 第 /m.test(content)) &&
    /单位[：:]|以(?:千|百万)?(?:美元|港币|人民币)计/u.test(content) &&
    content
      .split('\n')
      .filter(
        (row) =>
          row
            .split(/\s{2,}|\|/)
            .filter((cell) =>
              /^[(（+−-]?\d[\d,]*(?:\.\d+)?[%％)）]?$/.test(cell.trim()),
            ).length >= 2,
      ).length >= 2
  )
    return 4;
  return options.prior?.has(metadata.url) ? 3 : weight;
}

// A document can have both native excerpts and unverified transcriptions.
// Keep their citation indices separate and never blend snippets into either.
function mergeEvidence(batches: Chunk[][], rereads?: Map<Chunk, Set<string>>) {
  type Group = { records: Chunk[]; seen: Set<string> };
  const unique = new Map<string, Group>();
  const keys = batches.map((batch) =>
    batch.flatMap((source) => {
      const content = source.content?.trim();
      const url = source.metadata.url;
      const key = isWebUrl(url)
        ? sourceKey(url)
        : url || source.metadata.fileId || content;
      if (!content || !key) return [];
      let group = unique.get(key);
      if (!group) {
        group = { records: [], seen: new Set() };
        unique.set(key, group);
      }
      for (const part of evidencePassages(source)) {
        if (group.seen.has(part.content)) continue;
        group.seen.add(part.content);
        const existing = group.records.find(
          (r) =>
            pdfNeedsReview(r.content) === part.needsReview &&
            r.metadata.evidenceRole === source.metadata.evidenceRole,
        );
        if (existing) {
          const { query } = source.metadata;
          if (
            rereads &&
            isWebUrl(url) &&
            query &&
            query !== existing.metadata.query
          ) {
            const topics = rereads.get(existing) ?? new Set<string>();
            topics.add(query);
            rereads.set(existing, topics);
          }
          existing.content += '\n\n' + part.content;
          if (existing.metadata.page !== part.page)
            delete existing.metadata.page;
          if (existing.metadata.retrievalHop !== source.metadata.retrievalHop)
            delete existing.metadata.retrievalHop;
          if (existing.metadata.key !== source.metadata.key)
            delete existing.metadata.key;
          delete existing.metadata.chunkIndex;
        } else {
          const metadata = { ...source.metadata };
          if (part.page) metadata.page = part.page;
          group.records.push({ content: part.content, metadata });
        }
      }
      return [key];
    }),
  );
  // Interleave batches so later filings and counter-evidence survive the budget.
  const ordered = new Set<string>();
  for (let i = 0; i < Math.max(0, ...keys.map((row) => row.length)); i++) {
    for (const row of keys) if (row[i]) ordered.add(row[i]);
  }
  return [...ordered].flatMap((key) => unique.get(key)!.records);
}

export function uploadedEvidence(results: Chunk[]) {
  const marked = results.map(({ content, metadata }) => {
    const { page, chunkIndex } = metadata;
    const location =
      Number.isSafeInteger(page) && page > 0
        ? `[PDF 第 ${page} 页]`
        : Number.isSafeInteger(chunkIndex)
          ? `[文件 第 ${chunkIndex + 1} 块]`
          : '';
    return {
      content: [location, content].filter(Boolean).join('\n'),
      metadata: { ...metadata, evidenceType: 'excerpt' },
    };
  });
  return mergeEvidence([marked]);
}

type ReducedRecord = { index: number; before: number; after: number };
type SelectionOptions = {
  // Exact web URLs supplied by the user, never inferred from search hits.
  requested?: Set<string>;
  // Verified quotations from the previous review by URL.
  // These guide ranking only. Never append old text to new sources.
  prior?: Map<string, string[]>;
  onBudget?: (summary: {
    budget: number;
    used: number;
    available: number;
    before: number;
    outsideLimit: number;
    reduced: ReducedRecord[];
  }) => void;
};

export const evidenceLimits = { speed: 12, balanced: 20, quality: 32 };

// A pre-publication copy of a final rule is not necessarily a draft rule.
// Record only how this copy identifies itself, never an inferred legal
// status or effective date. Keep the notice out of the quotable passages.
function publicationNotice(source: Chunk) {
  const { metadata, content } = source;
  if (
    metadata.evidenceType !== 'excerpt' ||
    metadata.unverified ||
    (metadata.method && metadata.method !== 'native') ||
    !/pre[-\s]?publication|official\s+version|\bdraft\b|proposed\s+rule|草案|征求意见稿/i.test(
      content,
    )
  )
    return;
  let heading;
  for (const [index, part] of evidencePassages(source).entries()) {
    if (part.needsReview) continue;
    const page = part.page ? { noticePage: part.page } : {};
    const text = part.text.normalize('NFKC').replace(/\s+/g, ' ');
    const notice = text.match(
      /(?:^|[.!?] )this(?: (?:document|copy|text|version))? is (?:(?:an?|the) )?(pre[- ]?publication (?:(?:internet|online|web) )?(?:version|copy)|not (?:the|an) official version|draft(?=[.,;:]|$| (?:of|rule|version|copy|regulation|document)\b))\b[^.!?]{0,180}/i,
    );
    if (notice) {
      const version = /^pre/i.test(notice[1])
        ? 'pre-publication'
        : /^draft/i.test(notice[1])
          ? 'draft'
          : 'unofficial';
      const unofficial =
        /\bis not (?:the|an) official version\b/i.test(notice[0]) ||
        /\. (?:It|This (?:copy|document|version)) is not (?:the|an) official version\b/i.test(
          text.slice(
            notice.index! + notice[0].length,
            notice.index! + notice[0].length + 60,
          ),
        );
      return {
        version,
        ...(unofficial ? { officialVersion: false } : {}),
        ...page,
      };
    }
    if (
      /(?:^|[。！？] *)(?:本文件|本稿|本办法|本规定|本条例)(?:为|系|是)(?:草案|征求意见稿)(?:[，。；]|$)/.test(
        text,
      )
    )
      return { version: 'draft', ...page };
    if (index || (part.page && part.page !== 1)) continue;
    const opening = part.text.normalize('NFKC').split('\n').slice(0, 18);
    const header = opening.slice(0, 4).map((s) => s.trim());
    if (header.some((s) => /^pre[- ]?publication (?:version|copy)$/i.test(s)))
      heading = { version: 'pre-publication', ...page };
    else if (
      header.some((s) =>
        /^(?:DRAFT(?: RULE| REGULATION)?|(?:[^。，；]{1,68}(?:法|条例|办法|规定|细则|规章|指南)》?\s*)?\((?:草案|征求意见稿)\)》?)$/i.test(
          s,
        ),
      )
    )
      heading = { version: 'draft', ...page };
    else if (
      opening.some((s) =>
        /^ACTION:\s*(?:proposed rule|notice of proposed rulemaking)[.;]?$/i.test(
          s.trim(),
        ),
      )
    )
      heading = { version: 'proposed rule', ...page };
  }
  return heading;
}

export function selectEvidence(
  batches: Chunk[][],
  mode: SearchAgentConfig['mode'],
  { prior, requested, onBudget }: SelectionOptions = {},
) {
  const maxLength = { speed: 3200, balanced: 5600, quality: 8500 }[mode];
  const eligible = batches.map((batch) =>
    batch.filter(
      (item) =>
        item.metadata.evidenceType === 'excerpt' &&
        (isWebUrl(item.metadata.url) ||
          item.metadata.fileId ||
          item.metadata.url?.startsWith('file_id://')) &&
        !unusablePage(item),
    ),
  );
  // A later round may finally find the original bulletin. Prefer it to an
  // exact syndicated copy without sorting the remaining sources by domain.
  const duplicate = createDispatchFilter();
  const explicit = new Set<string>();
  const mirrors = new Set(
    [...new Set(eligible.flat())]
      .filter((item) => isWebUrl(item.metadata.url))
      .sort(
        (a, b) =>
          Number(!!requested?.has(b.metadata.url)) -
            Number(!!requested?.has(a.metadata.url)) ||
          dispatchPriority(b) - dispatchPriority(a),
      )
      .filter((source) => {
        const { url } = source.metadata;
        if (requested?.has(url)) {
          // A tracking alias cannot replace an explicitly read URL.
          if (source.content.trim()) explicit.add(sourceKey(url));
          duplicate(source);
          return false;
        }
        return (
          (explicit.size > 0 && explicit.has(sourceKey(url))) ||
          duplicate(source)
        );
      }),
  );
  const unrelated = unrelatedPages(eligible.flat(), requested, prior);
  const rereads = new Map<Chunk, Set<string>>();
  const ranked = mergeEvidence(
    eligible.map((batch) =>
      batch.filter((item) => !mirrors.has(item) && !unrelated.has(item)),
    ),
    mode === 'quality' ? rereads : undefined,
  ).filter(
    (item, _, records) =>
      requested?.has(item.metadata.url) || !isEmbeddedPreview(item, records),
  );
  const budget = { speed: 14000, balanced: 28000, quality: 48000 }[mode];
  // Reserve space across rounds before distributing the rest. A long
  // early document must not push out a later filing or opposing result.
  const pool = evidencePool(ranked, mode, { prior, requested });
  const reserve = Math.min(800, Math.floor(budget / Math.max(pool.length, 1)));
  const allocation = pool.map(({ content }) =>
    Math.min(reserve, content.length),
  );
  let remaining = budget - allocation.reduce((a, b) => a + b, 0);
  const priority = pool.map((item, index) => ({
    index,
    weight: budgetTier(item, mode, { prior, requested }),
  }));
  // Within each tier, fill short records first and split the rest evenly.
  // An equally ranked filing must not lose its table for being retrieved last.
  // Break rounding ties by URL, without changing the user's citation order.
  const shareEqually = mode === 'quality';
  if (shareEqually)
    priority.sort(
      (a, b) =>
        b.weight - a.weight ||
        pool[a.index].content.length - pool[b.index].content.length ||
        (pool[a.index].metadata.url ?? '').localeCompare(
          pool[b.index].metadata.url ?? '',
        ),
    );
  const tiers = [...new Set(priority.map((p) => p.weight))].sort(
    (a, b) => b - a,
  );
  for (const weight of tiers) {
    if (!remaining) break;
    const peers = priority.filter((p) => p.weight === weight);
    for (const [i, { index }] of peers.entries()) {
      const spare =
        Math.min(maxLength, pool[index].content.length) - allocation[index];
      const share = shareEqually
        ? Math.floor(remaining / (peers.length - i))
        : remaining;
      const extra = Math.min(spare, share);
      allocation[index] += extra;
      remaining -= extra;
    }
  }
  // Rank newly recovered passages against all questions that located them,
  // while leaving the public metadata and citation IDs of the first hit intact.
  const focused = pool.map((source) => {
    const topics = rereads.get(source);
    if (!topics) return source;
    const query = [source.metadata.query, ...topics]
      .join(' ')
      .trim()
      .slice(0, 1200);
    return { ...source, metadata: { ...source.metadata, query } };
  });
  const excerpts = focused.map((source, i) =>
    fitEvidence(source, allocation[i], prior?.get(source.metadata.url)),
  );
  let slack = budget - excerpts.reduce((n, text) => n + text.length, 0);
  for (const { index: i } of priority) {
    if (!slack) break;
    const source = focused[i];
    const quotes = prior?.get(source.metadata.url);
    if (!quotes || excerpts[i].length >= source.content.length) continue;
    const restored = extendExcerpt(
      source,
      excerpts[i],
      Math.min(maxLength, excerpts[i].length + slack),
      quotes,
    );
    slack -= restored.length - excerpts[i].length;
    excerpts[i] = restored;
  }
  if (shareEqually && slack) {
    for (const weight of tiers) {
      const peers = priority.filter(
        ({ index, weight: w }) =>
          w === weight &&
          !prior?.has(pool[index].metadata.url) &&
          excerpts[index].length <
            Math.min(maxLength, pool[index].content.length),
      );
      // Give every peer the same chance to extend its excerpt. Reassign the
      // share of documents for which even a larger budget adds no passage.
      let pending = peers;
      for (
        let pass = 0;
        pass < 2 && pending.length && slack >= pending.length;
        pass++
      ) {
        const extra = Math.floor(slack / pending.length);
        const next = pending.filter(({ index: i }) => {
          const source = focused[i];
          const limit = Math.min(maxLength, excerpts[i].length + extra);
          if (limit <= allocation[i]) return false;
          const expanded = extendExcerpt(source, excerpts[i], limit);
          if (expanded === excerpts[i]) return false;
          slack -= expanded.length - excerpts[i].length;
          excerpts[i] = expanded;
          return expanded.length < Math.min(maxLength, source.content.length);
        });
        if (next.length === pending.length) break;
        pending = next;
      }
    }
  }
  const reduced: ReducedRecord[] = [];
  const selected = pool.map((source, i) => {
    const content = excerpts[i];
    const publicationStatus = publicationNotice(source);
    const metadata = publicationStatus
      ? { ...source.metadata, publicationStatus }
      : source.metadata;
    if (content.length >= source.content.length)
      return publicationStatus ? { content, metadata } : source;
    reduced.push({
      index: i + 1,
      before: source.content.length,
      after: content.length,
    });
    return { content, metadata: { ...metadata, excerptReduced: true } };
  });
  onBudget?.({
    budget,
    used: budget - slack,
    available: slack,
    before: pool.reduce((sum, s) => sum + s.content.length, 0),
    outsideLimit: ranked.length - pool.length,
    reduced,
  });
  return selected;
}

// Fact and figure selection work from passage lists, not the full records.
// Keep provenance available there without forwarding signed URLs or file IDs.
export function passageSource(source: Chunk) {
  const { metadata: m } = source;
  return {
    title: m.title,
    host: isWebUrl(m.url) ? new URL(m.url).hostname : undefined,
    uploaded: m.fileId ? true : undefined,
    publishedDate: m.publishedDate,
    publicationStatus: m.publicationStatus ?? publicationNotice(source),
    pdfPartial: m.pdfPartial,
    pdfExcludedPages: m.pdfExcludedPages,
    excerptReduced: m.excerptReduced,
    retrievalRole: m.evidenceRole,
  };
}

// JSON escaping keeps source text, including fake </result> markers, inside its record.
export function evidenceContext(sources: Chunk[], length?: number) {
  return sources
    .map((source, i) => {
      const { content, metadata: m } = source;
      return JSON.stringify({
        index: i + 1,
        title: m.title,
        url: m.url,
        publishedDate: m.publishedDate,
        publicationStatus: m.publicationStatus ?? publicationNotice(source),
        pdfPartial: m.pdfPartial,
        pdfExcludedPages: m.pdfExcludedPages,
        excerptReduced:
          m.excerptReduced ||
          (length && length < content.length ? true : undefined),
        pdfNeedsReview:
          pdfNeedsReview(content) || m.method === 'vision' || undefined,
        evidenceType: m.evidenceType ?? 'other',
        retrievalRole: m.evidenceRole,
        content: length ? fitEvidence(source, length) : content,
      })
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e');
    })
    .join('\n');
}
