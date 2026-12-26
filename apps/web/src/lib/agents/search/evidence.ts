import { createHash } from 'node:crypto';
import { countTokens } from '../../models/context.ts';
import type { ReportBudget } from './reportBudget.ts';
import { evidencePassages, sourceNeedsReview } from '../../utils/pdfEvidence.ts';
import { isWebUrl } from './researcher/actions/search/evidence.ts';
import type { Chunk } from '../../types';
import type { ActionOutput } from './types';
// Enforce provenance before any excerpt can enter a planner prompt, including
// the case of a public tool returning a file-shaped record.
export function checkedSearchOutput(
  output: ActionOutput,
  tool: string,
  fileIds: string[],
  urls: string[],
) {
  if (
    output.type !== 'search_results' ||
    !Array.isArray(output.results) ||
    !output.results.every((record) => {
      const m = record?.metadata;
      if (!m || typeof record.content !== 'string') return false;
      if (tool !== 'uploads_search')
        return (
          m.fileId === undefined &&
          m.aliases === undefined &&
          isWebUrl(m.url) &&
          (tool !== 'scrape_url' || urls.includes(m.url))
        );
      if (!fileIds.includes(m.fileId) || m.url !== 'file_id://' + m.fileId)
        return false;
      if (m.aliases === undefined) return true;
      const seen = new Set([m.fileId]);
      return (
        Array.isArray(m.aliases) &&
        m.aliases.every((alias: { fileId: string; name: string }) => {
          if (
            !alias ||
            !fileIds.includes(alias.fileId) ||
            seen.has(alias.fileId) ||
            typeof alias.name !== 'string' ||
            !alias.name.trim()
          )
            return false;
          seen.add(alias.fileId);
          return true;
        })
      );
    })
  )
    throw new Error('Invalid research action');
  return output;
}

export function quoteKey(text: string) {
  return text
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, '');
}

export const evidenceLimits = { speed: 12, balanced: 20, quality: 32 };

// A pre-publication copy of a final rule is not necessarily a draft rule.
// Record only how this copy identifies itself, never an inferred legal
// status or effective date. Keep the notice out of the quotable passages.
function publicationNotice(source: Chunk) {
  const { metadata, content } = source;
  if (
    metadata.evidenceType !== 'excerpt' ||
    metadata.unverified ||
    (metadata.method && metadata.method !== 'native') ||
    !/pre[-\s]?publication|official\s+version|\bdraft\b|proposed\s+rule|草案|征求意见稿/i.test(
      content,
    )
  )
    return;
  let heading;
  for (const [index, part] of evidencePassages(source).entries()) {
    if (part.needsReview) continue;
    const page = part.page ? { noticePage: part.page } : {};
    const text = part.text.normalize('NFKC').replace(/\s+/g, ' ');
    const notice = text.match(
      /(?:^|[.!?] )this(?: (?:document|copy|text|version))? is (?:(?:an?|the) )?(pre[- ]?publication (?:(?:internet|online|web) )?(?:version|copy)|not (?:the|an) official version|draft(?=[.,;:]|$| (?:of|rule|version|copy|regulation|document)\b))\b[^.!?]{0,180}/i,
    );
    if (notice) {
      const version = /^pre/i.test(notice[1])
        ? 'pre-publication'
        : /^draft/i.test(notice[1])
          ? 'draft'
          : 'unofficial';
      const unofficial =
        /\bis not (?:the|an) official version\b/i.test(notice[0]) ||
        /\. (?:It|This (?:copy|document|version)) is not (?:the|an) official version\b/i.test(
          text.slice(
            notice.index! + notice[0].length,
            notice.index! + notice[0].length + 60,
          ),
        );
      return {
        version,
        ...(unofficial ? { officialVersion: false } : {}),
        ...page,
      };
    }
    if (
      /(?:^|[。！？] *)(?:本文件|本稿|本办法|本规定|本条例)(?:为|系|是)(?:草案|征求意见稿)(?:[，。；]|$)/.test(
        text,
      )
    )
      return { version: 'draft', ...page };
    if (index || (part.page && part.page !== 1)) continue;
    const opening = part.text.normalize('NFKC').split('\n').slice(0, 18);
    const header = opening.slice(0, 4).map((s) => s.trim());
    if (header.some((s) => /^pre[- ]?publication (?:version|copy)$/i.test(s)))
      heading = { version: 'pre-publication', ...page };
    else if (
      header.some((s) =>
        /^(?:DRAFT(?: RULE| REGULATION)?|(?:[^。，；]{1,68}(?:法|条例|办法|规定|细则|规章|指南)》?\s*)?\((?:草案|征求意见稿)\)》?)$/i.test(
          s,
        ),
      )
    )
      heading = { version: 'draft', ...page };
    else if (
      opening.some((s) =>
        /^ACTION:\s*(?:proposed rule|notice of proposed rulemaking)[.;]?$/i.test(
          s.trim(),
        ),
      )
    )
      heading = { version: 'proposed rule', ...page };
  }
  return heading;
}

// Count JSON escaping, source identifiers, metadata and separators as well
// as prose. Count each record independently so appended citations remain
// within budget without retokenizing all previous sources.
const measured = new WeakMap<ReportBudget, Map<string, number>>();
export function evidenceTokens(
  sources: Chunk[],
  context: ReportBudget,
  preceding?: ReadonlyMap<Chunk, string>,
) {
  // Repeated ranking and supplemental review often reuse the same long
  // filings. Cache only a digest and count, scoped to this live budget.
  let cache = measured.get(context);
  if (!cache) {
    cache = new Map();
    measured.set(context, cache);
  }
  let total = 0;
  for (const source of sources) {
    const record = evidenceContext([source], preceding);
    const key = createHash('sha256').update(record).digest('hex');
    let cost = cache.get(key);
    if (cost === undefined) {
      cost = countTokens(record, context) + 4;
      cache.set(key, cost);
    }
    total += cost;
  }
  return total;
}

// Eligibility for a verified comparison or objection. A draft may still be
// discussed as a draft. Check the actual page/segment separately as well.
export function eligibleObservation(source: Chunk) {
  const m = source.metadata;
  return m.evidenceType === 'excerpt' &&
    !m.unverified && !m.needsReview && !m.truncated &&
    m.method !== 'vision' && m.method !== 'ocr' &&
    !passageSource(source).publicationStatus;
}

export function passageSource(source: Chunk) {
  const { metadata: m } = source;
  return {
    title: m.title,
    host: isWebUrl(m.url) ? new URL(m.url).hostname : undefined,
    uploaded: m.fileId ? true : undefined,
    publishedDate: m.publishedDate,
    publicationStatus: m.publicationStatus ?? publicationNotice(source),
    pdfPartial: m.pdfPartial,
    pdfCoverage: m.pdfCoverage,
    pdfExcludedPages: m.pdfExcludedPages,
    // A source can arrive out of order after an append-only lookup. Keep
    // the original window coordinates when presenting eligible passages.
    ...(m.revision && {
      revision: m.revision,
      start: m.start,
      end: m.end,
      tableStart: m.tableStart,
      tableFormat: m.tableFormat,
      firstRecordEnd: m.firstRecordEnd,
      lastRecordStart: m.lastRecordStart,
      tableHeaderEnd: m.tableHeaderEnd,
      tableEnd: m.tableEnd,
      webParagraph: m.webParagraph,
    }),
    truncated: m.truncated,
    webVisualStart: m.webVisualStart,
    excerptReduced: m.excerptReduced,
    continuesBefore: m.continuesBefore,
    continuesAfter: m.continuesAfter,
    retrievalRole: m.evidenceRole,
  };
}

// JSON escaping keeps source text, including fake </result> markers, inside its record.
export function citationGuidance(sources?: Chunk[]) {
  return sources?.length &&
    !sources.some(
      (s) => s.metadata.page || evidencePassages(s).some((p) => p.page),
    )
    ? 'All records here are unpaged. Cite them with [index] only. Never add a PDF page number, including page 1.'
    : 'Use [index] (PDF p. N) only for excerpts with that explicit physical page. Cite unpaged sources with [index] alone. Never convert a passage or chunk number into a page.';
}

export function evidenceRecords(
  sources: Chunk[],
  preceding?: ReadonlyMap<Chunk, string>,
) {
  return sources.map((source, i) => {
    const { content, metadata: m } = source;
    return {
      index: i + 1,
      page: m.page,
      chunkIndex: m.chunkIndex,
      method: m.method,
      start: m.start,
      end: m.end,
      precedingContext: preceding?.get(source),
      continuesBefore: m.continuesBefore,
      continuesAfter: m.continuesAfter,
      tableStart: m.tableStart,
      tableFormat: m.tableFormat,
      firstRecordEnd: m.firstRecordEnd,
      lastRecordStart: m.lastRecordStart,
      tableHeaderEnd: m.tableHeaderEnd,
      tableEnd: m.tableEnd,
      webParagraph: m.webParagraph,
      revision: m.revision,
      needsReview: m.needsReview,
      unverified: m.unverified,
      truncated: m.truncated,
      plainBody: m.plainBody,
      webVisualStart: m.webVisualStart,
      pdfSegments: m.pdfSegments,
      retrievalMethod: m.retrievalMethod,
      title: m.title,
      alsoFiledAs: m.aliases?.map((a: { name: string }) => a.name),
      url: m.url,
      publishedDate: m.publishedDate,
      publicationStatus: m.publicationStatus ?? publicationNotice(source),
      pdfPartial: m.pdfPartial,
      pdfCoverage: m.pdfCoverage,
      pdfExcludedPages: m.pdfExcludedPages,
      excerptReduced: m.excerptReduced,
      pdfNeedsReview: sourceNeedsReview(source) || undefined,
      evidenceType: m.evidenceType ?? 'other',
      retrievalRole: m.evidenceRole,
      content,
    };
  });
}

export function evidenceContext(
  sources: Chunk[],
  preceding?: ReadonlyMap<Chunk, string>,
) {
  return evidenceRecords(sources, preceding)
    .map((record) => JSON.stringify(record).replace(/</g, '\\u003c').replace(/>/g, '\\u003e'))
    .join('\n');
}

// Positions refer to decoded UTF-16 source content, never the JSON string.
// Keep the locator itself if normalization or repetition makes it ambiguous.
export function quoteLocation(source: Chunk | undefined, quote: string, page?: number) {
  if (!source || !quote) return { quote };
  const { content, metadata } = source;
  const matches = evidencePassages(source).filter((p) =>
    (page === undefined || (p.page ?? metadata.page ?? 0) === page) &&
    p.text.includes(quote),
  );
  const [part] = matches;
  if (matches.length !== 1 || part.needsReview) return { quote };
  const local = part.text.indexOf(quote);
  if (local !== part.text.lastIndexOf(quote)) return { quote };
  // Segmented originals have a trusted address even if the same literal
  // occurs on another page. Older records may have normalized newlines.
  let start: number;
  if (part.offset !== undefined) start = part.offset + local;
  else {
    if (content.includes('\r\n') && quote.includes('\n') && !quote.includes('\r\n'))
      return { quote };
    start = content.indexOf(quote);
    if (start < 0 || start !== content.lastIndexOf(quote)) return { quote };
  }
  const end = start + quote.length;
  return content.slice(start, end) === quote ? { start, end } : { quote };
}
