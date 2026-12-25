import type { FinancialCell } from './financialTables.ts';
import { sameIssuer } from './reportAnnualClaims.ts';

// In segment notes periods run down the document and business units run
// across the columns. All identifiers must be printed in the same passage.
const compact = (s: string) => s.normalize('NFKC').replace(/\s/g, '');
const fields = (s: string) =>
  s
    .normalize('NFKC')
    .trim()
    .split(/\s{2,}|\t+/);
const number = /^(?:0|[1-9]\d{0,2}(?:,\d{3}){0,5}|[1-9]\d{3,16})$/;
function value(raw: string) {
  const digits = raw.replace(/^\(([\d,]+)\)$/, '-$1').replace(/^−/, '-');
  if (!number.test(digits.replace(/^-/, ''))) return;
  return { digits, amount: BigInt(digits.replaceAll(',', '')) };
}

function readNote(lines: string[], partIndex: number) {
  if (lines.length < 12 || !compact(lines[1]).endsWith('年度财务报表附注'))
    return;
  const issuer = compact(lines[0]);
  const filed = compact(lines[1]).match(
    /^((?:19|20)\d{2})年度财务报表附注$/,
  )?.[1];
  const unit = compact(lines[2]).match(
    /^\(除特别注明外,金额单位为人民币((?:千|万|百万|亿)?元)\)$/,
  )?.[1];
  if (
    !/^[\p{L}\d·()&-]{2,32}(?:股份有限公司|有限责任公司|有限公司)$/u.test(
      issuer,
    ) ||
    !unit ||
    !filed ||
    !/^[一二三四五六七八九十]+分部信息(?:\(续\))?$/.test(compact(lines[3]))
  )
    return;
  const start = /^-\d+-$/.test(compact(lines[4])) ? 5 : 4;
  if (lines.length < start + 8) return;
  const dates = compact(lines[start]).match(
    /^\(([ab])\)((?:19|20)\d{2})年度及\2年12月31日分部信息列示如下:$/,
  );
  if (!dates || Number(dates[2]) !== Number(filed) - (dates[1] === 'b' ? 1 : 0))
    return;
  const year = dates[2];
  const columns = fields(lines[start + 1]);
  if (columns.slice(-3).join('|') !== '未分配部分|分部间抵销|合计') return;
  const names = columns.slice(0, -3);
  if (
    names.length < 2 ||
    names.length > 12 ||
    new Set(names).size !== names.length ||
    !names.every((s) => /^[\p{L}\d·&-]{1,30}分部$/u.test(s))
  )
    return;

  const rows = [
    '对外交易收入',
    '分部间交易收入',
    '营业成本',
    '利润/(亏损)总额',
    '所得税费用/(贷项)',
    '净利润/(亏损)',
  ];
  const output: FinancialCell[] = [];
  const matrix: bigint[][] = [];
  for (const [i, expected] of rows.entries()) {
    const row = lines[start + 2 + i];
    if (!row) return;
    const [label, ...cells] = fields(row);
    if (label !== expected || cells.length !== columns.length) return;
    const amounts: bigint[] = [];
    for (const [j, raw] of cells.entries()) {
      // A dash can denote the elimination of external revenue or the
      // consolidated total of internal sales. Never publish it as a zero.
      if (
        raw === '-' &&
        ((i === 0 && j === cells.length - 2) ||
          (i === 1 && j === cells.length - 1))
      ) {
        amounts.push(BigInt(0));
        continue;
      }
      const n = value(raw);
      if (!n) return;
      amounts.push(n.amount);
      if (j < names.length && (i === 0 || i === 5)) {
        const metric = i === 0 ? '对外交易收入' : '净利润';
        output.push({
          issuer,
          year,
          period: year,
          unit,
          metric,
          row,
          partIndex,
          segment: names[j],
          label: names[j],
          segmentNote: metric,
          tableId: 'note-' + partIndex,
          value: n.digits,
        });
      }
    }
    if (amounts.slice(0, -1).reduce((a, b) => a + b) !== amounts.at(-1)) return;
    matrix.push(amounts);
  }
  // The row sum alone cannot detect a permuted profit column.
  const [, internal, , pretax, tax, profits] = matrix;
  if (
    internal.at(-1) !== BigInt(0) ||
    profits.some((net, j) => net !== pretax[j] - tax[j])
  )
    return;
  return { output, matrix, names, issuer, filed, year, unit };
}

type Note = NonNullable<ReturnType<typeof readNote>>;

// External sales have no column-wise identity here. A row permutation
// preserves the sum. Flag a pair for source review only if the printed
// figures exhibit BOTH a large cost/earnings anomaly and a reciprocal
// discontinuity against the adjacent comparative panel. Other income can
// explain a loss at gross level, so never infer a replacement amount.
function ambiguousSales(current: Note, prior: Note) {
  const [sales, internal, cost, pretax, , net] = current.matrix;
  const [before, transfers, expenses] = prior.matrix;
  const withheld = new Set<string>();
  const twice = BigInt(2);
  const zero = BigInt(0);
  const abs = (n: bigint) => (n < zero ? -n : n);
  const closer = (i: number, j: number) =>
    twice * abs(sales[j] - before[i]) < abs(sales[i] - before[i]);
  for (const [i, name] of current.names.entries()) {
    if (
      sales[i] <= zero ||
      internal[i] < zero ||
      twice * (sales[i] + internal[i]) >= cost[i] ||
      pretax[i] <= zero ||
      net[i] <= zero ||
      before[i] + transfers[i] <= expenses[i]
    )
      continue;
    for (const [j, other] of current.names.entries()) {
      if (closer(i, j) && closer(j, i) && sales[j] + internal[i] >= cost[i]) {
        withheld.add(name);
        withheld.add(other);
      }
    }
  }
  return withheld;
}

export function segmentNoteCells(
  lines: string[],
  partIndex: number,
  parts: { page?: number; needsReview: boolean; text: string }[] = [],
): FinancialCell[] {
  const note = readNote(lines, partIndex);
  if (!note) return [];
  const page = parts[partIndex]?.page;
  if (!page) return note.output;
  const adjacent = note.year === note.filed ? page + 1 : page - 1;
  for (const [i, part] of parts.entries()) {
    if (part.page !== adjacent || part.needsReview) continue;
    const prior = readNote(
      part.text.split('\n').map((s) => s.trim()),
      i,
    );
    if (
      !prior ||
      note.issuer !== prior.issuer ||
      note.unit !== prior.unit ||
      note.filed !== prior.filed ||
      note.year === prior.year ||
      note.names.join('|') !== prior.names.join('|')
    )
      continue;
    const withheld = ambiguousSales(note, prior);
    if (withheld.size)
      return note.output.filter(
        (c) => c.segmentNote !== '对外交易收入' || !withheld.has(c.segment!),
      );
  }
  return note.output;
}

export function matchesSegmentNote(
  prefix: string,
  item: Pick<FinancialCell, 'issuer' | 'year' | 'segment' | 'segmentNote'>,
) {
  if (!item.issuer || !item.segment || !item.segmentNote || !item.year)
    return false;
  let lead = compact(prefix)
    .replace(/\*/g, '')
    .replace(/(?:列示为|达到|为|是|达|:)(?:人民币)?$/, '');
  const attribution = lead.match(
    /^(?:据|根据|按)?([\p{Script=Han}·()]{2,32}?)?(?:年报|年度报告)(?:全文|附注|财务报表附注)?(?:显示|披露|列示)?,/u,
  );
  if (attribution) {
    if (attribution[1] && !sameIssuer(attribution[1], item.issuer))
      return false;
    lead = lead.slice(attribution[0].length);
  }
  for (const scope of [
    item.year + '年' + item.segment,
    item.segment + item.year + '年',
  ]) {
    const tail = scope + item.segmentNote;
    if (!lead.endsWith(tail)) continue;
    const subject = lead.slice(0, -tail.length).replace(/的$/, '');
    if (!subject || sameIssuer(subject, item.issuer)) return true;
  }
  return false;
}
