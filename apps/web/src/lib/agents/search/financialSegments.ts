import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import type { FinancialCell } from './financialTables.ts';

const compact = (s: string) => s.normalize('NFKC').replace(/\s/g, '');

export function reportPeriod(text: string) {
  const report = text.match(
    /^([\p{L}\d·()&-]*?)(?<!\d)((?:19|20)\d{2})年(半?)(?:年度报告|年报)(?:摘要|全文)?$/u,
  );
  if (report && !/(?:19|20)\d{2}|预测|预计|参见|参考/.test(report[1]))
    return { year: report[2], firstHalf: !!report[3] };
}

type Line = { row: string; text: string; partIndex: number };
const product = /^分产品(?:或服务)?$/;
const industry = /^分(?:客户所处)?行业$/;
const region = /^分地区$/;
const metrics = [
  '营业收入',
  '营业成本',
  '毛利率',
  '营业收入同比增长',
  '营业成本同比增长',
  '毛利率',
];
const number = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const declaration = /^(?:(?:单位|币种):|(?:人民币)?(?:万|亿|千|百万)?元$)/;
const percent = (s: string, inHeader: boolean) =>
  (inHeader || s.endsWith('%')) && number.test(s.replace(/%$/, ''));

// The three change columns, when present, must appear together in this
// order. Native PDF text often wraps both 比上年同期增减 and （%）.
function readHeader(lines: Line[], i: number) {
  const panel = lines[i]?.text.match(/^主营业务(分.+)情况$/)?.[1];
  if (panel) i++;
  let header = lines[i++]?.text ?? '';
  while (
    /^[主营业务收入成本毛利率比上年同期增减()%]+$/.test(lines[i]?.text ?? '')
  )
    header += lines[i++].text;
  header = header.replace(/主营业务(?=收入|成本)/g, '营业');
  const columns = header.match(/^(分.+?)?营业收入营业成本毛利率(\(%\))?(.*)$/);
  if (!columns) return;
  const [, label, margin, tail] = columns;
  if (panel && label && panel !== label) return;
  const group = label ?? panel;
  if (
    group &&
    !product.test(group) &&
    !industry.test(group) &&
    !region.test(group)
  )
    return;
  const changes = tail.match(
    /^营业收入比上年(同期)?增减(\(%\))?营业成本比上年\1增减\2毛利率比上年\1增减\2$/,
  );
  if (tail && !changes) return;
  return {
    group,
    marginPercent: !!margin,
    changePercent: changes ? !!changes[2] : undefined,
    next: i,
  };
}

function readRow(
  lines: Line[],
  i: number,
  header: NonNullable<ReturnType<typeof readHeader>>,
) {
  // Narrow first columns can put a product name on several lines, with
  // the amounts starting on a numeric-only line. Keep the native data row
  // for citation exclusion and assemble its name only inside this passage.
  let prefix = '';
  for (let wraps = 0; wraps < 3; wraps++) {
    const { text, partIndex } = lines[i];
    if (
      !/^[\p{Script=Han}]{1,30}$/u.test(text) ||
      /^(?:分|主营业务分|合计|小计|总计|注|说明)/.test(text) ||
      lines[i + 1]?.partIndex !== partIndex
    )
      break;
    prefix += text;
    i++;
  }
  const { row, partIndex } = lines[i++];
  const fields = row.normalize('NFKC').replace(/−/g, '-').split(/\s+/);
  const first = fields.findIndex((s) => number.test(s));
  if (first < 0 || (!first && !prefix)) return;
  const words = fields.slice(0, first);
  if (!words.every((word) => /\p{L}/u.test(word))) return;
  const segment = prefix + words.join('');
  if (!/^[\p{L}\d·&()+-]{1,60}$/u.test(segment)) return;
  const [income, cost, margin, ...tail] = fields.slice(first);
  if (!number.test(cost) || !margin || !percent(margin, header.marginPercent))
    return;
  const values = [income, cost, margin.replace(/%$/, '')];
  if (header.changePercent !== undefined) {
    const [salesChange, costChange, ...rest] = tail;
    if (
      !rest.length ||
      !percent(salesChange, header.changePercent) ||
      !percent(costChange, header.changePercent)
    )
      return;
    // The final change can be expressed in percentage points. Only consume
    // a wrapped suffix when it completes that phrase on the same page.
    let last = rest.join(' ');
    if (/^(?:个百分点|百分点|分点|点)$/.test(lines[i]?.text ?? ''))
      last += lines[i++].text;
    const points = last.match(/^(增加|减少) ?(\d+(?:\.\d+)?) ?个百分点$/);
    if (!percent(last, header.changePercent) && !points) return;
    values.push(salesChange.replace(/%$/, ''), costChange.replace(/%$/, ''));
    if (points) values.push((points[1] === '减少' ? '-' : '') + points[2]);
  } else if (tail.length) return;
  return { row, partIndex, segment, values, next: i };
}

function pageCells(lines: Line[], output: FinancialCell[], audit: boolean) {
  let period: string | undefined;
  let incompatibleUnit = false;
  for (let i = 0; i < lines.length; i++) {
    const { text } = lines[i];
    const report = reportPeriod(text);
    if (report) {
      const current = report.year + (report.firstHalf ? '-1-6月' : '');
      if (period && period !== current) return;
      period = current;
      continue;
    }
    if (!period) continue;
    if (!declaration.test(text)) continue;
    let currency = text;
    while (declaration.test(lines[i + 1]?.text ?? ''))
      currency += lines[++i].text;
    const unit = currency.match(
      /^(?:币种:(?:人民币|CNY|RMB))?(?:单位:)?(?:人民币)?((?:万|亿|千|百万)?元)(?:[,;]?币种:(?:人民币|CNY|RMB))?$/i,
    )?.[1];
    if (!unit) {
      incompatibleUnit = true;
      continue;
    }
    if (/(?:人民币|CNY|RMB)/i.test(currency)) incompatibleUnit = false;
    if (incompatibleUnit) continue;
    let j = i + 1;
    let header = readHeader(lines, j);
    if (!header) continue;
    let group = header.group;
    let tableId = 'segment:' + output.length;
    j = header.next;
    while (j < lines.length) {
      const name = lines[j].text;
      // A filing either lists groups below one shared header, or repeats
      // the full header for each panel under the same unit declaration.
      if (
        !header.group &&
        (industry.test(name) || product.test(name) || region.test(name))
      ) {
        group = name;
        tableId = 'segment:' + output.length;
        j++;
        continue;
      }
      if (!group) break;
      if (
        (industry.test(group) &&
          /^主营业务分产品(?:或服务)?情况$/.test(name)) ||
        (product.test(group) && name === '主营业务分地区情况')
      ) {
        header = readHeader(lines, j);
        if (!header) break;
        group = header.group;
        tableId = 'segment:' + output.length;
        j = header.next;
        continue;
      }
      const data = readRow(lines, j, header);
      if (!data) break;
      j = data.next;
      if (
        (!audit && !product.test(group)) ||
        /^(?:合计|总计|小计)$/.test(data.segment)
      )
        continue;
      for (const [k, value] of data.values.entries()) {
        // A margin change is stated in points, never a second margin
        // observation. Charts only compare the original product metrics.
        if (k === 5 && !audit) continue;
        output.push({
          partIndex: data.partIndex,
          row: data.row,
          segment: data.segment,
          label: data.segment,
          metric: metrics[k],
          value,
          unit: k < 2 ? unit : k === 5 ? '个百分点' : '%',
          year: period.slice(0, 4),
          period,
          tableId,
        });
      }
    }
  }
}

export function financialSegments(
  source: Chunk,
  scope?: 'audit',
): FinancialCell[] {
  if (
    source.metadata.evidenceType !== 'excerpt' ||
    source.metadata.method === 'ocr'
  )
    return [];
  const parts = evidencePassages(source);
  if (source.metadata.unverified && !parts.some((part) => part.needsReview))
    return [];
  const output: FinancialCell[] = [];
  let page: number | undefined;
  let lines: Line[] = [];
  for (const [partIndex, part] of parts.entries()) {
    const next = part.page ?? source.metadata.page;
    if (page !== next || part.needsReview) {
      pageCells(lines, output, scope === 'audit');
      lines = [];
    }
    page = next;
    if (!page || !Number.isInteger(page) || page < 1 || part.needsReview)
      continue;
    for (const line of part.text.split('\n')) {
      const row = line.trim();
      if (row) lines.push({ row, text: compact(row), partIndex });
    }
  }
  pageCells(lines, output, scope === 'audit');
  return output;
}
