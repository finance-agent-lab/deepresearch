import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { retainedWindows } from './sourceWindows.ts';
import { scanCitations } from '../../utils/citations.ts';
import { webParagraphEntries, webScope } from './reportWebParagraphs.ts';

type Passage = { id: string; page: number; paragraph: number; text: string };
type Address = {
  sourceIndex: number;
  first: boolean;
  last: boolean;
  heading?: Passage;
};
type Link = {
  sourceIndex: number;
  page: number;
  paragraph: number;
  before: string[];
  after: string[];
  missing: string[];
};

export function citedIds(line: string, records: Passage[][]) {
  const ids = new Set<string>();
  const refs = scanCitations(line);
  for (const ref of refs) {
    for (const i of ref.ids) {
      const paragraphs = webScope(
        line,
        refs.filter((c) => c.ids.includes(i)),
      );
      const available = records[i - 1] ?? [];
      if (
        paragraphs &&
        paragraphs.some((n) => !available.some((r) => r.paragraph === n))
      )
        continue;
      for (const part of available)
        if (
          (ref.pages.length ? ref.pages.includes(part.page) : !part.page) &&
          (!paragraphs || paragraphs.includes(part.paragraph))
        )
          ids.add(part.id);
    }
  }
  return [...ids];
}

export const passageInstructions =
  'For a passage with a passageLinks entry, read its before and after keys in order in adjacentText. These are original context for that passage only. Apply its subject, column headings, units, exclusions and conditions. Missing edges are unresolved, never assume a missing qualification. Never cite a context key, use a neighbor as an independent premise, or borrow its measurements.';

// Stable passage ids belong only to citable originals. Keep recovered
// neighbors in a separate namespace, even if a sibling also cites them.
export function reviewPassages(sources: Chunk[]) {
  const addresses = new Map<string, Address>();
  const records = sources.map((source, i) => {
    const m = source.metadata;
    if (m.evidenceType !== 'excerpt' || m.unverified || m.needsReview ||
        ['ocr', 'vision'].includes(m.method)) return [];
    const passages = evidencePassages(source);
    return passages.flatMap((p, j) => {
      if (p.needsReview) return [];
      const page = p.page ?? m.page ?? 0;
      const parts = page ? [] : webParagraphEntries(p.content, source);
      const entries = parts.length ? parts : [{ paragraph: 0, text: p.text, continuation: false }];
      let heading: Passage | undefined;
      return entries.map(({ paragraph, text, continuation }, k) => {
        const id = i + 1 + '.' + (j + 1) + (k ? '.' + (k + 1) : '');
        const record = { id, page, paragraph, text };
        addresses.set(id, {
          sourceIndex: i + 1,
          first: j === 0 && k === 0,
          last: j === passages.length - 1 && k === entries.length - 1,
          heading: continuation ? heading : undefined,
        });
        if (!continuation) heading = record;
        return record;
      });
    });
  });
  const index = new Map(records.flat().map((r) => [r.id, r]));
  const positions = new Map(sources.map((s, i) => [s, i] as const));
  let windows: ReturnType<typeof retainedWindows> | undefined;
  const known = new Map<string, Link | null>();
  function neighbors(p: Passage) {
    if (known.has(p.id)) return known.get(p.id);
    const { sourceIndex, first, last, heading } = addresses.get(p.id)!;
    const source = sources[sourceIndex - 1];
    const link: Link = {
      sourceIndex, page: p.page, paragraph: p.paragraph,
      before: [], after: [], missing: [],
    };
    if (source.metadata.revision && (first || last)) {
      windows ??= retainedWindows(sources);
      const { related, missing } = windows.passage(source, first, last);
      link.missing.push(...missing);
      for (const part of related) {
        const earlier = part.metadata.start < source.metadata.start;
        const side = earlier ? 'before' : 'after';
        const candidates = records[positions.get(part)!];
        // An adjacent verified passage may not substitute for the actual
        // boundary if that layer was filtered out or belongs to another page.
        const candidate = earlier ? candidates.at(-1) : candidates[0];
        const boundary = candidate && addresses.get(candidate.id);
        if (!candidate || !(earlier ? boundary?.last : boundary?.first) ||
            candidate.page !== p.page || candidate.paragraph !== p.paragraph) {
          if (part.content.trim() && !link.missing.includes(side)) link.missing.push(side);
          continue;
        }
        link[side].push('ctx-' + candidate.id);
      }
    }
    // A legacy same-table continuation can share a physical reading with
    // the header. The reverse link would give the header access to data.
    if (heading) link.before.push('ctx-' + heading.id);
    const result = link.before.length || link.after.length || link.missing.length ? link : null;
    known.set(p.id, result);
    return result;
  }
  function context(passages: Passage[]) {
    const passageLinks: Record<string, Link> = {};
    const adjacentText: Record<string, string> = {};
    let linked = false;
    for (const p of passages) {
      const link = neighbors(p);
      if (!link) continue;
      linked = true;
      passageLinks[p.id] = link;
      for (const key of [...link.before, ...link.after])
        adjacentText[key] = index.get(key.slice(4))!.text;
    }
    return linked ? { passageLinks, adjacentText } : {};
  }
  function payload(targets: { evidence: string[] }[]) {
    const ids = new Set(targets.flatMap((t) => t.evidence));
    const passages = [...ids].map((id) => index.get(id)!);
    return { passages, ...context(passages) };
  }
  function citedContext(lines: string[]) {
    const ids = new Set(lines.flatMap((line) => citedIds(line, records)));
    return context([...ids].map((id) => index.get(id)!));
  }
  return { records, index, payload, citedContext };
}
