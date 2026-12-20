import { bignumber } from 'mathjs';
import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { reportPeriod } from './financialSegments.ts';
import { financialCells, type FinancialCell } from './financialTables.ts';

const income = '营业收入';
const cash = '经营活动产生的现金流量净额';
const compact = (s: string) => s.normalize('NFKC').replace(/\s/g, '');
const invalidBasis =
  /(?<!归属于)母公司|单体|本部|非合并|分部|未合并|调整前|调整后|重述|追溯|更正|口径变更|不可比|滚动|TTM|季度|半年|待核|未核|未经审计|预测|预计|假设|情景|模拟|测算|目标/i;
const decimal = (s: string) => bignumber(s.replace(/,/g, ''));

type Ratio = { sourceIndex: number; page: number; text: string };
type Series = {
  issuer: string;
  latest: string;
  formulas: string[];
  values: string[];
};

// An annual filing may contain both parent-only and consolidated accounts.
// The standard multi-year summary identifies the group through the earnings
// and equity attributable to shareholders alongside the two flow rows.
function consolidated(text: string, unit: string, annualPanel?: boolean) {
  const lines = text.split('\n').map(compact);
  const declarations = lines.filter((line) => /^(?:单位|币种):/.test(line));
  if (
    invalidBasis.test(lines.join('')) ||
    declarations.length !== 1 ||
    declarations[0] !== '单位:' + unit + '币种:人民币' ||
    lines.slice(1).some((line) => reportPeriod(line))
  )
    return false;
  const headings = lines.slice(1, lines.indexOf(declarations[0]));
  return (
    headings.some((line) =>
      /^(?:(?:主要会计数据(?:和财务指标)?|主要财务数据)\(?)?(?:合并口径|合并报表|合并主要会计数据|合并财务报表)\)?$/.test(
        line,
      ),
    ) ||
    (!!annualPanel &&
      headings.some((line) =>
        /^(?:近[23两三]年(?:的)?)?主要会计数据和财务指标$/.test(line),
      ) &&
      lines.some((line) => line.startsWith('归属于上市公司股东的净资产')) &&
      lines.some((line) => line.startsWith('归属于上市公司股东的净利润')))
  );
}

// If an annual change is printed, the two latest columns must also explain
// it at its stated precision. Never compute a missing table value.
function reconciles(row: FinancialCell[], year: string) {
  const growth = row.filter((cell) => cell.unit === '%');
  if (!growth.length) return true;
  if (growth.length !== 1 || growth[0].year !== year) return false;
  const current = row.find((c) => c.unit !== '%' && c.year === year);
  const prior = row.find(
    (c) => c.unit !== '%' && Number(c.year) === Number(year) - 1,
  );
  if (!current || !prior || !decimal(prior.value).gt(0)) return false;
  const digits = growth[0].value.split('.')[1]?.length ?? 0;
  return decimal(current.value)
    .minus(decimal(prior.value))
    .times(100)
    .div(decimal(prior.value))
    .toDecimalPlaces(digits)
    .eq(decimal(growth[0].value));
}

function series(cells: FinancialCell[], text: string): Series | undefined {
  const rows = cells.filter((c) => c.unit !== '%');
  if (!rows.length || cells.some((cell) => cell.value.length > 36)) return;
  const { issuer, unit } = rows[0];
  const heading = compact(text.split('\n', 1)[0]);
  const report = reportPeriod(heading);
  if (
    !issuer ||
    !report ||
    report.firstHalf ||
    !heading.startsWith(issuer + report.year + '年') ||
    !consolidated(text, unit, rows[0].annualPanel) ||
    !/^(?:千|万|百万|亿)?元$/.test(unit) ||
    rows.some(
      (cell) =>
        cell.issuer !== issuer ||
        cell.unit !== unit ||
        cell.segment ||
        cell.period ||
        cell.restated ||
        cell.continued ||
        !cell.year ||
        !/^\d{4}年度?$/.test(cell.label) ||
        cell.label.slice(0, 4) !== cell.year ||
        /不适用|—|--|\//.test(cell.row),
    )
  )
    return;

  const sales = rows.filter((cell) => cell.metric === income);
  const flows = rows.filter((cell) => cell.metric === cash);
  if (
    sales.length < 2 ||
    sales.length > 3 ||
    sales.length !== flows.length ||
    (rows[0].annualPanel && sales.length !== 3) ||
    ![cash, income].every((metric) =>
      reconciles(
        cells.filter((cell) => cell.metric === metric),
        report.year,
      ),
    ) ||
    new Set(sales.map((cell) => cell.row)).size !== 1 ||
    new Set(flows.map((cell) => cell.row)).size !== 1
  )
    return;

  const formulas: string[] = [];
  const values: string[] = [];
  for (let i = 0; i < sales.length; i++) {
    const year = String(Number(report.year) - sales.length + 1 + i);
    const revenue = sales.find((cell) => cell.year === year);
    const flow = flows.find((cell) => cell.year === year);
    if (!revenue || !flow || revenue.label !== flow.label) return;
    const denominator = decimal(revenue.value);
    if (!denominator.gt(0)) return;
    const rate = decimal(flow.value).times(100).div(denominator);
    const rounded = rate.toDecimalPlaces(2);
    if (rounded.isZero() && !rate.isZero()) return;
    values.push(rounded.toFixed(2));
    formulas.push(
      year +
        '年 ' +
        flow.value +
        unit +
        ' ÷ ' +
        revenue.value +
        unit +
        (rounded.eq(rate) ? ' = ' : ' ≈ ') +
        rounded.toFixed(2) +
        '%',
    );
  }
  return { issuer, latest: report.year, values, formulas };
}

function direction(values: string[]) {
  const changes = values.slice(1).map((v, i) => decimal(v).cmp(values[i]));
  if (changes.every((v) => v === 1))
    return changes.length === 2 ? '逐年上升' : '上升';
  if (changes.every((v) => v === -1))
    return changes.length === 2 ? '逐年下降' : '下降';
  if (changes[0] === 1 && changes[1] === -1) return '先升后降';
  if (changes[0] === -1 && changes[1] === 1) return '先降后升';
  return '的年度结果如下';
}

/** One reproducible calculation per issuer, using 1-based citation IDs. */
export function cashRatios(sources: Chunk[]): Ratio[] {
  const selected = new Map<string, { series: Series; note: Ratio }>();
  const conflicts = new Set<string>();
  for (const [index, source] of sources.entries()) {
    const meta = source.metadata;
    if (
      meta.evidenceType !== 'excerpt' ||
      meta.unverified ||
      meta.needsReview ||
      meta.pdfPartial ||
      meta.truncated ||
      meta.method === 'ocr' ||
      meta.method === 'vision'
    )
      continue;
    const parts = evidencePassages(source);
    const tables = new Map<string, FinancialCell[]>();
    for (const cell of financialCells(source, 'audit')) {
      if (cell.metric !== income && cell.metric !== cash) continue;
      const key = cell.partIndex + '/' + cell.tableId;
      const group = tables.get(key) ?? [];
      group.push(cell);
      tables.set(key, group);
    }
    for (const rows of tables.values()) {
      const part = parts[rows[0].partIndex];
      if (!part?.page || !Number.isSafeInteger(part.page) || part.needsReview)
        continue;
      const result = series(rows, part.text);
      if (!result) continue;
      const { issuer, latest, formulas, values } = result;
      const prior = selected.get(issuer)?.series;
      if (prior) {
        if (prior.latest === latest) {
          const count = Math.min(prior.formulas.length, formulas.length);
          if (
            prior.formulas.slice(-count).join() !==
            formulas.slice(-count).join()
          )
            conflicts.add(issuer);
          if (prior.formulas.length >= formulas.length) continue;
        }
        if (prior.latest > latest) continue;
      }
      const sourceIndex = index + 1;
      const page = part.page;
      const text =
        '按' +
        issuer +
        '合并年报同表数据计算，经营活动现金流量净额占营业收入的比重' +
        direction(values) +
        '，' +
        formulas.join('，') +
        ' [' +
        sourceIndex +
        ']（PDF 第 ' +
        page +
        ' 页）。该比率反映每元营收对应的经营净现金流，不能替代回款率或自由现金流。';
      selected.set(issuer, {
        series: result,
        note: { sourceIndex, page, text },
      });
    }
  }
  return [...selected.values()].flatMap(({ series, note }) =>
    conflicts.has(series.issuer) ? [] : [note],
  );
}
