import { z } from 'zod';
import {
  parseChart,
  type ChartData,
} from '../../../components/MessageRenderer/EChart/parse.ts';
import { amountKey } from '../../utils/measurement.ts';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { financialCells } from './financialTables.ts';
import type { Chunk } from '../../types';

// Keep the API contract compatible with strict structured outputs. Bounds and
// evidence checks are per candidate: one bad proposal must not erase its peers.
const pointSchema = z.strictObject({
  label: z.string(),
  value: z.number(),
  sourceIndex: z.number(),
  passageIndex: z.number(),
});
const figureSchema = z.strictObject({
  groupIndex: z.number(),
  title: z.string(),
  metric: z.string(),
  unit: z.string(),
  type: z.enum(['bar', 'line']),
  points: z.array(pointSchema),
});
export const figurePlanSchema = z.strictObject({
  figures: z.array(figureSchema),
});
export type FigurePlan = z.infer<typeof figurePlanSchema>;
type Candidate = FigurePlan['figures'][number];
type Point = Candidate['points'][number];
type Evidence = Point & { quote: string; page?: number };
export type ReportFigure = Omit<Candidate, 'points'> & {
  points: Evidence[];
  data: ChartData;
  sourceIndices: number[];
  caption: string;
  markdown: string;
};

type Passage = {
  passageIndex: number;
  page?: number;
  text: string;
  partIndex: number;
};
type SourceEvidence = {
  passages: Passage[];
  cells: ReturnType<typeof financialCells>;
};
function splitPassages(source: Chunk) {
  if (
    source.metadata.evidenceType !== 'excerpt' ||
    source.metadata.method === 'ocr'
  )
    return [];
  const result: Passage[] = [];
  const parts = evidencePassages(source);
  if (source.metadata.unverified && !parts.some((part) => part.needsReview))
    return [];
  for (const [partIndex, part] of parts.entries()) {
    if (part.needsReview) continue;
    let rest = part.text.trim();
    while (rest.length) {
      let end = Math.min(rest.length, 360);
      if (rest.length > end) {
        const stops = [...rest.slice(0, end).matchAll(/[。！？；\n]|[.!?]\s/g)];
        const last = stops.at(-1)?.index;
        if (last !== undefined && last >= 100) end = last + 1;
        // Avoid an incomplete numeric value or a split surrogate pair.
        if (/[\uDC00-\uDFFF]/.test(rest[end])) end--;
        const tail = rest.slice(0, end).match(/[+\-−\d.,，]+$/);
        if (tail && tail.index! > 0 && /[\d.,，%％]/.test(rest[end]))
          end = tail.index!;
      }
      const text = rest.slice(0, end).trim();
      if (text.length >= 8) {
        result.push({
          passageIndex: result.length + 1,
          page: part.page ?? source.metadata.page,
          text,
          partIndex,
        });
      }
      rest = rest.slice(end).trimStart();
    }
  }
  return result;
}
// Keep source-local indices stable for fact review and chart planning. A
// header used to validate a split table is not part of the quoted passage.
export function figurePassages(source: Chunk) {
  return splitPassages(source).map(({ passageIndex, page, text }) => ({
    passageIndex,
    page,
    text,
  }));
}
type Rejection = { index: number; groupIndex: number; reason: string };
type Match = {
  period?: string;
  dimension?: string;
  qualifier?: string;
  location: string;
  tableKey?: string;
};

const plain = (text: string) =>
  text.replace(/，/g, ';').normalize('NFKC').replace(/−/g, '-');
const compact = (text: string) => plain(text).replace(/\s+/g, '');
const nameKey = (text: string) => compact(text).toLowerCase();
const numeric = /[+-]?(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?/g;
const sameNumber = (raw: string, value: number) =>
  amountKey(raw, '', 0) === amountKey(String(value), '', 0);
const ambiguous =
  /(?:预测|目标|拟达到|计划到|假设|预[计期]|有望|推算|测算|至少|至多|约为|不[低高超过]|超过|projected|forecast|estimated|target\b)/i;
const timeToken =
  /(?<![\d.])(?:(?:19|20)\d{2}(?:年度?|(?!(?:[\d.元千兆万亿%])))(?:\d{1,2}月?-\d{1,2}月|\d{1,2}月|Q[1-4])?|\d{1,2}月?-\d{1,2}月|\d{1,2}月|Q[1-4])/gi;
function normalizeDates(text: string) {
  return compact(text)
    .replace(/[–—‑~至到]/g, '-')
    .replace(/前(\d+)个?月/g, '1-$1月')
    .replace(/上半年/g, '1-6月')
    .replace(/下半年/g, '7-12月')
    .replace(/第?([1-4])季度/g, 'Q$1')
    .replace(
      /第?([一二三四])季度/g,
      (_, n) => 'Q' + ('一二三四'.indexOf(n) + 1),
    )
    .replace(/H1/gi, '1-6月')
    .replace(/H2/gi, '7-12月');
}
function periods(text: string) {
  return Array.from(normalizeDates(text).matchAll(timeToken), (m) =>
    m[0]
      .replace(/年度?$|月(?=-)/g, '')
      .replace(/年度?/, '-')
      .toUpperCase(),
  );
}
function granularity(period: string) {
  const span = period.match(/(?:^|\-)(\d{1,2})-(\d{1,2})月$/);
  const length = span ? Number(span[2]) - Number(span[1]) + 1 : '';
  return period.replace(/\d+/g, '#') + length;
}
function timeLabel(label: string) {
  const token = periods(label);
  if (token.length !== 1 || normalizeDates(label).replace(timeToken, ''))
    return;
  return token[0];
}

// A label in an unrelated paragraph, or the right value on the wrong side of
// a separator, is not a match. A single shared metric before a colon may govern
// a list of observations. Preserve the period even if the list spans clauses.
function prose(
  text: string,
  point: Point,
  figure: Candidate,
): Match | undefined {
  const raw = plain(text);
  const unit = compact(figure.unit),
    metric = nameKey(figure.metric),
    label = nameKey(point.label);
  const date = timeLabel(point.label);
  for (const n of raw.matchAll(numeric)) {
    if (!sameNumber(n[0], point.value)) continue;
    const suffix = compact(raw.slice(n.index! + n[0].length)).replace(
      /^\|/,
      '',
    );
    if (
      !suffix.startsWith(unit) ||
      !/^(?:$|[.,;。!?、()|:【】]|同比|环比|较|占|其中|分别|增长|下降|以及|和|与|and\b)/i.test(
        suffix.slice(unit.length),
      )
    )
      continue;
    const prefix = raw.slice(0, n.index!);
    if (
      /[\d.,+-]$/.test(prefix) ||
      /(?:约|近|超|大于|小于|[<>≈])\s*$/.test(prefix)
    )
      continue;
    const sentence = nameKey(prefix.split(/[。!?\n]/).at(-1) ?? '');
    const clause = sentence.split(/[;,，]/).at(-1)!;
    if (ambiguous.test(sentence)) continue;
    const subject = clause
      .replace(/[|:=(]*$/, '')
      .replace(
        /(?:为|是|达|达到|合计|为止|为人民币|was|were|of|at|totaled)$/,
        '',
      );
    const shared = sentence
      .slice(0, sentence.lastIndexOf(':') + 1)
      .endsWith(metric + ':');
    const localMetric = subject.endsWith(metric);
    if (
      !localMetric &&
      !(subject.endsWith(label) && (shared || subject.includes(metric)))
    )
      continue;
    const p = periods(prefix).at(-1);
    if (date ? date !== p : !subject.includes(label)) continue;
    // Don't merge an earlier subject with a later metric in run-on text.
    let qualifier = '';
    if (localMetric) {
      const voice = subject.slice(0, -metric.length);
      const between = date
        ? voice
        : voice.slice(voice.lastIndexOf(label) + label.length);
      qualifier = normalizeDates(between)
        .replace(timeToken, '')
        .replace(/(?:其中|实现|完成|合计|为|的|[:|])/g, '');
      if (!date && (/\d/.test(qualifier) || between.length > 12)) continue;
    }
    const dimension = Array.from(
      prefix.matchAll(/(?:从|分)([\p{L}]{2,12}?)来?看[;,]/gu),
    ).at(-1)?.[1];
    return { period: p, dimension, qualifier, location: 'text:' + n.index };
  }
}

const relativeLabel = /^(?:本期数|上年同期数)$/;
// A table header may belong to a previous excerpt on this page. The cited
// data row itself must occur intact in the nominated passage and source part.
function observation(
  passage: Passage,
  point: Point,
  figure: Candidate,
  cells: SourceEvidence['cells'],
): Match | undefined {
  const lines = passage.text.split('\n').map((line) => line.trim());
  const rows = cells.filter(
    (cell) =>
      cell.partIndex === passage.partIndex &&
      lines.includes(cell.row) &&
      nameKey(cell.metric) === nameKey(figure.metric),
  );
  const label = compact(point.label);
  const relative = relativeLabel.test(label);
  if (!rows.length)
    return relative ? undefined : prose(passage.text, point, figure);
  // Ratios printed beside period columns are not observations of the metric.
  const date = timeLabel(label);
  if (!date && !relative) return;
  const matched = rows.filter((c) =>
    relative ? compact(c.label) === label : timeLabel(c.label) === date,
  );
  if (matched.length !== 1) return;
  const [cell] = matched;
  const unit = compact(cell.unit);
  const token = compact(cell.value);
  const amount = unit === '%' ? token.replace(/%$/, '') : token;
  if (
    unit !== compact(figure.unit) ||
    amount.match(numeric)?.[0] !== amount ||
    !sameNumber(amount, point.value)
  )
    return;
  const year = cell.year;
  if (
    year &&
    (!/^(?:19|20)\d{2}$/.test(year) ||
      (date && /^\d{4}/.test(date) && !date.startsWith(year)))
  )
    return;
  const period = relative
    ? year
    : year && date?.startsWith('Q')
      ? year + '-' + date
      : date;
  return {
    period,
    location: 'cell:' + cell.label,
    tableKey: JSON.stringify([
      point.sourceIndex,
      cell.tableId,
      cell.metric,
      cell.row,
    ]),
  };
}

function cleanLabel(value: string, max: number) {
  return (
    value.length <= max &&
    value.trim() === value &&
    !!value &&
    !/[\p{C}\x60<>{}\[\]\\]/u.test(value)
  );
}
function validateFigure(
  f: Candidate,
  sources: Chunk[],
  evidence: Map<number, SourceEvidence>,
  groupCount: number,
): ReportFigure | string {
  if (
    !Number.isInteger(f.groupIndex) ||
    f.groupIndex < 1 ||
    f.groupIndex > groupCount
  )
    return '章节编号越界';
  if (
    !cleanLabel(f.title, 100) ||
    !cleanLabel(f.metric, 60) ||
    !cleanLabel(f.unit, 24) ||
    !/^[\p{L}%][\p{L}%\d]*(?:[/·⋅][\p{L}%\d]+)*$/u.test(compact(f.unit))
  )
    return '标题、指标或单位无效';
  if (
    ambiguous.test(f.title) ||
    /\d/.test(normalizeDates(f.title).replace(timeToken, ''))
  )
    return '图题含未核对的数值或预测';
  if (f.points.length < 2 || f.points.length > 8)
    return '每张图需要 2 至 8 个数据点';
  const labels = f.points.map((p) => nameKey(p.label));
  if (new Set(labels).size !== labels.length) return '分类标签重复';
  const observations: Evidence[] = [];
  const dates = f.points.map((p) => timeLabel(p.label));
  const timeSeries = dates.every(Boolean);
  const relative = labels.some((l) => relativeLabel.test(l));
  if (
    relative &&
    (labels.length !== 2 || !labels.every((l) => relativeLabel.test(l)))
  )
    return '同期对比只接受同一表的本期数和上年同期数';
  if (!timeSeries && dates.some(Boolean)) return '分类与时期不可混用';
  if (f.type === 'line' && (!timeSeries || dates.length < 3))
    return '折线图需要至少三个有序时期';
  if (timeSeries) {
    const granularities = new Set(dates.map((d) => granularity(d!)));
    if (
      granularities.size !== 1 ||
      dates.some(
        (d, i) =>
          i > 0 &&
          d!.localeCompare(dates[i - 1]!, 'en', { numeric: true }) <= 0,
      )
    )
      return '时期重复、倒序或统计周期不同';
  }
  const scopes = new Set<string>();
  const dimensions = new Set<string>();
  const qualifiers = new Set<string>();
  const locations = new Set<string>();
  const tables = new Set<string>();
  for (const [i, point] of f.points.entries()) {
    const fail = (reason: string) => '第 ' + (i + 1) + ' 点' + reason;
    if (
      !cleanLabel(point.label, 60) ||
      !Number.isFinite(point.value) ||
      Math.abs(point.value) > Number.MAX_SAFE_INTEGER ||
      /e/i.test(String(point.value))
    )
      return fail('标签或数值无效');
    const { sourceIndex, passageIndex } = point;
    const source = sources[sourceIndex - 1];
    if (
      !Number.isInteger(sourceIndex) ||
      !source ||
      source.metadata.evidenceType !== 'excerpt'
    )
      return fail('缺少可核对的原文来源');
    if (!evidence.has(sourceIndex))
      evidence.set(sourceIndex, {
        passages: splitPassages(source),
        cells: financialCells(source),
      });
    const { passages, cells } = evidence.get(sourceIndex)!;
    const passage = passages[passageIndex - 1];
    if (!Number.isInteger(passageIndex) || !passage)
      return fail('段落编号越界或原文待核');
    const hit = observation(passage, point, f, cells);
    if (!hit) return fail('未在同一原文条目核对到标签、指标、数值和完整单位');
    const location = [sourceIndex, passageIndex, hit.location].join(':');
    if (locations.has(location)) return fail('重复使用同一原文数据点');
    locations.add(location);
    tables.add(hit.tableKey ?? '');
    scopes.add(hit.period ?? '');
    dimensions.add(hit.dimension ?? '');
    if (hit.qualifier || !timeSeries) qualifiers.add(hit.qualifier ?? '');
    observations.push({ ...point, quote: passage.text, page: passage.page });
  }
  if (tables.size > 1) return '财务序列须来自同一来源同一张表的同一指标行';
  if (!timeSeries && !relative && scopes.size > 1)
    return '不同分类的统计期间不一致';
  if (dimensions.size > 1 || qualifiers.size > 1)
    return '原文的主体或分类口径不同';
  const titleDates = periods(f.title);
  if (!tables.has('') && titleDates.length) {
    const years = titleDates.map((t) => t.match(/^\d{4}/)?.[0]).filter(Boolean);
    const latest = [...scopes].sort().at(-1)?.slice(0, 4);
    if (years.length && (!latest || !years.includes(latest)))
      return '图题年度与表内报告期不符';
  }
  if (
    titleDates.some(
      (t) =>
        !scopes.has(t) &&
        !(
          timeSeries &&
          /^\d{4}$/.test(t) &&
          [...scopes].some((p) => p.startsWith(t))
        ),
    )
  )
    return '图题时期没有对应的原文观测';
  const sourceIndices = [...new Set(f.points.map((p) => p.sourceIndex))];
  const result = parseChart(
    JSON.stringify({
      sourceIndices,
      title: { text: f.title },
      xAxis: { type: 'category', data: f.points.map((p) => p.label) },
      yAxis: { type: 'value', name: f.unit },
      series: [
        { type: f.type, name: f.metric, data: f.points.map((p) => p.value) },
      ],
    }),
    sources,
  );
  if (!result.data || result.scenario)
    return result.error ?? '无法核实图表数据';
  const refs = new Set(
    observations.map(
      (p) =>
        '[' +
        p.sourceIndex +
        ']' +
        (p.page ? '（PDF 第 ' + p.page + ' 页）' : ''),
    ),
  );
  return {
    ...f,
    points: observations,
    sourceIndices,
    data: result.data,
    caption: f.metric + '（' + f.unit + '）' + [...refs].join(''),
    markdown: '```echart\n' + JSON.stringify(result.data) + '\n```',
  };
}

export function selectReportFigures(
  plan: FigurePlan,
  sources: Chunk[],
  groupCount: number,
  limit = 4,
) {
  const accepted: ReportFigure[] = [];
  const rejected: Rejection[] = [];
  const evidence = new Map<number, SourceEvidence>();
  for (const [i, candidate] of plan.figures.entries()) {
    const reject = (reason: string) =>
      rejected.push({
        index: i + 1,
        groupIndex: candidate?.groupIndex ?? 0,
        reason,
      });
    const parsed = figureSchema.safeParse(candidate);
    if (!parsed.success) {
      reject('候选图表字段无效');
      continue;
    }
    const checked = validateFigure(parsed.data, sources, evidence, groupCount);
    if (typeof checked === 'string') {
      reject(checked);
      continue;
    }
    const repeated = accepted.some((prev) => {
      if (nameKey(prev.title) === nameKey(checked.title)) return true;
      if (compact(prev.unit) !== compact(checked.unit)) return false;
      const key = (p: Point, f: Candidate) =>
        JSON.stringify([
          timeLabel(p.label) ?? nameKey(p.label).replace(nameKey(f.metric), ''),
          p.value,
        ]);
      const shown = new Set(prev.points.map((p) => key(p, prev)));
      return (
        checked.points.filter((p) => shown.has(key(p, checked))).length >= 2
      );
    });
    if (repeated) {
      reject('图题或原文数据点重复');
      continue;
    }
    if (accepted.length >= limit) {
      reject('超过图表数量上限');
      continue;
    }
    accepted.push(checked);
  }
  return { accepted, rejected };
}
