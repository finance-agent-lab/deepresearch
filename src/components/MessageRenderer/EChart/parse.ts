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

// Check numeric support, not semantic equivalence. Users can follow each
// source to check labels, units and scope. User-provided charts may omit IDs.
function supportedValues(chart: ChartData, sources: Chunk[]) {
  if (!chart.sourceIndices) return true;
  const values = new Set<number>();
  const prices = new Map<string, (number | null)[]>();
  for (const id of new Set(chart.sourceIndices)) {
    const source = sources[id - 1];
    if (!source) return false;
    for (const row of source.metadata.dailyPrices ?? []) {
      prices.set(row.date, row.values);
    }
    const text = `${source.metadata.title ?? ''}\n${source.content}`
      .normalize('NFKC')
      .replace(/−/g, '-');
    for (const match of text.matchAll(
      /[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g,
    )) {
      values.add(Number(match[0].replace(/,/g, '')));
    }
  }
  // An unordered set cannot catch an open/close swap or volume copied
  // from a different session. Check the complete row for stock history.
  const [first, volume] = chart.series;
  if (first.type === 'candlestick' && prices.size) {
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
  return chart.series.every((s) =>
    s.data.every((point) => {
      if (point === null) return true;
      const value =
        typeof point === 'object' && 'value' in point ? point.value : point;
      return Array.isArray(value)
        ? value.every((v) => values.has(v))
        : values.has(value);
    }),
  );
}

export function parseChart(code: string, sources: Chunk[]) {
  if (code.length > 64000) return { error: 'Chart is too large' } as const;
  try {
    const data = schema.parse(JSON.parse(code));
    if (!validShape(data)) return { error: 'Inconsistent chart data' } as const;
    // Policy sources may support assumptions, never the projected values.
    const scenario =
      /情景/.test(data.title?.text ?? '') &&
      /预测|测算/.test(data.title?.text ?? '') &&
      data.xAxis?.data?.every((year) => /^20\d{2}E?$/.test(String(year))) &&
      data.series.length === 3 &&
      ['悲观', '基准', '乐观'].every((name) =>
        data.series.some((s) => s.type === 'line' && s.name === name),
      );
    if (
      scenario ||
      (data.basis === 'estimate' &&
        !data.sourceIndices &&
        data.series[0].type !== 'candlestick')
    )
      return {
        data: { ...data, sourceIndices: undefined },
        scenario: true,
      } as const;
    if (!supportedValues(data, sources)) {
      return {
        error: 'Some values could not be matched to the cited sources',
      } as const;
    }
    return { data, scenario: false } as const;
  } catch {
    return { error: 'Invalid or unsupported chart' } as const;
  }
}

// A two-period disclosure is a comparison, not a historical curve.
export function comparison(data: ChartData) {
  const s = data.series[0];
  if (
    data.series.length !== 1 ||
    !data.sourceIndices ||
    s.type !== 'bar' ||
    s.data.length !== 2 ||
    !data.xAxis?.data ||
    !data.yAxis?.name
  )
    return;
  const [a, b] = s.data;
  if (
    a === null ||
    b === null ||
    a <= 0 ||
    b < 0 ||
    !data.xAxis.data.every((t) => /20\d\d/.test(String(t)))
  )
    return;
  if (a === b) return '两期数值持平 · ' + data.yAxis.name;
  const direction = b > a ? '增加' : '减少';
  const diff = Math.abs(b - a);
  const unit = data.yAxis.name;
  const change =
    unit === '人民币元' && diff >= 1e8
      ? (diff / 1e8).toFixed(2) + ' 亿元'
      : diff.toLocaleString('zh-CN', { maximumFractionDigits: 4 }) + ' ' + unit;
  return (
    '两期对比 · ' +
    direction +
    ' ' +
    change +
    '（' +
    (b > a ? '+' : '') +
    ((b / a - 1) * 100).toFixed(2) +
    '%） · 单位：' +
    unit
  );
}
