import type { Chunk } from '../../types';
import { pdfNeedsReview } from '../../utils/pdfEvidence.ts';
import { isWebUrl } from './researcher/actions/search/evidence.ts';
import {
  authority,
  topicWords,
} from './researcher/actions/search/webQuality.ts';

const words = (s: string) =>
  new Set(
    s
      .normalize('NFKC')
      .toLowerCase()
      .match(/\p{Script=Latin}{3,}/gu) ?? [],
  );
const alphabetic = (s: string) => /^[\p{Script=Latin}\p{M}]+$/u.test(s);

// A result engine may return matches for a single common word while
// ignoring a multi-term query. Restrict this comparison to Latin-script
// pages and check the other queries too. Never use a language mismatch to
// exclude translations, named links, primary filings or selected evidence.
export function unrelatedPages(
  records: Chunk[],
  requested?: Set<string>,
  prior?: Map<string, string[]>,
) {
  const weak = new Set<Chunk>();
  const searches = new Map<string, Set<string>>();
  const all = new Set<string>();
  for (const { metadata: m } of records) {
    const query = m.query;
    if (!query || searches.has(query) || !isWebUrl(m.url) || m.fileId) continue;
    const terms = topicWords(query);
    if (!terms.every(alphabetic)) continue;
    const tokens = words(terms.join(' '));
    searches.set(query, tokens);
    for (const token of tokens) all.add(token);
  }
  if (all.size < 4) return weak;
  let strong = 0;
  for (const record of records) {
    const { content, metadata: m } = record;
    const query = searches.get(m.query);
    if (
      !query ||
      query.size < 4 ||
      !isWebUrl(m.url) ||
      m.fileId ||
      m.unverified ||
      m.evidenceRole ||
      m.method === 'vision' ||
      m.method === 'ocr' ||
      requested?.has(m.url) ||
      prior?.has(m.url) ||
      authority(m.url) ||
      content.includes('[PDF 第 ') ||
      pdfNeedsReview(content)
    )
      continue;
    const text =
      (m.title ?? '') + '\n' + content.replace(/^\[网页 第 \d+ 段\]$/gm, '');
    if (text.length < 180 || /[^\p{Script=Latin}\P{L}]/u.test(text)) continue;
    const page = words(text);
    const hits = [...page].filter((word) => all.has(word));
    const direct = hits.filter((word) => query.has(word)).length;
    if (direct >= 2) strong++;
    if (!direct && hits.length < 2) weak.add(record);
  }
  // A lack of matches across the whole search may reflect alternate
  // spellings or translations. Do not suppress the only available leads.
  return strong >= 2 ? weak : new Set<Chunk>();
}
