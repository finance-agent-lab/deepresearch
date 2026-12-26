import type { Chunk } from '../../types';
import { maskNonProse } from '../../utils/citations.ts';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import type { SectionPassage } from './types';

type Location = { sourceIndex: number; page: number };
// Keep the sentence with this review only. A symbol avoids mistaking
// text returned by the reviewer for our anchor.
export const focusedClaim = Symbol('focusedClaim');
type Target = Location & {
  id: number;
  focus?: { line: number };
  [focusedClaim]?: string;
};
type Chapter = { proseLines: number[]; counter: SectionPassage[] };
type Line = { line: number; text: string };
type Review = {
  edits?: { replacement: string }[];
  chapterChecks?: {
    finance?: Location & { quote: string };
    argument?: { judgment: string; reason: string; challenge: string };
    counterChecks?: {
      counterIndex: number;
      line: number;
      quote: string;
      observation: string;
      reason: string;
      effect: string;
    }[];
  }[];
  evidenceChecks?: {
    id: number;
    quote: string;
    claim?: string;
    line?: number;
  }[];
};

// Short, unmodified clauses from actual prose lines. Split at markup
// boundaries rather than removing markup and joining disconnected pieces.
function manuscriptPhrases(text: string) {
  return text
    .split(/[\[\]*_。！？；，：;]|[,.!?](?=\s|$)/u)
    .map((s) => s.trim())
    .filter((s) => s.length <= 120 && (s.match(/\p{L}/gu)?.length ?? 0) >= 5);
}

const instructions =
  'For finance.quote on supported verdicts and evidenceChecks.quote, use one @q token for a locations entry in numberedEvidence or a literal source quote. For counterChecks.quote use the corresponding chapter.counter quoteToken or a literal excerpt of that exact passage. For argument and counterChecks.observation, reason and effect quote the manuscript verbatim. Never choose unrelated text to pass a check. ';

export function containsReviewToken(text: string) {
  return /@[mq]\d|@c(?![a-z0-9])/i.test(text);
}

// PDF text often wraps a single row across several short lines. Keep
// adjacent fragments with their row, never cross a block or join two
// complete observations. Unbounded runs remain available as literal quotes.
function quoteSpans(body: string) {
  const spans: { from: number; to: number }[] = [];
  for (const line of body.matchAll(/[^\r\n]+/g)) {
    let offset = line.index;
    const pieces =
      line[0].length > 80
        ? line[0].split(/(?<=[。！？；;])|(?<=[.!?])(?=\s)/u)
        : [line[0]];
    for (const piece of pieces) {
      const from = offset + piece.length - piece.trimStart().length;
      offset += piece.length;
      const to = from + piece.trim().length;
      if (to <= from) continue;
      const prev = spans.at(-1);
      if (
        prev &&
        prev.to - prev.from < 48 &&
        to - prev.from <= 180 &&
        !/[。！？；;.]$|\d/.test(body.slice(prev.from, prev.to)) &&
        /^[ \t]*\r?\n[ \t]*$/.test(body.slice(prev.to, from))
      ) {
        prev.to = to;
      } else spans.push({ from, to });
    }
  }
  return spans;
}

// Keep the original source context once. Only annotate short native rows or
// sentences on cited pages, without inserting anything *inside* a number.
// Addresses are private to one review pass, never manuscript citation IDs.
export function reviewQuoteLocations(
  context: string,
  sources: Chunk[],
  targets: Target[],
  lines: Line[] = [],
  chapters: Chapter[] = [],
  compact?: { rebuttalPages: ReadonlySet<string> },
) {
  const quotes = new Map<string, Location & { text: string }>();
  const prose = new Map<string, Line>();
  const raw = lines.map((l) => l.text).join('\n');
  const enabled = !compact && chapters.length > 0 && !/@m\d/.test(raw + context);
  const visible = enabled ? maskNonProse(raw).split('\n') : [];
  const eligible = new Set(chapters.flatMap((c) => c.proseLines));
  const manuscript = lines.map((row) => {
    if (!enabled || !eligible.has(row.line)) return row;
    const phrases: Record<string, string> = {};
    for (const text of manuscriptPhrases(visible[row.line - 1] ?? '')) {
      if (!row.text.includes(text)) continue;
      const token = '@m' + (prose.size + 1);
      prose.set(token, { line: row.line, text });
      phrases[token] = text;
    }
    return { ...row, phrases };
  });
  const byId = new Map(targets.map((target) => [target.id, target]));
  const cited = new Set(targets.map((t) => t.sourceIndex + '/' + t.page));
  const counters = chapters
    .flatMap((c) => c.counter)
    .filter((p) => !p.needsReview && p.quote.trim().length >= 8);
  const counterTokens = new Map<SectionPassage, string>();
  function annotate(row: string) {
    let record;
    try {
      record = JSON.parse(row);
    } catch {
      return row;
    }
    const sourceIndex = record?.index;
    const source = sources[sourceIndex - 1];
    if (
      !Number.isSafeInteger(sourceIndex) ||
      !source ||
      record.content !== source.content ||
      source.metadata.evidenceType !== 'excerpt' ||
      source.metadata.unverified ||
      ['vision', 'ocr'].includes(source.metadata.method)
    )
      return row;

    const locations: {
      token: string;
      page: number;
      start: number;
      end: number;
    }[] = [];
    let cursor = 0;
    const content = source.content;
    for (const part of evidencePassages(source)) {
      // The parser normalizes CRLF. Locate complete blocks in order so the
      // same text on two pages cannot inherit the earlier page's location.
      const body =
        part.offset === undefined && content.includes('\r\n') && !part.text.includes('\r\n')
          ? part.text.replaceAll('\n', '\r\n')
          : part.text;
      const start = part.offset ?? content.indexOf(body, cursor);
      if (start < 0) break;
      cursor = start + body.length;
      const page = part.page ?? source.metadata.page ?? 0;
      if (part.needsReview || !cited.has(sourceIndex + '/' + page)) continue;
      // Only optional addresses can be omitted. The original row (including
      // uncited material), the prose, and every counter remain unchanged.
      const spans = !compact || compact.rebuttalPages.has(sourceIndex + '/' + page)
        ? quoteSpans(body)
        : [];
      // Two counterpassages may be adjacent in one short source row. Give
      // each its own exact address without inferring identity from the page.
      const pointers = counters.filter(
        (p) => p.sourceIndex === sourceIndex && (p.page ?? 0) === page,
      );
      const anchors = new Map<SectionPassage, { from: number; to: number }>();
      for (const p of pointers) {
        const start = body.indexOf(p.quote);
        if (start < 0) continue;
        // A long counter can include another chapter's entire excerpt. Locate
        // the full passage first, then offer one intact row or sentence from
        // within it. Keep the whole counter visible for literal alternatives.
        const anchor =
          p.quote.length <= 100
            ? { from: 0, to: p.quote.length }
            : quoteSpans(p.quote)
                .filter(({ from, to }) => to - from >= 8 && to - from <= 100)
                .sort((a, b) => b.to - b.from - (a.to - a.from))[0];
        if (!anchor) continue;
        const from = start + anchor.from;
        const to = start + anchor.to;
        anchors.set(p, { from, to });
        if (!spans.some((s) => s.from === from && s.to === to))
          spans.push({ from, to });
      }
      for (const { from, to } of spans) {
        const text = body.slice(from, to);
        const check = text.normalize('NFKC').replace(/\s+/g, ' ');
        if (
          check.length < 8 ||
          check.length > 180 ||
          text.length > 180 ||
          !/[\p{L}\p{N}]/u.test(text) ||
          /\[(?:PDF 第 \d+ 页|网页 第 \d+ 段|文件 第 \d+ 块)\]/.test(text)
        )
          continue;
        const token = '@q' + (quotes.size + 1);
        quotes.set(token, { sourceIndex, page, text });
        for (const [p, anchor] of anchors)
          if (anchor.from === from && anchor.to === to)
            counterTokens.set(p, token);
        const at = start + from;
        locations.push({ token, page, start: at, end: start + to });
      }
    }
    if (locations.length) return JSON.stringify({ ...record, locations });
    return row;
  }
  const numberedEvidence =
    !cited.size || /@q\d/.test(context)
      ? context
      : context.split('\n').map(annotate).join('\n');

  const retry = () =>
    ' Check the original at the listed offsets or return a literal quote.';
  // Resolve only an entire, unambiguous token. Never recover a mistyped
  // literal by similarity, repair a number, or silently move to another page.
  function resolve(review: Review) {
    if (review.edits?.some((e) => containsReviewToken(e.replacement)))
      return 'Remove private quote tokens from manuscript edits. Keep the original citation syntax.';
    const replacements: (() => void)[] = [];
    const errors: string[] = [];
    function bind(check: { quote: string }, expected: Location | undefined) {
      if (!/^@q\d/.test(check.quote)) {
        return;
      }
      const match = quotes.get(check.quote);
      if (
        !match ||
        match.sourceIndex !== expected?.sourceIndex ||
        match.page !== expected.page
      ) {
        errors.push(
          'Invalid quote token for source ' +
            expected?.sourceIndex +
            ' page ' +
            expected?.page +
            '.',
        );
      } else
        replacements.push(() => {
          check.quote = match.text;
        });
    }
    function phrase<T extends object>(
      entry: T,
      field: keyof T,
      allowed: number[],
      lineField?: 'reasonLine' | 'effectLine',
    ) {
      const value = entry[field];
      if (typeof value !== 'string' || !/^@m\d/.test(value)) return;
      const hit = prose.get(value);
      if (!hit || !allowed.includes(hit.line)) {
        const available = [
          ...new Set([...prose.values()].map((p) => p.line)),
        ].filter((n) => allowed.includes(n));
        errors.push(
          'Invalid manuscript token for ' +
            String(field) +
            (available.length
              ? '. Choose a single @m token from line(s) ' +
                available.join('/') +
                ' or copy the exact text.'
              : '. No manuscript token available here. Copy the exact manuscript text.'),
        );
      } else
        replacements.push(() => {
          Object.assign(entry, { [field]: hit.text });
          if (lineField) Object.assign(entry, { [lineField]: hit.line });
        });
    }
    for (const [i, { finance, argument, counterChecks }] of (
      review.chapterChecks ?? []
    ).entries()) {
      if (finance) bind(finance, finance);
      const chapter = chapters[i];
      const allowed = chapter?.proseLines ?? [];
      if (argument)
        for (const field of ['judgment', 'reason', 'challenge'] as const)
          phrase(argument, field, allowed);
      for (const [j, d] of (counterChecks ?? []).entries()) {
        const p = chapter?.counter[j];
        if (/^@q\d/.test(d.quote)) {
          const expected = p && counterTokens.get(p);
          if (!p || d.counterIndex !== j + 1 || expected !== d.quote)
            errors.push(
              'Chapter ' +
                (i + 1) +
                ', counterIndex ' +
                (j + 1) +
                (expected
                  ? ' accepts ' +
                    expected +
                    ' if it supports the observation, or a literal excerpt from this counter.'
                  : ' requires a literal excerpt from this counter. No quoteToken is available.'),
            );
          else bind(d, { sourceIndex: p.sourceIndex, page: p.page ?? 0 });
        }
        phrase(d, 'observation', allowed.includes(d.line) ? [d.line] : []);
        phrase(d, 'reason', allowed, 'reasonLine');
        phrase(d, 'effect', allowed, 'effectLine');
      }
    }
    for (const check of review.evidenceChecks ?? []) {
      const target = byId.get(check.id);
      phrase(check, 'claim', check.line ? [check.line] : []);
      if (check.claim === '@c') {
        const claim = target?.[focusedClaim];
        if (!claim || check.line !== target?.focus?.line)
          errors.push('Use @c only for the exact focused target and its line.');
        else
          replacements.push(() => {
            check.claim = claim;
          });
      }
      bind(check, target);
    }
    if (errors.length) return errors.join(' ') + ' ' + instructions;
    for (const replace of replacements) replace();
  }
  return {
    numberedEvidence,
    manuscript,
    chapters: chapters.map((row) => ({
      ...row,
      counter: row.counter.map((p) => {
        const quoteToken = counterTokens.get(p);
        const excerpt = quoteToken && quotes.get(quoteToken)?.text;
        return {
          ...p,
          quoteToken,
          ...(excerpt && excerpt !== p.quote && { quoteTokenText: excerpt }),
        };
      }),
    })),
    resolve,
    phraseLocations: prose,
    sourceTokens: [...quotes.keys()],
    lookup: (token: string) => quotes.get(token),
    retry,
    instructions:
      (compact
        ? 'Read every original and every manuscript line. Only selected passages have address shortcuts. Use exact verbatim excerpts for all other quotes and manuscript phrases. '
        : '') +
      (quotes.size
        ? 'The locations map @q tokens to UTF-16 [start,end) spans in unchanged content. Use a token only when that exact span supports the claim, otherwise quote the original verbatim. '
        : '') +
      (prose.size
        ? 'Use the private tokens below IN PLACE OF copying exact excerpts. For argument.judgment, reason and challenge prefer separate @m tokens from manuscript.phrases in this chapter. Set interpretationLine to the line of judgment or reason. For each counterChecks entry use its own chapter.counter quoteToken (@q) as quote if representative. Where quoteTokenText is shown the token denotes only that excerpt. If a different part matters, copy a literal excerpt of up to 100 characters from this counter. Never reuse a token from an overlapping counter. For observation choose one @m from the manuscript sentence citing that source and page. For reason and effect choose two OTHER @m tokens from the chapter. All three must be distinct and accurately express the observation, reasoning and impact. Never write your own explanation in those fields. For evidenceChecks.claim use @c when supplied, otherwise an @m from the corresponding cited sentence. When no suitable token exists copy a continuous exact excerpt manually. Never put tokens in edits or notes. '
        : ''),
  };
}
