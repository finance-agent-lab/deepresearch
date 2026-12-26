import {
  failedPdfPages,
  sourceNeedsReview,
  webVisualOffset,
} from './pdfEvidence.ts';
import type { PdfSegment } from '@vane/pdf';
import type { Chunk } from '../types';
import {
  inlineMathOrCode,
  isShortMath,
  markdownFences,
  maskMarkdownLiterals,
  scanCitations,
} from './citations.ts';

// Previews have a separate display budget. Prefer a whole sentence, never
// split a grapheme or make a cut-off amount look like a complete reading.
export function sourcePreview(text: string, limit: number) {
  if (text.length <= limit) return text;
  const sample = text.slice(0, limit);
  const ends = [...sample.matchAll(/[。！？\n]|[.!?](?=\s)/gu)];
  const boundary = ends.at(-1)?.index;
  if (boundary !== undefined && boundary >= limit / 3)
    return sample.slice(0, boundary + 1).trimEnd() + '…';
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const end = graphemes.segment(text).containing(limit)?.index ?? limit;
  const prefix = text.slice(0, end);
  return (/[\d.,%％]/.test(text[end] ?? '')
    ? prefix.replace(/[+−\-\d.,，]+$/, '')
    : prefix).trimEnd() + '…';
}

const previewLength = 220;
const pdfLabels: Record<PdfSegment['method'], string> = {
  native: '原生文字',
  vision: '视觉识别待核',
  damaged: '文字层损坏待核',
  ocr: 'OCR 待核',
};

function preview(text: string) {
  return {
    excerpt: sourcePreview(text, previewLength),
    previewOnly: text.length > previewLength,
  };
}

// The decoder supplies each physical page and reading method. A visual
// transcription can disagree with the native layer on that very same page.
function pdfPreview(text: string, spans: PdfSegment[], page?: number) {
  const parts = spans.map((s) => ({
    label:
      spans.length === 1
        ? ''
        : '【' + (page ? '' : '第 ' + s.page + ' 页 · ') + pdfLabels[s.method] + '】',
    body: text.slice(Math.max(0, s.body), s.end).replace(/\s+/g, ' ').trim(),
  }));
  const render = () => parts.map((p) => p.label + p.body).join(' ');
  if (!page || parts.length < 2) return preview(render());

  // Share the tooltip budget between the layers. Keep a short correction
  // intact even when the other layer would fill the entire preview.
  let room = previewLength - (parts.length - 1);
  for (const p of parts) room -= p.label.length;
  if (room < parts.length) return preview(render());
  let remaining = parts.length;
  let previewOnly = false;
  for (const p of [...parts].sort((a, b) => a.body.length - b.body.length)) {
    const limit = Math.floor(room / remaining);
    remaining--;
    if (p.body.length > limit) {
      p.body = sourcePreview(p.body, limit - 1);
      previewOnly = true;
    }
    room -= p.body.length;
  }
  return { excerpt: render(), previewOnly };
}

// Resolve the same numbered record for reading, copying and PDF export.
// Only validated numbers go into the citation tag. Resolve links from the source.
export function sourceReference(source: Chunk | undefined, page?: number) {
  if (!source?.metadata) return;
  const { metadata, content } = source;
  const { url, fileName, publishedDate, evidenceType } = metadata;
  if (typeof url !== 'string') return;
  const uploaded = /^file_id:\/\/.+/i.test(url);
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
  const original = String(
    (uploaded && fileName) || metadata.title || link?.hostname || '上传文件',
  ).replace(/\s+/g, ' ');
  const title = uploaded
    ? /^file_id:\/\//i.test(original) || original === metadata.fileId
      ? '上传文件'
      : original.split(/[\\/]/).pop() || '上传文件'
    : original;
  const kind = uploaded
    ? '上传文件'
    : evidenceType === 'snippet'
      ? '搜索摘要'
      : evidenceType === 'excerpt'
        ? '原文摘录'
        : metadata.dailyPrices
          ? '行情记录'
          : '网页';
  const pages = new Set<number>();
  const text = content || '';
  const literal = uploaded || metadata.plainBody;
  const segments: PdfSegment[] | undefined = literal
    ? undefined
    : metadata.pdfSegments;
  const markers =
    literal || segments ? [] : [...text.matchAll(/\[PDF\s*第\s*(\d+)\s*页\]/gi)];
  // A window can begin in the middle of page N and also carry explicit
  // headings for later pages. Its first page then has no heading of its own.
  const openingPage =
    Number.isSafeInteger(metadata.page) &&
    metadata.page > 0 &&
    (!markers.length || (metadata.revision && markers[0].index > 0))
      ? metadata.page
      : undefined;
  if (openingPage && !segments) pages.add(openingPage);
  for (const s of segments ?? []) pages.add(s.page);
  for (const marker of markers) {
    const n = Number(marker[1]);
    if (Number.isSafeInteger(n) && n > 0) pages.add(n);
  }
  if (
    page !== undefined &&
    (!Number.isSafeInteger(page) || page <= 0 || !pages.has(page))
  )
    return;
  const physical = page ?? (pages.size === 1 ? [...pages][0] : undefined);
  // Changing URL.searchParams can invalidate a signed document URL. Leave
  // application routes and named destinations untouched.
  if (
    link &&
    physical &&
    (!link.hash || /^#(?:page|zoom|view)=/i.test(link.hash))
  ) {
    link.hash = /(?:^#|&)page=\d+(?:&|$)/i.test(link.hash)
      ? link.hash.replace(/([#&]page=)\d+/i, (_, key) => key + physical)
      : 'page=' + physical + (link.hash ? '&' + link.hash.slice(1) : '');
  }
  const markerIndex = markers.findIndex((m) => Number(m[1]) === physical);
  const addressed = segments?.filter((s) => !physical || s.page === physical);
  const body =
    markerIndex < 0
      ? physical && physical === openingPage && markers.length
        ? text.slice(0, markers[0].index)
        : text
      : text.slice(
          markers[markerIndex].index + markers[markerIndex][0].length,
          markers[markerIndex + 1]?.index,
        );
  const excerpt = addressed
    ? pdfPreview(text, addressed, physical)
    : preview(
        body
          .replace(/^\s*\[(?:网页|文件) 第 \d+ [段块]\]/, (tag) =>
            literal ? tag : '',
          )
          .replace(/\s+/g, ' ')
          .trim(),
      );
  const location =
    !literal && !addressed && text.match(/^\s*\[((?:网页|文件) 第 \d+ [段块])\]/)?.[1];
  const methods = new Set(addressed?.map((s) => s.method));
  const visualStart = webVisualOffset(source);
  const visual =
    metadata.method === 'vision' ||
    (visualStart !== undefined && visualStart < text.length) ||
    (!metadata.method && content?.includes('[视觉识别 待核]'));
  const recognition = addressed
    ? (methods.size > 1 || !methods.has('native')) &&
      [...methods].map((method) => pdfLabels[method]).join('、')
    : sourceNeedsReview(source) && (visual ? '视觉识别待核' : '识别文字待核');
  const coverage = metadata.pdfCoverage;
  const failed = failedPdfPages(coverage?.failedPages);
  const detail = [
    kind,
    failed,
    coverage?.partialPage && '第 ' + coverage.partialPage + ' 页未完整解析',
    coverage?.unscannedPages &&
      '第 ' + coverage.unscannedPages.from + ' 页起未扫描',
    metadata.pdfPartial &&
      !failed &&
      !coverage?.partialPage &&
      !coverage?.unscannedPages &&
      '部分页面未完整读取',
    metadata.excerptReduced && '选取原文片段',
    recognition,
    typeof publishedDate === 'string' && publishedDate.slice(0, 10),
    physical
      ? '摘录页 ' + physical
      : pages.size
        ? `摘录页 ${[...pages].slice(0, 8).join('、')}${pages.size > 8 ? '…' : ''}`
        : location,
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    title,
    kind,
    detail,
    href: link?.href,
    host: link?.hostname,
    page: physical,
    ...excerpt,
  };
}

// Collect distinct locations under the original number. A chart-only source
// still appears, while repeated mentions of the same page get one entry.
export function citationIndex() {
  const cited = new Map<number, Set<number>>();
  function remember(id: number, pages: number[] = []) {
    const known = cited.get(id) ?? new Set<number>();
    for (const page of pages) known.add(page);
    cited.set(id, known);
  }
  function references(sources: Chunk[]) {
    return sources.flatMap((source, i) => {
      const pages = cited.get(i + 1);
      if (!pages) return [];
      const [first, ...rest] = pages;
      return [
        {
          id: i + 1,
          ref: sourceReference(source, first),
          additionalPages: rest.map((page) => sourceReference(source, page)),
        },
      ];
    });
  }
  return { remember, references };
}

// Legacy models can embed thinking in the answer field. Never send those
// spans to the renderer, speech engine, clipboard or downloadable documents.
// Match both ends outside literals so an example inside a thought cannot
// close the real tag early. Leave the saved, digest-bound answer untouched.
export function publicAnswerText(raw: string, streaming = false) {
  if (!/<\/?think\b/i.test(raw)) return raw;
  let visible = '';
  let cursor = 0;
  let depth = 0;
  // A pair of currency signs can resemble inline math around a real tag.
  for (const tag of maskMarkdownLiterals(raw, false).matchAll(
    /(?<!\\)<(\/?)think(?=[\s>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi,
  )) {
    if (!tag[1]) {
      if (!depth) visible += raw.slice(cursor, tag.index);
      depth++;
    } else if (depth) {
      depth--;
      if (!depth) cursor = tag.index + tag[0].length;
    }
  }
  if (!depth) {
    const answer = visible + raw.slice(cursor);
    return !streaming && cursor && !answer.trim()
      ? '> 模型未返回可展示的正文。'
      : answer;
  }
  return streaming
    ? visible
    : visible + '\n\n> 思考标签未闭合，后续内容无法安全展示。';
}

function escapeReportHtml(text: string) {
  if (!text.includes('<')) return text;
  const prose = maskMarkdownLiterals(text);
  return text.replace(
    /<(?=[a-zA-Z!/])(?!https?:\/\/[^<>\s]+>)/gi,
    (mark, index: number) => (prose[index] === '<' ? '&lt;' : mark),
  );
}

// Only prose contains citations. In code, [1, 2] is data, even when split
// across network chunks. Leave the original message intact for verification.
export function prepareAnswerMarkdown(
  raw: string,
  sources: Chunk[],
  streaming: boolean,
  format: 'chat' | 'report' | 'pdf' = 'chat',
) {
  const text = publicAnswerText(raw, streaming).replace(/\r\n?/g, '\n');
  const renderProse = (prose: string) =>
    format === 'chat' ? prose : escapeReportHtml(prose);
  let markdown = '';
  let speech = '';
  let cursor = 0;

  let afterChart = false;
  // Scan the document before splitting on fences. Markdown reference links
  // can be defined after a code block and must retain their original target.
  const citations = sources.length ? scanCitations(text) : [];
  let nextCitation = 0;
  function addProse(end: number, beforeChart = false) {
    let cited = '';
    while (
      nextCitation < citations.length &&
      citations[nextCitation].index < end
    ) {
      const match = citations[nextCitation++];
      const before = text.slice(cursor, match.index);
      speech += before;
      cited += renderProse(before);
      for (const id of match.ids) {
        for (const page of match.pages.length ? match.pages : [undefined]) {
          const attr = page === undefined ? '' : ` page="${page}"`;
          const multi = match.pages.length > 1 ? ' multipage="yes"' : '';
          cited += `<citation sourceid="${id}"${attr}${multi}>${id}</citation>`;
        }
      }
      cursor = match.end;
    }
    const tail = text.slice(cursor, end);
    speech += tail;
    cited += renderProse(tail);
    // Protect TeX before Markdown consumes its backslashes.
    const visual = cited.replace(
      inlineMathOrCode,
      (match, inline, block, display, short) => {
        if (match.startsWith('`') || !isShortMath(short)) return match;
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
    markdown +=
      format === 'pdf'
        ? visual
        : foldAdjacentTables(
            visual,
            afterChart,
            beforeChart,
            format === 'report',
          );
  }

  for (const { index, end, language, body, closed } of markdownFences(text)) {
    const chart = language === 'echart';
    addProse(index, chart);
    afterChart = chart;
    if (chart) {
      markdown +=
        !closed && streaming
          ? '```echart-pending\n...\n```'
          : '```echart\n' + body.trim() + '\n```';
    } else {
      const code = text.slice(index, end);
      markdown += code;
      speech += code;
    }
    cursor = end;
  }
  if (cursor < text.length) addProse(text.length);
  return { markdown, speech };
}

// Adjacency alone does not establish that the chart repeats the table.
// Keep report evidence visible by default, while allowing readers to fold it.
function foldAdjacentTables(
  prose: string,
  afterChart: boolean,
  beforeChart: boolean,
  report: boolean,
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
        (report
          ? '<details open><summary>数据表与说明</summary>\n\n'
          : '<details><summary>展开原表与说明</summary>\n\n') +
        table +
        '\n\n</details>'
      );
    },
  );
}
