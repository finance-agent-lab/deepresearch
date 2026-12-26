import { createHash } from 'node:crypto';
import type { PdfSegment } from '@vane/pdf';
import type { Chunk } from '../../types';
import type { SearchAgentConfig } from './types';
import type { ReportBudget } from './reportBudget.ts';
import {
  evidenceTokens,
  quoteKey,
  passageSource,
} from './evidence.ts';
import { distributedRank, windowReviewer, type WindowFocus } from './windowReview.ts';
import { traceEvent } from '../../trace.ts';
import {
  locationMarkers,
  csvLayout,
  observationEdges,
  precedingContext,
  sourceBoundaries,
  tableRuns,
  trailingObservation,
  unbrokenObservation,
} from './sourceBoundaries.ts';
import {
  evidencePassages,
  literalNeedsReview,
  pdfNeedsReview,
  webVisualOffset,
} from '../../utils/pdfEvidence.ts';

function fingerprint(s: Chunk) {
  const m = s.metadata;
  return createHash('sha256')
    .update(
      JSON.stringify([
        m.url,
        m.fileId,
        m.page,
        m.chunkIndex,
        m.retrievalMethod,
        m.truncated,
        m.pdfExcludedPages,
        m.method,
        m.plainBody,
        m.revision,
        m.evidenceType,
        m.publishedDate,
        m.pdfPartial,
        m.unverified,
        m.needsReview,
        m.publicationStatus,
        m.start,
        m.end,
        ...(m.tableFormat === 'csv' || m.firstRecordEnd !== undefined || m.lastRecordStart !== undefined
          ? [m.tableFormat ?? 'row', m.firstRecordEnd, m.lastRecordStart]
          : []),
        ...(m.pdfCoverage ? [m.pdfCoverage] : []),
        ...(m.pdfSegments ? [m.pdfSegments] : []),
        ...(m.webVisualStart !== undefined ? [m.webVisualStart] : []),
        ...(m.tableHeaderEnd !== undefined ? [m.tableHeaderEnd, m.tableEnd] : []),
        ...(m.webParagraph ||
        m.continuesBefore ||
        m.continuesAfter ||
        m.tableStart !== undefined
          ? [m.webParagraph, m.continuesBefore, m.continuesAfter, m.tableStart]
          : []),
      ]),
    )
    .update(s.content)
    .digest('hex');
}
export function originalVersion(s: Chunk): string {
  return s.metadata.revision ?? fingerprint(s);
}

// No paragraph or similarity deduplication. Only identical reads at the same
// address and location are interchangeable. Retain conflicting versions.
export function originalRecords(batches: Chunk[][]) {
  const rows = new Map<string, Chunk>();
  for (const batch of batches)
    for (const s of batch) {
      if (
        s.metadata.evidenceType !== 'excerpt' ||
        (!s.content.trim() && !s.metadata.revision)
      )
        continue;
      const id = fingerprint(s);
      if (!rows.has(id)) rows.set(id, s);
    }
  // Native uploads are stored per physical page. The document-level
  // status declared on the cover must also constrain the remaining pages.
  const notices = new Map<string, unknown>();
  for (const s of rows.values()) {
    if (!s.metadata.fileId) continue;
    const status = passageSource(s).publicationStatus;
    if (status) for (const url of sourceAddresses(s)) notices.set(url, status);
  }
  return [...rows.values()].map((s) => {
    if (!s.metadata.fileId || s.metadata.publicationStatus || !notices.size)
      return s;
    const publicationStatus = sourceAddresses(s)
      .map((key) => notices.get(key))
      .find(Boolean);
    return publicationStatus
      ? { ...s, metadata: { ...s.metadata, publicationStatus } }
      : s;
  });
}

// Matching uses quoteKey. To map its boundaries back into raw text, use
// non-space decomposition lengths. A ligature can expand to several letters,
// and several raw characters can compose to a single normalized character.
// Trimming and collapsing whitespace never changes these counts.
function units(text: string) {
  return text.normalize('NFKD').replace(/\s/gu, '').length;
}
// Starts and ends are each monotone, even for overlapping matches. Map
// them lazily so checking one cached cut never allocates all occurrences.
function rawPosition(text: string, normalized: string, offset: number, left: boolean) {
  const runs = text.matchAll(/.{1,2048}/gsu);
  let previous = 0, target = 0, through = 0, runEnd = 0, index = 0, last = 0;
  return (position: number) => {
    target += units(normalized.slice(previous, position));
    previous = position;
    while (left ? through <= target : through < target) {
      if (index === runEnd) {
        const run = runs.next();
        if (run.done) throw new Error('Incomplete original coverage');
        const block = run.value[0];
        runEnd += block.length;
        const until = through + units(block);
        if (until < target) {
          through = until;
          index = runEnd;
          continue;
        }
      }
      last = index;
      index += text.codePointAt(index)! > 0xffff ? 2 : 1;
      through += units(text.slice(last, index));
    }
    return offset + (left ? last : index);
  };
}

function* quoteRanges(text: string, key: string, offset: number, edgesOnly: boolean): Generator<Span> {
  const normalized = quoteKey(text);
  let start = normalized.indexOf(key);
  if (start < 0) return;
  const base = offset + text.length - text.trimStart().length;
  const direct = normalized === text.trim();
  const left = direct ? (i: number) => base + i : rawPosition(text, normalized, offset, true);
  const right = direct ? (i: number) => base + i : rawPosition(text, normalized, offset, false);
  let end = start + key.length;
  if (edgesOnly) {
    yield { start: left(start), end: right(end) };
    const last = normalized.lastIndexOf(key);
    if (last > start) yield { start: left(last), end: right(last + key.length) };
    return;
  }
  // No safe cut exists between overlapping occurrences. Keep a single
  // interval even for a long run of identical digits. Adjacent hits can split.
  for (let i = normalized.indexOf(key, start + 1); i >= 0; i = normalized.indexOf(key, i + 1)) {
    if (i >= end) {
      yield { start: left(start), end: right(end) };
      start = i;
    }
    end = i + key.length;
  }
  yield { start: left(start), end: right(end) };
}

// A page can have both a native layer and a visual transcript. A window
// can also begin midway through one page, before its first inline marker.
function* scopedQuoteRanges(
  source: Chunk,
  quote: string,
  page?: number,
  markers?: ReturnType<typeof locationMarkers>,
  edgesOnly = false,
): Generator<Span> {
  const { content, metadata } = source;
  const key = quoteKey(quote);
  if (!key) return;
  const segments: PdfSegment[] | undefined = metadata.pdfSegments;
  if (segments) {
    for (const item of segments) {
      if (page && item.page !== page) continue;
      const from = Math.max(0, item.body);
      yield* quoteRanges(content.slice(from, item.end), key, from, edgesOnly);
    }
    return;
  }
  if (!page) {
    yield* quoteRanges(content, key, 0, edgesOnly);
    return;
  }
  const labels =
    markers ??
    (metadata.retrievalMethod === 'original' || metadata.plainBody
      ? []
      : locationMarkers(content));
  if (metadata.page === page && (!labels.length || labels[0].index > 0))
    yield* quoteRanges(content.slice(0, labels[0]?.index), key, 0, edgesOnly);
  for (const [i, label] of labels.entries()) {
    if (Number(label[1]) !== page) continue;
    const from = label.index + label[0].length;
    yield* quoteRanges(content.slice(from, labels[i + 1]?.index), key, from, edgesOnly);
  }
}

function scopedQuotes(source: Chunk, quote: string, page?: number): Span[] {
  return [...scopedQuoteRanges(source, quote, page, undefined, true)];
}

// Used only within one immutable original. Distinct page addresses must
// remain independent even when their row labels and figures are identical.
function uniqueQuotes(anchors: EvidenceAnchor[]) {
  const refs = new Map<string, EvidenceAnchor>();
  for (const anchor of anchors) {
    const key = (anchor.page ?? 0) + ':' + quoteKey(anchor.quote);
    const prior = refs.get(key);
    if (!prior || prior.quote.length < anchor.quote.length) refs.set(key, anchor);
  }
  return [...refs.values()];
}

// Start and body can be negative on a continuation. Rebuild the complete
// index from the same immutable source on both split and reassembly.
function segmentWindow(segments: PdfSegment[], start: number, end: number) {
  let low = 0, high = segments.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (segments[mid].end <= start) low = mid + 1;
    else high = mid;
  }
  const local: PdfSegment[] = [];
  for (let i = low; i < segments.length && segments[i].start < end; i++) {
    const item = segments[i];
    local.push({
      ...item,
      start: item.start - start,
      body: item.body - start,
      end: Math.min(item.end, end) - start,
    });
  }
  return local;
}

function originalCsv(s: Chunk) {
  if (s.metadata.tableFormat === 'csv' && !s.metadata.revision)
    return csvLayout(s.content);
}

// Offsets in the immutable parser output. Never synthesize a joined quote.
// A reading batch can be smaller than the final synthesis window.
export function partitionOriginal(
  s: Chunk,
  budget: ReportBudget,
  limit: number,
  anchors: EvidenceAnchor[] = [],
  hardLimit = limit,
) {
  const csv = originalCsv(s);
  if (evidenceTokens([s], budget) <= limit) return [s];
  const parts: Chunk[] = [];
  const revision = fingerprint(s);
  const publicationStatus = passageSource(s).publicationStatus;
  // Page numbers are parser addresses. Never infer a printed page from body text.
  const literal =
    s.metadata.retrievalMethod === 'original' || s.metadata.plainBody;
  const segments: PdfSegment[] | undefined = s.metadata.pdfSegments;
  const boundaries = sourceBoundaries(s.content, !!literal, segments, csv?.offsets);
  const { markers } = boundaries;
  const ranges: Span[] = [...boundaries.protectedRanges];
  for (const { quote, page } of uniqueQuotes(anchors)) {
    for (const range of scopedQuoteRanges(s, quote, page, markers)) {
      ranges.push({
        start: boundaries.left(range.start),
        end: boundaries.right(range.end),
      });
    }
  }
  // Overlapping quotes form an indivisible interval. Adjacent quotes can
  // still be separated. Index the intervals once before recursive splitting.
  const intact: Span[] = [];
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    const prior = intact.at(-1);
    if (prior && prior.end > range.start) prior.end = Math.max(prior.end, range.end);
    else intact.push({ ...range });
  }
  const tables = csv?.tables ?? boundaries.tables;
  const visual = webVisualOffset(s);
  const reviewLiteral = literal && literalNeedsReview(s);
  function scope(start: number, end: number) {
    if (segments) {
      const local = segmentWindow(segments, start, end);
      const head = local[0];
      return {
        pdfSegments: local,
        page: head?.page,
        needsReview: s.metadata.needsReview ||
          (head && head.start <= 0 && head.method !== 'native') || undefined,
      };
    }
    if (literal) {
      const transcript = visual !== undefined && start >= visual;
      return {
        page: s.metadata.page,
        ...(transcript && { method: 'vision' }),
        needsReview: reviewLiteral || transcript || undefined,
      };
    }
    const marker = markers.findLast((m) => m.index <= start);
    return {
      page: marker
        ? marker[1]
          ? Number(marker[1])
          : undefined
        : s.metadata.page,
      webParagraph:
        marker?.[2] && marker.index < start ? Number(marker[2]) : undefined,
      needsReview:
        s.metadata.needsReview ||
        (start && pdfNeedsReview(s.content.slice(marker?.index ?? 0, start))
          ? true
          : undefined),
    };
  }
  function split(start: number, end: number) {
    // Keep every byte of the separator with the appended image reading.
    // A native window must never be joined to a provisional transcript.
    if (visual !== undefined && start < visual && visual < end) {
      split(start, visual);
      split(visual, end);
      return;
    }
    const content = s.content.slice(start, end);
    const table = tables.find((t) => t.start < start && start < t.end);
    const part = {
      content,
      metadata: {
        ...s.metadata,
        start,
        end,
        revision,
        ...(publicationStatus && { publicationStatus }),
        excerptReduced: true,
        continuesBefore:
          (start !== visual && boundaries.continued(start)) || undefined,
        continuesAfter:
          (end !== visual && boundaries.continued(end)) || undefined,
        tableStart: table?.start,
        ...(table && { tableHeaderEnd: table.headerEnd, tableEnd: table.end }),
        ...boundaries.recordEdges(start, end),
        ...scope(start, end),
      },
    };
    // A window starting in the middle of a visual transcript inherits its
    // warning only until the next parser page. Keep native pages independent.
    if (part.metadata.needsReview && !s.metadata.needsReview && !literal) {
      const boundary = markers.find(
        (marker) => marker.index > start && marker.index < end,
      );
      if (boundary) {
        split(start, boundary.index);
        split(boundary.index, end);
        return;
      }
    }
    if (evidenceTokens([part], budget) <= limit) {
      parts.push(part);
      return;
    }
    let mid = boundaries.cut(start, end);
    // A previously cited quote must remain a contiguous, addressable span.
    let lo = 0, hi = intact.length;
    while (lo < hi) {
      const i = (lo + hi) >>> 1;
      if (intact[i].end <= mid) lo = i + 1;
      else hi = i;
    }
    const range = intact[lo];
    if (range && range.start < mid)
      mid = range.start <= start ? range.end : range.start;
    if (mid <= start || mid >= end) {
      // Several verified quotations can overlap and form one indivisible
      // range bigger than a preferred window. Keep it if the prompt fits.
      if (hardLimit > limit && evidenceTokens([part], budget) <= hardLimit) {
        parts.push(part);
        return;
      }
      throw new Error('Report context exhausted');
    }
    split(start, mid);
    split(mid, end);
  }
  split(0, s.content.length);
  let position = 0;
  for (const part of parts) {
    const { start, end, revision: version } = part.metadata;
    if (
      version !== revision ||
      start !== position ||
      end !== start + part.content.length ||
      !part.content.length ||
      s.content.slice(start, end) !== part.content
    )
      throw new Error('Incomplete original coverage');
    position = end;
  }
  if (position !== s.content.length)
    throw new Error('Incomplete original coverage');
  return parts;
}
export type EvidenceAnchor = {
  source: Chunk;
  quote: string;
  page?: number;
  required: boolean;
};

type MissingContext = {
  revision: string;
  start: number;
  end: number;
  kind: 'before' | 'after' | 'tableHeader';
  boundaryOnly?: true;
};

const windowKey = (m: Chunk['metadata']) =>
  m.revision + ':' + m.start + ':' + m.end;

// A single wide header may extend into several windows. Index only the
// slices of the same immutable reading, including when a lookup has
// removed an intervening slice from the reserve.
function indexedWindows(windows: Chunk[]) {
  const groups = new Map<string, Chunk[]>();
  for (const part of windows) {
    const { revision } = part.metadata;
    if (!revision) continue;
    const group = groups.get(revision) ?? [];
    group.push(part);
    groups.set(revision, group);
  }
  for (const group of groups.values())
    group.sort((a, b) => a.metadata.start - b.metadata.start);
  return groups;
}

function firstOverlap(group: Chunk[], start: number) {
  let lo = 0;
  let hi = group.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (group[mid].metadata.end <= start) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function headerWindows(group: Chunk[], start: number, end: number) {
  const lo = firstOverlap(group, start);
  let stop = lo;
  while (stop < group.length && group[stop].metadata.start < end) stop++;
  return group.slice(lo, stop);
}

function holds(item: Chunk, { page, quote }: EvidenceAnchor) {
  const key = quoteKey(quote);
  return (
    key &&
    (page
      ? evidencePassages(item).some(
          (p) => p.page === page && quoteKey(p.text).includes(key),
        )
      : quoteKey(item.content).includes(key))
  );
}

// Compare the scope on each side of the actual cut. The left window's
// opening page/paragraph can differ from the one containing the cut.
function continuationTail(a: Chunk, b: Chunk) {
  const x = a.metadata,
    y = b.metadata;
  if (
    !x.revision ||
    x.revision !== y.revision ||
    x.end !== y.start ||
    !x.continuesAfter ||
    !y.continuesBefore
  )
    return;
  const literal = x.retrievalMethod === 'original' || x.plainBody;
  const last: PdfSegment | undefined = literal ? undefined : x.pdfSegments?.at(-1);
  const first: PdfSegment | undefined = literal ? undefined : y.pdfSegments?.[0];
  // The parser owns the page and layer at the cut. A continuation can
  // lack an inline label or share a page number with another reading.
  if (last || first) {
    if (!last || !first || last.page !== first.page || last.method !== first.method ||
        x.start + last.start !== y.start + first.start ||
        x.start + last.body !== y.start + first.body) return;
  }
  const { marker, tail } = literal
    ? { marker: undefined, tail: a.content }
    : trailingObservation(a.content, x.pdfSegments);
  const page = last?.page ?? (marker ? Number(marker[1]) || undefined : x.page);
  const paragraph = marker ? Number(marker[2]) || undefined : x.webParagraph;
  const review = !!x.needsReview || (!literal && (x.pdfSegments
    ? x.pdfSegments.at(-1)?.method !== 'native'
    : pdfNeedsReview(tail)));
  if (
    page === (first?.page ?? y.page) &&
    paragraph === y.webParagraph &&
    review === !!y.needsReview
  )
    return tail;
}

// A long field can span sentences and several windows. A CSV field can
// also span physical lines. A window may open in prose and end in a row.
function unbrokenWindow({ content, metadata: m }: Chunk) {
  if (m.pdfSegments?.length > 1) return false;
  return m.firstRecordEnd !== undefined
    ? m.firstRecordEnd >= m.end
    : unbrokenObservation(content);
}

function windowEdges({ content, metadata: m }: Chunk, range: { start: number; end: number }) {
  return observationEdges(
    content, range.start, range.end,
    m.firstRecordEnd === undefined ? undefined : m.firstRecordEnd - m.start,
    m.lastRecordStart === undefined ? undefined : m.lastRecordStart - m.start,
  );
}

// The opening and closing edge tests are monotone within this window.
// A repeated value can require context on both sides, even if the first
// occurrence ends in a complete sentence. The header belongs to a row only.
function observationScope(source: Chunk, ranges: Span[]) {
  const m = source.metadata;
  const segments: PdfSegment[] | undefined = m.pdfSegments;
  const first = ranges[0], last = ranges.at(-1)!;
  // Even without punctuation a different page or a new reading layer
  // ends the preceding observation. Parser boundaries outrank typography.
  return {
    before: (!segments?.length || first.end <= segments[0].end) &&
      windowEdges(source, first).before,
    after: (!segments?.length || last.start >= segments.at(-1)!.body) &&
      windowEdges(source, last).after,
    header: m.tableStart !== undefined && ranges.some(({ start, end }) =>
      m.tableStart <= m.start + start && m.tableEnd >= m.start + end),
  };
}

// Collect the entire connected observation, including segments already
// delivered in a previous pass. Walk each edge at most once per direction.
function observationContext(groups: Map<string, Chunk[]>, related?: Set<Chunk>) {
  const walked = [new Set<Chunk>(), new Set<Chunk>()];
  const headerEnds = new Map<string, number>();
  return (source: Chunk, edge: ReturnType<typeof observationScope>, page?: number) => {
    const m = source.metadata;
    const group = groups.get(m.revision);
    if (!group) return;
    if (related) {
      const origin = firstOverlap(group, m.start);
      if (group[origin] !== source) throw new Error('Incomplete original coverage');
      const walk = (step: -1 | 1) => {
        const visited = walked[step < 0 ? 0 : 1];
        for (let i = origin; group[i + step]; i += step) {
          const next = group[i + step];
          if (visited.has(next)) break;
          const left = Math.min(i, i + step);
          if (continuationTail(group[left], group[left + 1]) === undefined) break;
          visited.add(next);
          related.add(next);
          if (!unbrokenWindow(next)) break;
        }
      };
      if (edge.before && (!page || page === m.page)) walk(-1);
      if (edge.after) walk(1);
    }
    if (!edge.header) return;
    const key = m.revision + ':' + m.tableStart;
    let at = headerEnds.get(key);
    if (at === undefined) {
      let through: number = m.tableStart;
      for (const part of headerWindows(group, through, m.tableHeaderEnd)) {
        if (part.metadata.start > through) break;
        if (part !== source) related?.add(part);
        through = part.metadata.end;
      }
      at = through;
      headerEnds.set(key, at);
    }
    if (at < m.tableHeaderEnd) return at;
  };
}

// A retried request owns a clone of the selected evidence, never the
// original reader or its search capability. Reconstruct open edges using
// just those immutable offsets. An unknown length is a boundary, not a
// fabricated size for a missing slice.
export function retainedContext(sources: Chunk[]) {
  return retainedWindows(sources).quoted;
}

export function retainedWindows(sources: Chunk[]) {
  const groups = indexedWindows(sources);
  const left = new Map<Chunk, number>();
  const right = new Map<Chunk, number>();
  for (const group of groups.values()) {
    for (const [i, item] of group.entries()) {
      if (!item.metadata.continuesBefore) continue;
      const prev = group[i - 1];
      if (prev?.metadata.end !== item.metadata.start)
        left.set(item, item.metadata.start);
      else if (
        left.has(prev) &&
        continuationTail(prev, item) !== undefined &&
        unbrokenWindow(prev)
      )
        left.set(item, left.get(prev)!);
    }
    for (let i = group.length - 1; i >= 0; i--) {
      const item = group[i];
      if (!item.metadata.continuesAfter) continue;
      const next = group[i + 1];
      if (next?.metadata.start !== item.metadata.end)
        right.set(item, item.metadata.end);
      else if (
        right.has(next) &&
        continuationTail(item, next) !== undefined &&
        unbrokenWindow(next)
      )
        right.set(item, right.get(next)!);
    }
  }
  function quoted(
    anchors: EvidenceAnchor[] = [],
    affected?: Set<EvidenceAnchor>,
    related?: Set<Chunk>,
  ) {
    const gaps = new Map<string, MissingContext>();
    const collect = observationContext(groups, related);
    for (const anchor of anchors) {
      const { source, quote, page } = anchor;
      const m = source.metadata;
      const group = groups.get(m.revision);
      if (!group) continue;
      const ranges = scopedQuotes(source, quote, page);
      if (!ranges.length) continue;
      const edge = observationScope(source, ranges);
      const mark = (kind: MissingContext['kind'], at: number) => {
        affected?.add(anchor);
        gaps.set(m.revision + ':' + kind + ':' + at, {
          revision: m.revision,
          kind,
          start: at,
          end: at,
          boundaryOnly: true,
        });
      };
      const missingHeader = collect(source, edge, page);
      if (missingHeader !== undefined) mark('tableHeader', missingHeader);
      if (edge.before && left.has(source) && (!page || page === m.page))
        mark('before', left.get(source)!);
      if (edge.after && right.has(source)) mark('after', right.get(source)!);
    }
    return [...gaps.values()];
  }
  // An independent reader has a complete passage, not a selected quote.
  // Only the passage touching an actual cut may inherit that side's
  // context. The opening table may end before the end of this passage.
  function passage(source: Chunk, first: boolean, last: boolean) {
    const related = new Set<Chunk>();
    const missing: MissingContext['kind'][] = [];
    const m = source.metadata;
    if (m.revision && (first || last)) {
      const edge = {
        before: first && !!m.continuesBefore,
        after: last && !!m.continuesAfter,
        header: first && m.tableStart !== undefined,
      };
      if (edge.before && left.has(source)) missing.push('before');
      if (edge.after && right.has(source)) missing.push('after');
      if (observationContext(groups, related)(source, edge) !== undefined)
        missing.push('tableHeader');
    }
    return {
      related: [...related].sort((a, b) => a.metadata.start - b.metadata.start),
      missing,
    };
  }
  return { quoted, passage };
}

// Every combined reading is a fresh slice from one immutable original.
// Never join across a missing span, version, page or verification boundary.
function combine(
  spans: Chunk[],
  originals: Map<string, Chunk>,
  allowed: (a: Chunk, b: Chunk) => boolean,
  costOf: (item: Chunk) => number,
) {
  const rows: Chunk[] = [];
  for (let i = 0; i < spans.length;) {
    const first = spans[i];
    const original = originals.get(first.metadata.revision);
    let end = i;
    let cost = costOf(first);
    while (
      original &&
      end + 1 < spans.length &&
      continuationTail(spans[end], spans[end + 1]) !== undefined &&
      allowed(spans[end], spans[end + 1])
    ) {
      cost += costOf(spans[++end]);
    }
    if (original && i < end) {
      const last = spans[end].metadata;
      const joined = {
        content: original.content.slice(first.metadata.start, last.end),
        metadata: {
          ...first.metadata,
          ...(original.metadata.pdfSegments && {
            pdfSegments: segmentWindow(
              original.metadata.pdfSegments, first.metadata.start, last.end,
            ),
          }),
          end: last.end,
          lastRecordStart: last.lastRecordStart,
          continuesAfter: last.continuesAfter,
        },
      };
      if (costOf(joined) <= cost) rows.push(joined);
      else for (let j = i; j <= end; j++) rows.push(spans[j]);
    } else rows.push(first);
    i = end + 1;
  }
  return rows;
}

// Keep the actual reading (including its physical location) when a new
// retrieval would otherwise displace it. A changed copy is a different source.
function pinnedParts(pool: Chunk[], anchors: EvidenceAnchor[]) {
  const pins = new Map<
    Chunk,
    {
      required: boolean;
      fixed: boolean;
      atStart: boolean;
      atEnd: boolean;
      anchors: EvidenceAnchor[];
    }
  >();
  if (!anchors.length) return pins;
  const locations = new Map<string, Chunk[]>();
  for (const part of pool) {
    const key = originalVersion(part);
    const group = locations.get(key) ?? [];
    group.push(part);
    locations.set(key, group);
  }
  const seen = new Set<string>();
  const versions = new WeakMap<Chunk, string>();
  for (const anchor of anchors) {
    const { source, required } = anchor;
    const version = versions.get(source) ?? originalVersion(source);
    versions.set(source, version);
    const quote = quoteKey(anchor.quote);
    if (!source.metadata.revision) {
      const key = JSON.stringify([version, anchor.page ?? 0, quote, required]);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    const group = locations.get(version) ?? [];
    const hits = group.filter(
      (item) =>
        (!source.metadata.revision ||
          (item.metadata.start === source.metadata.start &&
            item.metadata.end === source.metadata.end &&
            item.content === source.content)) &&
        holds(item, anchor),
    );
    if (!hits.length && required) throw new Error('Report context exhausted');
    for (const hit of hits) {
      const previous = pins.get(hit);
      const content =
        hit.metadata.continuesBefore || hit.metadata.continuesAfter
          ? quoteKey(hit.content)
          : '';
      const refs = previous?.anchors ?? [];
      refs.push({ ...anchor, source: hit });
      pins.set(hit, {
        required: required || !!previous?.required,
        fixed: !!source.metadata.revision || !!previous?.fixed,
        atStart: !!previous?.atStart || content.startsWith(quote),
        atEnd: !!previous?.atEnd || content.endsWith(quote),
        anchors: refs,
      });
    }
  }
  return pins;
}

// Each reading can represent selected aliases of the same uploaded page.
// Keep the original URL for public documents, including signed destinations.
export function sourceAddresses({ metadata: m }: Chunk): string[] {
  return [
    m.url,
    ...(m.aliases ?? []).map(
      (alias: { fileId: string }) => 'file_id://' + alias.fileId,
    ),
  ];
}

// Reading and synthesis are separate budgets. Do not ask a long-context
// model to survey hundreds of pages in one response just because they fit.
const readingBatchTokens = 24_000;
const recordsPerBatch = 24;
const characters = (rows: Chunk[]) =>
  rows.reduce((n, row) => n + row.content.length, 0);

type Span = { start: number; end: number };
type Coverage = Map<string, Span[]>;
function coordinates(s: Chunk): Span {
  return s.metadata.revision
    ? { start: s.metadata.start, end: s.metadata.end }
    : { start: 0, end: s.content.length };
}

// The reserve can be discontinuous and a selected record can reunite
// several adjacent windows. Compare canonical intervals per version, not
// just total character counts. A duplicated suffix cannot replace a gap.
function coalesce(spans: Span[], allowOverlap = false) {
  spans.sort((a, b) => a.start - b.start);
  const runs: Span[] = [];
  for (const span of spans) {
    const previous = runs.at(-1);
    if (!previous || previous.end < span.start) runs.push({ ...span });
    else {
      if (!allowOverlap && previous.end > span.start)
        throw new Error('Incomplete original coverage');
      previous.end = Math.max(previous.end, span.end);
    }
  }
  return runs;
}

function coverage(parts: Iterable<Chunk>) {
  const result: Coverage = new Map();
  for (const part of parts) {
    const id = originalVersion(part);
    const span = coordinates(part);
    if (
      !Number.isSafeInteger(span.start) ||
      !Number.isSafeInteger(span.end) ||
      span.start < 0 ||
      span.end - span.start !== part.content.length
    )
      throw new Error('Incomplete original coverage');
    const spans = result.get(id) ?? [];
    spans.push(span);
    result.set(id, spans);
  }
  for (const [id, spans] of result) result.set(id, coalesce(spans));
  return result;
}

function checkCoverage(expected: Coverage, parts: Chunk[]) {
  const actual = coverage(parts);
  if (expected.size !== actual.size)
    throw new Error('Incomplete original coverage');
  for (const [id, spans] of expected) {
    const read = actual.get(id);
    if (
      !read ||
      read.length !== spans.length ||
      spans.some((s, i) => s.start !== read[i].start || s.end !== read[i].end)
    )
      throw new Error('Incomplete original coverage');
  }
}

function intersects(spans: Span[], { start, end }: Span) {
  let lo = 0,
    hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (spans[mid].end <= start) lo = mid + 1;
    else hi = mid;
  }
  return lo < spans.length && spans[lo].start < end;
}

// These fields are deliberately independent of the original text version.
const labels = ({ metadata: m }: Chunk) =>
  JSON.stringify([m.title, m.aliases, m.evidenceRole, m.excerptReduced]);

export function originalReader(
  llm: SearchAgentConfig['llm'],
  budget: ReportBudget,
  task: string,
) {
  const review = windowReviewer(llm, task, fingerprint);
  const batchLimit = Math.min(budget.evidenceTokens, readingBatchTokens);
  const pieces = new Map<string, Chunk[]>(),
    originals = new Map<string, Chunk>();
  // A later gap query focuses on a different comparison. It must not
  // silently undo earlier decisive readings that have not yet been cited.
  // Store offsets only. Never reintroduce an old version or absent file.
  const essential: Coverage = new Map();
  function remember(readings: Coverage) {
    for (const [id, ranges] of readings)
      essential.set(
        id,
        coalesce([...(essential.get(id) ?? []), ...ranges], true),
      );
  }
  let reserve: Chunk[] = [];
  let selectedAnchors: EvidenceAnchor[] = [];
  type Table = ReturnType<typeof tableRuns>[number];
  const tables = new Map<string, Map<number, Table>>();
  function tableAt(revision: string, start: number) {
    const original = originals.get(revision);
    if (!original) return;
    let index = tables.get(revision);
    if (!index) {
      index = new Map(tableRuns(original.content, original.metadata.tableFormat).map((t) => [t.start, t]));
      tables.set(revision, index);
    }
    return index.get(start);
  }
  const measured = new WeakMap<Chunk, number>();
  function costOf(record: Chunk) {
    const known = measured.get(record);
    if (known !== undefined) return known;
    const cost = evidenceTokens([record], budget);
    measured.set(record, cost);
    return cost;
  }
  async function choose(
    rows: Chunk[],
    need: WindowFocus,
    space: number,
    force = false,
    anchors: EvidenceAnchor[] = [],
    preferred: string[] = [],
    delivered: Chunk[] = [],
  ) {
    if (space <= 0) {
      if (anchors.some((a) => a.required))
        throw new Error('Report context exhausted');
      reserve = rows;
      return [];
    }
    const total = rows.reduce((sum, s) => sum + costOf(s), 0);
    const keepWhole =
      (!force || !reserve.length) &&
      !anchors.some((a) => a.source.metadata.revision) &&
      total <= space;
    if (
      !rows.length ||
      (keepWhole &&
        total <= batchLimit &&
        rows.length <= recordsPerBatch &&
        rows.every((s) => costOf(s) <= readingBatchTokens / 8))
    ) {
      reserve = [];
      // Whole, short CSVs bypass partitioning but must obey the same
      // record contract. A previously cut field is not a whole CSV.
      for (const row of rows) originalCsv(row);
      if (rows.some((s) => s.metadata.revision)) coverage(rows);
      if (anchors.some((a) => a.required)) pinnedParts(rows, anchors);
      return rows;
    }
    const size = Math.max(1, Math.floor(batchLimit / 8));
    const refsByVersion = new Map<string, EvidenceAnchor[]>();
    for (const anchor of anchors) {
      const key = originalVersion(anchor.source);
      const refs = refsByVersion.get(key) ?? [];
      refs.push(anchor);
      refsByVersion.set(key, refs);
    }
    const reassembled = new Set<Chunk>();
    const pool = rows.flatMap((s) => {
      if (s.metadata.revision) return [s];
      const id = fingerprint(s);
      const anchors = refsByVersion.get(id) ?? [];
      const refs = uniqueQuotes(anchors.filter((r) => !r.source.metadata.revision));
      const cached = pieces.get(id);
      const prior = originals.get(id);
      if (cached && prior && prior !== s && labels(prior) !== labels(s)) {
        // Refresh the visible metadata without relocating an earlier
        // citation. Do not mutate a previously delivered snapshot.
        const updated = cached.map((part) => {
          if (!part.metadata.revision) return s;
          return {
            content: part.content,
            metadata: {
              ...part.metadata,
              title: s.metadata.title,
              aliases: s.metadata.aliases,
              evidenceRole: s.metadata.evidenceRole,
            },
          };
        });
        pieces.set(id, updated);
        originals.set(id, s);
      }
      const previous = pieces.get(id);
      // The same original may have fit whole in an intermediate selection.
      // A cached split must not silently bisect a newly protected quotation.
      if (
        !previous ||
        refs.some(({ quote, page }) => {
          if (previous.length < 2) return false;
          let part = 0;
          for (const { start, end } of scopedQuoteRanges(s, quote, page)) {
            while (part < previous.length && previous[part].metadata.end <= start) part++;
            if (part === previous.length || previous[part].metadata.end < end) return true;
          }
          return false;
        })
      ) {
        // The eighth-of-context window is a target. Long labels, URLs or
        // verbatim anchors can themselves exceed it. Never split indefinitely
        // to try to shrink metadata shared by every piece.
        let limit = size;
        if (costOf(s) > size) {
          const label = {
            ...s,
            metadata: {
              ...s.metadata,
              // Each slice carries only the overlapping page spans. Charging
              // the full document index here can inflate a single window
              // beyond the reading batch budget on a long PDF.
              ...(s.metadata.pdfSegments && {
                pdfSegments: s.metadata.pdfSegments.slice(-1),
              }),
              start: s.content.length,
              end: s.content.length,
              revision: id,
              excerptReduced: true,
            },
          };
          const floor =
            evidenceTokens([{ ...label, content: '' }], budget) + 128;
          const longest = refs.reduce(
            (n, r) =>
              Math.max(
                n,
                evidenceTokens([{ ...label, content: r.quote }], budget) + 32,
              ),
            0,
          );
          limit = Math.min(
            budget.evidenceTokens,
            Math.max(size, floor, longest),
          );
        }
        originals.set(id, s);
        pieces.set(
          id,
          partitionOriginal(s, budget, limit, refs, budget.evidenceTokens),
        );
      }
      const parts = pieces.get(id)!;
      const pinned = anchors.filter((a) => a.source.metadata.revision);
      if (!pinned.length) return parts;
      // Reproduce exact boundaries of a previously selected continuous slice.
      const restored = combine(
        parts,
        originals,
        (a) =>
          pinned.some(
            ({ source: { metadata: m } }) =>
              m.start < a.metadata.end && m.end > a.metadata.end,
          ),
        costOf,
      );
      const individual = new Set(parts);
      for (const part of restored)
        if (!individual.has(part)) reassembled.add(part);
      return restored;
    });
    const expected = coverage(rows);
    checkCoverage(expected, pool);
    const pins = pinnedParts(pool, anchors);
    const batches: Chunk[][] = [];
    let used = 0;
    // Selection-only context helps identify an observation straddling a hard
    // cut, even at a batch boundary. It never enters the quotable records.
    const preceding = new Map<Chunk, string>();
    const neighbours = new Map<Chunk, Chunk[]>();
    // An earlier selection can already contain the left half of a row.
    // It may clarify a new reading without entering the candidate pool.
    const deliveredEnds = new Map<string, Chunk>();
    for (const part of delivered) {
      const m = part.metadata;
      if (m.revision && m.continuesAfter) deliveredEnds.set(m.revision + ':' + m.end, part);
    }
    for (const [i, item] of pool.entries()) {
      const previous = pool[i - 1];
      const links: Chunk[] = [];
      let cost = costOf(item);
      let tail = previous && continuationTail(previous, item);
      if (tail !== undefined) {
        links.push(previous);
        neighbours.get(previous)!.push(item);
      } else if (item.metadata.continuesBefore) {
        const prior = deliveredEnds.get(item.metadata.revision + ':' + item.metadata.start);
        if (prior) tail = continuationTail(prior, item);
      }
      if (tail !== undefined) {
        preceding.set(item, precedingContext(tail));
        const withContext = evidenceTokens([item], budget, preceding);
        if (withContext <= budget.evidenceTokens) cost = withContext;
        else preceding.delete(item);
      }
      neighbours.set(item, links);
      if (
        !batches.length ||
        batches.at(-1)!.length >= recordsPerBatch ||
        used + cost > batchLimit
      ) {
        batches.push([]);
        used = 0;
      }
      batches.at(-1)!.push(item);
      used += cost;
    }
    const { ranked, decisive, decisiveQuotes, examined, readings: reviewCount } =
      await review(batches, preceding, need);
    const reviewedCharacters = characters(pool);
    if (examined !== pool.length || reviewedCharacters !== characters(rows))
      throw new Error('Incomplete original coverage');
    // Add only newly judged spans to memory. If a later split moves a
    // boundary, overlapping windows must be kept this round without
    // inflating the original protected range at every subsequent split.
    const windows = indexedWindows(pool);
    const support = new Set<Chunk>();
    if (decisiveQuotes.size) {
      const all = delivered.length ? indexedWindows([...pool, ...delivered]) : windows;
      const collect = observationContext(all, support);
      for (const [item, quotes] of decisiveQuotes) {
        if (!item.metadata.revision) continue;
        for (const quote of quotes) {
          // The reader returns exact raw quotes. The two outer matches
          // determine whether either side or the preceding header is open.
          const first = item.content.indexOf(quote);
          const last = item.content.lastIndexOf(quote);
          if (first < 0) throw new Error('Incomplete original coverage');
          const edge = observationScope(item, [
            { start: first, end: first + quote.length },
            { start: last, end: last + quote.length },
          ]);
          collect(item, edge);
        }
      }
      for (const item of decisive) support.delete(item);
    }
    // Previously delivered records bridge a chain but are not selected
    // or charged again. Their original coordinates remain protected.
    const readings = coverage([...decisive, ...support]);
    for (const item of delivered) support.delete(item);
    let carriedDecisive = 0;
    if (essential.size)
      for (const item of pool) {
        if (decisive.has(item) || support.has(item)) continue;
        const prior = essential.get(originalVersion(item));
        if (prior && intersects(prior, coordinates(item))) {
          decisive.add(item);
          carriedDecisive++;
        }
      }
    if (keepWhole) {
      // Every span was individually reviewed. Preserve the intact original
      // and its numbering when the downstream evidence budget can hold it.
      reserve = [];
      selectedAnchors = anchors;
      remember(readings);
      traceEvent('report.windows', {
        batches: ranked.length,
        examined,
        readings: reviewCount,
        selected: pool.length,
        decisive: decisive.size,
        decisiveContext: support.size,
        carriedDecisive,
        joined: pool.length - rows.length,
        remaining: space - total,
        retainedWhole: true,
        reviewedCharacters,
        retainedCharacters: reviewedCharacters,
        reservedCharacters: 0,
      });
      return rows;
    }
    const allocation = space;
    const mandatory = new Set([...decisive, ...support]);
    for (const [item, pin] of pins) if (pin.required) mandatory.add(item);
    // Charge connected observations as they will actually be presented.
    // A long record may fit once the repeated metadata is removed. Preserve
    // this grouping when other records are added later in the same pass.
    // Only an already delivered slice has immutable window boundaries.
    // Readings from an intact document may share one continuous window.
    const canJoin = (a: Chunk, b: Chunk) => !pins.get(a)?.fixed && !pins.get(b)?.fixed;
    const compact = (items: Chunk[]) => combine(
      items, originals,
      (a, b) => mandatory.has(a) && mandatory.has(b) && canJoin(a, b),
      costOf,
    );
    const packed = compact(pool.filter((item) => mandatory.has(item)));
    const requiredTokens = packed.reduce((sum, item) => sum + costOf(item), 0);
    if (requiredTokens > space) {
      traceEvent('report.windows.capacity', {
        examined, decisive: decisive.size, decisiveContext: support.size,
        carriedDecisive, requiredTokens, remaining: space,
      });
      throw new Error('Report context exhausted');
    }
    space -= requiredTokens;
    const kept = new Set(mandatory);
    const take = (item: Chunk, reserved = 0) => {
      if (kept.has(item)) return true;
      const cost = costOf(item);
      if (space - cost < reserved) return false;
      kept.add(item);
      space -= cost;
      return true;
    };
    const candidates = [...new Set(distributedRank(ranked))];

    // Keep one relevant observation from each requested file or publication
    // before filling the budget with other records. Preserve source order.
    const wanted = new Set(preferred);
    for (const item of kept)
      for (const key of sourceAddresses(item)) wanted.delete(key);
    for (const item of candidates) {
      if (!wanted.size) break;
      const keys = sourceAddresses(item);
      if (keys.some((key) => wanted.has(key)) && take(item))
        for (const key of keys) wanted.delete(key);
    }
    // Support a selected row with its full header and both sides
    // of a hard cut. A pin fixes the citation's offsets, not the visibility
    // of its neighbours. A previously joined slice already includes the
    // flanking windows, so avoid growing it by two more on every audit.
    const deferredContext = new Set<string>();
    const headerReserve = new Map<Table, number>();
    function context(item: Chunk, reserved = 0) {
      const pin = pins.get(item);
      const m = item.metadata;
      const header =
        m.tableStart !== undefined && tableAt(m.revision, m.tableStart);
      // A wide header can cover many slices shared by thousands of rows.
      // Only retry the same header if the reservation has been relaxed.
      if (header && reserved < (headerReserve.get(header) ?? Infinity)) {
        headerReserve.set(header, reserved);
        const group = windows.get(m.revision) ?? [];
        for (const part of headerWindows(group, header.start, header.headerEnd))
          if (!take(part, reserved))
            deferredContext.add(windowKey(part.metadata));
      }
      for (const related of neighbours.get(item) ?? []) {
        const prior = related.metadata.end === item.metadata.start;
        const needed =
          !reassembled.has(item) || (prior ? pin?.atStart : pin?.atEnd);
        if (needed && !take(related, reserved))
          deferredContext.add(windowKey(related.metadata));
      }
    }
    for (const item of [...kept]) context(item);
    // Keep room for new evidence even when many chapters have tentative leads.
    const reserved = budget.evidenceTokens / 3;
    for (const [item, { required }] of pins)
      if (!required && take(item, reserved)) context(item, reserved);
    for (const item of candidates) if (take(item)) context(item);
    // The next lookup may need a different part of a newly opened document.
    reserve = pool.filter((p) => !kept.has(p));
    const selected = combine(
      compact(pool.filter((p) => kept.has(p))),
      originals,
      canJoin,
      costOf,
    );
    if (!force) {
      // A joined window has new coordinates. Rebind the context checks
      // to the exact objects delivered to the next review.
      const current = selected.length === kept.size ? pins : pinnedParts(selected, anchors);
      selectedAnchors = [...current].flatMap(([part, pin]) =>
        current !== pins || kept.has(part) ? pin.anchors : [],
      );
    }
    const remaining = allocation - selected.reduce((n, s) => n + costOf(s), 0);
    if (remaining < 0) throw new Error('Report context exhausted');
    checkCoverage(expected, [...selected, ...reserve]);
    remember(readings);
    traceEvent('report.windows', {
      batches: ranked.length,
      examined,
      readings: reviewCount,
      reviewedCharacters,
      retainedCharacters: characters(selected),
      reservedCharacters: characters(reserve),
      decisive: decisive.size,
      decisiveContext: support.size,
      carriedDecisive,
      pinned: pins.size,
      selected: kept.size,
      joined: kept.size - selected.length,
      deferredContext: reserve.filter((s) =>
        deferredContext.has(windowKey(s.metadata)),
      ).length,
      remainingFragments: selected.filter(
        ({ metadata: m }) => m.continuesBefore || m.continuesAfter,
      ).length,
      // A rejoined excerpt no longer pays for repeated source metadata.
      remaining,
    });
    return selected;
  }

  // A neighbour selected as context may itself become the cited source.
  // Recompute gaps from the entire current reserve, including windows the
  // ranker never requested. Walk through already restored slices until the
  // row/sentence ends, without crossing a location or verification boundary.
  function missingContext(
    anchors: EvidenceAnchor[] = selectedAnchors,
    affected?: Set<EvidenceAnchor>,
  ) {
    if (!anchors.length || !reserve.length) return [];
    const result = new Map<string, MissingContext>();
    const omitted = indexedWindows(reserve);
    const pending = new Set(reserve);
    const indexed = new Set<string>();
    const before = new Map<string, Chunk>();
    const after = new Map<string, Chunk>();
    const checkedHeaders = new Map<Table, boolean>();
    const checkedBefore = new WeakMap<Chunk, boolean>();
    const checkedAfter = new WeakMap<Chunk, boolean>();
    for (const anchor of anchors) {
      const { source, quote, page } = anchor;
      const m = source.metadata;
      const group = omitted.get(m.revision);
      if (!group) continue;
      const original = originals.get(m.revision);
      if (!original || original.content.slice(m.start, m.end) !== source.content)
        continue;
      const ranges = scopedQuotes(source, quote, page);
      if (!ranges.length) continue;
      const edge = observationScope(source, ranges);
      const add = (part: Chunk, kind: MissingContext['kind']) => {
        if (!pending.has(part)) return;
        const { revision, start, end } = part.metadata;
        affected?.add(anchor);
        const key = windowKey(part.metadata);
        if (!result.has(key) || kind === 'tableHeader')
          result.set(key, { revision, start, end, kind });
      };
      const table = edge.header && tableAt(m.revision, m.tableStart);
      if (table) {
        if (!checkedHeaders.has(table)) {
          const headers = headerWindows(group, table.start, table.headerEnd);
          for (const header of headers) add(header, 'tableHeader');
          checkedHeaders.set(table, headers.length > 0);
        } else if (checkedHeaders.get(table)) affected?.add(anchor);
      }
      if (!edge.before && !edge.after) continue;
      if (!indexed.has(m.revision)) {
        // An omitted slice may be a previously joined window. Prefer that
        // exact address to its component parts for restoration and billing.
        for (const part of [...(pieces.get(m.revision) ?? []), ...group]) {
          const { revision, start, end } = part.metadata;
          if (revision !== m.revision || !(end > start)) continue;
          before.set(revision + ':' + end, part);
          after.set(revision + ':' + start, part);
        }
        indexed.add(m.revision);
      }
      // Several measurements can sit in the same long row. Reuse a
      // previously inspected chain, but flag every affected citation.
      const walk = (direction: 'before' | 'after') => {
        const left = direction === 'before';
        const seen = left ? checkedBefore : checkedAfter;
        const chain: Chunk[] = [];
        let current = source;
        let missing = false;
        while (
          left ? current.metadata.continuesBefore : current.metadata.continuesAfter
        ) {
          const part = left
            ? before.get(m.revision + ':' + current.metadata.start)
            : after.get(m.revision + ':' + current.metadata.end);
          if (!part || (!left && page && page !== part.metadata.page)) break;
          const tail = left
            ? continuationTail(part, current)
            : continuationTail(current, part);
          if (tail === undefined) break;
          const known = seen.get(part);
          if (known !== undefined) {
            if (known) affected?.add(anchor);
            missing = known;
            break;
          }
          chain.push(part);
          add(part, direction);
          if (!unbrokenWindow(part)) break;
          current = part;
        }
        for (let i = chain.length - 1; i >= 0; i--) {
          missing ||= pending.has(chain[i]);
          seen.set(chain[i], missing);
        }
      };
      if (edge.before && (!page || page === m.page)) walk('before');
      if (edge.after) walk('after');
    }
    return [...result.values()];
  }

  // Append exact neighbours without rating the same records again or
  // invalidating existing source numbers. Retain anything still too large.
  function restoreContext(missing: readonly MissingContext[], space: number) {
    if (!Number.isFinite(space) || space <= 0 || !missing.length) return [];
    const byId = new Map(reserve.map((s) => [windowKey(s.metadata), s]));
    const restored = new Set<Chunk>();
    for (const entry of missing) {
      const key = windowKey(entry);
      const item = byId.get(key);
      const original = originals.get(entry.revision);
      if (
        !item ||
        !original ||
        restored.has(item) ||
        original.content.slice(entry.start, entry.end) !== item.content
      )
        continue;
      const cost = costOf(item);
      if (cost > space) continue;
      space -= cost;
      restored.add(item);
    }
    reserve = reserve.filter((item) => !restored.has(item));
    return [...restored];
  }

  return {
    async select(
      batches: Chunk[][],
      anchors: EvidenceAnchor[] = [],
      preferred: string[] = [],
      need: WindowFocus = '',
    ) {
      reserve = [];
      selectedAnchors = [];
      const rows = originalRecords(batches);
      const selected = await choose(
        rows,
        need,
        budget.evidenceTokens,
        false,
        anchors,
        preferred,
      );
      const originalCharacters = characters(rows);
      const retainedCharacters = characters(selected);
      const reservedCharacters = characters(reserve);
      if (retainedCharacters + reservedCharacters !== originalCharacters)
        throw new Error('Incomplete original coverage');
      traceEvent('report.evidence.budget', {
        originalCharacters,
        retainedCharacters,
        reservedCharacters,
        tokenBudget: budget.evidenceTokens,
        estimatedTokens: evidenceTokens(selected, budget),
        available: rows.length,
        used: selected.length,
        omittedWindows: reserve.length,
      });
      return selected;
    },
    omitted: () => reserve.length,
    missingContext,
    restoreContext,
    async supplement(
      sources: Chunk[],
      newRows: Chunk[],
      need: WindowFocus,
      space: number,
      preferred: string[] = [],
    ) {
      const exclude = new Set(
        sources.flatMap((s) => [fingerprint(s), s.metadata.revision]),
      );
      // A whole document may be re-fetched even when none of its spans
      // were kept. Its cached spans already cover that exact version.
      const cached = new Set(reserve.map((r) => r.metadata.revision));
      const whole = new Set(
        sources.filter((s) => !s.metadata.revision).map(fingerprint),
      );
      const pool = originalRecords([
        reserve,
        newRows.filter((r) => {
          const id = fingerprint(r);
          return !exclude.has(id) && !cached.has(id);
        }),
      ]).filter(
        (s) => !exclude.has(fingerprint(s)) && !whole.has(s.metadata.revision),
      );
      return choose(pool, need, space, true, [], preferred, sources);
    },
  };
}
