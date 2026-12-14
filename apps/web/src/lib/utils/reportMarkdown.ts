import type { Chunk } from '../types';
import { sourceReference } from './answerMarkdown.ts';

// Escape untrusted source labels before placing them in a Markdown link.
const label = (s: string) =>
  s.replace(/\s+/g, ' ').replace(/[\\\[\]*_`<>!|~]/g, '\\$&');

// The raw answer is the durable document. Never serialize presentation HTML,
// infer charts from tables or renumber the original one-based citations.
export function reportMarkdown(raw: string, sources: Chunk[]) {
  const cited = new Set<number>();
  const prose = raw.replace(
    /^ {0,3}(`{3,}|~{3,})[ \t]*([^\n]*)\n([\s\S]*?)^ {0,3}\1[ \t]*$/gm,
    (_, _fence, language: string, body: string) => {
      if (/^echarts?$/i.test(language.trim())) {
        try {
          const ids = JSON.parse(body)?.sourceIndices;
          if (Array.isArray(ids))
            for (const id of ids) if (Number.isInteger(id)) cited.add(id);
        } catch {
          // A legacy unparseable code block remains intact in the export.
        }
      }
      return '\n';
    },
  );
  for (const match of prose.matchAll(
    /`+[^`\n]*`+|(?<![!\\])\[(\d+(?:[ \t]*[,，、][ \t]*\d+)*)\](?!\()/g,
  ))
    if (match[1])
      for (const id of match[1].split(/[,，、]/)) cited.add(Number(id));

  const rows = sources.flatMap((source, i) => {
    if (!cited.has(i + 1)) return [];
    const prefix = '- **[' + (i + 1) + ']** ';
    const ref = sourceReference(source);
    if (!ref) return [prefix + '来源待核'];
    const name = ref.href
      ? '[' + label(ref.title) + '](<' + ref.href + '>)'
      : label(ref.title.split(/[\\/]/).pop() || '上传文件');
    return [prefix + name + ' · ' + label(ref.detail)];
  });
  return rows.length
    ? raw + '\n\n---\n\n## 正文及图表引用资料\n\n' + rows.join('\n') + '\n'
    : raw;
}
