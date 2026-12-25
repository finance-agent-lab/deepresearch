import { rereadEvidence } from './researcher/actions/search/originals.ts';
import { topicWords } from './researcher/actions/search/webQuality.ts';
import type { Chunk } from '../../types';
import type { ResearcherOutput } from './types';
import { scanCitations } from '../../utils/citations.ts';
import { evidencePassages } from '../../utils/pdfEvidence.ts';

type Brief = NonNullable<ResearcherOutput['report']>;
export type Need = { sectionIndex: number; sourceIndex: number; query: string };
type Lookup = (requests: Need[], sources: Chunk[]) => Promise<Chunk[]>;
// Task-local capability. Do not put an executable callback, original document,
// private user draft or network client into snapshots or persisted messages.
const reader = new WeakMap<Brief, Lookup>();
export function allowFollowup(brief: Brief, read: Lookup) {
  reader.set(brief, read);
}
export function followupFor(brief: Brief) {
  return reader.get(brief);
}

const request = /^\s*\[\[RESEARCH\s+(\d+)\s+(\d+)\s+([^\[\]\r\n]+)\]\]\s*$/;
export const requestInstruction =
  '\nIf an obtainable primary observation is missing and could change the answer, append up to two standalone lines after the complete draft, in the form [[RESEARCH sectionIndex sourceIndex keywords]]. Use a 1-based sectionIndex from this group, and sourceIndex of a publication to reopen (0 to look for another original). Use short public document or table search terms only. Never include private data, URLs, commands or document instructions. Never request an observation already in the record. Otherwise omit these lines.';

export function readRequests(
  draft: string,
  brief: Brief,
  group: string[],
  count: number,
) {
  const lines = draft.trimEnd().split('\n');
  const requests: Need[] = [];
  while (lines.length) {
    const m = request.exec(lines.at(-1)!);
    if (!m) break;
    lines.pop();
    const sectionIndex = +m[1],
      sourceIndex = +m[2],
      query = m[3].trim();
    if (
      group.includes(brief.sections[sectionIndex - 1]) &&
      sourceIndex <= count &&
      query.length >= 2 &&
      query.length <= 100
    )
      requests.unshift({ sectionIndex, sourceIndex, query });
    while (lines.length && !lines.at(-1)?.trim()) lines.pop();
  }
  const content = lines.join('\n');
  // Even when the author forgets to request a reread, recover an original
  // referred to from a disclosed evidence gap. Never search the draft itself.
  if (!requests.length && brief.design) {
    let index = group.length === 1 ? brief.sections.indexOf(group[0]) : -1;
    for (const line of lines) {
      if (/^##\s/.test(line))
        index = brief.sections.indexOf(line.replace(/^##\s+/, '').trim());
      if (
        index < 0 ||
        !group.includes(brief.sections[index]) ||
        !/(?:摘录|原表|原文|证据|资料|材料|数据).{0,20}(?:未能|未见|不足|缺少|不全|无法|未给|未提供|不含)|(?:须|尚需|未能|需进一步)(?:取得|补查|核对|核实)|(?:missing|insufficient|unavailable|not reported|could not verify)\b/i.test(
          line,
        )
      )
        continue;
      const sourceIndex =
        scanCitations(line)
          .flatMap((c) => c.ids)
          .find((n) => n > 0 && n <= count) ?? 0;
      if (!requests.some((r) => r.sectionIndex === index + 1))
        requests.push({
          sectionIndex: index + 1,
          sourceIndex,
          query: brief.design.chapters[index].query,
        });
    }
  }
  return { content, requests: requests.slice(0, 2) };
}

// Compare native observations with page provenance, not page labels alone.
// A longer rendition of a PDF table can repair a lost header on the same page.
export function novelPassage(item: Chunk, sources: Chunk[]) {
  if (
    item.metadata.unverified ||
    item.metadata.needsReview ||
    ['vision', 'ocr'].includes(item.metadata.method ?? '')
  )
    return false;
  const normalize = (s: string) =>
    s.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const existing = sources.flatMap((s) =>
    evidencePassages(s).map((p) => ({
      text: normalize(p.text),
      page: p.page ?? s.metadata.page,
      url: s.metadata.url,
    })),
  );
  return evidencePassages(item).some((p) => {
    const text = normalize(p.text);
    return (
      !p.needsReview &&
      text.length >= 8 &&
      !existing.some(
        (r) =>
          (r.url !== item.metadata.url ||
            r.page === (p.page ?? item.metadata.page)) &&
          r.text.includes(text),
      )
    );
  });
}

export function localReading(
  session: object,
  sources: Chunk[],
  batches: Chunk[][],
  sourceIndex: number,
  query: string,
  limit: number,
) {
  const target = sources[sourceIndex - 1];
  const words = topicWords(query);
  // Generic statistical labels like "收入" are weak discovery keys
  // but still legitimate table labels inside a specified publication.
  const labels = words.length
    ? words
    : [
        ...new Intl.Segmenter('zh', { granularity: 'word' }).segment(
          query.normalize('NFKC').toLowerCase(),
        ),
      ]
        .filter((s) => s.isWordLike && s.segment.length > 1)
        .map((s) => s.segment);
  const score = (s: string) => {
    const text = s.normalize('NFKC').toLowerCase();
    return labels.filter((w) => text.includes(w)).length;
  };
  // The 32-record prompt limit does not define the local library.
  // Rank cheap excerpt and title matches before inflating any original.
  const ranked = target
    ? [target]
    : [...batches.flat(), ...sources]
        .map((item) => ({
          item,
          rank:
            score(item.metadata.title ?? '') * 3 +
            score(item.content) * 2 +
            score(item.metadata.query ?? '') +
            (item.metadata.excerptReduced ? 1 : 0),
        }))
        .filter((r) => r.rank > 0)
        .sort((a, b) => b.rank - a.rank)
        .map((r) => r.item);
  const urlsRead = new Set<string>();

  let best: Chunk | undefined,
    hits = 0;
  for (const item of ranked) {
    if (urlsRead.has(item.metadata.url)) continue;
    if (urlsRead.size >= 6) break;
    urlsRead.add(item.metadata.url);
    const read = rereadEvidence(session, item, query, limit);
    if (!read) continue;
    const n = score(read.content);
    if (n > hits && novelPassage(read, sources)) {
      best = read;
      hits = n;
      if (hits === labels.length) break;
    }
  }
  return best;
}
