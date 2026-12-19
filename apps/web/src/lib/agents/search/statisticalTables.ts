import { claimContext, timeWindow } from './claimContext.ts';
import { replaceCitations, scanCitations } from '../../utils/citations.ts';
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

type Part = ReturnType<typeof evidencePassages>[number];

const tradeHeading =
  /^([\p{L}\d—–~-]{0,32}?)(?:贸易|(?:贸易|进出口)?(?:流向|方向))\|(?:进口|出口)(?:\((?:统计公报|公报)?表(\d+)\))?\|/u;

// In year-by-year comparisons each column names its own flow. A combined
// 进出口 column must never stand in for either direction.
export function annualTradeColumns(headers: string[]) {
  if (!/^(?:期间|年度|年份)$/.test(headers[0])) return;
  const columns = headers.map(
    (header) =>
      header.match(
        /^([\p{L}]{0,24}(?<!进)(?:进口|出口)(?:数量|金额))(?:\([^()]+\))?$/u,
      )?.[1] ?? '',
  );
  if (
    columns.some(Boolean) &&
    headers.every(
      (header, i) =>
        !i ||
        columns[i] ||
        /^(?:来源|(?:\p{L}*产量|进出口(?:数量|金额))(?:\([^()]+\))?)$/u.test(
          header,
        ),
    )
  )
    return columns;
}

const pairedTrade = /^((?:19|20)\d{2}年)(数量|金额)\(([\p{L}]{1,8})\)及同比$/u;

export function pairedTradeHeaders(headers: string[]) {
  return (
    headers.length > 1 &&
    headers[0].endsWith('贸易') &&
    headers.slice(1).every((header) => pairedTrade.test(header))
  );
}

// A report may put the direction in the first cell and each growth rate
// in a separate column. Bind only explicitly named measures. The header
// can supply a year and product, never the row's citations or any values.
export function tradeTableRow(
  headers: string[],
  cells: string[],
  unresolved?: (cell: string) => void,
) {
  const compact = (s: string) => s.replace(/[\s*]/g, '');
  const scope = compact(replaceCitations(headers[0], () => ''));
  if (!tradeHeading.test(scope + '|' + compact(cells[0]) + '|')) return;
  // A comparison can print the year in each header and put the change in
  // parentheses. Keep both claims with that cell's own source and year.
  if (pairedTradeHeaders(headers) && !/\d/.test(scope)) {
    return cells.slice(1).flatMap((cell, i) => {
      const [, year, measure, unit] = headers[i + 1].match(pairedTrade)!;
      const prefix = year + scope + ' | ' + cells[0] + ' | ' + measure;
      const pair = cell
        .replace(/\*\*/g, '')
        .trim()
        .match(
          /^([+-]?[\d,.]+)\s*(?:\(\s*(?:同比\s*)?([+-]?\d+(?:\.\d+)?%)\s*\))?(\s*(?:\[\d+\]\s*)*)$/,
        );
      // Bare numbers are normally ignored in prose. Never let a malformed
      // trade cell or an unknown denomination bypass the numeric check.
      const supported =
        measure === '金额'
          ? /^(?:万亿|亿|百万|万|千)?元$/
          : /^(?:(?:万亿|亿|百万|万|千)个|(?:万亿|亿|百万|万|千)?(?:块|台|吨|片|辆|件|套|颗|架))$/;
      if (!pair || !decimal.test(pair[1]) || !supported.test(unit)) {
        if (/\d/.test(replaceCitations(cell, () => '')))
          unresolved?.(headers[i + 1] + ' | ' + cell);
        return [prefix + cell];
      }
      const [, value, change, source] = pair;
      const rows = [prefix + value + unit + ' ' + source];
      if (change) rows.push(prefix + '同比' + change + ' ' + source);
      return rows;
    });
  }
  const bound = cells.map((cell, i) => {
    if (i === 0) return scope + ' | ' + cell;
    const measure = compact(headers[i]).match(
      /^(数量|金额)(同比(?:增长|增减|增速|增长率)?|比上年增长)?(?:\([^()]+\))?$/,
    );
    if (!measure || !/^\**[+-]?\d/.test(cell)) return cell;
    return measure[1] + (measure[2] ? '同比' : '') + cell;
  });
  // A single trailing citation covers the row. Once individual measures
  // carry citations, no measure may borrow its neighbor's source.
  if (!bound.slice(1, -1).some((cell) => scanCitations(cell).length))
    return [bound.join(' | ')];
  const shared = headers.at(-1) === '来源' ? bound.pop()! : '';
  return bound
    .slice(1)
    .map(
      (cell) =>
        bound[0] +
        ' | ' +
        cell +
        (scanCitations(cell).length ? '' : ' ' + shared),
    );
}

// When a row explicitly names a commodity or table number, a match on the
// same direction and numeric value elsewhere in the bulletin is insufficient.
export function matchesTradeTable(
  context: string,
  segment?: string,
  table?: string,
) {
  const row = context.replace(/\*/g, '').match(tradeHeading);
  if (!row) return true;
  if (row[2] && row[2] !== table) return false;
  const generic =
    /^(?:(?:19|20)\d{2}年|年度|全年|1月?[-—–至~]12月|我国|中国|全国|海关|主要商品)*$/;
  // A commodity name may itself prefix another product (e.g. integrated
  // circuits and the machinery used to manufacture them).
  return (
    generic.test(row[1]) ||
    (!!segment &&
      row[1].endsWith(segment) &&
      generic.test(row[1].slice(0, -segment.length)))
  );
}

// The annual bulletin prints the year and trade direction in the table
// title. A commodity row carries its own physical unit but the currency
// comes from the amount column. Never reuse a unit across these two pairs.
export function annualBulletinCells(part: Part) {
  if (part.page || part.needsReview || !part.content.startsWith('[网页 第 '))
    return [];
  const lines = part.text.normalize('NFKC').replace(/−/g, '-').split('\n');
  if (lines.length !== 4 || !/^同表 \[网页 第 \d+ 段\]$/.test(lines[2]))
    return [];
  const title = lines[0]
    .replace(/\s/g, '')
    .match(
      /^表(\d+)((?:19|20)\d\d)年(?:规模以上工业主要产品产量|主要商品(进口|出口)数量、金额)及其增长速度(?:\[\d+\])?$/,
    );
  if (!title) return [];
  const [, table, year, direction] = title;
  const labels = split(lines[1]);
  const [segment, unit, ...values] = split(lines[3]);
  const expected = direction
    ? [
        '商品名称',
        '单位',
        '数量',
        '比上年增长(%)',
        '金额(亿元)',
        '比上年增长(%)',
      ]
    : ['产品名称', '单位', '产量', '比上年增长(%)'];
  if (
    labels.length !== expected.length ||
    !labels.every((v, i) => v === expected[i]) ||
    !/^[\p{L}\d·-]{2,60}$/u.test(segment) ||
    !/^(?:万亿|亿|百万|万|千)?(?:块|个|台|吨|片|辆|件|套|颗|架)$/.test(unit) ||
    values.length !== labels.length - 2 ||
    !values.every((v) => decimal.test(v))
  )
    return [];
  return values.map((value, i) => ({
    table,
    year,
    window: '1-12',
    segment,
    value,
    change: i % 2 === 1,
    unit: i % 2 ? '%' : i < 2 ? unit : '亿元',
    metric: direction ? direction + (i < 2 ? '数量' : '金额') : 'output',
  }));
}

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
