import type { Chunk } from '../types';
import { citationIndex, sourceReference } from './answerMarkdown.ts';
import {
  markdownFences,
  maskNonProse,
  replaceCitations,
  scanCitations,
} from './citations.ts';
import { evidencePassages } from './pdfEvidence.ts';
import { statisticalCells } from '../agents/search/statisticalTables.ts';

// Keep paired observations available at the cited reference even if the
// final paragraph discusses only their direction. No free-form page text,
// conversions, inferred year, uploaded content or model-generated numbers.
export function citedStatistics(raw: string, sources: Chunk[]) {
  const details = new Map<number, Set<string>>();
  const mentions = new Map<number, string[]>();
  for (const line of maskNonProse(raw).split('\n')) {
    if (!line.includes('[')) continue;
    for (const { ids } of scanCitations(line)) {
      for (const id of ids) {
        const lines = mentions.get(id) ?? [];
        lines.push(line);
        mentions.set(id, lines);
      }
    }
  }
  for (const [id, lines] of mentions) {
    const source = sources[id - 1];
    const meta = source?.metadata;
    if (
      meta?.evidenceType !== 'excerpt' ||
      meta.unverified ||
      meta.fileId ||
      meta.method === 'vision' ||
      meta.method === 'ocr' ||
      !source.content?.includes('同表 [网页 第 ') ||
      !sourceReference(source)?.href
    )
      continue;
    const rows = new Set<string>();
    for (const part of evidencePassages(source)) {
      const cells = statisticalCells(part);
      const first = cells[0];
      if (
        !first?.year ||
        cells.length > 6 ||
        !/^[\p{L}0-9·-]{2,32}$/u.test(first.segment) ||
        !/^[\p{L}]{1,10}$/u.test(first.unit) ||
        !lines.some((line) => line.includes(first.segment))
      )
        continue;
      const pairs: string[] = [];
      for (let i = 0; i < cells.length; i += 2) {
        const absolute = cells[i];
        const growth = cells[i + 1];
        const [start, end] = (absolute.window ?? '').split('-').map(Number);
        if (
          !start ||
          !end ||
          end < start ||
          !growth?.change ||
          growth.window !== absolute.window ||
          absolute.value.length > 24 ||
          growth.value.length > 16
        )
          break;
        const period = start === end ? end + '月' : start + '—' + end + '月';
        pairs.push(
          period +
            ' ' +
            absolute.value +
            first.unit +
            '（同比 ' +
            growth.value +
            '%）',
        );
      }
      if (pairs.length * 2 === cells.length)
        rows.add(
          '原表摘录 · ' +
            first.year +
            '年' +
            first.segment +
            ' · ' +
            pairs.join('，'),
        );
    }
    if (rows.size && rows.size <= 3) details.set(id, rows);
  }
  return details;
}

// Keep labels and destinations separate. Angle brackets allow parentheses in
// signed URLs, and an escaped pipe keeps table cells intact.
const label = (s: string) =>
  s.replace(/\s+/g, ' ').replace(/[\\\[\]*_`<>!|~]/g, '\\$&');
const link = (name: string, url: string) =>
  '[' + name + '](<' + url.replaceAll('|', '%7C') + '>)';

export function linkedCitation(
  id: number,
  source: Chunk | undefined,
  pages: number[] = [],
) {
  const number = '[' + id + ']';
  const links = (pages.length ? pages : [undefined]).flatMap((page) => {
    const ref = sourceReference(source, page);
    if (!ref?.href) return [];
    return [link(number + (pages.length > 1 ? ' p.' + page : ''), ref.href)];
  });
  return links.join('') || number;
}

// The original response stays in history. Only the exported copy receives
// links. An ID is always the one-based position in the original source block.
export function reportMarkdown(raw: string, sources: Chunk[]) {
  if (!sources.length) return raw;
  const { remember, references } = citationIndex();
  for (const { language, body } of markdownFences(raw)) {
    if (language !== 'echart') continue;
    try {
      const ids = JSON.parse(body)?.sourceIndices;
      if (Array.isArray(ids))
        for (const id of ids) if (Number.isInteger(id)) remember(id);
    } catch {
      // A legacy unparseable code block remains intact in the export.
    }
  }
  const article = replaceCitations(raw, ({ ids, pages, end }, original) => {
    for (const id of ids) remember(id, pages);
    const links = ids.map((id) => linkedCitation(id, sources[id - 1], pages));
    const result = links.some((item) => item.startsWith('[['))
      ? links.join('')
      : original;
    // For a local attachment [1](p.9) must not become a relative link.
    return raw[end] === '(' && !result.endsWith(')') ? result + ' ' : result;
  });

  const stats = citedStatistics(raw, sources);
  const rows = references(sources).map(({ id, ref, additionalPages }) => {
    const prefix = '- **[' + id + ']** ';
    if (!ref) return prefix + '来源待核';
    const name = ref.href ? link(label(ref.title), ref.href) : label(ref.title);
    const detail = additionalPages
      .map((location) => {
        if (!location) return '页码待核';
        const text = '第 ' + location.page + ' 页';
        return location.href ? link(text, location.href) : text;
      })
      .join('、');
    return (
      prefix +
      [
        name,
        label(ref.detail),
        detail,
        ...Array.from(stats.get(id) ?? [], label),
      ]
        .filter(Boolean)
        .join(' · ')
    );
  });
  return rows.length
    ? article + '\n\n---\n\n## 正文及图表引用资料\n\n' + rows.join('\n') + '\n'
    : article;
}
