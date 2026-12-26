import type { PdfSegment } from '@vane/pdf';

// Original parser offsets are UTF-16 positions. Never normalize or rebuild
// the input to find boundaries: citations must still address the raw text.
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });
export function precedingContext(tail: string) {
  // Align the preview to whole graphemes. Only the ranker receives it.
  const at =
    graphemes.segment(tail).containing(Math.max(0, tail.length - 180))?.index ??
    0;
  return tail.slice(at);
}

const stop = /[。！？!?]|\.(?=\s|$)/gu;
const separator = /[\t |，、；;]|(?<!\d),(?!\d)/gu;
const locationMarker =
  /^[ \t]*\[(?:PDF 第 (\d+) 页|网页 第 (\d+) 段|文件 第 \d+ 块)\][ \t]*\r?$/gm;
const reviewMarker = /^[ \t]*\[(?:OCR|文字层损坏|视觉识别) 待核\]/gm;
export function locationMarkers(text: string, segments?: PdfSegment[]) {
  const matches = [...text.matchAll(locationMarker)];
  if (!segments) return matches;
  const physical = new Map(segments.map((s) => [s.start, s.page]));
  return matches.filter((m) => physical.get(m.index) === Number(m[1]));
}

// A window may start on one page and end midway through another. Locate
// its trailing observation before comparing it with the next window.
export function trailingObservation(text: string, segments?: PdfSegment[]) {
  const marker = locationMarkers(text, segments).at(-1);
  const last = segments?.at(-1);
  if (last) return { marker, tail: text.slice(Math.max(0, last.body), last.end) };
  const body = marker ? text.slice(marker.index + marker[0].length) : text;
  const label = [...body.matchAll(reviewMarker)].at(-1);
  return { marker, tail: label ? body.slice(label.index) : body };
}

// Check the row or sentence containing the pinned observation, not an
// unrelated fragment at the opposite end of a long window.
export function unbrokenObservation(text: string) {
  return !/[\r\n。！？!?]|\.(?=\s)/u.test(text);
}

export function observationEdges(
  text: string, start: number, end: number,
  firstRecordEnd?: number, lastRecordStart?: number,
) {
  return {
    before: firstRecordEnd === undefined
      ? unbrokenObservation(text.slice(0, start))
      : start < firstRecordEnd,
    after: lastRecordStart === undefined
      ? unbrokenObservation(text.slice(Math.max(0, end - 1)))
      : end > lastRecordStart,
  };
}

// Prefer the nearest complete row to a balanced bisection. Looking only
// in the middle half can cut through a short row with a long field. A row
// that cannot fit by itself will be split on its own next time around.
function nearest(body: string, breaks: RegExp) {
  const middle = body.length / 2;
  let best = 0;
  for (const match of body.matchAll(breaks)) {
    const at = match.index + match[0].length;
    if (at >= body.length) break;
    if (at > 0 && Math.abs(at - middle) < Math.abs(best - middle)) best = at;
    if (at >= middle) break;
  }
  return best;
}

// Physical newlines inside a quoted CSV field are part of the observation.
// Keep offsets into the original bytes as decoded, including a BOM and CRLF.
// Store only boundaries, never materialize or rewrite individual cells.
type Table = { start: number; headerEnd: number; end: number };

export function csvLayout(text: string) {
  const offsets = [0];
  const tables: Table[] = [];
  let active: Table | undefined;
  let width = 0;
  let fields = 1;
  let quoted = false;
  let closed = false;
  let fieldStart = true;
  function record(end: number) {
    const start = offsets.at(-1)!;
    offsets.push(end);
    // A blank record or a change in column count ends the previous
    // table. A single column of prose is not evidence of a table.
    if (fields < 2) active = undefined;
    else if (active && width === fields) {
      if (active.end === active.headerEnd) tables.push(active);
      active.end = end;
    } else active = { start, headerEnd: end, end };
    width = fields;
    fields = 1;
    fieldStart = true;
    closed = false;
  }
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') continue;
      if (text[i + 1] === '"') i++;
      else {
        quoted = false;
        closed = true;
      }
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      record(i + 1);
    } else if (c === ',') {
      fields++;
      closed = false;
      fieldStart = true;
    } else if (fieldStart && c === '"') {
      quoted = true;
      fieldStart = false;
    } else if (c === '"' || closed) {
      throw new Error('Incomplete original coverage');
    } else {
      fieldStart = false;
    }
  }
  if (quoted) throw new Error('Incomplete original coverage');
  if (offsets.at(-1) !== text.length) record(text.length);
  return { offsets, tables };
}

export function csvBoundaries(text: string) {
  return csvLayout(text).offsets;
}

function lowerBound(offsets: number[], value: number) {
  let lo = 0, hi = offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function sourceBoundaries(
  text: string, literal: boolean, segments?: PdfSegment[], records?: number[],
) {
  // A flattened HTML, tab or pipe table uses one physical line per row.
  // Index the intact original once. A slice through a long cell may contain
  // many sentences and no remaining column separators.
  const rowEdges: number[] = [];
  const tables = records ? [] : delimitedTables(text, rowEdges);
  function rowBoundary(at: number) {
    const i = lowerBound(rowEdges, at);
    if (rowEdges[i] === at) return { continued: false };
    if (i % 2) return { continued: true, start: rowEdges[i - 1], end: rowEdges[i] };
  }
  const glyphs = graphemes.segment(text);
  const left = (offset: number) => glyphs.containing(offset)?.index ?? offset;
  function right(offset: number) {
    const part = glyphs.containing(offset);
    return part && part.index < offset
      ? part.index + part.segment.length
      : offset;
  }
  // Keep a generated location/review marker intact and attach it to
  // the first grapheme of the following observation. Literal uploads
  // cannot inject their own physical addresses.
  const markers = literal ? [] : locationMarkers(text, segments);
  const labels = literal || segments ? [] : [...text.matchAll(reviewMarker)];
  const bodies = new Map(segments?.map((s) => [s.start, s.body] as const));
  const protectedRanges = [...markers, ...labels].map((m) => {
    let end = bodies.get(m.index) ?? m.index + m[0].length;
    while (end < text.length && /\s/u.test(text[end])) end++;
    return { start: m.index, end: right(Math.min(end + 1, text.length)) };
  });
  const footer = '\n[PDF 已截断]';
  if (!literal && text.endsWith(footer))
    protectedRanges.push({
      start: left(Math.max(0, text.length - footer.length - 1)),
      end: text.length,
    });
  // A leading location line, possibly followed by a review label, is
  // not a useful row boundary. Choose a split inside the observation.
  protectedRanges.sort((a, b) => a.start - b.start);
  function cut(start: number, end: number) {
    if (records) {
      const center = (start + end) / 2;
      const at = lowerBound(records, center);
      const choices = [records[at - 1], records[at]].filter((n) => n > start && n < end);
      if (choices.length) return choices.sort((a, b) =>
        Math.abs(a - center) - Math.abs(b - center))[0];
      // One record is larger than a window. Keep it connected even
      // across punctuation and physical line breaks inside quoted fields.
    }
    for (const range of protectedRanges) {
      if (range.start > start) break;
      if (range.end > start) start = Math.min(end, range.end);
    }
    const body = text.slice(start, end);
    const middle = Math.floor(body.length / 2);
    // A heading or paragraph is preferable to a line break when it
    // does not turn a balanced split into a succession of tiny pieces.
    const paragraph = nearest(
      body,
      /(?:\r?\n){2,}|\r?\n(?=\[PDF 第 \d+ 页\])/g,
    );
    const at =
      (paragraph > middle / 2 && paragraph < middle * 1.5 && paragraph) ||
      nearest(body, /\r\n|[\r\n]/g) ||
      nearest(body, stop) ||
      nearest(body, separator) ||
      middle;
    const offset = start + at;
    const candidate = left(offset);
    return candidate > start ? candidate : right(offset);
  }
  function continued(at: number) {
    if (records) return records[lowerBound(records, at)] !== at;
    const row = rowBoundary(at);
    if (row) return row.continued;
    return at > 0 &&
      at < text.length &&
      !/[\n\r。！？!?]/u.test(text[at - 1]) &&
      !(text[at - 1] === '.' && /\s/u.test(text[at]));
  }
  function recordEdges(start: number, end: number) {
    if (!records) {
      if (!rowEdges.length) return {};
      const first = rowBoundary(start);
      const last = rowBoundary(end);
      return {
        ...(first?.continued && { firstRecordEnd: first.end }),
        ...(last?.continued && { lastRecordStart: last.start }),
      };
    }
    return {
      firstRecordEnd: records[lowerBound(records, start + 1)],
      lastRecordStart: records[lowerBound(records, end) - 1],
    };
  }
  return { markers, protectedRanges, left, right, cut, continued, recordEdges, tables };
}

// A selected data row can be useless without an earlier header. Retain
// the leading rows of a contiguous delimited table as context, without
// copying a header into the quoted text or across a page break.
export function tableRuns(text: string, format?: 'csv') {
  return format === 'csv' ? csvLayout(text).tables : delimitedTables(text);
}

// A single HTML row can contain a long explanation between its subject
// and value. Preserve row continuity without inventing a table header.
// A lone pipe in prose or a leading indentation tab is insufficient.
function standaloneRow(text: string, separator: string) {
  const line = text.trim();
  if (separator === '\t') return line.includes('\t');
  if (line.startsWith('|') && line.endsWith('|'))
    return line.slice(1, -1).trim().includes('|');
  const first = line.indexOf(' | ');
  return first >= 0 && line.lastIndexOf(' | ') > first;
}

function delimitedTables(text: string, rowEdges?: number[]) {
  const runs: Table[] = [];
  let active: (Table & { separator: string }) | undefined;
  for (const row of text.matchAll(/[^\r\n]+/g)) {
    const separator = ['\t', '|'].find((c) => row[0].includes(c));
    if (!separator) {
      active = undefined;
      continue;
    }
    const end = row.index + row[0].length;
    if (
      active &&
      active.separator === separator &&
      /^(?:\r\n|[\r\n])$/.test(text.slice(active.end, row.index))
    ) {
      if (runs.at(-1) !== active) {
        // Flattened HTML and tabular text can have a group heading followed
        // by the actual periods or units. Preserve both as original context.
        active.headerEnd = end;
        runs.push(active);
        // A structurally complete first row may already be indexed.
        if (rowEdges && rowEdges.at(-1) !== active.end)
          rowEdges.push(active.start, active.end);
      }
      rowEdges?.push(row.index, end);
      active.end = end;
    } else {
      active = { start: row.index, headerEnd: end, end, separator };
      if (rowEdges && standaloneRow(row[0], separator))
        rowEdges.push(row.index, end);
    }
  }
  return runs;
}
