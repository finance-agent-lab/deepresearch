import { evidencePassages, pdfNeedsReview } from '../../utils/pdfEvidence.ts';
import { isWebUrl, sourceKey } from './researcher/actions/search/evidence';
import type { ChatTurnMessage, Chunk } from '@/lib/types';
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

export function recentHistory(history: ChatTurnMessage[], remaining = 12000) {
  const selected: ChatTurnMessage[] = [];
  for (const msg of history.slice(-10).reverse()) {
    if (remaining <= 0) break;
    const size = Math.min(remaining, msg.role === 'user' ? 4000 : 3000);
    const content =
      msg.content.length <= size
        ? msg.content
        : msg.content.slice(0, Math.floor(size / 2)) +
          '\n…\n' +
          msg.content.slice(-Math.ceil(size / 2));
    selected.unshift({ role: msg.role, content });
    remaining -= content.length;
  }
  return selected;
}

function clip(text: string, size: number) {
  if (text.length <= size) return text;
  const head = text.slice(0, size - 1);
  const boundary = Math.max(head.lastIndexOf('\n'), head.lastIndexOf('。'));
  if (boundary >= size * 0.65) return head.slice(0, boundary + 1) + '…';
  return head.replace(/(?:[+−-]?[\d,.，]+|[\uD800-\uDBFF])$/, '') + '…';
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
  const ranked = mergeEvidence(
    batches.map((batch) =>
      batch.filter(
        (item) =>
          item.metadata.evidenceType === 'excerpt' &&
          (isWebUrl(item.metadata.url) ||
            item.metadata.fileId ||
            item.metadata.url?.startsWith('file_id://')),
      ),
    ),
  );
  let remaining = { speed: 14000, balanced: 28000, quality: 48000 }[mode];
  const selected: Chunk[] = [];
  for (const source of ranked) {
    if (selected.length >= limit || remaining < 240) break;
    const allowance = Math.max(
      600,
      Math.floor(remaining / Math.min(6, ranked.length - selected.length)),
    );
    const content = clip(
      source.content,
      Math.min(maxLength, allowance, remaining),
    );
    remaining -= content.length;
    selected.push({ ...source, content });
  }
  return selected;
}

// JSON escaping keeps source text, including fake </result> markers, inside its record.
export function evidenceContext(sources: Chunk[], length?: number) {
  return sources
    .map(({ content, metadata: m }, i) =>
      JSON.stringify({
        index: i + 1,
        title: m.title,
        url: m.url,
        publishedDate: m.publishedDate,
        pdfPartial: m.pdfPartial,
        pdfNeedsReview:
          pdfNeedsReview(content) || m.method === 'vision' || undefined,
        evidenceType: m.evidenceType ?? 'other',
        retrievalRole: m.evidenceRole,
        content: length ? clip(content, length) : content,
      })
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e'),
    )
    .join('\n');
}
