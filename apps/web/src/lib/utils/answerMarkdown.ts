import { pdfNeedsReview } from './pdfEvidence.ts';
import type { Chunk } from '../types';

// Resolve the same numbered record for reading, copying and PDF export.
// Only the index goes through Markdown. URLs and titles stay out of its HTML.
export function sourceReference(source: Chunk | undefined) {
  if (!source?.metadata) return;
  const { metadata, content } = source;
  const { url, fileName, publishedDate, evidenceType } = metadata;
  if (typeof url !== 'string') return;
  const uploaded = /^file_id:\/\/.+/i.test(url) || url === 'File';
  let link: URL | undefined;
  if (!uploaded) {
    if (!/^https?:\/\//i.test(url)) return;
    try {
      link = new URL(url);
      if (link.username || link.password) return;
    } catch {
      return;
    }
  }
  const title = String(
    (uploaded && fileName) || metadata.title || link?.hostname || '上传文件',
  ).replace(/\s+/g, ' ');
  const kind = uploaded
    ? '上传文件'
    : evidenceType === 'snippet'
      ? '搜索摘要'
      : evidenceType === 'excerpt'
        ? '原文摘录'
        : metadata.dailyPrices
          ? '行情记录'
          : '网页';
  const pages = new Set<string>();
  for (const marker of (content || '').matchAll(
    /\[PDF\s*第\s*(\d+)\s*页\]/gi,
  )) {
    pages.add(marker[1]);
    if (pages.size > 8) break;
  }
  const detail = [
    kind,
    metadata.pdfPartial && '部分页面未收录',
    metadata.method === 'vision' || content?.includes('[视觉识别 待核]')
      ? '视觉识别待核'
      : pdfNeedsReview(content) && '识别文字待核',
    typeof publishedDate === 'string' && publishedDate.slice(0, 10),
    pages.size &&
      `摘录页 ${[...pages].slice(0, 8).join('、')}${pages.size > 8 ? '…' : ''}`,
  ]
    .filter(Boolean)
    .join(' · ');
  return { title, kind, detail, href: link?.href, host: link?.hostname };
}

// Only prose contains citations. In code, [1, 2] is data, even when split
// across network chunks. Leave the original message intact for copy/history.
export function prepareAnswerMarkdown(
  raw: string,
  sources: Chunk[],
  streaming: boolean,
  query = '',
) {
  const text = raw.replace(/\r\n?/g, '\n');
  let markdown = '';
  let speech = '';
  let cursor = 0;
  let fence: { marker: string; language: string; body: number } | undefined;

  const inferChart =
    !streaming &&
    !sources.some(
      (s) => s.metadata?.method === 'vision' || pdfNeedsReview(s.content),
    ) &&
    !/纯文字|纯文本|不要(?:生成)?图(?:表)?|无需图表|text only|no charts/i.test(
      query,
    ) &&
    !/^(?: {0,3}(?:`{3,}|~{3,})[ \t]*)?echarts?[ \t]*$/im.test(text);
  let afterChart = false;
  function addProse(prose: string, beforeChart = false) {
    const citations =
      /`+[^`\n]*`+|(?<![!\\])\[(\d+(?:[ \t]*[,，、][ \t]*\d+)*)\](?!\()/g;
    speech += prose.replace(citations, (match, ids) =>
      ids && sources.length ? '' : match,
    );
    // Protect TeX before Markdown consumes backslashes or turns [n] into a citation.
    const protectedText = prose.replace(
      /`+[^\n`]*`+|\\\(([\s\S]{1,3000}?)\\\)|\\\[([\s\S]{1,3000}?)\\\]|\$\$([\s\S]{1,3000}?)\$\$|(?<![\\$])\$(?![\s$])([^$\n]{1,500}?)\$(?![\d$])/g,
      (match, inline, block, display, short) => {
        if (match.startsWith('`') || (short && !/[a-zA-Z\\_^=]/.test(short)))
          return match;
        const tex = inline ?? block ?? display ?? short;
        return (
          '<reportmath mode="' +
          (block || display ? 'block' : 'inline') +
          '" tex="' +
          encodeURIComponent(tex) +
          '"/>'
        );
      },
    );
    const visual = protectedText.replace(
      citations,
      (match, ids: string | undefined) => {
        if (!ids || !sources.length) return match;
        return [...new Set(ids.split(/[,，、]/).map((id) => id.trim()))]
          .map((id) => `<citation sourceid="${id}">${id}</citation>`)
          .join('');
      },
    );
    const rendered = inferChart ? addScenarioChart(visual) : visual;

    markdown += foldAdjacentTables(rendered, afterChart, beforeChart);
  }

  function addCode(end: number, after: number, closed: boolean) {
    if (!fence) return;
    let body = text.slice(fence.body, end);
    // Some models put the language on the first line of a bare fence.
    const standalone =
      !fence.language && /^\s*echarts?[ \t]*(?:\n|$)/i.exec(body);
    afterChart = /^echarts?$/i.test(fence.language) || !!standalone;
    if (afterChart) {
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
      addProse(text.slice(cursor, start), /^echarts?$/i.test(line[2].trim()));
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

// Replace complete forecast grids with a chart whose data tab holds the
// same figures. Preserve assumptions as prose, and leave raw history intact.
function addScenarioChart(prose: string) {
  const lines = prose.split('\n');
  const cells = (line: string) =>
    line
      .trim()
      .slice(1, -1)
      .split('|')
      .map((s) => s.trim().replace(/\*\*/g, ''));
  for (let i = 0; i + 4 < lines.length; i++) {
    if (!/^\s*\|\s*情景\s*\|/.test(lines[i])) continue;
    let end = i + 1;
    while (end < lines.length && /^\s*\|/.test(lines[end])) end++;
    const table = lines.slice(i, end);
    if (
      !table.every((line) => /^\s*\|.*\|\s*$/.test(line)) ||
      table.length < 5 ||
      table.length > 20
    )
      continue;
    const [header, divider, ...rows] = table.map(cells);
    if (
      !divider.every((v) => /^:?-{3,}:?$/.test(v)) ||
      [divider, ...rows].some((r) => r.length !== header.length)
    )
      continue;
    const segments = /^(环节|细分领域|板块)$/.test(header[1]);
    if (!segments && rows.length !== 3) continue;
    const years = header.slice(segments ? 2 : 1);
    const notes = /条件|假设|说明|依据|驱动|备注/.test(years.at(-1) ?? '');
    if (notes && segments) continue;
    if (notes) years.pop();
    if (
      years.length < 2 ||
      years.length > 15 ||
      !years.every(
        (v, j) =>
          /^20\d\dE?$/.test(v) && (!j || parseInt(v) > parseInt(years[j - 1])),
      )
    )
      continue;
    if (
      !['基准', '乐观', '悲观'].every((name) => rows.some((r) => r[0] === name))
    )
      continue;
    const context = lines
      .slice(Math.max(0, i - 5), i)
      .join('\n')
      .replace(/\*\*/g, '');
    if (!/预测|情景模型|情景测算|情景假设/.test(context)) continue;
    const unit = context.match(/单位[为：: ]*([^\s，。；,;]{1,20})/)?.[1];
    const values = rows.map((r) =>
      r.slice(segments ? 2 : 1, years.length + (segments ? 2 : 1)),
    );
    if (
      !values
        .flat()
        .every((v) => /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v))
    )
      continue;
    if (segments) {
      if (
        !unit ||
        !/^[a-zA-Z0-9%％万亿千元人民币年吨个户瓦时兆度美/／]+$/.test(unit)
      )
        continue;
      const panels = segmentViews(years, rows, unit);
      if (!panels) continue;
      const replacement = [
        ...panels,
        '<details><summary>展开分环节完整测算表</summary>',
        '',
        ...table,
        '',
        '</details>',
        '',
      ];
      lines.splice(i, table.length, ...replacement);
      i += replacement.length - 1;
      continue;
    }
    const chart = {
      title: { text: '三种情景预测' + (unit ? '（' + unit + '）' : '') },
      xAxis: { type: 'category', data: years },
      yAxis: { type: 'value', name: unit },
      series: rows.map(([name], j) => ({
        type: 'line',
        name,
        data: values[j].map((v) => Number(v.replaceAll(',', ''))),
      })),
    };
    const commentary = notes
      ? rows.flatMap((row) =>
          row.at(-1)
            ? ['**' + row[0] + header.at(-1) + '**　' + row.at(-1), '']
            : [],
        )
      : [];
    const replacement = [
      '',
      '```echart',
      JSON.stringify(chart),
      '```',
      '',
      ...commentary,
    ];
    lines.splice(i, 5, ...replacement);
    i += replacement.length - 1;
  }
  return lines.join('\n');
}

// When a model also emitted a table, keep all notes accessible without
// displaying two dense blocks back-to-back. Only inspect prose outside fences.
function foldAdjacentTables(
  prose: string,
  afterChart: boolean,
  beforeChart: boolean,
) {
  if (!afterChart && !beforeChart) return prose;
  return prose.replace(
    /^[ \t]*\|[^\n]+\|[ \t]*\n[ \t]*\|[ :|\t-]+\|[ \t]*(?:\n[ \t]*\|[^\n]+\|[ \t]*)+/gm,
    (table, offset: number) => {
      if (
        !(afterChart && !prose.slice(0, offset).trim()) &&
        !(beforeChart && !prose.slice(offset + table.length).trim())
      )
        return table;
      return (
        '<details><summary>展开原表与说明</summary>\n\n' +
        table +
        '\n\n</details>'
      );
    },
  );
}

// A complete scenario × segment × year cube supports two different
// comparisons. Keep all intermediate values in the expandable original.
function segmentViews(years: string[], rows: string[][], unit: string) {
  const scenarios = ['悲观', '基准', '乐观'];
  const names = [...new Set(rows.map((row) => row[1]))];
  if (
    names.length < 2 ||
    names.length > 6 ||
    rows.length !== 3 * names.length ||
    names.some((n) => !n || n.length > 32 || /[<>|`]|合计|总计/.test(n))
  )
    return;
  const cube = scenarios.map((scenario) =>
    names.map(
      (name) =>
        rows
          .find((row) => row[0] === scenario && row[1] === name)
          ?.slice(2)
          .map((n) => Number(n.replaceAll(',', ''))) ?? [],
    ),
  );
  if (cube.flat().some((v) => v.length !== years.length)) return;
  const chart = (title: string, labels: string[], series: object[]) => [
    '',
    '```echart',
    JSON.stringify({
      basis: 'estimate',
      title: { text: title },
      xAxis: { type: 'category', data: labels },
      yAxis: { type: 'value', name: unit },
      series,
    }),
    '```',
    '',
  ];
  const end = years.length - 1;
  const changes = cube[1].map((v) => v[end] - v[0]);
  const spreads = names.map((_, i) => cube[2][i][end] - cube[0][i][end]);
  const largest = (v: number[]) => v.indexOf(Math.max(...v));
  const a = largest(changes),
    b = largest(spreads);
  if (changes[a] <= 0 || spreads[b] <= 0) return;
  const fmt = (v: number) => Number(v.toFixed(8));
  return [
    ...chart(
      '基准情景下各环节的年度变化',
      years,
      names.map((name, i) => ({ name, type: 'line', data: cube[1][i] })),
    ),
    '按表内首尾两年相减，基准情景下 **' +
      names[a] +
      '** 从 ' +
      cube[1][a][0] +
      ' 增至 ' +
      cube[1][a][end] +
      ' ' +
      unit +
      '，增加 ' +
      fmt(changes[a]) +
      ' ' +
      unit +
      '，在各环节中增量最大。判断这一增量有多稳健，还要看相同终点年份在不同情景下的差距。',
    ...chart(
      years[end] + ' 年各环节的情景差异',
      names,
      scenarios.map((name, i) => ({
        name,
        type: 'bar',
        data: cube[i].map((v) => v[end]),
      })),
    ),
    '**' +
      names[b] +
      '** 的乐观值与悲观值相差 ' +
      fmt(spreads[b]) +
      ' ' +
      unit +
      '，是期末情景差距最大的环节。这个差额反映假设变化的影响，不能当作统计置信区间。',
    '',
  ];
}
