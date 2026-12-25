import type { Chunk } from '../../types';
import type { SectionEvidence } from './types';
import { maskNonProse, scanCitations } from '../../utils/citations.ts';
import { sentences } from './reportProse.ts';

// Never rechunk a table or renumber a citation to fit a prompt. Each retained
// line is a complete JSON record produced by evidenceContext. If a legacy
// context cannot be indexed use the original input, not a partial selection.
export function focusEvidence(
  context: string,
  sections: SectionEvidence[],
  text: string,
  required: number[] = [],
) {
  const ids = new Set(required);
  for (const { ids: cited } of scanCitations(text))
    for (const id of cited) ids.add(id);
  for (const s of sections)
    for (const p of [...s.supporting, ...s.counter]) ids.add(p.sourceIndex);
  if (!ids.size) return context;
  try {
    const records = context.split('\n');
    const kept = records.filter((record, index) => {
      const item = JSON.parse(record);
      if (item.index !== index + 1 || typeof item.content !== 'string')
        throw new Error('Unindexed source');
      return ids.has(item.index) || item.retrievalRole === 'conflict';
    });
    if ([...ids].some((n) => !records[n - 1])) return context;
    return kept.join('\n');
  } catch {
    return context;
  }
}

// Put detailed observations in one analytical chapter. Other chapters may
// use the same evidence to derive a distinct consequence. Keep premises and
// counterevidence available in full, including records added during drafting.
export function chapterFocus(
  context: string,
  sources: Chunk[],
  sections: SectionEvidence[],
  assigned: SectionEvidence[],
  parents: number[],
  required: number[],
  prior: string,
) {
  const own = new Set(assigned);
  const include = sections.filter(
    (s, i) => own.has(s) || parents.includes(i + 1),
  );
  const claimed = new Set(
    sections.flatMap((s) =>
      [...s.supporting, ...s.counter].map((p) => p.sourceIndex),
    ),
  );
  const shared = new Map<
    string,
    { section: string; source: number; quote: string }
  >();
  // Prefer the analytical body over the opening summary for detailed facts.
  for (const s of [...sections.slice(1), ...sections.slice(0, 1)])
    for (const p of s.supporting) {
      const key = JSON.stringify([p.sourceIndex, p.page, p.quote]);
      if (!shared.has(key))
        shared.set(key, {
          section: s.section,
          source: p.sourceIndex,
          quote: p.quote,
        });
    }
  const reserveFor = assigned.flatMap((s) =>
    s.supporting.flatMap((p) => {
      const home = shared.get(JSON.stringify([p.sourceIndex, p.page, p.quote]));
      return home && home.section !== s.section ? [home] : [];
    }),
  );
  // No evidence mapping means a genuine gap. Let the writer inspect every
  // record, including unassigned originals that the first review missed.
  const focus =
    assigned.length &&
    assigned.every(
      (s) => s.supporting.length && !s.supporting.every((p) => p.needsReview),
    )
      ? focusEvidence(context, include, '', [
          ...required,
          ...sources.flatMap((s, i) =>
            !claimed.has(i + 1) || s.metadata.fileId ? [i + 1] : [],
          ),
        ])
      : context;
  // Carry the actual prior observations even if they were in the middle
  // of a paragraph omitted by the short narrative memory.
  const used = new Set<number>();
  const earlier: string[] = [];
  const relevant = new Set(
    include.flatMap((s) =>
      [...s.supporting, ...s.counter].map((p) => p.sourceIndex),
    ),
  );
  for (const line of maskNonProse(prior).split('\n')) {
    if (!line || /^\s*(?:\||#|`)/.test(line)) continue;
    for (const sentence of sentences(line)) {
      const refs = scanCitations(sentence)
        .flatMap((c) => c.ids)
        .filter((n) => relevant.has(n) && !used.has(n));
      if (refs.length && sentence.length <= 360 && earlier.length < 12) {
        earlier.push(sentence);
        for (const id of refs) used.add(id);
      }
    }
  }
  const included =
    focus === context
      ? undefined
      : new Set(focus.split('\n').map((line) => JSON.parse(line).index));
  const directory = included
    ? sources.flatMap(({ metadata }, i) =>
        included.has(i + 1) || metadata.fileId
          ? []
          : [{ index: i + 1, title: metadata.title }],
      )
    : [];
  return { context: focus, reserveFor, earlier, directory };
}
