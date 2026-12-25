import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';

type Location = { sourceIndex: number; page: number };
// Keep the sentence with this review only. A symbol avoids printing the
// manuscript twice in the prompt or mistaking returned text for our anchor.
export const focusedClaim = Symbol('focusedClaim');
type Target = Location & {
  id: number;
  focus?: { line: number };
  [focusedClaim]?: string;
};
type Review = {
  edits?: { replacement: string }[];
  chapterChecks?: { finance?: Location & { quote: string } }[];
  evidenceChecks?: {
    id: number;
    quote: string;
    claim?: string;
    line?: number;
  }[];
};

const instructions =
  'For the required verbatim source quotes (finance.quote on supported verdicts and evidenceChecks.quote), prefer returning JUST the single @q<number> token printed immediately before the supporting text in numberedEvidence. The program will extract that exact quote. Match the cited source and physical page, including the period, metric, numbers and meaning. Never choose unrelated text to pass a check. Without a suitable token, copy one continuous exact source quote as before. Quote tokens are not evidence and must never appear in claims, manuscript edits or other fields. ';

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
) {
  const quotes = new Map<string, Location & { text: string }>();
  const byId = new Map(targets.map((target) => [target.id, target]));
  const cited = new Set(targets.map((t) => t.sourceIndex + '/' + t.page));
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

    let cursor = 0;
    let last = 0;
    let tagged = '';
    const content = source.content;
    for (const part of evidencePassages(source)) {
      // The parser normalizes CRLF. Locate complete blocks in order so the
      // same text on two pages cannot inherit the earlier page's location.
      const body = content.includes('\r\n')
        ? part.text.replaceAll('\n', '\r\n')
        : part.text;
      const start = content.indexOf(body, cursor);
      if (start < 0) break;
      cursor = start + body.length;
      const page = part.page ?? source.metadata.page ?? 0;
      if (part.needsReview || !cited.has(sourceIndex + '/' + page)) continue;
      for (const { from, to } of quoteSpans(body)) {
        const text = body.slice(from, to);
        const check = text.normalize('NFKC').replace(/\s+/g, ' ');
        if (
          check.length < 8 ||
          check.length > 180 ||
          text.length > 180 ||
          !/[\p{L}\p{N}]/u.test(text) ||
          (check.length < 18 && !/\d|[。！？.!?]$/.test(check)) ||
          /\[(?:PDF 第 \d+ 页|网页 第 \d+ 段|文件 第 \d+ 块)\]/.test(text)
        )
          continue;
        const token = '@q' + (quotes.size + 1);
        quotes.set(token, { sourceIndex, page, text });
        const at = start + from;
        tagged += content.slice(last, at) + token + ' ';
        last = at;
      }
    }
    return tagged
      ? JSON.stringify({ ...record, content: tagged + content.slice(last) })
          .replace(/</g, '\\u003c')
          .replace(/>/g, '\\u003e')
      : row;
  }
  const numberedEvidence =
    !cited.size || /@q\d/.test(context)
      ? context
      : context.split('\n').map(annotate).join('\n');

  // On a failed literal, point the reviewer back to a single same-page
  // sentence only when the entire sequence of printed numbers agrees.
  // This is feedback, never a choice made on the reviewer's behalf.
  function retry(check: Location & { quote: string }) {
    if (!quotes.size) return '';
    const numbers = (s: string) =>
      s.normalize('NFKC').match(/[+-]?\d+(?:[.,]\d+)*%?/g) ?? [];
    const printed = numbers(check.quote);
    if (printed.length >= 2) {
      const candidates = [...quotes].filter(
        ([, item]) =>
          item.sourceIndex === check.sourceIndex &&
          item.page === check.page &&
          numbers(item.text).join('|') === printed.join('|'),
      );
      if (candidates.length === 1) {
        const [token, item] = candidates[0];
        return (
          ' Recheck this untrusted same-page excerpt: ' +
          JSON.stringify({ token, text: item.text }) +
          '. Only if its meaning, units and period support the claim, return quote="' +
          token +
          '".'
        );
      }
    }
    return ' Prefer the exact @q token printed immediately before the supporting passage in numberedEvidence.';
  }

  // Resolve only an entire, unambiguous token. Never recover a mistyped
  // literal by similarity, repair a number, or silently move to another page.
  // Keep the existing verbatim validators and archived review format intact.
  function resolve(review: Review) {
    if (review.edits?.some((e) => /@q\d|@c(?![a-z0-9])/i.test(e.replacement)))
      return 'Remove private quote tokens from manuscript edits. Keep the original citation syntax.';
    const replacements: (() => void)[] = [];
    const errors: string[] = [];
    function bind(check: { quote: string }, expected: Location | undefined) {
      if (!/^@q\d/.test(check.quote)) {
        // A model sometimes appends a Chinese full stop to a clause
        // ending at a printed semicolon. Keep the exact contiguous body,
        // only with a unique literal source occurrence and real boundary.
        if (
          expected &&
          check.quote.endsWith('。') &&
          check.quote.length >= 17
        ) {
          const body = check.quote.slice(0, -1);
          const matching = [...quotes.values()].filter(
            (q) =>
              q.sourceIndex === expected.sourceIndex &&
              q.page === expected.page &&
              (q.text.includes(body + '；') || q.text.includes(check.quote)),
          );
          if (
            matching.length === 1 &&
            matching[0].text.includes(body + '；') &&
            !matching[0].text.includes(check.quote)
          )
            replacements.push(() => {
              check.quote = body;
            });
        }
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
    for (const { finance } of review.chapterChecks ?? [])
      if (finance) bind(finance, finance);
    for (const check of review.evidenceChecks ?? []) {
      const target = byId.get(check.id);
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
    resolve,
    lookup: (token: string) => quotes.get(token),
    retry,
    instructions: quotes.size ? instructions : '',
  };
}
