import {
  electrical,
  scalePattern,
  energyKey,
} from '../../../lib/utils/measurement.ts';
import { calculationText } from '../../../lib/utils/pdfEvidence.ts';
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

// Match numbers within each source. Preserve explicit period and unit clues
// without inferring periods for unlabelled table cells or ambiguous prose.
const unitPattern = new RegExp(
  `%|个百分点|(?:${scalePattern})?(?:美元|欧元|港元|日元|元|${electrical})`,
  'i',
);
const yearPattern = /(?:^|\D)((?:19|20)\d{2})(?![\d.])/g;

function measurements(content: string) {
  const values = new Map<number | string, { year?: string; unit?: string }[]>();
  const rows = content
    .replace(/\[(?:PDF|网页|文件)\s*第\s*\d+\s*[页段块]\]/gi, '')
    .replace(/，/g, ' ')
    .normalize('NFKC')
    .replace(/−/g, '-')
    .split(/[\n。;]|(?<=\.)\s+/);
  for (const row of rows) {
    const years = new Set(Array.from(row.matchAll(yearPattern), (m) => m[1]));
    const year = years.size === 1 ? [...years][0] : undefined;
    const text = row
      .replace(/\b(?:19|20)\d{2}[-/]\d{1,2}[-/]\d{1,2}\b/g, ' ')
      .replace(/\d+\s*(?:[年月]|日(?!元))|\[\d+\]/g, ' ');
    for (const token of text.matchAll(
      /[-+]?(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?/g,
    )) {
      const n = Number(token[0].replace(/,/g, ''));
      const end = token.index! + token[0].length;
      const suffix = text
        .slice(end, end + 32)
        .trimStart()
        .replace(/^\|\s*/, '');
      const unit = suffix.match(unitPattern);
      const explicit = unit?.index === 0 ? unit[0] : undefined;
      if (!explicit && years.has(token[0])) continue;
      const key = energyKey(token[0], explicit) ?? n;
      const entries = values.get(key) ?? [];
      entries.push({
        year,
        unit: typeof key === 'string' ? undefined : explicit,
      });
      values.set(key, entries);
    }
  }
  return values;
}

function supportedValues(chart: ChartData, sources: Chunk[]) {
  if (!chart.sourceIndices) return true;
  const ids = [...new Set(chart.sourceIndices)];
  const refs = ids.map((id) => sources[id - 1]);
  if (refs.some((source) => !source)) return false;
  const texts = refs.map(calculationText);
  if (texts.some((text) => !text)) return false;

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

  const evidence = texts.map(measurements);
  const used = new Set<number>();
  const categories = chart.xAxis?.data ?? chart.yAxis?.data;
  const matched = chart.series.every((s) =>
    s.data.every((point, i) => {
      if (point === null) return true;
      const value =
        typeof point === 'object' && 'value' in point ? point.value : point;
      const numbers = Array.isArray(value) ? value : [value];
      const year = String(categories?.[i]).match(
        /^(?:19|20)\d{2}(?=年|$|[-/])/,
      )?.[0];
      const axis =
        'yAxisIndex' in s && s.yAxisIndex
          ? chart.secondaryAxis
          : chart.xAxis?.data
            ? chart.yAxis
            : chart.xAxis;
      let found = false;
      evidence.forEach((values, id) => {
        // Do not splice a composite observation from unrelated sources.
        if (
          numbers.every((n, j) => {
            const label =
              s.type === 'scatter'
                ? (j ? chart.yAxis : chart.xAxis)?.name
                : s.type === 'pie'
                  ? chart.title?.text
                  : axis?.name;
            const unit = label?.normalize('NFKC').match(unitPattern)?.[0];
            return values
              .get(energyKey(String(n), unit) ?? n)
              ?.some(
                (entry) =>
                  (!year || !entry.year || year === entry.year) &&
                  (!unit || !entry.unit || unit === entry.unit),
              );
          })
        ) {
          used.add(id);
          found = true;
        }
      });
      return found;
    }),
  );
  return matched && used.size === ids.length;
}

export function parseChart(code: string, sources: Chunk[]) {
  if (code.length > 64000) return { error: '图表超出大小限制' } as const;
  try {
    const data = schema.parse(JSON.parse(code));
    if (!validShape(data))
      return { error: '图表数据与坐标或序列不一致' } as const;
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
      data.basis === 'estimate' &&
      (data.sourceIndices || data.series[0].type === 'candlestick')
    )
      return { error: '推演图不可附实绩引文或充当交易行情' } as const;
    if (scenario || data.basis === 'estimate')
      return {
        data: { ...data, sourceIndices: undefined },
        scenario: true,
      } as const;
    if (!supportedValues(data, sources)) {
      return {
        error: '图表数值、时期、单位或来源编号与检索资料不符',
      } as const;
    }
    return { data, scenario: false } as const;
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
