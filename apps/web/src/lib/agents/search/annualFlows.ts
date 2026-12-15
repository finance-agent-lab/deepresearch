import type { FinancialCell } from './financialTables.ts';
import { reportPeriod } from './financialSegments.ts';
import type { evidencePassages } from '../../utils/pdfEvidence.ts';

const flows = new Set([
  '营业收入',
  '归属于上市公司股东的净利润',
  '归属于上市公司股东的扣除非经常性损益的净利润',
  '经营活动产生的现金流量净额',
]);
const quarters = ['第一季度', '第二季度', '第三季度', '第四季度'];
// The unit is explicitly yuan. Never round, sum balance sheet snapshots,
// infer a unit across pages, or accept a computed number absent from the page.
function cents(value: string) {
  if (value.includes(',') && !/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(value))
    return;
  const raw = value.replaceAll(',', '');
  if (!/^[+-]?\d{1,24}(?:\.\d{1,2})?$/.test(raw)) return;
  const [integer, fraction = ''] = raw.split('.');
  return BigInt(integer + fraction.padEnd(2, '0'));
}

// In a paginated filing, the annual line can lose its header while the
// quarterly breakdown immediately below it is complete. Recover the printed
// amount only if all four explicitly labelled flows independently reconcile.
export function corroboratedFlows(
  parts: ReturnType<typeof evidencePassages>,
  cells: FinancialCell[],
) {
  const rows = new Map<string, FinancialCell[]>();
  for (const cell of cells) {
    const part = parts[cell.partIndex];
    if (
      !part?.page ||
      part.needsReview ||
      !cell.year ||
      cell.unit !== '元' ||
      !quarters.includes(cell.label) ||
      !flows.has(cell.metric)
    )
      continue;
    const key = [part.page, cell.tableId, cell.metric].join('/');
    const group = rows.get(key) ?? [];
    group.push(cell);
    rows.set(key, group);
  }
  const output: FinancialCell[] = [];
  for (const row of rows.values()) {
    const first = row[0];
    if (
      row.length !== 4 ||
      !quarters.every(
        (q, i) => row[i].label === q && row[i].year === first.year,
      )
    )
      continue;
    const amounts = row.map((c) => cents(c.value));
    if (amounts.some((v) => v === undefined)) continue;
    const total = amounts.reduce<bigint>((a, b) => a + b!, BigInt(0));
    const page = parts[first.partIndex].page;
    const lines = parts.flatMap((part, index) =>
      index <= first.partIndex && part.page === page && !part.needsReview
        ? part.text
            .normalize('NFKC')
            .replaceAll('−', '-')
            .split('\n')
            .map((text) => ({ index, text: text.trim() }))
        : [],
    );
    const header = lines.findIndex((l) => /分季度主要会计数据/.test(l.text));
    if (header < 1) continue;
    const pre = lines.slice(0, header);
    const reports = pre
      .map((l) => reportPeriod(l.text.replace(/\s/g, '')))
      .filter((r) => r !== undefined);
    if (
      reports.length !== 1 ||
      reports[0].firstHalf ||
      reports[0].year !== first.year ||
      pre.some((l) => /币种|单位:|美元|港元|万元|亿元/.test(l.text))
    )
      continue;
    // Match the current, prior, change and earlier columns, allowing the
    // known row label to be split inside a single native excerpt.
    for (const [i, line] of pre.entries()) {
      const [name, value, prior, rate, earlier, ...rest] =
        line.text.split(/\s{2,}|\t+/);
      if (
        rest.length ||
        !earlier ||
        !/^[+-]?[\d.]+%$/.test(rate) ||
        cents(prior) === undefined ||
        cents(earlier) === undefined ||
        cents(value) !== total
      )
        continue;
      let metric = name.replace(/\s/g, '');
      for (
        let j = i - 1;
        j >= 0 &&
        j >= i - 3 &&
        line.index === pre[j].index &&
        metric !== first.metric;
        j--
      )
        metric = pre[j].text.replace(/\s/g, '') + metric;
      if (metric !== first.metric) continue;
      output.push({
        ...first,
        partIndex: line.index,
        row: line.text,
        label: first.year + '年',
        period: first.year,
        value,
      });
    }
  }
  return output;
}
