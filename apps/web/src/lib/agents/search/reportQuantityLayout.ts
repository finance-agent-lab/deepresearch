import { maskNonProse, protectedBlocks } from '../../utils/citations.ts';
import { tableCells, tableDividerWidth } from './reportAudit.ts';

export function numberedLines(manuscript: string) {
  return manuscript
    .split('\n')
    .flatMap((text, i) => (text.trim() ? [{ line: i + 1, text }] : []));
}

type Row = ReturnType<typeof numberedLines>[number];
type Table = { first: number; last: number };
export type QuantityUnit = { id: number; lines: Row[] };

// Every nonblank line belongs to exactly one target, including headings,
// citations and prose without digits. A chart's sourceIndices, a multiline
// formula and the header/divider of a table cannot be separated.
export function quantityLayout(text: string) {
  const raw = text.split('\n');
  const visible = maskNonProse(text).split(/\r?\n/);
  const ranges = protectedBlocks(text);
  const units: QuantityUnit[] = [];
  const owner = new Map<number, QuantityUnit>();
  const headings = new Map<number, number[]>();
  const tables = new Map<number, Table>();
  const active: { level: number; line: number }[] = [];
  let table: Table | undefined;
  let width = 0;
  let start = 0, range = 0, stop = 0;
  for (const [i, content] of raw.entries()) {
    const line = i + 1;
    const row = visible[i];
    const extent = start + content.length;
    const join = start < stop;
    while (range < ranges.length && ranges[range].index <= extent)
      stop = Math.max(stop, ranges[range++].end);
    start = extent + 1;
    const level = /^ {0,3}(#{1,6})[ \t]/.exec(row)?.[1].length;
    if (level) {
      while (active.length && active[active.length - 1].level >= level) active.pop();
      active.push({ level, line });
    }
    const divider = tableDividerWidth(row);
    const header = i > 0 && divider > 0 && visible[i - 1].includes('|') &&
      tableCells(visible[i - 1]).length === divider;
    if (header) {
      table = { first: line - 1, last: line };
      width = divider;
      tables.set(line - 1, table);
    } else if (level || !row.includes('|') || tableCells(row).length !== width) {
      table = undefined;
    }
    if (table) {
      table.last = line;
      tables.set(line, table);
    }
    if (!content.trim()) continue;
    if (!units.length || (!join && !header))
      units.push({ id: units.length + 1, lines: [] });
    const unit = units[units.length - 1];
    unit.lines.push({ line, text: content });
    owner.set(line, unit);
    headings.set(line, active.map((h) => h.line));
  }

  function governingUnits(
    line: number,
    add: (id: number) => void,
    note = add,
  ) {
    for (const n of headings.get(line) ?? []) add(owner.get(n)!.id);
    const table = tables.get(line);
    if (!table) return;
    const head = owner.get(table.first)!.id;
    add(head);
    note(head - 1);
    note(owner.get(table.last)!.id + 1);
  }

  // Sentence and comparison targets may be sparse, repeated or out of order.
  // The space between two targets is not a reviewed range. Collect only the
  // units governing each occurrence, including the notes outside its table.
  function localStructure(lines: ReadonlySet<number>) {
    const needed = new Set<number>();
    const add = (id: number) => {
      if (id > 0 && id <= units.length) needed.add(id);
    };
    // A different table or the next section cannot qualify this one.
    const note = (id: number) => {
      const n = units[id - 1]?.lines[0]?.line;
      if (n && !tables.has(n) && headings.get(n)?.at(-1) !== n) add(id);
    };
    for (const line of lines) {
      const unit = owner.get(line);
      if (!unit) continue;
      add(unit.id);
      governingUnits(line, add, note);
    }
    return [...needed]
      .sort((a, b) => a - b)
      .flatMap((id) => units[id - 1].lines)
      .filter((row) => !lines.has(row.line));
  }

  function context(batch: QuantityUnit[], local: boolean) {
    const selected = new Set(batch.map((unit) => unit.id));
    if (selected.size === units.length) return;
    const include = new Set<number>();
    const add = (id: number) => {
      if (id > 0 && id <= units.length && !selected.has(id)) include.add(id);
    };
    // For an output split, retain the entire draft if possible. For a local
    // request, carry whole neighbors, governing headings, table and notes.
    if (!local) {
      for (const unit of units) add(unit.id);
    } else {
      for (const unit of batch) {
        add(unit.id - 1);
        add(unit.id + 1);
        for (const { line } of unit.lines) governingUnits(line, add);
      }
    }
    return {
      scope: local ? 'local' : 'full',
      totalLines: raw.length,
      contextOnly: [...include].sort((a, b) => a - b).flatMap((id) => units[id - 1].lines),
    };
  }
  return {
    units,
    context,
    localStructure,
    references: (line: number) => {
      const table = tables.get(line);
      return {
        headingLines: headings.get(line) ?? [],
        headerLine: table && line > table.first + 1 ? table.first : undefined,
      };
    },
    headings: (line: number) => headings.get(line)?.map((n) => raw[n - 1]).join('\n'),
    header: (line: number) => {
      const table = tables.get(line);
      if (table && line > table.first + 1) return raw[table.first - 1];
    },
  };
}
