import { claimContext, timeWindow } from './claimContext.ts';
import type { evidencePassages } from '../../utils/pdfEvidence.ts';

const month = '(?:1[0-2]|0?[1-9])';
const dated = new RegExp(
  '(?<!\\d)(?:前(' +
    month +
    ')个?月|(?:(' +
    month +
    ')月?[-—–至~])?(' +
    month +
    ')月)(?!\\d+日)',
  'g',
);

// A growth rate following a volume normally inherits the most recent period
// in that sentence, not every other window that appears later in it.
export function statisticalWindow(prefix: string) {
  const last = [...prefix.replace(/\s/g, '').matchAll(dated)].at(-1);
  if (!last) return timeWindow(prefix);
  const [, first, start, end] = last;
  return first
    ? '1-' + Number(first)
    : Number(start ?? end) + '-' + Number(end);
}

const decimal = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const split = (line: string) =>
  line.split('|').map((s) => s.replace(/\s/g, ''));
const period = new RegExp('^(?:' + month + '月?[-—–至~])?' + month + '月$');

// Admit only complete, explicitly paired HTML table extracts. Adjacent
// paragraphs, PDF text, OCR, and numeric headers of unknown layout are not
// licenses to assign a unit or date to an otherwise unlabelled cell.
export function statisticalCells(
  part: ReturnType<typeof evidencePassages>[number],
) {
  if (part.page || part.needsReview || !part.content.startsWith('[网页 第 '))
    return [];
  const lines = part.text.normalize('NFKC').replace(/−/g, '-').split('\n');
  if (lines.length < 4 || !/^同表 \[网页 第 \d+ 段\]$/.test(lines.at(-2)!))
    return [];
  const [first, ...dates] = split(lines.at(-4)!);
  const labels = split(lines.at(-3)!);
  const [name, ...values] = split(lines.at(-1)!);
  const row = name.match(/^(?:其中:)?([^()]{2,60})\(([^()]+)\)$/);
  if (
    !row ||
    !/^(指标|项目|品种|名称)$/.test(first) ||
    !dates.length ||
    dates.length > 6 ||
    new Set(dates.map(statisticalWindow)).size !== dates.length ||
    !dates.every((d) => period.test(d)) ||
    labels.length !== 2 * dates.length ||
    values.length !== labels.length ||
    !values.every((v) => decimal.test(v)) ||
    !labels.every((v, i) =>
      i % 2 ? /^同比(?:增长|增减|变化)\(%\)$/.test(v) : v === '绝对量',
    )
  )
    return [];
  const { year } = claimContext(lines.slice(0, -4).join(' '));
  const [, segment, unit] = row;
  return values.map((value, i) => ({
    value,
    unit: i % 2 ? '%' : unit,
    segment,
    year,
    window: statisticalWindow(dates[Math.floor(i / 2)]),
    change: Boolean(i % 2),
  }));
}
