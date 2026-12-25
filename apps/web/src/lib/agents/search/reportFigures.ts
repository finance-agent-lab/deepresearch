import { z } from 'zod';
import {
  parseChart,
  type ChartData,
} from '../../../components/MessageRenderer/EChart/parse.ts';
import { amountKey } from '../../utils/measurement.ts';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { financialCells, isRelativeColumn } from './financialTables.ts';
import { annualBulletinCells } from './statisticalTables.ts';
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
  bulletin?: ReturnType<typeof annualBulletinCells>;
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
    const bulletin = annualBulletinCells(part);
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
      // A short tail can reverse the sentence (e.g. a trailing negation).
      // Keep it in the preceding window, even on the exact 360 boundary.
      if (end < rest.length && rest.slice(end).trim().length < 8) {
        const boundary = rest
          .slice(0, end - 8)
          .search(/[。！？；\n][^。！？；\n]*$/u);
        let split = boundary >= 100 ? boundary + 1 : end - 8;
        while (split > 0 && /[+−\-0-9.,，\uDC00-\uDFFF]/.test(rest[split]))
          split--;
        if (split > 8) end = split;
      }
      const text = rest.slice(0, end).trim();
      if (text.length >= 8) {
        result.push({
          passageIndex: result.length + 1,
          page: part.page ?? source.metadata.page,
          text,
          partIndex,
          ...(bulletin.length && text === part.text ? { bulletin } : {}),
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
  metric?: string;
  checkedTitle?: string;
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
  /(?<![\d.])(?:(?:19|20)\d{2}(?:年[度末底]?|(?!(?:[\d.元千兆万亿%])))(?:\d{1,2}月?-\d{1,2}月|\d{1,2}月|Q[1-4])?|\d{1,2}月?-\d{1,2}月|\d{1,2}月|Q[1-4])/gi;
function normalizeDates(text: string) {
  return (
    compact(text)
      .replace(/[–—‑~至到]/g, '-')
      .replace(/前(\d+)个?月/g, '1-$1月')
      .replace(/上半年|半年度/g, '1-6月')
      .replace(/下半年/g, '7-12月')
      .replace(/第?([1-4])季度/g, 'Q$1')
      .replace(
        /第?([一二三四])季度/g,
        (_, n) => 'Q' + ('一二三四'.indexOf(n) + 1),
      )
      .replace(/H1/gi, '1-6月')
      .replace(/H2/gi, '7-12月')
      // "上半年（1—6月）" repeats one interval. Conflicting spans must
      // remain visible to the regular title and period checks.
      .replace(/(1-6月|7-12月)\(\1\)/g, '$1')
  );
}
function relativeHeader(text: string) {
  const label = compact(text);
  if (isRelativeColumn(label)) return { label };
  const match = normalizeDates(label).match(
    /^([^()]+)\((\d{1,2}-\d{1,2}月)\)$/,
  );
  if (match && isRelativeColumn(match[1]))
    return { label: match[1], span: match[2] };
}
function periods(text: string) {
  return Array.from(normalizeDates(text).matchAll(timeToken), (m) =>
    m[0]
      .replace(/年[末底]$/, '末')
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

// Narrative statistics may print a level followed by its growth rate. Bind
// only the directly named level, never the rate or a naked number nearby.
function completedLevel(clause: string) {
  const match = clause.match(
    /^([\p{L}·/]{2,60})完成((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)((?:万亿|亿|百万|万|千)?(?:件|个|辆|吨|台|片|块|套|人次|票|元|千瓦时|公里|立方米))(?:,同比(?:增长|下降|增加|减少)\d+(?:\.\d+)?%)?$/u,
  );
  if (!match || ambiguous.test(clause)) return;
  const [, name, value, unit] = match;
  return { name, value, unit };
}

// Regional and national bulletins can share a title. For an unqualified
// subgroup, require the same annual industry series, a whole-industry
// statement in its source part and consistent scope notes in native text.
// Compare the printed exclusions and population reference across years
// without attaching geography from the footnotes to a quoted level.
function annualSeries(
  source: Chunk,
  passage: Passage,
  year: string,
  parent: string,
) {
  const industry = parent.match(
    /^(\p{Script=Han}{2,12}行业)\p{Script=Han}+量$/u,
  )?.[1];
  if (!industry || /地区|省|市|县|公司|集团/.test(industry)) return;
  const title = compact(source.metadata.title ?? '').split(/[-_|–—]/, 1)[0];
  if (title !== year + '年' + industry + '发展统计公报') return;
  const parts = evidencePassages(source);
  if (!parts[passage.partIndex]?.text.includes('全行业')) return;
  const text = parts
    .filter((part) => !part.needsReview)
    .map((part) => compact(part.text))
    .join('\n');
  if (
    /(?:本|全|我)(?:省|市|区|县|自治区)|本地区|统计范围变化|不可比|不具可比性|口径(?:调整|变更|不同|不一致)/.test(
      text,
    )
  )
    return;
  const exclusions = [
    ...text.matchAll(
      /(?:^|[.\n])各项统计数据(?:未包括|不包括|不含)(\p{Script=Han}{2,30})。/gu,
    ),
  ];
  const basis = [
    ...text.matchAll(
      /(?:^|[.\n])全国人口数据(?:来自|来源于)国家统计局《(\p{Script=Han}{1,16})(\d{4})年(\p{Script=Han}{2,30}公报)》/gu,
    ),
  ];
  if (exclusions.length !== 1 || basis.length !== 1 || basis[0][2] !== year)
    return;
  return [industry, exclusions[0][1], basis[0][1], basis[0][3]].join('|');
}

// Parse a complete dated statement as a unit. A year can govern adjacent
// semicolon-separated categories, but never a new paragraph or another list.
function completedObservation(
  source: Chunk,
  passage: Passage,
  point: Point,
  f: Candidate,
): Match | undefined {
  const metric = compact(f.metric);
  if (
    !passage.text.includes('完成') ||
    !/^\p{L}{2,32}$/u.test(metric) ||
    /不可比|不具可比性|不同口径|口径(?:调整|变更|不同|不一致)|统计范围变化/.test(
      passage.text,
    )
  )
    return;
  const date = timeLabel(point.label);
  const title = compact(f.title);
  const lines = passage.text.normalize('NFKC').split('\n');
  for (const [i, line] of lines.entries()) {
    const dated = line.trim().match(/^((?:19|20)\d{2})年,?(全国)?([^。]+)。/);
    if (!dated) continue;
    const [, year, scope = '', statement] = dated;
    const location = 'completed:' + i;
    if (date) {
      // Do not infer nationwide coverage from a publisher, URL, title,
      // or the fact that two documents happen to call it the same industry.
      if (year !== date) continue;
      const head = completedLevel(statement);
      if (!head || /季度|半年|当月|本月/.test(head.name)) continue;
      let level = head;
      if (head.name !== metric) {
        const subset = line
          .trim()
          .slice(dated[0].length)
          .match(/^其中[,:]([^。]+)。/);
        const child = subset && completedLevel(subset[1]);
        if (
          !child ||
          child.name !== metric ||
          child.unit !== head.unit ||
          !/行业[\p{L}]+量$/u.test(head.name) ||
          Number(child.value.replace(/,/g, '')) >
            Number(head.value.replace(/,/g, ''))
        )
          continue;
        level = child;
      }
      if (
        level.unit !== compact(f.unit) ||
        !sameNumber(level.value, point.value)
      )
        continue;
      const series =
        scope ||
        (level !== head && annualSeries(source, passage, year, head.name));
      if (!series) continue;
      const years = periods(title);
      if (
        !scope &&
        years.length &&
        (years[0] !== timeLabel(f.points[0].label) ||
          years.at(-1) !== timeLabel(f.points.at(-1)!.label))
      )
        continue;
      const heading = normalizeDates(title)
        .replace(timeToken, '')
        .replace(/^[-与和、]/, '');
      if (
        heading !== scope + metric &&
        !(scope === '' && heading === '全国' + metric)
      )
        continue;
      return {
        period: year,
        dimension: 'annual:' + series + ':' + head.name,
        location,
        checkedTitle: scope ? undefined : f.title.replace('全国', ''),
      };
    }

    const heading = title
      .replace(/(?:按(?:业务|服务|产品)?类型分布|分类对比|分布)$/, '')
      .replace(/^(\d{4}年(?:全国)?)分(?:业务|服务|产品)类型/, '$1');
    if (
      heading !== year + '年' + scope + metric &&
      !(scope === '' && heading === year + '年全国' + metric)
    )
      continue;
    const items = statement.split(';').map(completedLevel);
    if (
      items.length !== f.points.length ||
      !f.points.every((p, j) => {
        const label = compact(p.label);
        const item = items[j];
        return (
          p.sourceIndex === point.sourceIndex &&
          p.passageIndex === point.passageIndex &&
          !/(?:合计|总|整体|全部|其中|行业|累计|季度|月|年|全国|地区|省|市|集团|公司)/.test(
            label,
          ) &&
          item &&
          item.name === label + metric &&
          item.unit === compact(f.unit) &&
          sameNumber(item.value, p.value)
        );
      })
    )
      continue;
    return {
      period: year,
      dimension: location,
      location: location + ':' + compact(point.label),
      // Retain only the scope printed with the levels themselves.
      checkedTitle: year + '年' + scope + metric + '分类对比',
    };
  }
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

// Annual bulletins put the commodity, year, unit and trade direction in
// separate cells. Compare printed levels only, never a growth column or
// an inferred price. Preserve both source references for a year comparison.
function bulletinObservation(
  source: Chunk,
  cells: ReturnType<typeof annualBulletinCells>,
  point: Point,
  figure: Candidate,
): Match | undefined {
  const matches = cells.filter(
    (cell) =>
      !cell.change &&
      compact(figure.unit) === cell.unit &&
      sameNumber(cell.value, point.value),
  );
  if (matches.length !== 1) return;
  const [cell] = matches;
  const { year, segment, metric } = cell;
  if (
    !compact(source.metadata.title ?? '').startsWith(
      '中华人民共和国' + year + '年国民经济和社会发展统计公报',
    ) ||
    compact(figure.metric) !== segment
  )
    return;
  const url = source.metadata.url;
  if (!url || !URL.canParse(url) || !/^https?:/i.test(url)) return;
  const production = metric === 'output';
  const measure = production ? '产量' : metric.slice(2);
  const title = compact(figure.title);
  const years = periods(title);
  const scope = title
    .replace(/(?:19|20)\d\d年[与、和]?/g, '')
    .replace(/^(?:全国|中国|我国)/, '');
  if (production) {
    if (
      timeLabel(point.label) !== year ||
      !years.includes(year) ||
      scope.replace(/^规模以上工业/, '') !== segment + measure
    )
      return;
  } else if (
    years.length !== 1 ||
    years[0] !== year ||
    compact(point.label) !== metric.slice(0, 2) ||
    !['进口与出口', '出口与进口', '进出口'].some(
      (flow) => scope === segment + flow + measure,
    )
  )
    return;
  return {
    period: year,
    dimension: segment,
    metric: segment + measure,
    location: 'bulletin:' + metric,
    tableKey: JSON.stringify([
      'bulletin',
      segment,
      measure,
      production ? new URL(url).hostname : point.sourceIndex,
    ]),
  };
}

// A table header may belong to a previous excerpt on this page. The cited
// data row itself must occur intact in the nominated passage and source part.
function observation(
  source: Chunk,
  passage: Passage,
  point: Point,
  figure: Candidate,
  cells: SourceEvidence['cells'],
): Match | undefined {
  const lines = passage.text.split('\n').map((line) => line.trim());
  const metric = nameKey(figure.metric);
  const rows = cells.filter(
    (cell) =>
      cell.partIndex === passage.partIndex &&
      lines.includes(cell.row) &&
      (nameKey(cell.metric) === metric ||
        nameKey(cell.metric + '(' + cell.unit + ')') === metric),
  );
  const label = compact(point.label);
  const relative = relativeHeader(label);
  if (!rows.length)
    return relative
      ? undefined
      : (completedObservation(source, passage, point, figure) ??
          prose(passage.text, point, figure));
  // Ratios printed beside period columns are not observations of the metric.
  const date = timeLabel(label);
  const matched = rows.filter((c) => {
    if (c.segment)
      return !date && !relative && !!c.period && compact(c.segment) === label;
    if (relative)
      return (
        compact(c.label) === relative.label &&
        (!relative.span ||
          (!!c.year && c.period === c.year + '-' + relative.span))
      );
    return !!date && timeLabel(c.label) === date;
  });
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
      (date && /^\d{4}/.test(date) && !date.startsWith(year)) ||
      (cell.period && !cell.period.startsWith(year)))
  )
    return;
  const period =
    cell.period ??
    (relative
      ? year
      : year && date?.startsWith('Q')
        ? year + '-' + date
        : date);
  return {
    period,
    metric: cell.metric,
    location: 'cell:' + (cell.segment ?? cell.label),
    // For time series hold the row fixed. For categories hold the column
    // and period fixed while each point cites its own segment row.
    tableKey: JSON.stringify([
      point.sourceIndex,
      cell.tableId,
      cell.metric,
      cell.segment ? period : cell.row,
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

// Even with correct columns, the visible title must not rename the metric
// or imply a currency or scale absent from the source row.
function financialTitleIssue(f: Candidate, bySegment: boolean) {
  const normalize = (s: string) =>
    compact(s)
      .replace(/营收/g, '营业收入')
      .replace(/经营活动(?:产生的)?现金流量净额/g, '经营现金流')
      .replace(/归属于上市公司股东的/g, '归母')
      .replace(/扣除非经常性损益的/g, '扣非');
  const title = normalize(f.title);
  const metric = normalize(f.metric);
  const names =
    title.match(
      /营业收入|营业成本|毛利率|营业利润|净利润|利润总额|经营现金流|研发费用|销售费用|管理费用|财务费用|总资产|净资产/g,
    ) ?? [];
  if (
    names.some((name) => !metric.includes(name)) ||
    (title.includes('归母') && !metric.includes('归母')) ||
    (title.includes('净利润') &&
      title.includes('扣非') !== metric.includes('扣非'))
  )
    return '图题与原表指标不符';
  // A product panel has both amounts and rates in the same row. A chart
  // comparing two actual period columns can still describe a 同比 comparison.
  if (bySegment) {
    const growth = metric.endsWith('同比增长');
    const comparison = /同比|[较比]上年同期/.test(title);
    if (
      growth !== comparison ||
      (growth && !title.includes(metric.replace(/同比增长$/, ''))) ||
      (growth && /增长额|增减额|增加额|变动额|增量/.test(title)) ||
      (!growth && /增长|增幅|增速|增减|变动率/.test(title))
    )
      return '图题与原表的金额或同比口径不符';
  }
  // Only yuan-denominated monetary rows are supported.
  if (
    /美元|港元|港币|欧元|日元|英镑|\b(?:USD|HKD|EUR|JPY|GBP)\b|[$€£]/i.test(
      title,
    )
  )
    return '图题币种与原表不符';
  const unit = title.match(
    /(?:\(|单位:?)(?:人民币)?((?:万亿|百万|千|万|亿)?元|%)(?=\)|$)/,
  )?.[1];
  if (unit && unit !== compact(f.unit)) return '图题数量级与原表不符';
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
  const headers = labels.map(relativeHeader);
  const relative = headers.some(Boolean);
  if (relative && (labels.length !== 2 || !headers.every(Boolean)))
    return '同期对比只接受同一表的本期和上期对应列';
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
  let metric = f.metric;
  let title = f.title;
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
    const hit = passage.bulletin
      ? bulletinObservation(source, passage.bulletin, point, f)
      : observation(source, passage, point, f, cells);
    if (!hit) return fail('未在同一原文条目核对到标签、指标、数值和完整单位');
    const location = [sourceIndex, passageIndex, hit.location].join(':');
    if (locations.has(location)) return fail('重复使用同一原文数据点');
    locations.add(location);
    if (hit.metric) metric = hit.metric;
    if (hit.checkedTitle) title = hit.checkedTitle;
    tables.add(hit.tableKey ?? '');
    scopes.add(hit.period ?? '');
    dimensions.add(hit.dimension ?? '');
    if (hit.qualifier || !timeSeries) qualifiers.add(hit.qualifier ?? '');
    observations.push({ ...point, quote: passage.text, page: passage.page });
  }
  if (tables.size > 1) return '财务序列须来自同一来源同一张表的同一指标行或列';
  if (!timeSeries && !relative && scopes.size > 1)
    return '不同分类的统计期间不一致';
  if (dimensions.size > 1 || qualifiers.size > 1)
    return '原文的主体或分类口径不同';
  const titleDates = periods(f.title);
  if (!tables.has('')) {
    const issue = financialTitleIssue(f, !relative && !timeSeries);
    if (issue) return issue;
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
      title: { text: title },
      xAxis: { type: 'category', data: f.points.map((p) => p.label) },
      yAxis: { type: 'value', name: f.unit },
      series: [
        { type: f.type, name: metric, data: f.points.map((p) => p.value) },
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
    title,
    metric,
    points: observations,
    sourceIndices,
    data: result.data,
    caption: metric + '（' + f.unit + '）' + [...refs].join(''),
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
