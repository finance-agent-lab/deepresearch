import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { financialSegments, reportPeriod } from './financialSegments.ts';

export type FinancialCell = {
  partIndex: number;
  row: string;
  metric: string;
  label: string;
  value: string;
  unit: string;
  year?: string;
  period?: string;
  segment?: string;
  tableId: string;
};

const compact = (s: string) =>
  s.normalize('NFKC').replace(/−/g, '-').replace(/\s/g, '');
const split = (s: string) =>
  s
    .replace(/^\||\|$/g, '')
    // Some native PDFs give the suffix its own text run. Do not coalesce
    // arbitrary numbers or bridge an explicit column boundary.
    .replace(/\b((?:19|20)\d{2})[ \t]+(?=年(?:度|末)?(?:\s|\||$))/g, '$1')
    .split(/\s*\|\s*|\s{2,}|\t+/)
    .map(compact);
const number = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const money = /^(?:万|亿|千|百万)?元$/;
const financial =
  /(?:金额|营收|收入|利润|净额|现金|资产|负债|成本|费用|账款|余额|销售额|研发投入|收益|支出|权益|资金)/;
const rate =
  /^(?:本年(?:末)?比上年(?:末)?增减|本报告期比上年同期增减|变动比例|同比增减|同比增长|增减幅度)(?:\(%\))?$/;
const quarter = /^第[一二三四]季度$/;
const annual = /^((?:19|20)\d{2})年(?:末|度)?$/;
const relativePairs = [
  ['本期数', '上年同期数'],
  ['本期发生额', '上期发生额'],
  ['本报告期', '上年同期'],
];
const wrappedMetrics = [
  '归属于上市公司股东的净资产',
  '归属于上市公司股东的净利润',
  '归属于上市公司股东的扣除非经常性损益的净利润',
  '经营活动产生的现金流量净额',
];
export function isRelativeColumn(label: string) {
  return relativePairs.some((pair) => pair.includes(label));
}

function columns(cells: string[]) {
  const names = /^(?:科目|项目|指标|年度|时间|报告期|)$/.test(cells[0])
    ? cells.slice(1)
    : cells;
  const dates = names.filter((s) => !rate.test(s));
  if (
    dates.length < 2 ||
    dates.length > 8 ||
    new Set(names).size !== names.length
  )
    return;
  if (
    dates.every((s) => quarter.test(s)) ||
    relativePairs.some(
      (pair) =>
        dates.length === pair.length &&
        pair.every((label) => dates.includes(label)),
    ) ||
    (dates.every((s) => annual.test(s)) &&
      new Set(dates.map((s) => s.slice(0, 4))).size === dates.length &&
      new Set(dates.map((s) => s.endsWith('末'))).size === 1)
  )
    return names;
}

// Only join an exact variance heading between its original date columns.
// A bare two-year header may be the first line of a four-column panel.
function wrappedColumns(cells: string[], lines: string[], i: number) {
  if (
    cells.at(-1) === '本报告期比上年同期' &&
    compact(lines[i + 1] ?? '') === '增减'
  ) {
    const header = columns([...cells.slice(0, -1), '本报告期比上年同期增减']);
    if (header) return { header, end: i + 1 };
  }
  const [first, second, prefix = ''] = cells;
  if (cells.length > 3 || !annual.test(first) || !annual.test(second)) return;
  const change = first.endsWith('末') ? '本年末比上年末增减' : '本年比上年增减';
  let fragment = prefix;
  for (let j = i + 1; j < lines.length && j <= i + 4; j++) {
    const next = split(lines[j]);
    if (next.length > 2) return;
    const last = next.at(-1)!;
    if (annual.test(last)) {
      if (fragment + next.slice(0, -1).join('') !== change) return;
      const header = columns([first, second, change, last]);
      if (header) return { header, end: j };
      return;
    }
    if (next.length !== 1 || !last) return;
    fragment += last;
    if (!change.startsWith(fragment)) return;
  }
}

function yearOf(label: string, year?: string) {
  if (annual.test(label)) return label.slice(0, 4);
  if (!year) return;
  return relativePairs.some(([, prior]) => prior === label)
    ? String(Number(year) - 1)
    : year;
}

// Native PDF extraction can split one table into several adjacent blocks.
// Use the reported page and row, never a title from another page or the
// document's publication date. Do not make a unit global to a whole PDF.
export function financialCells(source: Chunk): FinancialCell[] {
  if (
    source.metadata.evidenceType !== 'excerpt' ||
    source.metadata.method === 'ocr'
  )
    return [];
  const output: FinancialCell[] = [];
  let page: number | undefined;
  let report: ReturnType<typeof reportPeriod>;
  let table = 0;
  let labels: string[] = [];
  let unit = '';
  let incompatibleUnit = false;
  let continuation = '';
  const reset = () => {
    labels = [];
    unit = '';
    incompatibleUnit = false;
    continuation = '';
  };
  for (const [partIndex, part] of evidencePassages(source).entries()) {
    const nextPage = part.page ?? source.metadata.page;
    if (!nextPage || nextPage !== page || part.needsReview) {
      reset();
      report = undefined;
    }
    page = nextPage;
    if (part.needsReview) continue;
    const lines = part.text.split('\n').map((s) => s.trim());
    for (let i = 0; i < lines.length; i++) {
      const row = lines[i];
      const text = compact(row);
      const heading = reportPeriod(text);
      if (heading) {
        reset();
        report = heading;
        continue;
      }
      const declaration = text.match(
        /^(?:单位:)?(?:人民币)?((?:万|亿|千|百万)?元)(?:[,;]?币种:(?:人民币|CNY|RMB))?$/i,
      );
      if (declaration) {
        // A bare unit following a separate foreign currency declaration
        // cannot silently convert those values into renminbi.
        if (
          incompatibleUnit &&
          !labels.length &&
          !/(?:人民币|CNY|RMB)/i.test(text)
        )
          continue;
        reset();
        unit = declaration[1];
        continue;
      }
      if (/^币种:(?:人民币|CNY|RMB)$/i.test(text)) continue;
      if (/^(?:单位|币种):/.test(text)) {
        reset();
        incompatibleUnit = true;
        continue;
      }
      const cells = split(row);
      const wrapped = wrappedColumns(cells, lines, i);
      let header = wrapped?.header ?? columns(cells);
      if (wrapped) i = wrapped.end;
      if (quarter.test(text) && i + 7 < lines.length) {
        const quarters = ['第一季度', '第二季度', '第三季度', '第四季度'];
        if (
          quarters.every(
            (name, j) =>
              compact(lines[i + 2 * j]) === name &&
              compact(lines[i + 2 * j + 1]).replace(/月份/g, '月') ===
                '(' + (j * 3 + 1) + '-' + (j * 3 + 3) + '月)',
          )
        ) {
          header = quarters;
          i += 7;
        }
      }
      if (header) {
        if (header.includes('本报告期') && (!page || !report)) {
          reset();
          continue;
        }
        // A balance-sheet panel may be followed by the income panel of the
        // same annual table. Only this precise transition shares its unit.
        const balanceToIncome =
          labels.length === header.length &&
          labels.some((h) => h.endsWith('年末')) &&
          labels.every((h, j) => h.replace(/年末/g, '年') === header[j]);
        if (labels.length && !balanceToIncome) unit = '';
        labels = header;
        table++;
        continuation = '';
        continue;
      }
      if (!labels.length) {
        reset();
        continue;
      }
      // A long metric may occupy several lines. Only exact, known names can
      // span those lines, even when the value row is purely numeric.
      if (
        text &&
        cells.length === 1 &&
        wrappedMetrics.some((name) => name.startsWith(continuation + text))
      ) {
        continuation += text;
        continue;
      }
      const standalone = wrappedMetrics.includes(continuation);
      const first = standalone ? '' : cells[0];
      const values = standalone ? cells : cells.slice(1);
      const inline = first.match(/^(.+)\(([^()]+)\)$/);
      const metric = continuation + (inline?.[1] ?? first);
      if (
        (continuation && !wrappedMetrics.includes(metric)) ||
        values.length !== labels.length ||
        !values.every(
          (v) =>
            number.test(v.replace(/%$/, '')) ||
            /^(?:不适用|—|-|--|\/)$/.test(v),
        )
      ) {
        reset();
        continue;
      }
      continuation = '';
      if (
        !financial.test(metric) ||
        /率|占比|增减|同比|数量|每股|[%/]/.test(metric)
      )
        continue;
      const denomination = inline?.[2] ?? unit;
      if (
        incompatibleUnit ||
        !money.test(denomination) ||
        (unit && unit !== denomination)
      )
        continue;
      // Annual statements can list oldest first or newest first. A growth
      // column refers to the latest period regardless of its column position.
      const latest =
        labels
          .filter((h) => annual.test(h))
          .map((h) => h.slice(0, 4))
          .sort()
          .at(-1) ?? report?.year;
      for (const [j, label] of labels.entries()) {
        const percentage = rate.test(label);
        const value = percentage ? values[j].replace(/%$/, '') : values[j];
        if (
          !number.test(value) ||
          (percentage && !label.includes('%') && !values[j].endsWith('%'))
        )
          continue;
        const cellYear = percentage ? latest : yearOf(label, report?.year);
        output.push({
          partIndex,
          row,
          metric,
          label,
          value,
          unit: percentage ? '%' : denomination,
          year: cellYear,
          ...(report?.firstHalf && cellYear && isRelativeColumn(label)
            ? { period: cellYear + '-1-6月' }
            : {}),
          tableId: String(table),
        });
      }
    }
  }
  return [...output, ...financialSegments(source)];
}
