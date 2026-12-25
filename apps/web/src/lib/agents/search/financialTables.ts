import { segmentNoteCells } from './financialNote.ts';
import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { scalePattern } from '../../utils/measurement.ts';
import { claimContext, timeWindow } from './claimContext.ts';
import { financialSegments, reportPeriod } from './financialSegments.ts';
import { typedAnnualCells } from './financialHeaders.ts';
import {
  packedAnnualCells,
  webAnnualFiling,
  webFilingRows,
} from './financialWeb.ts';
import { wrappedVolumeRow } from './productVolumes.ts';

export type FinancialCell = {
  segmentNote?: '对外交易收入' | '净利润';
  partIndex: number;
  row: string;
  metric: string;
  label: string;
  value: string;
  unit: string;
  year?: string;
  period?: string;
  issuer?: string;
  listedName?: string;
  segment?: string;
  shareOf?: string;
  restated?: { current: string; prior: string };
  continued?: boolean;
  annualPanel?: boolean;
  packedAnnual?: boolean;
  annualSummary?: true;
  typedAnnual?: true;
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

// Revenue mix panels print current quarter, previous quarter and the same
// quarter last year. Recover each date only from the complete native heading,
// including the month ranges. A percentage alone is not a growth rate.
function quarterlyShares(lines: string[], partIndex: number): FinancialCell[] {
  const report = quarterHeading(compact(lines[0]));
  const issuer = report && claimContext(lines[0]).issuer;
  if (!report || !issuer) return [];
  const periods = [0, 1, 4].map((back) => {
    const index = Number(report.year) * 4 + report.endMonth / 3 - 1 - back;
    const year = String(Math.floor(index / 4));
    const q = index % 4;
    const label = year + '年第' + '一二三四'[q] + '季度';
    return {
      year,
      label,
      printed: label + '(' + (q * 3 + 1) + '-' + (q * 3 + 3) + '月)',
    };
  });
  const header = periods.map((p) => p.printed).join('');
  const cells: FinancialCell[] = [];
  let shareOf: string | undefined;
  for (let i = 1; i < lines.length; i++) {
    const line = compact(lines[i]);
    const title = line.match(/^([\p{L}\d]{2,16}收入)分析$/u);
    if (title) {
      shareOf = title[1];
      continue;
    }
    const category = line.match(
      /^以(?:地区|服务类型|应用|尺寸|产品|业务|行业)分类/,
    );
    if (!shareOf || !category) {
      shareOf = undefined;
      continue;
    }
    const end = wrappedEnd(lines, i, category[0] + header);
    if (end === undefined) {
      shareOf = undefined;
      continue;
    }
    const tableId = 'share-' + i;
    i = end;
    while (lines[i + 1]) {
      const row = lines[i + 1];
      const [segment, ...values] = split(row);
      if (
        !/^[\p{L}\d·-]{2,24}$/u.test(segment) ||
        values.length !== periods.length ||
        !values.every(
          (v) =>
            /^\d{1,3}(?:\.\d+)?%$/.test(v) && Number(v.slice(0, -1)) <= 100,
        )
      )
        break;
      for (const [j, { year, label }] of periods.entries())
        cells.push({
          partIndex,
          row,
          tableId,
          issuer,
          segment,
          shareOf,
          year,
          label,
          metric: '收入占比',
          unit: '%',
          value: values[j].slice(0, -1),
        });
      i++;
    }
  }
  return cells;
}

// Each period in a restated panel contains current, prior as published,
// prior restated and the percent change against the restated comparator.
const restatedPeriods = ['本报告期', '年初至报告期末'];
const restatedColumn = '比上年同期增减变动幅度(%)';
const restatedHeading =
  '项目' +
  restatedPeriods.map((p) => p + '上年同期' + p + restatedColumn).join('') +
  '调整前调整后调整后'.repeat(2);

// Check the printed percentage to half a basis point using integral cents.
// A damaged column cannot be repaired by computing a new growth figure.
function reconciles(
  current: string,
  prior: string,
  change: string,
  wholeAmounts = false,
) {
  const values = [current, prior, change];
  if (
    !values.every(
      (v, i) =>
        v.length <= 32 &&
        number.test(v) &&
        (wholeAmounts && i < 2 ? !v.includes('.') : /\.\d{2}$/.test(v)),
    )
  )
    return false;
  const [amount, base, rate] = values.map((v) =>
    BigInt(v.replace(/[.,]/g, '')),
  );
  if (base <= BigInt(0)) return false;
  const error = (amount - base) * BigInt(10000) - rate * base;
  return (error < BigInt(0) ? -error : error) * BigInt(2) <= base;
}

// With native column boundaries the two printed amounts can each have
// been rounded independently (e.g. to thousands). Reject a contradiction
// only if no values in those rounding intervals can give the printed rate.
function inconsistentAnnualChange([current, prior, change]: string[]) {
  const rate = change.replace(/%$/, '');
  if (
    !change.endsWith('%') ||
    !/^[+-]?\d{1,6}\.\d{2}$/.test(rate) ||
    ![current, prior].every((v) => v.length <= 32 && number.test(v)) ||
    (current.split('.')[1] ?? '').length !== (prior.split('.')[1] ?? '').length
  )
    return false;
  const [amount, base, delta] = [current, prior, rate].map((v) =>
    BigInt(v.replace(/[.,]/g, '')),
  );
  if (base <= BigInt(0)) return false;
  const one = BigInt(1);
  const factor = BigInt(20000);
  const ratio = factor + delta * BigInt(2);
  const low = base * BigInt(2) - one;
  const high = low + BigInt(2);
  const min = (ratio - one) * (ratio < one ? high : low);
  const max = (ratio + one) * (ratio < -one ? low : high);
  const observed = amount * BigInt(2) * factor;
  return observed + factor < min || observed - factor > max;
}

function restatedRow(row: string) {
  const [metric, ...values] = split(row);
  if (
    !/^(?:营业收入|利润总额)$/.test(metric) ||
    values.length !== 8 ||
    !values.every((v) => number.test(v) && /\.\d{2}$/.test(v) && v.length <= 32)
  )
    return;
  for (const i of [0, 4])
    if (!reconciles(values[i], values[i + 2], values[i + 3])) return;
  return { metric, values };
}

// A native quarterly filing can split the same physical page into excerpts.
// Read these panels independently of the generic financial table state.
// Each needs a dated running title and its own complete, literal column header.
function quarterlyDisclosures(
  parts: ReturnType<typeof evidencePassages>,
  start: number,
  scope?: 'audit',
): FinancialCell[] {
  const first = parts[start];
  if (!first.page || first.needsReview) return [];
  const title = compact(first.text.split('\n', 1)[0]);
  const report = quarterHeading(title);
  if (!report || !title.includes('公司' + report.year)) return [];
  const { year, endMonth } = report;
  const issuer = claimContext(title).issuer;
  const lines: string[] = [];
  const indices: number[] = [];
  for (let j = start; j < parts.length; j++) {
    const part = parts[j];
    if (part.page !== first.page || part.needsReview) break;
    for (const line of part.text.split('\n')) {
      lines.push(line.trim());
      indices.push(j);
    }
  }
  const output: FinancialCell[] = [];
  let panel: 'change' | 'cash' | undefined;
  let tableId = '';
  const cash = '经营活动产生的现金流量净额';
  for (let i = 1; i < lines.length; i++) {
    const row = lines[i];
    const text = compact(row);
    if (quarterHeading(text) || reportPeriod(text)) break;
    if (
      text === '项目本报告期上年同期' &&
      compact(lines[i - 1]) === '单位:元币种:人民币'
    ) {
      const end = wrappedEnd(lines, i, restatedHeading);
      if (end === undefined || indices[end] !== indices[i - 1]) continue;
      panel = undefined;
      tableId = 'restated-' + start + '-' + i;
      i = end;
      while (i + 1 < lines.length && indices[i + 1] === indices[end]) {
        const data = restatedRow(lines[i + 1]);
        if (!data) break;
        i++;
        for (const [j, period] of restatedPeriods.entries()) {
          const current = data.values[j * 4];
          const prior = data.values[j * 4 + 2];
          const range =
            '-' + (j === 0 ? endMonth - 2 : 1) + '-' + endMonth + '月';
          const cell = {
            row: lines[i],
            partIndex: indices[i],
            issuer,
            year,
            tableId,
            metric: data.metric,
            period: year + range,
            restated: {
              current: current.replaceAll(',', ''),
              prior: prior.replaceAll(',', ''),
            },
          };
          output.push({
            ...cell,
            label: period + restatedColumn,
            value: data.values[j * 4 + 3],
            unit: '%',
          });
          // The chart format cannot identify a restated prior amount.
          // Only the audit can use this pair, never the pre-adjustment value.
          if (scope === 'audit') {
            const previous = String(Number(year) - 1);
            output.push(
              { ...cell, label: '本期数', value: current, unit: '元' },
              {
                ...cell,
                label: '上年同期数',
                value: prior,
                unit: '元',
                year: previous,
                period: previous + range,
              },
            );
          }
        }
      }
      continue;
    }
    const changeEnd = wrappedEnd(lines, i, changeHeading);
    if (changeEnd !== undefined && indices[i] === indices[changeEnd]) {
      panel = 'change';
      tableId = 'changes-' + start + '-' + i;
      i = changeEnd;
      continue;
    }
    if (text === '合并现金流量表') {
      panel = undefined;
      if (endMonth !== 9) continue;
      const range = compact(lines[i + 1] ?? '').replace(/[—至]/g, '-');
      const company = compact(lines[i + 2] ?? '').match(/^编制单位:(.+)$/)?.[1];
      const currency = compact(lines[i + 3] ?? '');
      if (
        range !== year + '年1-9月' ||
        !company ||
        !title.startsWith(company + year) ||
        !/^单位:元币种:人民币(?:审计类型:(?:未经审计|已审计))?$/.test(currency)
      )
        continue;
      const prior = String(Number(year) - 1);
      const header =
        '项目' + year + '年前三季度(1-9月)' + prior + '年前三季度(1-9月)';
      const end = wrappedEnd(lines, i + 4, header);
      if (
        end === undefined ||
        compact(lines[end + 1] ?? '') !== '一、经营活动产生的现金流量:'
      )
        continue;
      panel = 'cash';
      tableId = 'cash-' + start + '-' + i;
      i = end + 1;
      continue;
    }
    if (!panel) continue;
    if (
      !text ||
      /^(?:项目|单位:|币种:|编制单位:|[一二三四五六七八九十]+、|\([一二三四五六七八九十]+\))/.test(
        text,
      )
    ) {
      panel = undefined;
      continue;
    }
    // A complete dated sentence in the reasons column can wrap inside
    // “个百分点”. Never turn the panel's percentage column into points.
    if (
      scope === 'audit' &&
      panel === 'change' &&
      issuer &&
      indices[i] === indices[i + 1] &&
      /^百分点[。；;]$/.test(lines[i + 1])
    ) {
      const change = row.match(
        /^(前三季度|上半年|第[一二三四]季度)[，,]\s*公司(毛利率|净利率|营业利润率)同比(提升|上升|增加|下降|减少|降低)\s*(\d+(?:\.\d+)?)\s*个$/,
      );
      const window = change && timeWindow(change[1]);
      if (change && window?.endsWith('-' + endMonth))
        output.push({
          row,
          partIndex: indices[i],
          issuer,
          year,
          tableId,
          continued: true,
          metric: change[2],
          label: '同比增减',
          period: year + '-' + window + '月',
          value: (/下降|减少|降低/.test(change[3]) ? '-' : '') + change[4],
          unit: '个百分点',
        });
      continue;
    }
    const [name, value, prior, ...rest] = split(row);
    if (!number.test(value)) continue;
    const origin = { row, partIndex: indices[i], issuer, tableId };
    if (panel === 'cash') {
      if (name !== cash || rest.length || !number.test(prior)) continue;
      for (const [j, amount] of [value, prior].entries()) {
        const cellYear = String(Number(year) - j);
        output.push({
          ...origin,
          metric: cash,
          label: j ? '上年同期数' : '本期数',
          year: cellYear,
          period: cellYear + '-1-9月',
          value: amount,
          unit: '元',
        });
      }
      panel = undefined;
      continue;
    }
    // Only a wrap inside a known metric or period is admissible. A number
    // embedded in the free-form explanation is not a percentage column.
    const metric =
      /^(营业收入|经营活动产生的现金流量净额)_(本报告期|年初至报告期末)$/;
    const match =
      name.match(metric) ??
      (indices[i - 1] === indices[i] &&
        (compact(lines[i - 1]) + name).match(metric));
    if (
      !match ||
      (prior && number.test(prior)) ||
      rest.some((v) => number.test(v))
    )
      continue;
    const from = match[2] === '本报告期' ? endMonth - 2 : 1;
    output.push({
      ...origin,
      metric: match[1],
      label: '变动比例(%)',
      value,
      unit: '%',
      year,
      period: year + '-' + from + '-' + endMonth + '月',
    });
  }
  return output;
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
    : ['本年比上年增减', '本年比上年增减(%)', '本期比上年同期增减(%)'];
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

const operatingCash = '经营活动产生的现金流量净额';
const purchases = '购建固定资产、无形资产和其他长期资产支付的现金';
const changeHeading = '项目名称变动比例(%)主要原因';

// Some annual summaries have no printed folio. A repeated title on its
// own cannot justify carrying a unit to a new physical page. Verify every
// year label, continuation row and quarterly total against the same table.
function summaryContinuation(
  before: string[],
  after: string[],
  title: string,
  issuer: string,
  year: string,
  partIndex: number,
) {
  let stop = before.length;
  while (stop && before[stop - 1].startsWith('表格 |')) stop--;
  const start = before
    .slice(0, stop)
    .findLastIndex((line) =>
      /^(?:\d+\.\d+)?近[3三]年的?主要会计数据和财务指标$/.test(compact(line)),
    );
  if (start < 0 || stop - start > 32) return;
  const currency = compact(before[start + 1] ?? '');
  const unit = currency.match(/^单位:((?:万|千|百万|亿)?元)币种:人民币$/)?.[1];
  if (!unit) return;
  const labels = [
    year + '年',
    Number(year) - 1 + '年',
    '本年比上年增减(%)',
    Number(year) - 2 + '年',
  ];
  const head = wrappedEnd(before, start + 2, labels.join(''));
  if (head === undefined) return;
  const profit = '归属于上市公司股东的净利润';
  const adjusted = '归属于上市公司股东的扣除非经常性损益的净利润';
  const amounts = new Map<string, string>();
  const rows: FinancialCell[] = [];
  // Only metric text may wrap. Every numeric cell must be complete
  // on one native line and retain the original printed precision.
  function read(lines: string[], start: number) {
    let name = '';
    for (let i = start; i < start + 5 && lines[i]; i++) {
      const fields = split(lines[i]);
      if (fields.length === 1 && /^[\p{Script=Han}]+$/u.test(fields[0])) {
        name += fields[0];
        continue;
      }
      if (fields.length === 5) name += fields.shift();
      if (
        !name ||
        fields.length !== 4 ||
        !fields.every(
          (v) => v.length <= 32 && number.test(v) && /\.\d{2}$/.test(v),
        )
      )
        return;
      return {
        metric: name.replace('损益后的', '损益的'),
        fields,
        row: lines[i],
        end: i + 1,
      };
    }
  }
  let cursor = head + 1;
  for (const metric of [
    '总资产',
    '归属于上市公司股东的净资产',
    '营业收入',
    '利润总额',
    profit,
  ]) {
    const data = read(before, cursor);
    if (metric === '利润总额' && data?.metric === profit) continue;
    if (
      !data ||
      data.metric !== metric ||
      !reconciles(data.fields[0], data.fields[1], data.fields[2])
    )
      return;
    amounts.set(metric, data.fields[0]);
    cursor = data.end;
  }
  if (cursor !== stop) return;
  cursor = 1;
  for (const metric of [adjusted, operatingCash]) {
    const data = read(after, cursor);
    if (
      !data ||
      data.metric !== metric ||
      !reconciles(data.fields[0], data.fields[1], data.fields[2])
    )
      return;
    amounts.set(metric, data.fields[0]);
    cursor = data.end;
    for (const [j, label] of labels.entries()) {
      const period = j === 2 ? year : label.slice(0, 4);
      rows.push({
        partIndex,
        row: data.row,
        metric,
        label,
        year: period,
        period,
        issuer,
        unit: j === 2 ? '%' : unit,
        value: data.fields[j],
        annualSummary: true,
        tableId: 'summary-continuation-' + partIndex,
      });
    }
  }
  // Non-additive measures can sit between the monetary and quarterly panels.
  while (
    cursor < after.length &&
    /^(?:加权平均净资产收益率\(%\)|百分点|(?:基本|稀释)每股收益\(元\/股\))[+−\d.-]/.test(
      compact(after[cursor]),
    )
  )
    cursor++;
  if (
    !/^(?:\d+\.\d+)?报告期分季度的主要会计数据$/.test(
      compact(after[cursor++] ?? ''),
    ) ||
    compact(after[cursor++] ?? '') !== currency
  )
    return;
  for (const [q, name] of [...'一二三四'].entries()) {
    if (
      compact(after[cursor++] ?? '') !== '第' + name + '季度' ||
      compact(after[cursor++] ?? '') !==
        '(' + (q * 3 + 1) + '-' + (q * 3 + 3) + '月份)'
    )
      return;
  }
  const cents = (v: string) => BigInt(v.replace(/[.,]/g, ''));
  for (const metric of ['营业收入', profit, adjusted, operatingCash]) {
    const data = read(after, cursor);
    if (
      !data ||
      data.metric !== metric ||
      data.fields.reduce((sum, v) => sum + cents(v), BigInt(0)) !==
        cents(amounts.get(metric)!)
    )
      return;
    cursor = data.end;
  }
  if (compact(after[cursor] ?? '') === '季度数据与已披露定期报告数据差异说明') {
    if (compact(after[cursor + 1] ?? '') !== '□适用√不适用') return;
    cursor += 2;
  }
  return { title, previousFolio: undefined, start, stop, end: cursor, rows };
}

// Keep the same physical spans at retrieval and audit. A reconstructed
// “表格 |” appendix is never a column heading or a source of values.
function filingContinuation(
  before: string[],
  after: string[],
  page: number,
  partIndex: number,
) {
  const title = compact(after[0] ?? '');
  const report = reportPeriod(title);
  const interim = quarterHeading(title);
  const year = report?.year ?? interim?.year;
  if (!year || report?.firstHalf || !title.includes('公司' + year)) return;
  const issuer = claimContext(title).issuer;
  const folio = compact(after[1] ?? '').match(/^(\d+)(?:\/(\d+))?$/);
  if (!folio && issuer && title === issuer + year + '年年度报告摘要')
    return summaryContinuation(before, after, title, issuer, year, partIndex);
  if (
    !issuer ||
    !folio ||
    Number(folio[1]) !== page ||
    (folio[2] && Number(folio[2]) < page)
  )
    return;
  const origin = {
    year,
    issuer,
    partIndex,
    tableId: 'continued-' + partIndex,
    continued: true,
  };
  const previousFolio = String(page - 1) + (folio[2] ? '/' + folio[2] : '');
  let stop = before.length;
  while (stop && before[stop - 1].startsWith('表格 |')) stop--;
  // A split heading is admissible only within one native excerpt.
  const start = before
    .slice(0, stop)
    .findLastIndex(
      (line) =>
        compact(line).startsWith('单位:') ||
        (!!interim && compact(line).startsWith('项目名称')),
    );
  if (start < 0 || stop - start > 60) return;
  const rows: FinancialCell[] = [];
  if (interim && compact(before[start]).startsWith('项目名称')) {
    const end = wrappedEnd(before, start, changeHeading);
    if (end === undefined) return;
    const tail = before.slice(end + 1, stop);
    const [opening, openingValue, ...firstRest] = split(tail[0] ?? '');
    const [closing, closingValue, ...lastRest] = split(tail.at(-1) ?? '');
    // A period-labelled opening and closing row must connect the panel.
    if (
      !/^(?:营业收入|利润总额)_本报告期$/.test(opening) ||
      closing !== opening.replace('_本报告期', '_年初至报告期末') ||
      !number.test(openingValue) ||
      !number.test(closingValue) ||
      firstRest.length ||
      lastRest.length ||
      !/^(?:营业收入|利润总额|经营活动产生的现金流量净额)_/.test(
        after[2] ?? '',
      ) ||
      tail.some(panelBoundary)
    )
      return;
    for (let i = 2; i < Math.min(after.length, 32); i++) {
      if (panelBoundary(after[i])) return;
      const [name, value, reason, ...extra] = split(after[i]);
      const prefix = after[i - 1].replace(/^.+所致[ \t]+/, '');
      const metric = operatingCash + '_' + restatedPeriods[rows.length];
      if (name !== metric && compact(prefix) + name !== metric) continue;
      if (
        !number.test(value) ||
        (reason && number.test(reason)) ||
        extra.length
      )
        return;
      const from = rows.length ? 1 : interim.endMonth - 2;
      rows.push({
        ...origin,
        metric: operatingCash,
        row: after[i],
        period: year + '-' + from + '-' + interim.endMonth + '月',
        label: '变动比例(%)',
        value,
        unit: '%',
      });
      if (rows.length === 2)
        return { title, previousFolio, start, stop, end: i + 1, rows };
    }
    return;
  }

  const unit = compact(before[start]).match(
    /^单位:((?:千|万|百万|亿)?元)币种:人民币$/,
  )?.[1];
  if (!unit || start + 1 >= stop) return;
  const names = split(before[start + 1]);
  const wrapped = interim
    ? quarterlyColumns(before, start + 1)
    : wrappedColumns(names, before, start + 1);
  if (interim && !wrapped) return;
  const labels = wrapped?.header ?? columns(names);
  const first = (wrapped?.end ?? start + 1) + 1;
  const prior = String(Number(year) - 1);
  const earlier = String(Number(year) - 2);
  const analysis = labels?.join('|') === '本期数|上年同期数|变动比例(%)';
  if (
    !labels ||
    first >= stop ||
    (!interim &&
      !analysis &&
      labels.join('|') !==
        [year + '年', prior + '年', '本年比上年增减(%)', earlier + '年'].join(
          '|',
        ))
  )
    return;
  // Verify the remaining rows on the header page. A new section or
  // mismatched row width ends the table, even when both pages have the
  // same running title.
  let fragment = '';
  for (const line of before.slice(first, stop)) {
    const fields = split(line);
    if (fields.length === 1 && /^[\p{Script=Han}、]+$/u.test(fields[0])) {
      fragment += fields[0];
      continue;
    }
    const metric =
      fragment + (fields.length === labels.length ? '' : fields.shift()!);
    if (
      !/^[\p{Script=Han}、]{2,32}$/u.test(metric) ||
      (fragment &&
        !wrappedMetrics.includes(metric) &&
        metric !== '处置固定资产、无形资产和其他长期资产收回的现金净额') ||
      fields.length !== labels.length ||
      !fields.every((v) => number.test(v) || v === '不适用')
    )
      return;
    fragment = '';
  }
  if (fragment) return;
  const metrics = [
    purchases,
    operatingCash,
    '投资活动产生的现金流量净额',
    '筹资活动产生的现金流量净额',
  ];
  for (let i = 2; i < Math.min(after.length, 6); i++) {
    const [name, ...values] = split(after[i]);
    fragment += name;
    if (!metrics.some((m) => m.startsWith(fragment))) return;
    if (!values.length) continue;
    // The two quarterly cells are explicitly unavailable. Only carry the
    // printed cumulative pair under the complete four-column heading.
    if (interim) {
      if (
        fragment !== operatingCash ||
        values.length !== 4 ||
        values[0] !== '不适用' ||
        values[1] !== '不适用' ||
        !number.test(values[2]) ||
        !number.test(values[3])
      )
        return;
      for (const j of [2, 3])
        rows.push({
          ...origin,
          row: after[i],
          metric: fragment,
          label: labels[j],
          period: year + '-1-' + interim.endMonth + '月',
          value: values[j],
          unit: j === 3 ? '%' : unit,
        });
      return { title, previousFolio, start, stop, end: i + 1, rows };
    }
    if (
      !metrics.includes(fragment) ||
      values.length !== labels.length ||
      !values.every((v) => number.test(v)) ||
      !reconciles(values[0], values[1], values[2])
    )
      return;
    for (const [j, label] of labels.entries()) {
      const period = yearOf(label, year)!;
      rows.push({
        ...origin,
        row: after[i],
        metric: fragment,
        label,
        year: period,
        period,
        value: values[j],
        unit: j === 2 ? '%' : unit,
      });
    }
    return { title, previousFolio, start, stop, end: i + 1, rows };
  }
}

function panelBoundary(line: string) {
  const text = compact(line);
  return (
    !text ||
    /^(?:单位:|项目|币种:|编制单位:|表格\||另一张表|注:|备注:|[一二三四五六七八九十]+、|\([一二三四五六七八九十]+\))/.test(
      text,
    ) ||
    !!reportPeriod(text) ||
    !!quarterHeading(text)
  );
}

// No state is carried generically across a page break. Both pages need
// matching running titles and folios. An abbreviated annual excerpt may
// omit the first title only when independently attested in the same file.
export function* filingContinuations(
  parts: { text: string; page?: number; needsReview: boolean }[],
  title?: string,
  repeatedYear?: string,
) {
  for (const [index, part] of parts.entries()) {
    const page = part.page;
    if (
      !page ||
      page < 2 ||
      part.needsReview ||
      !part.text.split('\n', 1)[0].includes('公司')
    )
      continue;
    let previous = index - 1;
    while (
      previous >= 0 &&
      parts[previous].page === page - 1 &&
      !parts[previous].needsReview &&
      parts[previous].text
        .split('\n')
        .every((line) => line.startsWith('表格 |'))
    )
      previous--;
    const last = parts[previous];
    if (last?.page !== page - 1 || last.needsReview) continue;
    const before = last.text.split('\n').map((line) => line.trim());
    const after = part.text.split('\n').map((line) => line.trim());
    const pair = filingContinuation(before, after, page, index);
    if (!pair || (title && compact(title) !== pair.title)) continue;
    let first = previous;
    while (first > 0 && parts[first - 1].page === page - 1) first--;
    const prefix = parts[first].text.split('\n', 2).map(compact);
    if (prefix[0] === pair.title) {
      if (
        pair.previousFolio === undefined
          ? /^\d+(?:\/\d+)?$/.test(prefix[1] ?? '')
          : prefix[1] !== pair.previousFolio
      )
        continue;
    } else if (
      pair.previousFolio === undefined ||
      !repeatedYear ||
      repeatedYear !== pair.rows[0].year ||
      !reportPeriod(pair.title) ||
      !before.some((line) =>
        /利润表及现金流量表相关科目变动分析表/.test(compact(line)),
      )
    )
      continue;
    if (
      parts.slice(first, previous + 1).some(
        (p) =>
          p.needsReview ||
          p.text.split('\n').some((line, i, lines) => {
            const text = compact(line);
            if (i && compact(lines[i - 1]) + text === pair.title) return false;
            return (
              text !== pair.title &&
              (reportPeriod(text) || quarterHeading(text))
            );
          }),
      )
    )
      continue;
    yield { ...pair, first, previous, index };
  }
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
    const wrapped = wrappedVolumeRow(lines, j, quantityUnit);
    if (wrapped) j = wrapped.end;
    const row = lines[j];
    const [segment, unit, ...amounts] =
      wrapped?.fields ??
      (row.includes('|') ? split(row) : row.split(/\s+/).map(compact));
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
    const lines = part.text.split('\n');
    for (const [i, line] of lines.entries()) {
      const text = compact(line);
      if (text === canonical) pages.add(part.page);
      // Cover pages often repeat just the year and report kind on a
      // separate line immediately below the printed issuer name.
      else if (
        i > 0 &&
        compact(lines[i - 1]) + text === canonical &&
        reportPeriod(text)
      )
        continue;
      else if (reportPeriod(text) || quarterHeading(text)) return;
    }
  }
  if (pages.size >= 2) return report.year;
}

// A summary may print the dated title only on the cover. Require the
// same ticker AND issuer abbreviation in the native stock listing on
// the data page. Never take the date from a query or download URL.
function halfYearCover(parts: ReturnType<typeof evidencePassages>) {
  const first = parts[0];
  if (first?.page !== 1 || first.needsReview) return;
  const [folio, identity, issuer, title] = first.text.split('\n').map(compact);
  const ticker = identity?.match(/^公司代码:(\d{6})公司简称:(\p{L}{2,16})$/u);
  const year = title?.match(/^((?:19|20)\d{2})年半年度报告摘要$/)?.[1];
  if (
    folio !== '1' ||
    !ticker ||
    !year ||
    !issuer.startsWith(ticker[2]) ||
    claimContext(issuer).issuer !== issuer
  )
    return;
  return { year, issuer, code: ticker[1], name: ticker[2] };
}

// The denomination covers two consecutive panels with different dates.
// Consume the balance rows only after matching both complete headings.
function summaryIncome(
  lines: string[],
  i: number,
  page: number,
  cover: NonNullable<ReturnType<typeof halfYearCover>>,
) {
  if (
    compact(lines[0]) !== String(page) ||
    compact(lines[i - 1] ?? '') !== '二、主要财务数据' ||
    !lines.slice(1, i).some((line) => {
      const [kind, , name, code] = split(line);
      return kind === 'A股' && name === cover.name && code === cover.code;
    })
  )
    return;
  const balance = wrappedEnd(
    lines,
    i + 1,
    '本报告期末上年度末本报告期末比上年度末增减(%)',
  );
  if (
    balance === undefined ||
    !['总资产', '归属于上市公司股东的净资产'].every((metric, j) => {
      const [name, ...values] = split(lines[balance + j + 1] ?? '');
      return (
        name === metric &&
        values.length === 3 &&
        values.every((v) => number.test(v))
      );
    })
  )
    return;
  return wrappedEnd(
    lines,
    balance + 3,
    '本报告期上年同期本报告期比上年同期增减(%)',
  );
}

// “上期数” alone does not identify the previous year's half. Require both
// EBITDA totals to reconcile and match a dated 本报告期 / 上年同期 pair
// from this issuer's own interim financial highlights.
function interimDepreciation(
  part: ReturnType<typeof evidencePassages>[number],
  partIndex: number,
  totals: Map<string, string>,
): FinancialCell[] {
  if (!part.page || part.needsReview || !part.text.includes('折旧及摊销'))
    return [];
  const lines = part.text.split('\n').map((s) => s.trim());
  const title = compact(lines[0]);
  const period = reportPeriod(title);
  const issuer = claimContext(title).issuer;
  const unit = compact(lines[4] ?? '').match(
    /^单位:((?:千|万|百万|亿)?元)币种:人民币$/,
  )?.[1];
  if (
    !issuer ||
    !period?.firstHalf ||
    !unit ||
    title !== issuer + period.year + '年半年度报告' ||
    compact(lines[1] ?? '').split('/')[0] !== String(part.page) ||
    !/^[一二三四五六七八九十]+、非企业会计准则业绩指标说明$/.test(
      compact(lines[2] ?? ''),
    ) ||
    compact(lines[3] ?? '') !== '√适用□不适用' ||
    split(lines[5] ?? '').join('|') !== '本期数|上期数'
  )
    return [];
  const labels = [
    '会计指标:净利润',
    '调整项目:利息费用',
    '调整项目:折旧及摊销',
    '调整项目:所得税费用',
    '非企业会计准则财务指标:息税折旧及摊销前利润',
  ];
  const rows = labels.map((_, i) => split(lines[6 + i] ?? ''));
  if (
    !rows.every(
      ([label, ...amounts], i) =>
        label === labels[i] &&
        amounts.length === 2 &&
        amounts.every(
          (v) => number.test(v) && !v.includes('.') && v.length <= 32,
        ),
    )
  )
    return [];
  if (
    totals.get([issuer, period.year, unit].join('|')) !==
    rows[4].slice(1).join('|')
  )
    return [];
  for (const col of [1, 2]) {
    const amounts = rows.map((r) => BigInt(r[col].replace(/,/g, '')));
    if (amounts[0] + amounts[1] + amounts[2] + amounts[3] !== amounts[4])
      return [];
  }
  return ['本期数', '上年同期数'].map((label, i) => {
    const year = String(Number(period.year) - i);
    return {
      partIndex,
      row: lines[8],
      metric: '折旧及摊销',
      label,
      value: rows[2][i + 1],
      unit,
      year,
      period: year + '-1-6月',
      issuer,
      tableId: 'ebitda-' + partIndex,
    };
  });
}

// Ordinary table state stays on its page. Only independently checked
// continuations can supply observations from the next page.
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
  // A complete native note is self-contained, even if other pages are
  // scans. Require an explicit inventory from a completed extraction.
  // Legacy partial documents without page provenance stay ineligible.
  const excluded = source.metadata.pdfExcludedPages;
  const excludedPages =
    Array.isArray(excluded) &&
    excluded.length &&
    excluded.every((n) => Number.isSafeInteger(n) && n > 0)
      ? new Set<number>(excluded)
      : undefined;
  const noteParts = excludedPages
    ? parts.map((p) =>
        p.page && excludedPages.has(p.page) ? { ...p, needsReview: true } : p,
      )
    : parts;
  const filingYear = repeatedAnnualYear(parts, source.metadata.title);
  const webSummary =
    !source.metadata.fileId &&
    !source.metadata.page &&
    !parts.some((p) => p.page) &&
    source.content.includes('年度报告') &&
    /(?:证券|公司)代码\s*[:：]/.test(source.content);
  const filing =
    !source.metadata.unverified &&
    source.metadata.method !== 'vision' &&
    webSummary
      ? webAnnualFiling(parts)
      : undefined;
  const owned = filing && webFilingRows(filing, parts);
  if (filing && scope === 'audit' && source.content.includes('本年比上年增减'))
    output.push(...packedAnnualCells(filing, parts, reconciles));
  const interimTotals = new Map<string, string>();
  const cover = !source.metadata.unverified ? halfYearCover(parts) : undefined;
  let summary: ReturnType<typeof halfYearCover>;
  if (!source.metadata.unverified && source.metadata.method !== 'vision')
    for (const pair of filingContinuations(
      parts,
      source.metadata.title,
      filingYear,
    ))
      output.push(...pair.rows);
  let page: number | undefined;
  let report: ReturnType<typeof reportPeriod>;
  let interim: ReturnType<typeof quarterHeading>;
  let issuer: string | undefined;
  let table = 0;
  let labels: string[] = [];
  let annualPanel = false;
  let unit = '';
  let incompatibleUnit = false;
  let continuation = '';
  const reset = () => {
    summary = undefined;
    labels = [];
    annualPanel = false;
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
    if (
      !page &&
      !source.metadata.fileId &&
      !source.metadata.unverified &&
      source.metadata.method !== 'vision'
    )
      output.push(...typedAnnualCells(part, partIndex));
    if (!source.metadata.unverified)
      output.push(...quarterlyDisclosures(parts, partIndex, scope));
    const lines = part.text.split('\n').map((s) => s.trim());
    const webRows = owned?.get(partIndex);
    if (
      scope === 'audit' &&
      part.page &&
      !source.metadata.unverified &&
      source.metadata.method !== 'vision'
    ) {
      if (
        !source.metadata.needsReview &&
        (!source.metadata.pdfPartial || !!excludedPages) &&
        !noteParts[partIndex].needsReview &&
        !source.metadata.truncated
      )
        output.push(...segmentNoteCells(lines, partIndex, noteParts));
      output.push(...quarterlyShares(lines, partIndex));
    }
    for (let i = 0; i < lines.length; i++) {
      const row = lines[i];
      const text = compact(row);
      if (webRows?.has(i + 1) && /^同表 \[网页 第 \d+ 段\]$/.test(row))
        continue;
      const printed = webRows?.has(i) ? filing : undefined;
      const heading = reportPeriod(text);
      const quarterReport = quarterHeading(text);
      if (heading || quarterReport) {
        reset();
        // On an unsplit web page, a cover can precede unrelated companies'
        // statements. Only propagate that identity to matched table rows.
        if (webSummary && heading && !heading.firstHalf) {
          report = interim = issuer = undefined;
          continue;
        }
        report = heading;
        interim = quarterReport;
        // A cover can repeat the running heading on two lines. Accept
        // the split issuer only if both lines reproduce that same title.
        const splitTitle =
          i > 0 && compact(lines[i - 1]) + text === compact(lines[0]);
        issuer = claimContext(splitTitle ? compact(lines[0]) : text).issuer;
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
        if (
          cover &&
          part.page &&
          !report &&
          !interim &&
          text.endsWith('币种:人民币')
        ) {
          const end = summaryIncome(lines, i, part.page, cover);
          if (end !== undefined) {
            summary = cover;
            labels = ['本报告期', '上年同期', '本报告期比上年同期增减(%)'];
            table++;
            i = end;
          }
        }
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
        summary = undefined;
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
        // A second printed form changes both 期末 labels to 期. Only
        // carry the unit across these two complete panels in the same
        // native annual filing, with the variance in its original column.
        const year = Number(report?.year);
        const balance = output.at(-1);
        annualPanel = !!(
          scope === 'audit' &&
          issuer &&
          part.page &&
          report &&
          !report.firstHalf &&
          !source.metadata.unverified &&
          source.metadata.method !== 'vision' &&
          balance?.tableId === String(table) &&
          balance.partIndex === partIndex &&
          /(?:总资产|净资产)$/.test(balance.metric) &&
          balance.unit === unit &&
          unit &&
          labels.join('|') ===
            year +
              '年末|' +
              (year - 1) +
              '年末|本期末比上年同期末增减(%)|' +
              (year - 2) +
              '年末' &&
          header.join('|') ===
            year +
              '年|' +
              (year - 1) +
              '年|本期比上年同期增减(%)|' +
              (year - 2) +
              '年'
        );
        if (labels.length && !balanceToIncome && !annualPanel) unit = '';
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
      if (
        scope === 'audit' &&
        !source.metadata.unverified &&
        part.page &&
        issuer &&
        report?.firstHalf &&
        unit &&
        !incompatibleUnit &&
        metric === '息税折旧及摊销前利润' &&
        inline?.[2] === '“EBITDA”' &&
        labels.join('|') === '本报告期|上年同期|本报告期比上年同期增减(%)' &&
        amounts.every((v) => number.test(v)) &&
        lines
          .slice(0, i)
          .map(compact)
          .findLast((s) => /^(单位|币种):/.test(s)) ===
          '单位:' + unit + '币种:人民币'
      ) {
        const key = [issuer, report.year, unit].join('|');
        const pair = amounts.slice(0, 2).join('|');
        const prior = interimTotals.get(key);
        interimTotals.set(
          key,
          prior === undefined || prior === pair ? pair : '',
        );
      }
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
        summary?.year ??
        printed?.year ??
        report?.year ??
        (page && !interim ? filingYear : undefined);
      const latest =
        labels
          .filter((h) => annual.test(h))
          .map((h) => h.slice(0, 4))
          .sort()
          .at(-1) ?? year;
      // The native and archived forms of the same three-year summary
      // carry identical columns. Apply the same claim constraints to both.
      const annualSummary =
        latest &&
        /^(?:营业收入|归属于上市公司股东的(?:扣除非经常性损益后?的)?净利润|经营活动产生的现金流量净额)$/.test(
          metric,
        ) &&
        labels.join('|').replace('增减(%)', '增减') ===
          [
            latest + '年',
            Number(latest) - 1 + '年',
            '本年比上年增减',
            Number(latest) - 2 + '年',
          ].join('|');
      // An inconsistent web cover or non-reconciling quarter must not
      // fall back to an anonymous statement under the same headings.
      if (
        webSummary &&
        !printed &&
        (labels.some((label) => /^本年(?:末)?比上年(?:末)?增减/.test(label)) ||
          labels.every((label) => quarter.test(label)))
      )
        continue;
      if (
        annualSummary &&
        ((report && (report.firstHalf || report.year !== latest)) ||
          inconsistentAnnualChange(
            labels[2].endsWith('(%)') && !amounts[2].endsWith('%')
              ? [amounts[0], amounts[1], amounts[2] + '%']
              : amounts,
          ))
      )
        continue;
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
          period =
            report?.firstHalf || summary ? cellYear + '-1-6月' : cellYear;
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
          issuer: summary?.issuer ?? printed?.issuer ?? issuer,
          ...(printed && { listedName: printed.listedName }),
          ...(annualPanel && { annualPanel }),
          ...((annualSummary ||
            (quarter.test(label) &&
              report &&
              !report.firstHalf &&
              compact(lines[0]).endsWith('年年度报告摘要'))) &&
            scope === 'audit' &&
            (printed?.issuer || issuer) && { annualSummary: true }),
          ...(period ? { period } : {}),
          tableId: String(table),
        });
      }
    }
  }
  if (interimTotals.size)
    output.push(
      ...parts.flatMap((part, i) =>
        interimDepreciation(part, i, interimTotals),
      ),
    );
  return [...output, ...financialSegments(source, scope)];
}
