import type { Chunk } from '../types';

// Only prose contains citations. In code, [1, 2] is data, even when split
// across network chunks. Leave the original message intact for copy/history.
export function prepareAnswerMarkdown(
  raw: string,
  sources: Chunk[],
  streaming: boolean,
) {
  const text = raw.replace(/\r\n?/g, '\n');
  let markdown = '';
  let speech = '';
  let cursor = 0;
  let fence: { marker: string; language: string; body: number } | undefined;

  function addProse(prose: string) {
    const citations = /`+[^`\n]*`+|\[(\d+(?:\s*,\s*\d+)*)\](?!\()/g;
    speech += prose.replace(citations, (match, ids) => (ids ? '' : match));
    markdown += prose.replace(citations, (match, ids: string | undefined) => {
      if (!ids) return match;
      return ids
        .split(',')
        .map((id) => {
          const index = Number(id.trim());
          const url = sources[index - 1]?.metadata.url;
          if (
            typeof url !== 'string' ||
            !/^(https?:\/\/|file_id:\/\/)/i.test(url)
          )
            return '';
          const href = url
            .replace(/"/g, '%22')
            .replace(/</g, '%3C')
            .replace(/>/g, '%3E');
          return `<citation href="${href}">${index}</citation>`;
        })
        .join('');
    });
  }

  function addCode(end: number, after: number, closed: boolean) {
    if (!fence) return;
    let body = text.slice(fence.body, end);
    // Some models put the language on the first line of a bare fence.
    const standalone =
      !fence.language && /^\s*echarts?[ \t]*(?:\n|$)/i.exec(body);
    if (/^echarts?$/i.test(fence.language) || standalone) {
      if (standalone) body = body.slice(standalone[0].length);
      markdown +=
        !closed && streaming
          ? '```echart-pending\n...\n```'
          : `\`\`\`echart\n${body.trim()}\n\`\`\``;
    } else {
      const code = text.slice(cursor, after);
      markdown += code;
      speech += code;
    }
    cursor = after;
    fence = undefined;
  }

  for (const line of text.matchAll(/^ {0,3}(`{3,}|~{3,})([^\n]*)$/gm)) {
    const start = line.index!;
    const after = start + line[0].length;
    if (!fence) {
      addProse(text.slice(cursor, start));
      cursor = start;
      fence = { marker: line[1], language: line[2].trim(), body: after + 1 };
    } else if (line[1].startsWith(fence.marker) && !line[2].trim()) {
      addCode(start, after, true);
    }
  }
  if (fence) addCode(text.length, text.length, false);
  else addProse(text.slice(cursor));
  return { markdown, speech };
}
