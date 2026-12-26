import type { Chunk } from '../types';
import { parseChart } from '../../components/MessageRenderer/EChart/parse.ts';
import {
  citationIndex,
  publicAnswerText,
  sourceReference,
} from './answerMarkdown.ts';
import { markdownFences, replaceCitations } from './citations.ts';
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
export function reportMarkdown(answer: string, sources: Chunk[]) {
  const raw = publicAnswerText(answer);
  if (!sources.length) return raw;
  const { remember, references } = citationIndex();
  for (const { language, body } of markdownFences(raw)) {
    if (language !== 'echart') continue;
    try {
      const ids = JSON.parse(body)?.sourceIndices;
      if (!Array.isArray(ids)) continue;
      const { pages } = parseChart(body.trim(), sources);
      for (const id of ids)
        if (Number.isInteger(id)) remember(id, pages?.get(id));
    } catch {
      // Invalid JSON cannot supply source references.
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
      prefix + [name, label(ref.detail), detail].filter(Boolean).join(' · ')
    );
  });
  return rows.length
    ? article + '\n\n---\n\n## 正文及图表引用资料\n\n' + rows.join('\n') + '\n'
    : article;
}
