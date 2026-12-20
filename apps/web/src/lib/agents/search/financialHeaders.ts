import type { FinancialCell } from './financialTables.ts';
import type { evidencePassages } from '../../utils/pdfEvidence.ts';
import { reportPeriod } from './financialSegments.ts';
import { claimContext } from './claimContext.ts';

const compact = (s: string) => s.normalize('NFKC').replace(/\s/g, '');
const separator = ' || ';
const value = (cell: HTMLTableCellElement) =>
  cell.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const spans = (cell: HTMLTableCellElement, rows: string, columns: string) =>
  (cell.getAttribute('rowspan') ?? '1') === rows &&
  (cell.getAttribute('colspan') ?? '1') === columns;
const paired = (line: string) => line.split(' | ').map(compact);

// Each year owns precisely two differently labelled children. Bind the
// amount by its name even when the two column groups use different orders.
function annualColumns(line: string) {
  const levels = line.split(separator);
  if (levels.length !== 2 || /\d\s+\d/.test(line)) return;
  const [title, ...dates] = paired(levels[0]);
  const labels = paired(levels[1]);
  if (
    !/^(?:项目|指标|指标名称)$/.test(title) ||
    dates.length !== 2 ||
    !dates.every((date) => /^(?:19|20)\d{2}年度?$/.test(date)) ||
    dates[0].slice(0, 4) === dates[1].slice(0, 4) ||
    labels.length !== 4
  )
    return;
  const columns = [];
  for (const [i, label] of dates.entries()) {
    const at = 2 * i;
    const index = labels[at] === '金额' ? at : at + 1;
    const other = index === at ? at + 1 : at;
    if (labels[index] !== '金额' || !/^占比(?:\(%\))?$/.test(labels[other]))
      return;
    columns.push({ label, year: label.slice(0, 4), index, other });
  }
  return columns;
}

// Join only the two *header* rows, retaining their literal text and order.
// Repeating a merged value would create a second unsupported observation.
export function joinAnnualHeaders(root: Element) {
  for (const table of root.querySelectorAll('table')) {
    const [top, sub] = [table.rows[0], table.rows[1]];
    if (
      !sub ||
      top.parentElement !== sub.parentElement ||
      top.cells.length !== 3 ||
      sub.cells.length !== 4 ||
      table.rows.length < 3
    )
      continue;
    const parents = Array.from(top.cells);
    if (!parents.every((c, i) => spans(c, i ? '1' : '2', i ? '2' : '1')))
      continue;
    const header = [parents, Array.from(sub.cells)]
      .map((row) => row.map(value).join(' | '))
      .join(separator);
    if (
      !annualColumns(header) ||
      table.querySelector('table') ||
      /[|｜]/.test(table.textContent ?? '')
    )
      continue;
    const rest = Array.from(table.rows).slice(1);
    const plain = rest.every(
      (row, i) =>
        row.cells.length === (i ? 5 : 4) &&
        Array.from(row.cells).every((cell) => spans(cell, '1', '1')),
    );
    if (
      !plain ||
      !rest.some((row) => annualAmountMetric.test(value(row.cells[0])))
    )
      continue;
    top.replaceWith('\n' + header + '\n');
    sub.remove();
  }
}

const amount = /^[+-]?(?:\d{1,15}|\d{1,3}(?:,\d{3}){1,4})(?:\.\d{1,6})?$/;
export const annualAmountMetric =
  /^(?:营业收入|营业成本|营业利润|利润总额|净利润|(?:扣非)?归母净利润|归属于(?:上市公司|母公司)股东的(?:扣除非经常性损益后?的)?净利润|研发费用|经营活动产生的现金流量净额)$/;

export function typedAnnualCells(
  part: ReturnType<typeof evidencePassages>[number],
  partIndex: number,
): FinancialCell[] {
  if (part.page || part.needsReview || !part.text.includes(separator))
    return [];
  const lines = part.text.split('\n');
  const out: FinancialCell[] = [];
  for (const [i, line] of lines.entries()) {
    if (!i || !line.includes(separator)) continue;
    const columns = annualColumns(line);
    const unit = compact(lines[i - 1]).match(
      /^单位:(?:人民币)?((?:万|亿|千|百万)?元)(?:[,;]?币种:人民币)?$/,
    )?.[1];
    if (!unit || !columns) continue;
    const title = compact(lines[i - 2] ?? '');
    if (/调整前|调整后|重述|半年度?|季度|币种:|单位:|预测/.test(title))
      continue;
    const report = reportPeriod(title);
    if (
      report &&
      report.year !==
        columns
          .map((c) => c.year)
          .sort()
          .at(-1)
    )
      continue;
    const issuer = report ? claimContext(title).issuer : undefined;
    let j = i + 1;
    const pin = lines[j]?.match(/^同表 \[网页 第 (\d+) 段\]$/);
    if (pin) {
      const start = part.content.match(/^\[网页 第 (\d+) 段\]/);
      if (
        !start ||
        Number(pin[1]) < Number(start[1]) + j ||
        j + 2 !== lines.length
      )
        continue;
      j++;
    }
    const panel: FinancialCell[] = [];
    const seen = new Set<string>();
    for (; j < lines.length && lines[j].includes(' | '); j++) {
      const row = lines[j];
      const [metric, ...values] = row
        .split(' | ')
        .map((s) => s.normalize('NFKC').trim().replace(/−/g, '-'));
      if (
        values.length !== 4 ||
        !columns.every(
          ({ index, other }) =>
            amount.test(values[index]) &&
            values[other].endsWith('%') &&
            amount.test(values[other].slice(0, -1)),
        )
      )
        break;
      if (!annualAmountMetric.test(metric)) continue;
      if (seen.has(metric)) {
        panel.length = 0;
        break;
      }
      seen.add(metric);
      for (const { index, label, year } of columns)
        panel.push({
          partIndex,
          row,
          metric,
          issuer,
          label,
          year,
          unit,
          value: values[index],
          typedAnnual: true,
          tableId: 'typed-annual-' + partIndex + '-' + i,
        });
    }
    out.push(...panel);
  }
  return out;
}
