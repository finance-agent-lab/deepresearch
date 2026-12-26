import { evidencePassages } from '../../../lib/utils/pdfEvidence.ts';
import { z } from 'zod';
import type { Chunk } from '@/lib/types';

// Treat model output as data, never as executable ECharts configuration.
// Zod strips everything outside this subset, including links and formatters.
const label = z.string().trim().min(1).max(120);
const number = z
  .number()
  .finite()
  .min(-Number.MAX_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER);
const axis = z.object({
  type: z.enum(['value', 'category']).optional(),
  scale: z.boolean().optional(),
  name: z.string().trim().max(64).optional(),
  data: z
    .array(z.union([label, number]))
    .min(2)
    .max(60)
    .optional(),
});
const singleAxis = z.union([axis, z.tuple([axis]).transform(([item]) => item)]);
const seriesName = z.string().trim().max(80).optional();
const pair = z.tuple([number, number]);
const series = z.discriminatedUnion('type', [
  z.object({
    type: z.enum(['line', 'bar']),
    name: seriesName,
    data: z
      .array(
        z
          .union([
            number,
            z.object({ value: number }).transform((p) => p.value),
          ])
          .nullable(),
      )
      .min(2)
      .max(60),
    smooth: z.boolean().optional(),
    stack: seriesName,
    areaStyle: z.object({}).optional(),
    yAxisIndex: z.union([z.literal(0), z.literal(1)]).default(0),
  }),
  z.object({
    type: z.literal('candlestick'),
    name: seriesName,
    data: z
      .array(z.tuple([number, number, number, number]))
      .min(2)
      .max(60),
  }),
  z.object({
    type: z.literal('pie'),
    name: seriesName,
    data: z
      .array(z.object({ name: label, value: number.nonnegative() }))
      .min(2)
      .max(20),
  }),
  z.object({
    type: z.literal('scatter'),
    name: seriesName,
    data: z
      .array(z.union([pair, z.object({ name: label, value: pair })]))
      .min(1)
      .max(200),
  }),
]);
const schema = z
  .object({
    calculation: label.optional(),
    basis: z.literal('estimate').optional(),
    title: z
      .union([label.transform((text) => ({ text })), z.object({ text: label })])
      .optional(),
    sourceIndices: z
      .array(z.number().int().positive())
      .min(1)
      .max(60)
      .optional(),
    xAxis: singleAxis.optional(),
    yAxis: z.union([singleAxis, z.tuple([axis, axis])]).optional(),
    series: z.union([
      z.array(series).min(1).max(6),
      series.transform((item) => [item]),
    ]),
  })
  .transform(({ yAxis, ...other }) => ({
    ...other,
    yAxis: Array.isArray(yAxis) ? yAxis[0] : yAxis,
    secondaryAxis: Array.isArray(yAxis) ? yAxis[1] : undefined,
  }));

export type ChartData = z.infer<typeof schema>;

function validShape(chart: ChartData) {
  const first = chart.series[0];
  if (first.type === 'pie') {
    const names = first.data.map((d) => d.name);
    const sum = first.data.reduce((total, point) => total + point.value, 0);
    return (
      chart.series.length === 1 &&
      new Set(names).size === names.length &&
      sum > 0 &&
      (!/[%％]/.test(chart.title?.text ?? '') || Math.abs(sum - 100) <= 0.1)
    );
  }
  if (first.type === 'scatter') {
    return (
      !chart.xAxis?.data &&
      !chart.yAxis?.data &&
      !chart.secondaryAxis &&
      chart.series.every((s) => s.type === 'scatter') &&
      chart.series.reduce((n, s) => n + s.data.length, 0) >= 2
    );
  }
  const categories = chart.xAxis?.data ?? chart.yAxis?.data;
  if (!categories || (chart.xAxis?.data && chart.yAxis?.data)) return false;
  if (new Set(categories.map(String)).size !== categories.length) return false;
  if (first.type === 'candlestick') {
    const volume = chart.series[1];
    return (
      !!chart.xAxis?.data &&
      first.data.length === categories.length &&
      first.data.every(
        ([open, close, low, high]) =>
          low <= Math.min(open, close) && Math.max(open, close) <= high,
      ) &&
      (!volume ||
        (chart.series.length === 2 &&
          volume.type === 'bar' &&
          volume.yAxisIndex === 1 &&
          !!chart.secondaryAxis &&
          volume.data.length === categories.length &&
          volume.data.every((value) => value !== null && value >= 0)))
    );
  }
  if (
    chart.secondaryAxis &&
    (!chart.xAxis?.data ||
      !chart.secondaryAxis.name ||
      !chart.yAxis?.name ||
      !chart.series.some((s) => s.type === 'line' && s.yAxisIndex === 1) ||
      !chart.series.some((s) => s.type === 'bar' && s.yAxisIndex === 0))
  )
    return false;
  return chart.series.every(
    (s) =>
      (s.type === 'bar' || s.type === 'line') &&
      (s.yAxisIndex === 0 || !!chart.secondaryAxis) &&
      s.data.length === categories.length &&
      s.data.filter((value) => value !== null).length >= 2,
  );
}

function verifiedPrices(chart: ChartData, sources: Chunk[]) {
  if (!chart.sourceIndices || chart.sourceIndices.length !== 1) return false;
  const refs = [sources[chart.sourceIndices[0] - 1]];
  if (!refs[0]) return false;
  // Daily quote rows already have exact date, OHLC and volume fields.
  const [first, volume] = chart.series;
  if (
    first.type === 'candlestick' &&
    refs.some((r) => r.metadata.dailyPrices)
  ) {
    if (refs.length !== 1) return false;
    const prices = new Map<string, (number | null)[]>();
    for (const row of refs[0].metadata.dailyPrices)
      prices.set(row.date, row.values);
    const dates = chart.xAxis!.data!.map(String);
    return first.data.every((candle, i) => {
      const date = dates[i];
      const row = prices.get(date);
      return (
        !!row &&
        (i === 0 || date > dates[i - 1]) &&
        candle.every((price, j) => price === row[j]) &&
        (volume?.type !== 'bar' || volume.data[i] === row[4])
      );
    });
  }

  return false;
}

// Only a point-by-point review can authorize a factual data series. An
// identical cell elsewhere on another page cannot substitute for its source.
function verifiedRows(chart: ChartData, code: string, sources: Chunk[]) {
  const ids = chart.sourceIndices;
  if (!ids?.length || new Set(ids).size !== ids.length) return;
  const count = chart.series.reduce((n, s) => n + s.data.length, 0);
  const points = new Set<number>();
  const pages = new Map<number, number[]>();
  const origins: string[] = [];
  for (const id of ids) {
    const source = sources[id - 1],
      m = source?.metadata;
    if (
      !source ||
      m?.evidenceType !== 'excerpt' ||
      m.unverified ||
      m.needsReview ||
      m.truncated ||
      m.publicationStatus ||
      (m.method && m.method !== 'native') ||
      !Array.isArray(m.verifiedFigures)
    )
      return;
    const receipts = m.verifiedFigures.filter((r) => r?.code === code);
    if (receipts.length !== 1) return;
    const rows = receipts[0].points;
    if (!Array.isArray(rows) || !rows.length || rows.length > count) return;
    const passages = evidencePassages(source).filter((p) => !p.needsReview);
    const locations = new Set<number>();
    for (const { index, page, quote } of rows) {
      if (
        !Number.isSafeInteger(index) ||
        index < 1 ||
        index > count ||
        points.has(index) ||
        !Number.isSafeInteger(page) ||
        page < 0 ||
        typeof quote !== 'string' ||
        !quote.trim() ||
        !source.content.includes(quote) ||
        !passages.some(
          (p) =>
            (p.page ?? m.page ?? 0) === page &&
            (p.text.includes(quote) ||
              p.text.includes(quote.replaceAll('\r\n', '\n'))),
        )
      )
        return;
      points.add(index);
      if (page > 0) locations.add(page);
      origins.push(JSON.stringify([id, page, quote.trim()]));
    }
    if (locations.size) pages.set(id, [...locations].sort((a, b) => a - b));
  }
  if (points.size === count) return { origins: origins.sort(), pages };
}

export function parseChart(code: string, sources: Chunk[]) {
  if (code.length > 64000) return { error: '图表超出大小限制' } as const;
  try {
    const data = schema.parse(JSON.parse(code));
    if (!validShape(data))
      return { error: '图表数据与坐标或序列不一致' } as const;
    // Policy sources may support assumptions, never the projected values.
    if (
      data.basis === 'estimate' &&
      (data.sourceIndices || data.series[0].type === 'candlestick')
    )
      return { error: '推演图不可附实绩引文或充当交易行情' } as const;
    if (data.basis === 'estimate')
      return {
        data: { ...data, sourceIndices: undefined },
        scenario: true,
      } as const;
    const verified = verifiedRows(data, code.trim(), sources);
    if (data.sourceIndices && !verified && !verifiedPrices(data, sources)) {
      return {
        error: '图表数值、时期、单位或来源编号与检索资料不符',
      } as const;
    }
    return {
      data,
      scenario: false,
      origins: verified?.origins,
      pages: verified?.pages,
    } as const;
  } catch {
    return { error: '图表格式无效或暂不支持' } as const;
  }
}

export function chartDisclosure(data: ChartData, scenario: boolean) {
  if (scenario)
    return ['模型测算 · 预测值不代表历史实绩', data.calculation]
      .filter(Boolean)
      .join(' · ');
  return data.sourceIndices
    ? '数值已匹配检索内容，口径与含义仍需核对'
    : '未标注数据来源，数值未经核对';
}

// A two-period disclosure is a comparison, not a historical curve.
export function isTwoPeriodChart(data: ChartData) {
  return (
    data.series.length === 1 &&
    !!data.sourceIndices?.length &&
    data.series[0].type === 'bar' &&
    data.series[0].data.length === 2 &&
    !!data.xAxis?.data &&
    !!data.yAxis?.name
  );
}
