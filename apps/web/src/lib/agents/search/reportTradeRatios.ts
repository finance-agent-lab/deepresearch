import { bignumber, type BigNumber } from 'mathjs';
import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { annualBulletinCells } from './statisticalTables.ts';

type TradeRatio = {
  sourceIndex: number;
  page?: number;
  segment: string;
  text: string;
};

// A matching headline in a repost, forecast, or search snippet isn't evidence
// that the publisher supplied the table. The annual title also binds the year.
function bulletinYear({ metadata: m }: Chunk) {
  if (
    m.evidenceType !== 'excerpt' ||
    m.unverified ||
    m.fileId ||
    m.page ||
    m.pdfPartial ||
    m.method === 'ocr' ||
    m.method === 'vision' ||
    typeof m.title !== 'string' ||
    typeof m.url !== 'string' ||
    !URL.canParse(m.url)
  )
    return;
  const url = new URL(m.url);
  if (
    !/^https?:$/.test(url.protocol) ||
    !/^(?:www\.)?stats\.gov\.cn$/.test(url.host)
  )
    return;
  return m.title
    .normalize('NFKC')
    .replace(/\s/g, '')
    .match(
      /^中华人民共和国((?:19|20)\d{2})年国民经济和社会发展统计公报(?:[-_—]国家统计局)?$/,
    )?.[1];
}

function factor(rate: BigNumber) {
  return '(1 ' + (rate.lt(0) ? '− ' : '+ ') + rate.abs().toFixed() + '%)';
}

function observation(
  cells: ReturnType<typeof annualBulletinCells>,
  year: string,
  sourceIndex: number,
) {
  // Exactly one intact bulletin row, in printed order. Production has only
  // two cells. Never assemble two growth rates from separate observations.
  if (cells.length !== 4) return;
  const { table, segment, unit, metric } = cells[0];
  if (
    cells[0].year !== year ||
    !/^[1-9]\d*$/.test(table) ||
    !/^(进|出)口数量$/.test(metric) ||
    !/\p{L}/u.test(segment) ||
    /^(?:合计|总计|商品名称|其他)$|预测|预计|估算|待核|不可比/.test(segment) ||
    cells.some((c) => c.value.length > 32)
  )
    return;
  const [quantity, quantityRate, amount, amountRate] = cells.map((c) =>
    bignumber(c.value.replace(/,/g, '')),
  );
  if (
    quantity.lte(0) ||
    amount.lte(0) ||
    quantityRate.lte(-100) ||
    amountRate.lte(-100)
  )
    return;

  // (1 + amountRate/100) / (1 + quantityRate/100) - 1, in percent.
  // Subtract before dividing to preserve very small differences.
  const rate = amountRate
    .minus(quantityRate)
    .times(100)
    .div(quantityRate.plus(100));
  const shown = rate.abs().lt(0.01)
    ? rate.toSignificantDigits(3)
    : rate.toDecimalPlaces(2);
  const direction = metric.slice(0, 2);
  const expression = `${factor(amountRate)} ÷ ${factor(quantityRate)} − 1`;
  const relation = rate.eq(shown) ? '=' : '≈';
  return {
    sourceIndex,
    year,
    segment,
    table,
    unit,
    direction,
    signature: [table, unit, quantity, quantityRate, amount, amountRate].join(
      '|',
    ),
    formula: `${direction}（表${table}）为 ${expression} ${relation} ${shown.toFixed()}%`,
  };
}

type Row = NonNullable<ReturnType<typeof observation>>;

/** At most one note per commodity. Never silently choose between conflicting
 * editions, or cite an import row as support for a separate export source. */
export function tradeRatios(sources: Chunk[]): TradeRatio[] {
  const latest = new Map<string, Row[]>();
  for (const [i, source] of sources.entries()) {
    const year = bulletinYear(source);
    if (!year) continue;
    for (const part of evidencePassages(source)) {
      const cells = annualBulletinCells(part);
      // Header whitespace is harmless. Merging two detached numeric tokens
      // in a data row could invent a different growth rate.
      if (
        !cells.length ||
        /\d\s+\d/.test(part.text.normalize('NFKC').split('\n').at(-1)!)
      )
        continue;
      const row = observation(cells, year, i + 1);
      if (!row) continue;
      const rows = latest.get(row.segment);
      if (!rows || year > rows[0].year) latest.set(row.segment, [row]);
      else if (year === rows[0].year) rows.push(row);
    }
  }
  const notes: TradeRatio[] = [];
  for (const [segment, rows] of latest) {
    const { year, unit } = rows[0];
    const exports = rows.filter((r) => r.direction === '出口');
    const imports = rows.filter((r) => r.direction === '进口');
    if (
      [exports, imports].some((group) =>
        group.some((r) => r.signature !== group[0].signature),
      ) ||
      (exports.length &&
        imports.length &&
        (exports[0].table === imports[0].table ||
          exports[0].unit !== imports[0].unit))
    )
      continue;
    const imported = new Map(imports.map((r) => [r.sourceIndex, r]));
    const outbound = exports.find((r) => imported.has(r.sourceIndex));
    const inbound = outbound && imported.get(outbound.sourceIndex);
    const sourceIndex = outbound?.sourceIndex ?? rows[0].sourceIndex;
    const formulas =
      outbound && inbound
        ? outbound.formula + '，' + inbound.formula
        : rows[0].formula;
    notes.push({
      sourceIndex,
      segment,
      text:
        `按国家统计局${year}年公报所列金额（人民币亿元）和数量（${unit}）的同比增速推算` +
        `${segment}平均单位货值增速，${formulas} [${sourceIndex}]。` +
        '商品组合也会影响均值，无法据此单独判断同规格商品的成交价变化。',
    });
  }
  return notes;
}
