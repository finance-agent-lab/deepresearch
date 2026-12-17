import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { scalePattern } from '../../utils/measurement.ts';
import { claimContext, timeWindow } from './claimContext.ts';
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
  issuer?: string;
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
const margin = /^(?:毛利率|净利率|营业利润率|净资产收益率|资产负债率)$/;
const points = /^(增加|减少|上升|下降)(\d+(?:\.\d+)?)个百分点$/;
export const physicalUnit = /(?:吨|台|辆|件|套|块|片|架|颗)$/;
const quantityUnit = new RegExp(
  '^(?:' + scalePattern + ')?' + physicalUnit.source,
);

// Native PDF table reconstruction keeps the metric, footnote, unit and
// dated column labels together. Accept only a complete, unambiguous row.
export function quarterlyQuantities(
  part: ReturnType<typeof evidencePassages>[number],
  partIndex: number,
): FinancialCell[] {
  if (!part.page || part.needsReview) return [];
  const lines = part.text.split('\n');
  const issuer = /年\s*第[一二三四]季度报告/.test(lines[0])
    ? claimContext(lines[0]).issuer
    : undefined;
  const out: FinancialCell[] = [];
  for (const [i, line] of lines.entries()) {
    const row = line.trim();
    if (!/^表格\s*\|/.test(row)) continue;
    const [, heading, ...columns] = row.split('|').map(compact);
    const title = heading.match(/^([^()]{2,30})(?:\(\d+\))?\(([^()]+)\)$/);
    if (
      !title ||
      !quantityUnit.test(title[2]) ||
      columns.length < 2 ||
      !/(?:数量|销量|产量|产能|出货量|交付量)$/.test(title[1])
    )
      continue;
    const cells: FinancialCell[] = [];
    for (const column of columns) {
      const match = column.match(
        /^((?:19|20)\d{2})年(第[一二三四]季度)(?:\((\d{1,2}[-—至]\d{1,2}月)\))?:(.+)$/,
      );
      if (
        !match ||
        !number.test(match[4]) ||
        (match[3] && timeWindow(match[2]) !== timeWindow(match[3]))
      )
        break;
      const label = match[1] + '年' + match[2];
      if (cells.some((c) => c.label === label)) break;
      cells.push({
        partIndex,
        row,
        issuer,
        metric: title[1],
        segment: title[1].replace(/^(.{2,})数量$/, '$1'),
        unit: title[2],
        year: match[1],
        label,
        value: match[4],
        tableId: 'quantity-' + i,
      });
    }
    if (cells.length === columns.length) out.push(...cells);
  }
  return out;
}

const financial =
  /(?:金额|营收|收入|利润|净额|现金|资产|负债|成本|费用|账款|余额|销售额|研发投入|收益|支出|权益|资金)/;
const rate =
  /^(?:本年(?:末)?比上年(?:末)?增减|本期比上年同期增减|本期末比上年同期末增减|(?:本报告期|年初至报告期末)比上年同期增减(?:变动幅度)?|变动比例|同比增减|同比增长|增减幅度)(?:\(%\))?$/;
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
  '归属于上市公司股东的扣除非经常性损益后的净利润',
  '经营活动产生的现金流量净额',
];
export function isRelativeColumn(label: string) {
  return relativePairs.some((pair) => pair.includes(label));
}

export function financialColumn(label: string) {
  if (rate.test(label)) return 'change';
  if (isRelativeColumn(label))
    return relativePairs.some(([, prior]) => prior === label)
      ? 'prior'
      : 'current';
}

const descriptor =
  /^(?:科目|项目|指标|年度|时间|报告期|主要会计数据|主要财务指标|)$/;
function columns(cells: string[]) {
  const names = descriptor.test(cells[0]) ? cells.slice(1) : cells;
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

// Complete literal headings may wrap between any two characters. A blank
// line, new passage or unexpected character terminates the match.
function wrappedEnd(lines: string[], start: number, expected: string) {
  let text = '';
  for (let j = start; lines[j]; j++) {
    text += compact(lines[j]);
    if (text === expected) return j;
    if (!expected.startsWith(text)) return;
  }
}

function quarterHeading(text: string) {
  const match = text.match(
    /^([\p{L}\d·()&-]*?)(?<!\d)((?:19|20)\d{2})年第([一二三四])季度报告(?:全文)?$/u,
  );
  if (match && !/(?:19|20)\d{2}|预测|预计|参见|参考/.test(match[1]))
    return { year: match[2], endMonth: ('一二三四'.indexOf(match[3]) + 1) * 3 };
}

function quarterlyColumns(lines: string[], i: number) {
  if (!/^项目本报告期/.test(compact(lines[i]))) return;
  for (const change of ['比上年同期增减变动幅度(%)', '比上年同期增减(%)']) {
    const header = ['本报告期', '年初至报告期末'].flatMap((name) => [
      name,
      name + change,
    ]);
    const end = wrappedEnd(lines, i, '项目' + header.join(''));
    if (end !== undefined) return { header, end };
  }
}

// Native filings often split both the current-period range and the
// variance-column unit across several lines. Match the entire heading
// within this passage, never just a nearby percent sign.
function wrappedColumns(
  cells: string[],
  lines: string[],
  i: number,
  firstHalf?: boolean,
) {
  if (
    rate.test(cells.at(-1)!) &&
    !cells.at(-1)!.includes('%') &&
    compact(lines[i + 1] ?? '') === '(%)'
  ) {
    const header = columns([...cells.slice(0, -1), cells.at(-1) + '(%)']);
    if (header) return { header, end: i + 1 };
  }
  if (
    cells.at(-1) === '本报告期比上年同期' &&
    compact(lines[i + 1] ?? '') === '增减' &&
    compact(lines[i + 2] ?? '') !== '(%)'
  ) {
    const header = columns([...cells.slice(0, -1), '本报告期比上年同期增减']);
    if (header) return { header, end: i + 1 };
  }
  if (/^(?:主要会计数据|主要财务指标|科目|项目|指标|本报告期)/.test(cells[0])) {
    let text = '';
    for (let j = i; j <= i + 5 && lines[j]; j++) {
      text += compact(lines[j]);
      if (text.length > 64) break;
      const match = text.match(
        /^(?:主要会计数据|主要财务指标|科目|项目|指标)?本报告期(\(1[-—至]6月\))?上年同期(本报告期比上年同期增减)(\(%\))?$/,
      );
      if (!match || (match[1] && !firstHalf)) continue;
      const splitUnit = !match[3] && compact(lines[j + 1] ?? '') === '(%)';
      return {
        header: [
          '本报告期',
          '上年同期',
          match[2] + (match[3] || splitUnit ? '(%)' : ''),
        ],
        end: splitUnit ? j + 1 : j,
      };
    }
  }
  // A bare two-year header may be the first line of a four-column panel.
  const names = descriptor.test(cells[0]) ? cells.slice(1) : cells;
  const [first, second, prefix = ''] = names;
  if (names.length > 3 || !annual.test(first) || !annual.test(second)) return;
  const changes = first.endsWith('末')
    ? ['本年末比上年末增减', '本期末比上年同期末增减(%)']
    : ['本年比上年增减', '本期比上年同期增减(%)'];
  let fragment = prefix;
  for (let j = i + 1; j < lines.length && j <= i + 4; j++) {
    const next = split(lines[j]);
    if (next.length > 2) return;
    const last = next.at(-1)!;
    if (annual.test(last)) {
      const change = fragment + next.slice(0, -1).join('');
      if (!changes.includes(change)) return;
      const header = columns([first, second, change, last]);
      if (header) return { header, end: j };
      return;
    }
    if (next.length !== 1 || !last) return;
    fragment += last;
    if (!changes.some((change) => change.startsWith(fragment))) return;
  }
}

function yearOf(label: string, year?: string) {
  if (annual.test(label)) return label.slice(0, 4);
  if (!year) return;
  return financialColumn(label) === 'prior' ? String(Number(year) - 1) : year;
}

// A production and sales panel uses three different metrics, followed by
// their three changes in the same order. Match the complete wrapped header
// before interpreting a single row. Never borrow the preceding currency.
function productVolumes(
  lines: string[],
  start: number,
  partIndex: number,
  tableId: string,
  report: NonNullable<ReturnType<typeof reportPeriod>>,
  issuer?: string,
) {
  const metrics = ['生产量', '销售量', '库存量'];
  const comparisons = report.firstHalf ? ['上年同期'] : ['上年', '上年同期'];
  const expected = comparisons.map(
    (prior) =>
      '主要产品单位' +
      metrics.join('') +
      metrics.map((metric) => metric + '比' + prior + '增减(%)').join(''),
  );
  let header = '',
    j = start;
  while (!expected.includes(header)) {
    if (!lines[j]) return;
    header += compact(lines[j++]);
    if (!expected.some((full) => full.startsWith(header))) return;
  }
  const cells: FinancialCell[] = [];
  for (; j < lines.length; j++) {
    const row = lines[j];
    const [segment, unit, ...amounts] = row.includes('|')
      ? split(row)
      : row.split(/\s+/).map(compact);
    if (
      amounts.length !== metrics.length * 2 ||
      !/^[\p{L}\d·()/-]{1,60}$/u.test(segment) ||
      !quantityUnit.test(unit)
    )
      break;
    const values = amounts.map((v, k) =>
      k >= metrics.length ? v.replace(/%$/, '') : v,
    );
    if (
      !values.every(
        (v, k) =>
          /^(不适用|—|-|--|\/)$/.test(v) ||
          (number.test(v) && (k >= metrics.length || !v.startsWith('-'))),
      )
    )
      break;
    for (const [idx, value] of values.entries()) {
      if (!number.test(value)) continue;
      const change = idx >= metrics.length;
      cells.push({
        partIndex,
        row,
        issuer,
        tableId,
        segment,
        metric: metrics[idx % metrics.length],
        label: change ? '本报告期比上年同期增减(%)' : '本报告期',
        year: report.year,
        period: report.year + (report.firstHalf ? '-1-6月' : ''),
        unit: change ? '%' : unit,
        value,
      });
    }
  }
  return { cells, end: j - 1 };
}

// A truncated excerpt can omit the running title. Constrain otherwise
// undated quarters and 本期数 only when the filing title recurs verbatim
// on at least two distinct native pages. Never infer a unit, table header,
// or reporting period from a filename or a publication date.
function repeatedAnnualYear(
  parts: ReturnType<typeof evidencePassages>,
  title?: string,
) {
  const canonical = compact(title ?? '');
  const report = reportPeriod(canonical);
  if (!report || report.firstHalf || !/公司/.test(canonical)) return;
  const pages = new Set<number>();
  for (const part of parts) {
    if (part.needsReview || !part.page) continue;
    for (const line of part.text.split('\n')) {
      const text = compact(line);
      if (text === canonical) pages.add(part.page);
      else if (reportPeriod(text) || quarterHeading(text)) return;
    }
  }
  if (pages.size >= 2) return report.year;
}

// Native PDF extraction can split one table into several adjacent blocks.
// Units, row text and quarterly statement headings must stay on their page.
export function financialCells(
  source: Chunk,
  scope?: 'audit',
): FinancialCell[] {
  if (
    source.metadata.evidenceType !== 'excerpt' ||
    source.metadata.method === 'ocr'
  )
    return [];
  const output: FinancialCell[] = [];
  const parts = evidencePassages(source);
  const filingYear = repeatedAnnualYear(parts, source.metadata.title);
  let page: number | undefined;
  let report: ReturnType<typeof reportPeriod>;
  let interim: ReturnType<typeof quarterHeading>;
  let issuer: string | undefined;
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
  for (const [partIndex, part] of parts.entries()) {
    const nextPage = part.page ?? source.metadata.page;
    if (!nextPage || nextPage !== page || part.needsReview) {
      reset();
      report = undefined;
      interim = undefined;
      issuer = undefined;
    }
    page = nextPage;
    if (part.needsReview) continue;
    const lines = part.text.split('\n').map((s) => s.trim());
    for (let i = 0; i < lines.length; i++) {
      const row = lines[i];
      const text = compact(row);
      const heading = reportPeriod(text);
      const quarterReport = quarterHeading(text);
      if (heading || quarterReport) {
        reset();
        report = heading;
        interim = quarterReport;
        issuer = claimContext(text).issuer;
        continue;
      }
      if (report && page && text.startsWith('主要产品')) {
        const panel = productVolumes(
          lines,
          i,
          partIndex,
          String(table + 1),
          report,
          issuer,
        );
        if (panel) {
          reset();
          table++;
          output.push(...panel.cells);
          i = panel.end;
          continue;
        }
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
      const wrapped =
        (interim && quarterlyColumns(lines, i)) ??
        wrappedColumns(cells, lines, i, report?.firstHalf);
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
        if (
          header.includes('本报告期') &&
          (!page || !(report || (interim && header.includes('年初至报告期末'))))
        ) {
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
      // The adjusted-revenue disclosure may consist solely of a wrapped
      // label. Do not attach the following independent metric to it.
      if (!continuation && text.startsWith('扣除与主')) {
        const end = wrappedEnd(
          lines,
          i,
          '扣除与主营业务无关的业务收入和不具备商业实质的收入后的营业收入',
        );
        if (
          end !== undefined &&
          split(lines[end + 1] ?? '').length === labels.length + 1 &&
          financial.test(split(lines[end + 1])[0])
        ) {
          i = end;
          continue;
        }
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
      const ratio = margin.test(metric) && inline?.[2] === '%';
      const denomination = inline?.[2] ?? unit;
      // Do not infer a unit from another column. A repeated currency
      // suffix is only redundant when it matches the declared scale.
      const amounts = values.map((v, j) =>
        !rate.test(labels[j]) &&
        money.test(denomination) &&
        v.endsWith(denomination)
          ? v.slice(0, -denomination.length)
          : v,
      );
      if (
        (continuation && !wrappedMetrics.includes(metric)) ||
        amounts.length !== labels.length ||
        !amounts.every(
          (v, j) =>
            number.test(v.replace(/%$/, '')) ||
            (ratio && rate.test(labels[j]) && points.test(v)) ||
            /^(?:不适用|—|-|--|\/)$/.test(v),
        )
      ) {
        reset();
        continue;
      }
      continuation = '';
      const monetary =
        financial.test(metric) &&
        !/率|占比|增减|同比|数量|每股|[%/]/.test(metric) &&
        money.test(denomination) &&
        (!unit || unit === denomination);
      if (incompatibleUnit || (!ratio && !monetary)) continue;
      // Annual statements can list oldest first or newest first. A growth
      // column refers to the latest period regardless of its column position.
      const mixed = labels.includes('年初至报告期末') ? interim : undefined;
      const year =
        mixed?.year ??
        report?.year ??
        (page && !interim ? filingYear : undefined);
      const latest =
        labels
          .filter((h) => annual.test(h))
          .map((h) => h.slice(0, 4))
          .sort()
          .at(-1) ?? year;
      for (const [j, label] of labels.entries()) {
        const change = rate.test(label);
        const delta = change && ratio ? amounts[j].match(points) : null;
        const value = delta
          ? (/减少|下降/.test(delta[1]) ? '-' : '') + delta[2]
          : change || ratio
            ? amounts[j].replace(/%$/, '')
            : amounts[j];
        if (
          !number.test(value) ||
          (change &&
            !delta &&
            !label.includes('%') &&
            !amounts[j].endsWith('%'))
        )
          continue;
        const cellYear = change ? latest : yearOf(label, year);
        let period: string | undefined;
        if (mixed) {
          const start = label.startsWith('年初至') ? 1 : mixed.endMonth - 2;
          period = mixed.year + '-' + start + '-' + mixed.endMonth + '月';
        } else if (cellYear && labels.some(isRelativeColumn)) {
          period = report?.firstHalf ? cellYear + '-1-6月' : cellYear;
        } else if (
          change &&
          labels.some((label) => /^\d{4}年度?$/.test(label))
        ) {
          period = cellYear;
        }
        output.push({
          partIndex,
          row,
          metric,
          label,
          value,
          unit: delta ? '个百分点' : change ? '%' : denomination,
          year: cellYear,
          issuer,
          ...(period ? { period } : {}),
          tableId: String(table),
        });
      }
    }
  }
  return [...output, ...financialSegments(source, scope)];
}
