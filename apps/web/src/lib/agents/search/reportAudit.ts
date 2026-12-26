import { electrical, scalePattern } from '../../utils/measurement.ts';
import { outlineIssue, type RequestScope } from './requestScope.ts';
import {
  inlineMathOrCode,
  isShortMath,
  markdownFences,
  scanCitations,
  replaceCitations,
  withoutFences,
} from '../../utils/citations.ts';

export const normalize = (s: string) => s.normalize('NFKC').replace(/−/g, '-');
export const tableUnit = new RegExp(
  `^(?:${scalePattern})?(?:美元|港元|欧元|日元|英镑|元|吨|台|辆|件|套|块(?!钱)|片|颗|座|家|户|架|个|个百分点|%|${electrical})$`,
  'i',
);
export function columnUnit(label: string) {
  const unit = label.match(/\((?:单位[: ]*)?([^()]+)\)$/)?.[1] ?? label;
  return tableUnit.test(unit) ? unit : '';
}

export function titleKey(text: string) {
  // Ignore only heading markup. A section number, a case distinction or
  // an underscore in a metric can be the sole difference between chapters.
  return text
    .trim()
    .replace(/^#{1,6}[ \t]+/, '')
    .replace(/[ \t]+#+$/, '')
    .replace(/^(\*\*|__)(.+)\1$/, '$2');
}

export function hasCitation(text: string) {
  return scanCitations(text).length > 0;
}

// Some single-section drafts use the same heading as both H1 and H2.
// Remove only the redundant opening title, before assigning review line IDs.
export function withoutDuplicateTitle(text: string, firstHeading: string) {
  const title =
    /^#[ \t]+([^\r\n]+)\r?\n(?:[ \t]*\r?\n)*(?=##[ \t]+([^\r\n]+))/.exec(text);
  if (
    !title ||
    title[1].trim() !== firstHeading ||
    title[2].trim() !== firstHeading
  )
    return text;
  return text.slice(title[0].length);
}

const openCitation = /(?<![!\\])\[\d+(?:[ \t]*[,，、][ \t]*\d*)*$/;
const openLocator =
  /\[\d+(?:[ \t]*[,，、][ \t]*\d+)*\][ \t]*[(（][ \t]*(?:(?:PDF|原文|网页)[ \t]*(?:(?:第|pp?\.?|pages?)[ \t\d页段、,，–—至~-]*)?|(?:第|pp?\.|pages?)[ \t\d页段、,，–—至~-]*)$/i;
const completeLocator =
  /^[ \t]*(?:(?:(?:PDF|原文)[ \t]*)?(?:第[ \t]*\d+(?:[ \t]*(?:页[ \t]*)?[,，、–—至~-][ \t]*(?:第[ \t]*)?\d+)*[ \t]*页|(?:pp?|pages?)\.?[ \t]*\d+(?:[ \t]*[,，、–—~-][ \t]*\d+)*)|网页[ \t]*第[ \t]*\d+(?:[ \t]*[,，、–—至~-][ \t]*\d+)*[ \t]*段)[ \t]*[)）]/i;

// Keep the same literal boundaries as the renderer, retaining line numbers
// and offsets. A pipe in a formula or code span is not a cell separator.
function maskLiterals(text: string) {
  return text.replace(inlineMathOrCode, (match, _a, _b, _c, short) =>
    isShortMath(short) ? match.replace(/[^\r\n]/g, '\uFFFC') : match,
  );
}

export function tableCells(row: string) {
  const line = row.trim().replace(/^\||(?<!\\)\|$/g, '');
  const cells: string[] = [];
  let start = 0;
  for (const { index } of maskLiterals(line).matchAll(/(?<!\\)\|/g)) {
    cells.push(line.slice(start, index));
    start = index + 1;
  }
  cells.push(line.slice(start));
  return cells;
}

export function tableDividerWidth(line: string) {
  if (!line.includes('|') || !/^[ \t:|-]+$/.test(line)) return 0;
  const columns = tableCells(line);
  return columns.length > 1 && columns.every((s) => /^:?-+:?$/.test(s.trim()))
    ? columns.length
    : 0;
}

function tableHeader(line: string) {
  return !/^(?: {4}| *\t)/.test(line) && /(?<!\\)\|/.test(line)
    ? tableCells(line).length
    : 0;
}

// A closed table's interior cannot be repaired by appending text. Route
// those defects to the ordinary revision pass, including rows in tables
// followed by another paragraph. Only a header and divider start a table.
function tableIssues(prose: string) {
  if (!prose.includes('|')) return [];
  const lines = maskLiterals(prose).split(/\r?\n/);
  const issues: string[] = [];
  for (let i = 1; i < lines.length; i++) {
    const width = tableDividerWidth(lines[i]);
    if (!width) continue;
    const header = tableHeader(lines[i - 1]);
    if (!header) continue;
    if (header !== width) {
      issues.push(
        'Table header on line ' +
          i +
          ' has ' +
          header +
          ' cells but its divider has ' +
          width +
          '. Align the columns.',
      );
      continue;
    }
    let j = i + 1;
    const misaligned: number[] = [];
    while (j < lines.length && /(?<!\\)\|/.test(lines[j])) {
      if (tableCells(lines[j]).length !== width) misaligned.push(j + 1);
      j++;
    }
    if (misaligned.length)
      issues.push(
        'Misaligned table rows on lines ' +
          misaligned.join(', ') +
          '. Keep all observations in the ' +
          width +
          ' columns. Escape literal pipes and mark absent values explicitly.',
      );
    if (j === i + 1)
      issues.push('Table header on line ' + i + ' has no data rows.');
    i = j - 1;
  }
  return issues;
}

function trailingTable(text: string, allowFirstCell = false) {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i > 0 && lines[i].trim(); i--) {
    if (
      !/(?<!\\)\|/.test(lines[i]) &&
      !(allowFirstCell && i === lines.length - 1)
    )
      break;
    const width = tableDividerWidth(lines[i]);
    if (width && tableHeader(lines[i - 1]) === width)
      return { width, rows: lines.slice(i + 1) };
  }
}

// Check the boundary while it is still visible. A later block can otherwise
// turn a dangling reference, table header or half sentence into an apparently
// complete chapter. A paragraph need not end with a full stop.
export function unfinishedBlock(text: string) {
  const raw = text.trimEnd();
  for (const fence of markdownFences(raw)) {
    if (!fence.closed) return 'open Markdown fence';
  }
  // A trailing private lookup is control data, not the end of the prose.
  const body = maskLiterals(withoutFences(raw))
    .replace(/\[\[VANE_(?:FORECAST|FIGURE_[A-Z])\]\]/g, '')
    .replace(/(?:^|\n)[ \t]*\[\[RESEARCH [^\[\]\r\n]+\]\][ \t]*\r?$/gm, '')
    .trimEnd();
  // Resolve an open formula first. An interval or a comma inside it is
  // neither a source citation nor a dangling clause.
  let close = '';
  for (const { 0: mark } of body.matchAll(/(?<!\\)(?:\$\$|\\[\[\]()])/g)) {
    if (close === mark) close = '';
    else if (!close && mark === '\\(') close = '\\)';
    else if (!close && mark === '\\[') close = '\\]';
    else if (!close && mark === '$$') close = mark;
  }
  if (close === '\\)') return 'open inline formula';
  if (close) return 'open display formula';
  if (openCitation.test(body)) return 'unfinished citation';
  if (openLocator.test(body)) return 'unfinished page locator';
  if (/[，、,]$/.test(body)) return 'unfinished clause';
  const table = trailingTable(body);
  if (table && !table.rows.length) return 'table header without data';
  if (table && tableCells(table.rows.at(-1)!).length < table.width)
    return 'incomplete table row';
}

// An explicit length stop can also fall in a word or the first cell of a
// row. An ordinary paragraph ending without punctuation alone is fine.
export function lengthBoundary(text: string) {
  const body = maskLiterals(withoutFences(text));
  // A completed fenced example can follow an unpunctuated introduction.
  // Its final line, not the introduction, is the actual cut.
  if (body.trimEnd().length !== text.trimEnd().length) return;
  if (/(?<![!\\])\[$/.test(body)) return 'unfinished citation';
  if (/\n[ \t]*\r?\n[ \t]*$/.test(text)) return;
  const last = body.trimEnd().split('\n').at(-1) ?? '';
  if (
    last &&
    !last.includes('|') &&
    !/^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|~{3,}|`{3,})/.test(last) &&
    /[\p{L}\p{N}]$/u.test(last)
  ) {
    if (trailingTable(body.trimEnd(), true)) return 'incomplete table row';
    return 'possible mid-sentence length stop';
  }
}

// A new paragraph with an unrelated reference is not a repair of the
// previous dangling citation, even when the combined text ends cleanly.
export function closesBoundary(reason: string, previous: string, next: string) {
  switch (reason) {
    case 'unfinished citation': {
      const partial =
        openCitation.exec(previous.trimEnd()) ?? /(?<![!\\])\[$/.exec(previous);
      return (
        !!partial &&
        scanCitations(previous.slice(partial.index) + next)[0]?.index === 0
      );
    }
    case 'unfinished page locator': {
      const prefix = openLocator.exec(previous)?.[0];
      return (
        !!prefix &&
        completeLocator.test(prefix.slice(prefix.search(/[(（]/) + 1) + next)
      );
    }
    case 'unfinished clause':
    case 'possible mid-sentence length stop':
      return !/^[ \t]*\r?\n[ \t]*(?:\r?\n|#{1,6}\s|[-*+]\s|\d+[.)]\s|\||~{3,}|`{3,})/.test(
        previous.slice(previous.trimEnd().length) + next,
      );
    case 'open inline formula':
      return /^[^\r\n]*\\\)/.test((previous.endsWith('\\') ? '\\' : '') + next);
    case 'incomplete table row':
    case 'table header without data': {
      const table = trailingTable(
        maskLiterals(withoutFences(previous)).trimEnd(),
        true,
      );
      if (!table) return false;
      const rest = previous.slice(previous.trimEnd().length) + next;
      const row = table.rows.length
        ? table.rows.at(-1)! + rest.split(/\r?\n/, 1)[0]
        : /^[ \t]*\r?\n([^\r\n]+)/.exec(rest)?.[1];
      return !!row && tableCells(row).length === table.width;
    }
    default:
      return true; // The assembled text must still close every fence and formula.
  }
}

// Check the exact assigned heading sequence. Extra subheadings are allowed,
// but cannot replace or repeat a heading assigned to another part.
export function outlineIssues(
  text: string,
  assigned: string[],
  outline: string[],
  scope?: RequestScope,
  perSection = true,
) {
  const prose = withoutFences(text).replace(
    /\[\[VANE_(?:FORECAST|FIGURE_[A-Z])\]\]/g,
    '',
  );
  const issues = tableIssues(prose);
  const incomplete = unfinishedBlock(text);
  if (incomplete) issues.push('Incomplete ending in draft: ' + incomplete);
  if (
    scope &&
    (outline.length || scope.headings.length || scope.sectionCount)
  ) {
    const planIssue = outlineIssue(scope, outline);
    if (planIssue) issues.push(planIssue);
  }
  const children = new Map(
    scope?.headings.map((h) => [h.text, h.children] as const),
  );
  const expand = (s: string) => [
    { text: s, parent: null },
    ...(children.get(s) ?? []).map((text) => ({ text, parent: titleKey(s) })),
  ];
  const required = assigned.flatMap(expand);
  const known = new Set(outline.flatMap(expand).map((h) => titleKey(h.text)));
  const heads = Array.from(
    prose.matchAll(/^ {0,3}(#{1,6})[ \t]+(.+)$/gm),
    (m, index) => ({
      index,
      start: m.index,
      end: m.index + m[0].length,
      depth: m[1].length,
      name: titleKey(m[0]),
    }),
  );
  const opening = assigned[0] === outline[0];
  if (
    opening &&
    scope?.title &&
    (heads[0]?.depth !== 1 || heads[0].name !== titleKey(scope.title))
  )
    issues.push('Missing or changed report title: ' + scope.title);

  // H1 and H2 can have the same user-supplied name. Only H2 starts a
  // chapter. Match a requested child to its actual parent, even if several
  // chapters have a child with the same name.
  let parent: string | null = null;
  const matched: { head: (typeof heads)[number]; parent: string | null }[] = [];
  for (const head of heads) {
    if (head.depth === 1) {
      if (
        !opening ||
        head.index !== 0 ||
        (!scope?.title && known.has(head.name))
      )
        issues.push('Unexpected report title: ' + head.name);
    } else if (head.depth === 2) {
      parent = head.name;
      matched.push({ head, parent: null });
    } else if (!parent) {
      issues.push('Unexpected subheading before chapter: ' + head.name);
    } else if (known.has(head.name)) matched.push({ head, parent });
  }
  if (
    matched.length !== required.length ||
    required.some(
      (s, i) =>
        titleKey(s.text) !== matched[i].head.name ||
        s.parent !== matched[i].parent,
    )
  )
    issues.push(
      'Missing, duplicate or out-of-order headings. Required: ' +
        JSON.stringify(required.map((h) => h.text)),
    );
  const body = (value: string) =>
    replaceCitations(value, () => '')
      .replace(/^\s*#{1,6}[ \t]+.*$/gm, '')
      .trim();
  if (!/\p{L}/u.test(body(prose))) issues.push('No substantive prose');
  // A provider may report a normal stop after an unfinished section.
  // Require positive evidence of a broken ending, not a final full stop.
  const tail = heads.at(-1);
  if (tail && !prose.slice(tail.end).trim() && !known.has(tail.name))
    issues.push('Empty trailing heading: ' + tail.name);
  for (const { head } of matched) {
    let nextIndex = head.index + 1;
    while (nextIndex < heads.length && heads[nextIndex].depth > head.depth)
      nextIndex++;
    const next = heads[nextIndex];
    const section = prose.slice(head.end, next?.start);
    if (!/\p{L}/u.test(body(section)))
      issues.push('Empty section: ' + head.name);
    else if (next && unfinishedBlock(section))
      issues.push('Incomplete ending in section: ' + head.name);
    else if (perSection && head.depth === 2 && !hasCitation(section))
      issues.push('Missing section citation: ' + head.name);
  }
  return issues;
}
