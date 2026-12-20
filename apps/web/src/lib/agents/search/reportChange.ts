import { bignumber, type BigNumber } from 'mathjs';
import { hasLengthRequest } from './reportDesign.ts';
import type { ReportFigure } from './reportFigures.ts';

const compact = (s: string) => s.normalize('NFKC').replace(/\s/g, '');
const uncertain =
  /待核|未核|未(?:经)?(?:核实|核验|验证|确认|证实)|文字层损坏|情景|假设|预测|预计|目标|计划|估算|测算|推算|推演|口径变更|不可比|unverified|unreviewed|pending verification|scenario|assum(?:ed|ption)|forecast|projected|estimat(?:ed|e)|target\b|not comparable/i;
export const noCalculation =
  /(?:禁止|无需|无须|别|勿|不)[^。；\n]{0,10}(?:计算|测算|推算|推导|公式|运算|对比|增幅|变化率)|(?:只|仅)[^。；\n]{0,8}(?:原始数据|原值|原文|原表)|\b(?:no|without|avoid|do not|don't|skip)\b[^.\n]{0,24}\b(?:calculat\w*|comput\w*|deriv\w*|formulas?|arithmetic)\b|\b(?:raw|original|reported) (?:data|values|figures) only\b/i;

// Compare calendar intervals rather than sorted strings. Equal-width rolling
// periods can still overlap, and a year-end stock is not an annual flow.
function interval(label: string) {
  const date = compact(label).replace(/[–—~至]/g, '-');
  const annual = date.match(/^((?:19|20)\d{2})(?:年(度|末|底)?)?$/);
  if (annual)
    return {
      kind: /[末底]$/.test(date) ? 'balance' : 'year',
      start: Number(annual[1]) * 12,
      span: 12,
    };
  const year = date.match(/^((?:19|20)\d{2})年?/);
  const rest = date.slice(year?.[0].length ?? 0);
  const quarter = rest.match(/^(?:Q([1-4])|第?([一二三四1-4])季度)$/i);
  const months = rest.match(/^(\d{1,2})(?:月?-(\d{1,2}))?月$/);
  const half = rest.match(/^(?:H([12])|(上|下)半年|半年度)$/i);
  let month, span, kind;
  if (quarter) {
    const q =
      Number(quarter[1] || quarter[2]) || '一二三四'.indexOf(quarter[2]) + 1;
    month = (q - 1) * 3 + 1;
    span = 3;
    kind = 'quarter';
  } else if (half) {
    month = half[1] === '2' || half[2] === '下' ? 7 : 1;
    span = 6;
    kind = 'half';
  } else if (months) {
    month = Number(months[1]);
    const end = Number(months[2] ?? months[1]);
    if (!month || end < month || end > 12) return;
    span = end - month + 1;
    kind = 'months';
  } else return;
  return {
    kind: (year ? 'dated-' : '') + kind,
    start: Number(year?.[1] ?? 0) * 12 + month - 1,
    span,
  };
}

function chronological(points: ReportFigure['points']) {
  const labels = points.map((p) => compact(p.label));
  if (
    labels.length === 2 &&
    [
      '上年同期/本报告期',
      '上年同期数/本期数',
      '上期发生额/本期发生额',
    ].includes(labels.join('/'))
  )
    return true;
  let previous: ReturnType<typeof interval>;
  for (const label of labels) {
    const period = interval(label);
    if (
      !period ||
      (previous &&
        (period.kind !== previous.kind ||
          period.span !== previous.span ||
          period.start < previous.start + previous.span))
    )
      return false;
    previous = period;
  }
  return true;
}

// selectReportFigures already verified every label, unit and table column.
// Its public result also permits prose. Require all chart values to occupy
// one intact native metric row, even if the header is in an earlier passage.
function oneTableRow(figure: ReportFigure) {
  const { points, metric, unit } = figure;
  const matches = points[0].quote.split('\n').filter((row) => {
    const [name, ...values] = row
      .normalize('NFKC')
      .trim()
      .replace(/^\||\|$/g, '')
      .split(/\s*\|\s*|\s{2,}|\t+/);
    if (
      compact(name) !== compact(metric) &&
      compact(name) !== compact(metric + '(' + unit + ')')
    )
      return false;
    const numbers: string[] = [];
    for (const raw of values) {
      const token = compact(raw).replace(/−/g, '-');
      if (
        /^(?:不适用|—|-|--|\/|(?:增加|减少|上升|下降)\d+(?:\.\d+)?个百分点)$/.test(
          token,
        )
      )
        continue;
      const numeric = token.endsWith(unit)
        ? token.slice(0, -unit.length)
        : token.replace(/%$/, '');
      if (!/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(numeric))
        return false;
      numbers.push(bignumber(numeric.replace(/,/g, '')).toFixed());
    }
    return points.every(({ value }) => {
      const i = numbers.indexOf(String(value));
      if (i < 0) return false;
      numbers.splice(i, 1);
      return true;
    });
  });
  return matches.length === 1;
}

function sameSeries({
  points,
  data,
  sourceIndices,
  title,
  metric,
  unit,
  type,
}: ReportFigure) {
  const first = points[0];
  const series = data.series[0];
  return (
    points.length >= 2 &&
    points.length <= 8 &&
    Number.isInteger(first.sourceIndex) &&
    first.sourceIndex > 0 &&
    Number.isInteger(first.passageIndex) &&
    first.passageIndex > 0 &&
    (first.page === undefined ||
      (Number.isInteger(first.page) && first.page > 0)) &&
    data.title?.text === title &&
    sourceIndices.length === 1 &&
    sourceIndices[0] === first.sourceIndex &&
    data.sourceIndices?.length === 1 &&
    data.sourceIndices[0] === first.sourceIndex &&
    data.series.length === 1 &&
    series.type === type &&
    series.name === metric &&
    series.data.length === points.length &&
    data.xAxis?.data?.length === points.length &&
    data.yAxis?.name === unit &&
    !data.basis &&
    !data.calculation &&
    points.every(
      (p, i) =>
        p.sourceIndex === first.sourceIndex &&
        p.page === first.page &&
        p.passageIndex === first.passageIndex &&
        p.quote === first.quote &&
        Number.isFinite(p.value) &&
        Math.abs(p.value) <= Number.MAX_SAFE_INTEGER &&
        !/e/i.test(String(p.value)) &&
        data.xAxis?.data?.[i] === p.label &&
        series.data[i] === p.value,
    )
  );
}

function format(n: BigNumber) {
  const [whole, fraction] = n.toFixed().split('.');
  return (
    whole.replace(/\B(?=(\d{3})+$)/g, ',') + (fraction ? '.' + fraction : '')
  );
}

function percentChange(delta: BigNumber, start: BigNumber) {
  const ratio = delta.times(100).div(start);
  const rounded = ratio.abs().lt(0.01)
    ? ratio.toSignificantDigits(3)
    : ratio.toDecimalPlaces(2);
  return (ratio.eq(rounded) ? ' = ' : ' ≈ ') + format(rounded) + '%';
}

/** Deterministic arithmetic on one accepted historical chart, never a model claim. */
export function changeNote(
  figure: ReportFigure,
  question: string,
): string | undefined {
  const { points, title, metric, unit, caption } = figure;
  if (
    hasLengthRequest(question) ||
    noCalculation.test(question) ||
    /字数限制|strict word limit/i.test(question) ||
    !sameSeries(figure) ||
    uncertain.test([title, metric, caption, points[0].quote].join('\n')) ||
    !chronological(points) ||
    !oneTableRow(figure)
  )
    return;

  const zh =
    (/[\u3400-\u9fff]/.test(question) || /in chinese/i.test(question)) &&
    !/用英(?:语|文)|英文撰写|in english/i.test(question);
  const first = points[0],
    last = points.at(-1)!;
  const start = bignumber(String(first.value));
  const end = bignumber(String(last.value));
  const delta = end.minus(start);
  const percent = /^(?:%|percent)$/i.test(compact(unit));
  const suffix = percent ? '%' : ' ' + unit;
  const result = percent ? (zh ? ' 个百分点' : ' percentage points') : suffix;
  const base = start.isNegative()
    ? '(' + format(start) + suffix + ')'
    : format(start) + suffix;
  const range = first.label + ' → ' + last.label;
  let note = zh
    ? '按原表计算，' + metric + '（' + range + '）的变化为 '
    : 'Calculated change in ' + metric + ' (' + range + ') is ';
  note += format(end) + suffix + ' − ' + base + ' = ' + format(delta) + result;
  if (
    !percent &&
    !/百分点|percentage points?|^pp$|倍|基点/i.test(unit) &&
    start.gt(0) &&
    end.gte(0)
  )
    note +=
      (zh ? '，相对变动为 ' : ', and the relative change is ') +
      format(delta) +
      ' ÷ ' +
      format(start) +
      ' × 100%' +
      percentChange(delta, start);
  const ref =
    ' [' +
    first.sourceIndex +
    ']' +
    (first.page
      ? zh
        ? '（PDF 第 ' + first.page + ' 页）'
        : ' (PDF p. ' + first.page + ')'
      : '');
  return note + ref + (zh ? '。' : '.');
}
