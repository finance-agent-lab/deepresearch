import type { WritingScope } from './types';
import { isFormatSection, type RequestScope } from './requestScope.ts';
import type { Message } from '../../types';
import type { StreamTextOutput } from '../../models/types';
import { isPublicReportText, reportDigest } from '../../utils/reportIntegrity.ts';
import {
  protectedBlocks,
  maskNonProse,
  withoutFences,
} from '../../utils/citations.ts';
import { modelCapacity } from '../../models/context.ts';
import { traceEvent, tracing } from '../../trace.ts';
import { tableCells, tableDividerWidth, unfinishedBlock } from './reportAudit.ts';
// Count the same visible prose during drafting, publication and replay.
export function reportLength(writing: WritingScope) {
  const { minimum: min, maximum, target, unit } = writing;
  const max = maximum || Infinity;
  const words =
    unit === 'words'
      ? new Intl.Segmenter(undefined, { granularity: 'word' })
      : null;
  function size(text: string) {
    const prose = withoutFences(text);
    if (!words) return Array.from(prose.replace(/\s/g, '')).length;
    let count = 0;
    for (const part of words.segment(prose)) if (part.isWordLike) count++;
    return count;
  }
  function part(written: number, remaining: number) {
    const room = max - written;
    const floor = Math.max(0, min - written);
    // Bounds apply to the whole manuscript. Only an explicit target guides
    // approximate allocation. A ceiling is never a prompt to fill the space.
    const bounds = [
      floor && 'at least ' + floor + ' ' + unit,
      maximum && 'at most ' + room + ' ' + unit,
    ]
      .filter(Boolean)
      .join(' and ');
    const instructions = [
      `Overall length in ${unit} includes headings, citations and inserted material, excludes whitespace and fenced code. Already written: ${written}.`,
    ];
    if (bounds)
      instructions.push(
        remaining === 1
          ? 'Use ' + bounds + ' in this final part.'
          : `Across all ${remaining} remaining parts together, including this one, use ${bounds}. Leave room for later parts.`,
      );
    if (target > written) {
      const aim = Math.ceil((target - written) / remaining);
      instructions.push(
        `Aim for about ${aim} ${unit} in this part toward the requested overall target of ${target}.`,
      );
    }
    return {
      instruction: bounds || target ? '\n' + instructions.join(' ') : '',
      issue(text: string) {
        if (!min && !maximum) return;
        const measured = size(text);
        if (remaining > 1 && measured >= room)
          return `Shorten this part to leave room for the remaining parts within the overall limit of ${maximum} ${unit}.`;
        if ((remaining === 1 && measured < floor) || measured > room)
          return `This part has ${measured} ${unit}. Revise it to ${bounds}.`;
      },
    };
  }
  function valid(text: string) {
    if (!min && !maximum) return true;
    const n = size(text);
    return n >= min && n <= max;
  }
  return { part, size, valid };
}

// Schedule work using the model's interpretation of the whole document.
export function writingTasks(writing: WritingScope, model: string, deep = false) {
  const capacity = modelCapacity(model);
  const perBlock = Math.max(
    1,
    Math.min(
      writing.unit === 'words' ? 1800 : 3000,
      Math.floor(Math.min(capacity.maxOutput, capacity.windowTokens / 4) * 0.6),
    ),
  );
  return Math.max(
    writing.split || (deep && !writing.concise && !writing.maximum && !writing.target)
      ? 2
      : 1,
    Math.ceil(Math.max(writing.target, writing.minimum) / perBlock),
  );
}

// Allocate all turns before generation. A front page or a substantive
// appendix cannot consume the only continuation for a long main chapter.
export function writingSchedule(
  groups: string[][],
  scope: RequestScope,
  writing: WritingScope,
  model: string,
  deep: boolean,
) {
  const substantive = groups.map((group) =>
    group.filter((name) => !isFormatSection(name, scope)),
  );
  let remaining = substantive.filter((group) => group.length).length;
  let turns = writingTasks(writing, model, deep);
  const schedule = groups.map((group, i) => {
    if (!substantive[i].length) return { blocks: 1, children: [] };
    const children = group.length === 1
      ? scope.headings.find((h) => h.text === group[0])?.children ?? []
      : [];
    const blocks = group.length === 1
      ? Math.max(
          1,
          Math.ceil(turns / remaining),
          !writing.concise ? children.length : 0,
        )
      : 1;
    turns = Math.max(0, turns - blocks);
    remaining--;
    return { blocks, children };
  });
  if (turns && groups.some((group) => group.length))
    throw new Error('Incomplete writing schedule');
  return schedule;
}

function paragraphs(text: string) {
  const protectedRanges = protectedBlocks(text);
  const rows: { start: number; content: string }[] = [];
  let start = 0,
    range = 0;
  for (const m of text.matchAll(/(?:\r?\n[ \t]*){2,}/g)) {
    while (
      range < protectedRanges.length &&
      protectedRanges[range].end <= m.index
    )
      range++;
    if (protectedRanges[range]?.index < m.index) continue;
    rows.push({ start, content: text.slice(start, m.index) });
    start = m.index + m[0].length;
  }
  rows.push({ start, content: text.slice(start) });
  return rows;
}

// Long continuations can replay the entire preceding response. Find the
// longest exact suffix/prefix in linear time, even for repetitive transcripts.
function boundaryOverlap(previous: string | string[], next: string | string[]) {
  const size = Math.min(previous.length, next.length);
  if (!size) return 0;
  const prefix = new Uint32Array(size);
  let n = 0;
  for (let i = 1; i < size; i++) {
    while (n && next[n] !== next[i]) n = prefix[n - 1];
    if (next[n] === next[i]) n++;
    prefix[i] = n;
  }
  n = 0;
  for (let i = previous.length - size; i < previous.length; i++) {
    while (n && next[n] !== previous[i]) n = prefix[n - 1];
    if (next[n] === previous[i]) n++;
  }
  return n;
}

export function continuationOverlap(previous: string, next: string) {
  const n = boundaryOverlap(previous, next);
  const offset = previous.length - n;
  const replay = next.slice(0, n);
  if (
    !n ||
    (offset &&
      /[\p{Script=Latin}\p{N}]/u.test(previous[offset - 1]) &&
      /^[\p{Script=Latin}\p{N}]/u.test(replay))
  )
    return 0;
  // Equal rows, code lines, and formula terms are not proof of a replay.
  // A continuation may even begin inside the same literal structure.
  if (
    replay.includes('|') ||
    replay.includes('`') ||
    replay.includes('$$') ||
    replay.includes('\\[') ||
    replay.includes('\\(') ||
    protectedBlocks(previous).some((p) => p.end > offset) ||
    unfinishedBlock(previous)?.startsWith('open ')
  )
    return 0;
  // Only remove unambiguous prose starting at a sentence boundary. A long
  // repeated fragment inside a sentence may carry a different qualifier.
  const startsSentence =
    !offset || /[。！？.!?\n]\s*$/u.test(previous.slice(0, offset));
  if (!startsSentence || !/\p{L}.*\p{L}/u.test(replay)) return 0;
  return /[。！？.!?]\s*$/u.test(replay) ||
    (!offset && n >= 12 && /(?:\p{L}[^\p{L}]*){6}/u.test(replay))
    ? n
    : 0;
}

// A blank line ends a Markdown table. When a writer continues one with
// unheaded rows, keep its column headings attached to those rows.
function joinSeparator(previous: string, next: string) {
  if (!previous) return '';
  if (!previous.includes('|') || !next.includes('|')) return '\n\n';
  const [first, second = ''] = next.split(/\r?\n/, 2);
  const lines = previous.split(/\r?\n/);
  const i = lines.findLastIndex((line) => tableDividerWidth(line) > 0);
  if (i < 1 || tableDividerWidth(second)) return '\n\n';
  const width = tableDividerWidth(lines[i]);
  // An explicitly delimited but incomplete continuation must stay in
  // the table so the column audit can see the defect and request repair.
  const row = first.trim();
  if (
    (tableCells(first).length === width ||
      (row.startsWith('|') && row.endsWith('|') && !row.endsWith('\\|'))) &&
    lines.slice(i - 1).every((line) => tableCells(line).length === width)
  )
    return previous.includes('\r\n') ? '\r\n' : '\n';
  return '\n\n';
}

// Required headings can span more than one turn. Place a task at the start
// of its allotted span and an objection at the end, after its evidence.
// Within each list, give every id exactly one home, even when multiple
// children share a block or the question applies to the whole chapter.
function blockAssignments(
  count: number,
  childCount: number,
  ids: readonly number[],
  childIds: readonly number[],
  atEnd: boolean,
) {
  if (new Set(ids).size !== ids.length ||
      ids.some((n) => !Number.isSafeInteger(n) || n < 1) ||
      childIds.length !== (childCount ? ids.length : 0) ||
      childIds.some((n) => !Number.isSafeInteger(n) || n < 0 || n > childCount))
    throw new Error('Invalid research plan');
  const byBlock = new Map<number, number[]>();
  const byChild = new Map<number, number[]>();
  for (const [i, id] of ids.entries()) {
    const child = childCount ? childIds[i] : 0;
    if (!byChild.has(child)) byChild.set(child, []);
    byChild.get(child)!.push(id);
  }
  for (const [child, items] of byChild) {
    const start = !childCount ? 0 : child ? Math.floor(((child - 1) * count) / childCount) : count - 1;
    const end = child ? Math.floor((child * count) / childCount) : count;
    const width = Math.max(1, end - start);
    for (const [i, id] of items.entries()) {
      const block = start + (atEnd
        ? Math.ceil(((i + 1) * width) / items.length)
        : 1 + Math.floor((i * width) / items.length));
      if (!byBlock.has(block)) byBlock.set(block, []);
      byBlock.get(block)!.push(id);
    }
  }
  return byBlock;
}

// Each turn has a distinct job within the same chapter. The audit, rewrite,
// lookup and final numbering still operate on the assembled chapter.
export async function composeBlocks(
  messages: Message[],
  count: number,
  generate: (input: Message[], index: number) => Promise<string>,
  onJoin?: (detail: {
    block: number;
    before: number;
    generated: number;
    repeated: number;
    added: number;
    after: number;
  }) => void,
  children: readonly string[] = [],
  taskIndices: readonly number[] = [],
  taskChildren: readonly number[] = [],
  challenges: readonly { requestIndex: number; childIndex?: number }[] = [],
) {
  if (!Number.isSafeInteger(count) || count < 1)
    throw new Error('Invalid research plan');
  const byBlock = blockAssignments(count, children.length, taskIndices, taskChildren, false);
  const challengeBlocks = blockAssignments(
    count, children.length,
    challenges.map((c) => c.requestIndex),
    children.length ? challenges.map((c) => c.childIndex!) : [],
    true,
  );
  if (count === 1) return generate(messages, 1);
  let assembled = '';
  const parts = new Set<string>();
  const prior: string[] = [];
  const lookups = new Set<string>();
  for (let i = 1; i <= count; i++) {
    const first = i === 1,
      last = i === count;
    const assigned = children.slice(
      Math.ceil(((i - 1) * children.length) / count),
      Math.ceil((i * children.length) / count),
    );
    const tasks = byBlock.get(i) ?? [];
    const objections = challengeBlocks.get(i) ?? [];
    const assignment = children.length
      ? (first ? 'Open with the required section heading. ' : '') +
        (assigned.length
          ? 'Develop these required child headings in this block only, each with substantive content, in order: ' +
            JSON.stringify(assigned) + '. '
          : 'Continue the current child section with new analysis. Do not repeat its heading. ') +
        (tasks.length
          ? 'Develop the assigned taskIndex values ' + JSON.stringify(tasks) +
            ' under their corresponding headings. Give a separate finding and basis or specific limitation for each. Resolve chapter-wide tasks in the synthesis. '
          : '') +
        (last
          ? 'Resolve remaining questions and finish the assigned chapter.'
          : 'Do not anticipate the remaining headings or close the whole chapter.')
      : taskIndices.length > 1 || (taskIndices.length && challenges.length)
        ? (first ? 'Open with the exact required heading and provisional answer. ' : '') +
          (tasks.length
            ? 'Develop the assigned taskIndex values ' + JSON.stringify(tasks) +
              ' in order, giving each its own finding and basis or precise limitation. '
            : 'Extend the current question with a distinct comparison, competing explanation or test. ') +
          (last
            ? 'Resolve remaining issues, include outstanding markers once and complete the chapter.'
            : 'Do not conclude the whole chapter or preempt later tasks.')
      : first
      ? 'Open the assigned section with its exact required heading and provisional answer. Develop the observed baseline and scope. Leave the tests of that answer and closing implication for later blocks.'
      : last
        ? 'Test the strongest remaining objection and alternative, settle the conditional judgment, and finish this assignment. Include any outstanding required markers once.'
        : 'Advance the next unanswered aspect in the requested order. Compare distinct observations, trace a driver or test a mechanism. Leave the final judgment for the closing block.';
    const turn: Message[] = [
      ...messages,
      ...(assembled
        ? [{ role: 'assistant' as const, content: assembled }]
        : []),
      {
        role: 'user',
        content:
          'Write only block ' +
          i +
          ' of ' +
          count +
          ' within this assignment. ' +
          assignment +
          (objections.length
            ? ' Address the assigned challenge requestIndex values ' + JSON.stringify(objections) +
              ' here, each under its assigned heading. Check the observation against the exact proposition, including its scope and qualifications. Do not assume it succeeds.'
            : challenges.length
              ? ' Other blocks cover the requested challenges. Develop the relevant evidence here without repeating those evaluations.'
              : '') +
          ' The assigned length is shared across all its blocks. Aim for a proportional share. End at a complete paragraph. Keep citations with their claims and finish each table, chart and formula in the same block. Do not print block labels or planning notes.' +
          (first
            ? ''
            : ' Continue the preceding text without repeating the title, headings, evidence or exact wording. Do not add any # or ## heading.') +
          (last ? '' : ' Do not append lookup requests yet.'),
      },
    ];
    // Keep control lines out of the continuation and return them together
    // to the chapter-level validator, even if emitted before the last block.
    const response = await generate(turn, i);
    const protectedRanges = response.includes('[[RESEARCH')
      ? protectedBlocks(response)
      : [];
    let part = response
      .replace(
        /^[ \t]*\[\[RESEARCH [^\[\]\r\n]+\]\][ \t]*$/gm,
        (line, offset: number) => {
          if (protectedRanges.some((r) => r.index <= offset && offset < r.end))
            return line;
          lookups.add(line.trim());
          return '';
        },
      )
      .trim();
    // Match only exact, whole paragraphs, including continuations that
    // replay more than one block. Keep the new text's original line endings.
    const rows = paragraphs(part);
    const generated = part.length;
    const replayed = boundaryOverlap(
      prior,
      rows.map((r) => r.content),
    );
    // If a partial overlap includes data, preserve it for content review.
    // Only a replay of the entire preceding assignment is unambiguous.
    const skip =
      replayed !== prior.length &&
      rows.slice(0, replayed).some(({ content }) =>
        content.includes('|') || protectedBlocks(content).length > 0,
      )
        ? 0
        : replayed;
    part = part.slice(rows[skip]?.start ?? part.length);
    if (!part || parts.has(part) || !part.isWellFormed())
      throw new Error('Report generation incomplete');
    const before = assembled.length;
    const fresh = rows.slice(skip).map((r) => r.content);
    const separator = joinSeparator(prior.at(-1) ?? '', fresh[0]);
    if (separator && separator !== '\n\n')
      fresh[0] = prior.pop() + separator + fresh[0];
    prior.push(...fresh);
    assembled += separator + part;
    onJoin?.({
      block: i,
      before,
      generated,
      repeated: generated - part.length,
      added: part.length,
      after: assembled.length,
    });
    parts.add(part);
  }
  if (parts.size !== count || !assembled)
    throw new Error('Report generation incomplete');
  return [assembled, ...lookups].join('\n\n');
}

// Deliver only the approved artifact. Split at actual Markdown boundaries,
// preserving every character, including whitespace, page labels and CRLF.
export function publishedBlocks(text: string) {
  const protectedRanges = protectedBlocks(text);
  let start = 0,
    range = 0;
  const result: string[] = [];
  // A single long paragraph can be divided at complete sentences. Preserve
  // multi-line tables and code, and never separate a claim from its marker.
  const prose = maskNonProse(text);
  for (const match of text.matchAll(
    /^ {0,3}#{2,3}[ \t]+|(?:\r?\n[ \t]*){2,}(?=\S)|[。！？]|[.!?](?=\s)/gm,
  )) {
    const heading = match[0].includes('#');
    const sentence = !heading && !match[0].includes('\n');
    const end = heading ? match.index : match.index + match[0].length;
    if (
      sentence &&
      (end - start < 1200 ||
        !prose[match.index]?.trim() ||
        /^[”’」』"']*\**[ \t]*\[/.test(text.slice(end)) ||
        text.length - end < 120)
    )
      continue;
    if (sentence) {
      const line = text.slice(text.lastIndexOf('\n', match.index) + 1, end);
      if (/^\s*(?:#|>|\||[-*+] |\d+\. )/m.test(line) || line.includes('|'))
        continue;
    }
    while (range < protectedRanges.length && protectedRanges[range].end <= end)
      range++;
    if (protectedRanges[range]?.index < end) continue;
    const chunk = text.slice(start, end);
    if (
      !chunk.trim() ||
      (!heading &&
        !sentence &&
        chunk.length < Math.min(600, Math.max(80, text.length / 8))) ||
      /^ {0,3}#{1,6}\s[^\n]*$/.test(chunk.trimEnd())
    )
      continue;
    result.push(chunk);
    start = end;
  }
  if (start < text.length) result.push(text.slice(start));
  return result;
}

export async function* streamApprovedReport(
  writer: AsyncIterable<StreamTextOutput>,
): AsyncGenerator<StreamTextOutput> {
  for await (const outcome of writer) {
    // Both search and chat publish incrementally. A hidden span in the last
    // chapter must stop the first frame as well, even with a valid digest.
    if (!isPublicReportText(outcome.contentChunk))
      throw new Error('Report verification failed');
    const blocks = publishedBlocks(outcome.contentChunk);
    if (
      !blocks.length ||
      !outcome.contentChunk.isWellFormed() ||
      blocks.join('') !== outcome.contentChunk
    )
      throw new Error('Report generation incomplete');
    traceEvent('report.publish', {
      version: 1,
      characters: outcome.contentChunk.length,
      blocks: blocks.length,
    });
    let offset = 0;
    for (const [i, contentChunk] of blocks.entries()) {
      yield {
        contentChunk,
        toolCallChunk: [],
        additionalInfo: {
          ...(i === blocks.length - 1 ? outcome.additionalInfo : {}),
          reportBlock: i + 1,
        },
      };
      // Code after yield runs only when the consumer advances. A cancelled
      // stream must never leave a receipt for an unconsumed tail.
      const end = offset + contentChunk.length;
      if (tracing())
        traceEvent('report.publish.block', {
          block: i + 1, start: offset, end, digest: reportDigest(contentChunk, [], ''),
        });
      offset = end;
    }
    traceEvent('report.publish.end', { characters: offset, blocks: blocks.length });
  }
}
