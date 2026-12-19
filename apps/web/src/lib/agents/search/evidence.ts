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
  const boundary = Math.max(head.lastIndexOf('\n'), head.lastIndexOf('。'));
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

// Web excerpts already have physical paragraph labels. Re-running selectExcerpt
// would number them again and could separate a table row from its header.
function fitWebPassages(source: Chunk, query: string, size: number) {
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
  const ranked = parts.map((part, index) => ({
    index,
    matches: score(part.text),
    // webTableExtract pairs the matching row and header in one passage.
    table: /^同表 \[网页 第 \d+ 段\]$/m.test(part.text),
  }));
  ranked.sort(
    (a, b) => Number(b.table) - Number(a.table) || b.matches - a.matches,
  );
  const selected = new Set<number>();
  let remaining = size;
  for (const { index, matches, table } of ranked) {
    if (!selected.size && !matches && !table) return;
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
  return ranked.some((p) => p.table && selected.has(p.index)) ||
    score(excerpt) > score(opening)
    ? excerpt
    : opening;
}

function fitEvidence(source: Chunk, size: number) {
  const { content, metadata } = source;
  if (content.length <= size) return content;
  const { query, method, unverified } = metadata;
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
      const excerpt = selectExcerpt(content, query, size);
      if (excerpt) return excerpt;
    } else if (
      !metadata.fileId &&
      isWebUrl(metadata.url) &&
      content.startsWith('[网页 第 ')
    ) {
      const excerpt = fitWebPassages(source, query, size);
      if (excerpt) return excerpt;
    }
  }
  return clip(content, size);
}

// The same disclosure can be hosted by both the exchange and a news site.
// When slots run out, prefer a new record over a mirror. Keep the original
// URL and order of each selected record, including distinct local files.
function evidencePool(ranked: Chunk[], limit: number) {
  if (ranked.length <= limit) return ranked;
  const seen = new Set<string>();
  const filings = new Map<string, string[]>();
  const mirrors = new Set<Chunk>();
  for (const source of ranked) {
    const { metadata, content } = source;
    if (
      !isWebUrl(metadata.url) ||
      metadata.evidenceRole ||
      metadata.unverified ||
      pdfNeedsReview(content) ||
      content.length < 60
    )
      continue;
    if (seen.has(content)) mirrors.add(source);
    seen.add(content);
    if (!metadata.title || !content.startsWith('[PDF 第 ')) continue;
    const earlier = filings.get(metadata.title) ?? [];
    const prefix = content.replace(/…$/, '').trimEnd();
    if (earlier.some((text) => text.startsWith(prefix))) mirrors.add(source);
    earlier.push(content);
    filings.set(metadata.title, earlier);
  }
  const spare = Math.max(0, limit - (ranked.length - mirrors.size));
  const deferred = new Set([...mirrors].slice(spare));
  const candidates = ranked.filter((record) => !deferred.has(record));
  // Keep round-robin order within each priority and restore that order for
  // citation IDs. A late original table must not lose the final slot to news.
  const wanted = new Set(
    candidates
      .map((record) => ({
        record,
        weight: evidenceWeight(record),
      }))
      .sort((a, b) => b.weight - a.weight)
      .slice(0, limit)
      .map(({ record }) => record),
  );
  return candidates.filter((item) => wanted.has(item));
}

function evidenceWeight({ content, metadata }: Chunk) {
  if (metadata.fileId || metadata.evidenceRole === 'conflict') return 3;
  const table =
    /营业收入|经营活动产生的现金流量净额|毛利率|表格 \||cash flows?|gross margin|\|\s*[+-]?[\d,.]+\s*\|/i.test(
      content,
    );
  const filing = /年度报告|季度报告|招股说明书|annual report|20-f|10-k/i.test(
    metadata.title ?? '',
  );
  const original = isWebUrl(metadata.url) && authority(metadata.url);
  if ((filing || original) && table && !pdfNeedsReview(content)) return 2;
  return original || table ? 1 : 0;
}

// A document can have both native excerpts and unverified transcriptions.
// Keep their citation indices separate and never blend snippets into either.
function mergeEvidence(batches: Chunk[][]) {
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

export function selectEvidence(
  batches: Chunk[][],
  mode: SearchAgentConfig['mode'],
) {
  const limit = { speed: 12, balanced: 20, quality: 32 }[mode];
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
  const mirrors = new Set(
    [...new Set(eligible.flat())]
      .filter((item) => isWebUrl(item.metadata.url))
      .sort(
        (a, b) =>
          Number(authority(b.metadata.url)) - Number(authority(a.metadata.url)),
      )
      .filter(duplicate),
  );
  const ranked = mergeEvidence(
    eligible.map((batch) => batch.filter((item) => !mirrors.has(item))),
  );
  const budget = { speed: 14000, balanced: 28000, quality: 48000 }[mode];
  // Reserve space across rounds before distributing the rest. A long
  // early document must not push out a later filing or opposing result.
  const pool = evidencePool(ranked, limit);
  const reserve = Math.min(800, Math.floor(budget / Math.max(pool.length, 1)));
  const allocation = pool.map(({ content }) =>
    Math.min(reserve, content.length),
  );
  let remaining = budget - allocation.reduce((a, b) => a + b, 0);
  const priority = pool.map((item, index) => ({
    index,
    weight: evidenceWeight(item),
  }));
  for (const { index } of priority.sort((a, b) => b.weight - a.weight)) {
    if (!remaining) break;
    const spare =
      Math.min(maxLength, pool[index].content.length) - allocation[index];
    const extra = Math.min(spare, remaining);
    allocation[index] += extra;
    remaining -= extra;
  }
  return pool.map((source, i) => ({
    ...source,
    content: fitEvidence(source, allocation[i]),
  }));
}

// Fact and figure selection work from passage lists, not the full records.
// Keep provenance available there without forwarding signed URLs or file IDs.
export function passageSource({ metadata: m }: Chunk) {
  return {
    title: m.title,
    host: isWebUrl(m.url) ? new URL(m.url).hostname : undefined,
    uploaded: m.fileId ? true : undefined,
    publishedDate: m.publishedDate,
    pdfPartial: m.pdfPartial,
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
        pdfPartial: m.pdfPartial,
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
