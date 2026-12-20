import type { evidencePassages } from '../../utils/pdfEvidence.ts';
import { claimContext } from './claimContext.ts';
import type { FinancialCell } from './financialTables.ts';

type Parts = ReturnType<typeof evidencePassages>;
type Filing = NonNullable<ReturnType<typeof webAnnualFiling>>;
const paragraph = (part: Parts[number]) =>
  Number(part.content.match(/^\[网页 第 (\d+) 段\]\n/)?.[1]);
const compact = (s: string) => s.normalize('NFKC').replace(/[ \t]+/g, '');

// Do not use the URL, search title, nearby shareholder names or the issue date.
// The printed code, short name and dated legal title must form a single cover.
export function webAnnualFiling(parts: Parts) {
  const texts = parts.map(({ text }) => compact(text));
  const all = texts.join('\n');
  if (
    all.match(/(?:证券|公司)代码:/g)?.length !== 1 ||
    all.match(/公司(?:19|20)\d{2}年(?:半?年度报告|第[一二三四]季度报告)/g)
      ?.length !== 1 ||
    (all.match(/近三年主要会计数据和财务指标/g)?.length ?? 0) > 1 ||
    (all.match(/分季度主要会计数据/g)?.length ?? 0) > 1
  )
    return;
  const index = texts.findIndex((s) => /(?:证券|公司)代码:/.test(s));
  const cover = parts[index];
  if (cover.needsReview || cover.page) return;
  const heading = texts[index].match(
    /^(?:证券|公司)代码:(\d{6})(?:证券|公司)简称:([\p{L}\d]{2,12})(?:公告编号:\d{4}-\d{1,6}\n?|\n)([\p{L}\d·()&-]{1,32}公司)((?:19|20)\d{2})年年度报告(?:摘要|全文)?(?=$|一、)/mu,
  );
  if (!heading) return;
  const [, code, listedName, issuer, year] = heading;
  if (!issuer.startsWith(listedName) || claimContext(issuer).issuer !== issuer)
    return;
  for (const [, kind, first] of all.matchAll(/^股票(简称|代码)\|([^|\n]+)/gm))
    if (first !== (kind === '简称' ? listedName : code)) return;
  const labels = [
    year + '年',
    Number(year) - 1 + '年',
    '本年比上年增减',
    Number(year) - 2 + '年',
  ];
  const balance = labels.map((s) => s.replaceAll('年', '年末'));
  return {
    index,
    coverLine: texts[index].slice(0, heading.index).split('\n').length - 1,
    start: paragraph(cover),
    listedName,
    issuer,
    year,
    labels,
    balance,
  };
}

const income =
  /^(?:营业收入|归属于上市公司股东的(?:扣除非经常性损益后?的)?净利润|经营活动产生的现金流量净额)/;
const assets = ['总资产', '归属于上市公司股东的净资产'];
const annualSection =
  /^(?:\(\d{1,2}\))?近三年主要会计数据和财务指标(?:公司是否需追溯调整或重述以前年度会计数据(?:\?是\?否|□是[√☑]否))?$/;
const quarterSection = /^(?:\(\d{1,2}\))?分季度主要会计数据$/;
const quarters = ['第一季度', '第二季度', '第三季度', '第四季度'];

// Scope a web cover to exact row positions in an identified native table.
// The normal financial table parser still validates the cells themselves.
export function webFilingRows(filing: Filing, parts: Parts) {
  const rows = new Map<number, Set<number>>();
  let annual:
    | {
        index: number;
        last: number;
        lines: string[];
        unit: string;
        totals: Map<string, number>;
      }
    | undefined;
  for (const [index, part] of parts.entries()) {
    if (
      part.needsReview ||
      part.page ||
      (index !== filing.index && !(paragraph(part) > filing.start))
    )
      continue;
    const lines = part.text.split('\n').map(compact);
    const selected = new Set<number>();
    rows.set(index, selected);
    for (const [i, section] of lines.entries()) {
      const unit = lines[i + 1];
      if (!/^单位:人民币(?:万|亿|千|百万)?元$/.test(unit)) continue;
      let start = i + 2;
      if (quarterSection.test(section)) {
        // The quarter columns do not print their year. Require uninterrupted
        // page order and four matching amounts for each annual total.
        if (
          !annual ||
          unit !== annual.unit ||
          !isHeader(lines[start], quarters)
        )
          continue;
        const before = parts[annual.index];
        const between =
          index === annual.index
            ? lines.slice(annual.last + 1, i)
            : index === annual.index + 1 &&
                paragraph(part) === paragraph(before) + annual.lines.length
              ? [...annual.lines.slice(annual.last + 1), ...lines.slice(0, i)]
              : undefined;
        if (
          !between?.every((line) =>
            /^(?:(?:基本|稀释)每股收益\(元\/股\)|加权平均净资产收益率)\|/.test(
              line,
            ),
          )
        )
          continue;
        for (const [metric, at] of incomeRows(lines, start, paragraph(part))) {
          const yearRow = annual.totals.get(metric);
          if (yearRow === undefined) continue;
          const amounts = [
            ...fields(lines[at]).slice(1),
            fields(annual.lines[yearRow])[1],
          ];
          if (
            !amounts.every((v) =>
              /^-?(?:\d{1,15}|\d{1,3}(?:,\d{3}){1,4})$/.test(v),
            )
          )
            continue;
          const [a, b, c, d, total] = amounts.map((v) =>
            BigInt(v.replace(/,/g, '')),
          );
          if (a + b + c + d === total) selected.add(at);
        }
        continue;
      }
      if (!annualSection.test(section)) continue;
      if (
        (index === filing.index && i <= filing.coverLine) ||
        (i && !/^(?:\d{1,2}、)?主要会计数据和财务指标$/.test(lines[i - 1]))
      )
        continue;
      const balance = isHeader(lines[start], filing.balance);
      if (balance) {
        if (!assets.every((name, j) => hasRow(lines[start + j + 1], name)))
          continue;
        start += 3;
      }
      if (!isHeader(lines[start], filing.labels)) continue;
      const totals = incomeRows(lines, start, paragraph(part));
      if (!totals.size) continue;
      if (balance) selected.add(start - 2).add(start - 1);
      for (const at of totals.values()) selected.add(at);
      if (totals.has('营业收入') && !lines[start + 1].startsWith('同表'))
        annual = {
          index,
          last: Math.max(...totals.values()),
          lines,
          unit,
          totals,
        };
    }
  }
  return rows;
}

const fields = (line: string) => line.replace(/^\||\|$/g, '').split('|');

function isHeader(line: string | undefined, labels: string[]) {
  return line?.replace(/^\||\|$/g, '') === labels.join('|');
}

function hasRow(line: string | undefined, metric: string) {
  if (!line) return false;
  const cells = fields(line);
  return cells.length === 5 && cells[0] === metric;
}

function incomeRows(lines: string[], start: number, paragraphNumber: number) {
  let i = start + 1;
  const found = new Map<string, number>();
  const marker = lines[i]?.match(/^同表\[网页第(\d+)段\]$/);
  if (marker) {
    if (!(Number(marker[1]) > paragraphNumber) || i + 2 !== lines.length)
      return found;
    i++;
  }
  for (; i < lines.length; i++) {
    const metric = lines[i].replace(/^\|/, '').match(income)?.[0];
    if (!metric || !hasRow(lines[i], metric)) break;
    const key = metric.replace('损益后的', '损益的');
    if (found.has(key)) {
      found.clear();
      break;
    }
    found.set(key, i);
    if (marker) break;
  }
  return found;
}

// In some annual announcements HTML extraction loses every cell boundary.
// A grouped integer ends after a full triplet. The next digit (or minus)
// starts the next column. Require a comma in *every* amount, a printed
// percent sign and a following row label. Never search for a split by rate.
const groupedInteger = '-?[1-9]\\d{0,2}(?:,\\d{3}){1,4}';
const packedValues = new RegExp(
  '^(' +
    groupedInteger +
    ')(' +
    groupedInteger +
    ')(-?(?:0|[1-9]\\d{0,4})\\.\\d{2})%(' +
    groupedInteger +
    ')',
);

export function packedAnnualCells(
  filing: Filing,
  parts: Parts,
  reconciles: (
    amount: string,
    prior: string,
    change: string,
    wholeAmounts: boolean,
  ) => boolean,
): FinancialCell[] {
  // A long web paragraph can have separate saved excerpts for the cover
  // and the table. Only the printed issuer and year can cross that boundary.
  const { index, issuer, year, listedName, labels } = filing;
  const partIndex = /单位[:：]/.test(parts[index].text) ? index : index + 1;
  const part = parts[partIndex];
  if (!part || part.needsReview || paragraph(part) !== filing.start) return [];
  const text = part.text;
  // A damaged checkbox cannot establish whether accounts were restated.
  // Read only the displayed, single-basis columns. A positive selection,
  // another declaration or a second tier of labels invalidates the panel.
  const declaration =
    /(?:^|\d{1,2}、)(?:近三年)?主要会计数据和财务指标(?:[（(]\d{1,2}[）)]近三年主要会计数据和财务指标)?(?:公司是否需追溯调整或重述以前年度会计数据(?:[?？]是[?？]否|□是[√☑]否))?单位[:：]人民币((?:万|亿|千|百万)?元)/.exec(
      text,
    );
  if (
    !declaration ||
    /调整|重述|预测|单位|币种|母公司|子公司/.test(
      text.slice(0, declaration.index),
    )
  )
    return [];
  let body = text.slice(declaration.index + declaration[0].length);
  if (/调整前|调整后|重述|单位[:：]|币种[:：]/.test(body)) return [];
  const readRow = (metric: string) => {
    if (!body.startsWith(metric)) return;
    const values = body.slice(metric.length).match(packedValues);
    if (!values || !reconciles(values[1], values[2], values[3], true)) return;
    const row = metric + values[0];
    body = body.slice(row.length);
    return { row, values };
  };

  const balance = filing.balance.join('');
  if (body.startsWith(balance)) {
    body = body.slice(balance.length);
    if (!readRow('总资产') || !readRow('归属于上市公司股东的净资产')) return [];
  }
  const header = labels.join('');
  if (!body.startsWith(header)) return [];
  body = body.slice(header.length);
  const output: FinancialCell[] = [];
  const metrics = new Set<string>();
  for (;;) {
    const metric = body.match(income)?.[0];
    if (!metric) break;
    const key = metric.replace('损益后的', '损益的');
    const data = readRow(metric);
    if (!data || metrics.has(key)) return [];
    metrics.add(key);
    for (const [j, label] of labels.entries()) {
      const change = j === 2;
      output.push({
        partIndex,
        issuer,
        listedName,
        metric,
        label,
        row: data.row,
        value: data.values[j + 1],
        unit: change ? '%' : declaration[1],
        year: change ? year : label.slice(0, 4),
        ...(change && { period: year }),
        packedAnnual: true,
        tableId: 'packed-annual-' + partIndex,
      });
    }
  }
  return metrics.has('营业收入') &&
    metrics.size >= 2 &&
    /^基本每股收益[（(]元\/股[）)]/.test(body)
    ? output
    : [];
}
