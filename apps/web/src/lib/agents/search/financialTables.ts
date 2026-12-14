import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';

export type FinancialCell = {
  partIndex: number;
  row: string;
  metric: string;
  label: string;
  value: string;
  unit: string;
  year?: string;
  tableId: string;
};

const compact = (s: string) =>
  s.normalize('NFKC').replace(/−/g, '-').replace(/\s/g, '');
const split = (s: string) =>
  s
    .replace(/^\||\|$/g, '')
    .split(/\s*\|\s*|\s{2,}|\t+/)
    .map(compact);
const number = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const money = /^(?:万|亿|千|百万)?元$/;
const financial =
  /(?:金额|营收|收入|利润|净额|现金|资产|负债|成本|费用|账款|余额|销售额|研发投入|收益|支出|权益|资金)/;
const rate =
  /^(?:本年(?:末)?比上年(?:末)?增减|变动比例|同比增减|同比增长|增减幅度)(?:\(%\))?$/;
const quarter = /^第[一二三四]季度$/;
const annual = /^((?:19|20)\d{2})年(末)?$/;
const relative = /^(?:本期数|上年同期数)$/;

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
    dates.every((s) => relative.test(s)) ||
    (dates.every((s) => annual.test(s)) &&
      new Set(dates.map((s) => s.endsWith('末'))).size === 1)
  )
    return names;
}

function yearOf(label: string, year?: string) {
  if (annual.test(label)) return label.slice(0, 4);
  if (!year) return;
  return label === '上年同期数' ? String(Number(year) - 1) : year;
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
  let year: string | undefined;
  let table = 0;
  let labels: string[] = [];
  let unit = '';
  let continuation = '';
  const reset = () => {
    labels = [];
    unit = '';
    continuation = '';
  };
  for (const [partIndex, part] of evidencePassages(source).entries()) {
    const nextPage = part.page ?? source.metadata.page;
    if (!nextPage || nextPage !== page || part.needsReview) {
      reset();
      year = undefined;
    }
    page = nextPage;
    if (part.needsReview) continue;
    const lines = part.text.split('\n').map((s) => s.trim());
    for (let i = 0; i < lines.length; i++) {
      const row = lines[i];
      const text = compact(row);
      const report = text.match(
        /((?:19|20)\d{2})年(?:年度报告|年报)(?:摘要)?$/,
      );
      if (report) {
        reset();
        year = report[1];
        continue;
      }
      const declaration = text.match(
        /^(?:单位:)?((?:万|亿|千|百万)?元)(?:币种:人民币)?$/,
      );
      if (declaration) {
        reset();
        unit = declaration[1];
        continue;
      }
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
          labels = quarters;
          table++;
          i += 7;
          continue;
        }
      }
      const cells = split(row);
      const header = columns(cells);
      if (header) {
        // A balance-sheet panel may be followed by the income panel of the
        // same annual table. Only this precise transition shares its unit.
        if (
          labels.length &&
          !labels.every((h, j) => h.replace(/年末/g, '年') === header[j])
        )
          unit = '';
        labels = header;
        table++;
        continuation = '';
        continue;
      }
      if (!labels.length) {
        reset();
        continue;
      }
      // A common wrapped line in A-share annual reports. Arbitrary intervening
      // prose must break the table, even on the same physical page.
      if (/^归属于上市公司股东的扣除非(?:经常性)?$/.test(text)) {
        continuation = text;
        continue;
      }
      const [first, ...values] = cells;
      if (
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
      const inline = first.match(/^(.+)\(([^()]+)\)$/);
      const metric = continuation + (inline?.[1] ?? first);
      continuation = '';
      if (
        !financial.test(metric) ||
        /率|占比|增减|同比|数量|每股|[%/]/.test(metric)
      )
        continue;
      const denomination = inline?.[2] ?? unit;
      if (!money.test(denomination) || (unit && unit !== denomination))
        continue;
      for (const [j, label] of labels.entries()) {
        const percentage = rate.test(label);
        const value = percentage ? values[j].replace(/%$/, '') : values[j];
        if (
          !number.test(value) ||
          (percentage && !label.includes('%') && !values[j].endsWith('%'))
        )
          continue;
        output.push({
          partIndex,
          row,
          metric,
          label,
          value,
          unit: percentage ? '%' : denomination,
          year: percentage ? yearOf(labels[0], year) : yearOf(label, year),
          tableId: String(table),
        });
      }
    }
  }
  return output;
}
