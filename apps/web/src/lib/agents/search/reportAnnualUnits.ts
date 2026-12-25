import { bignumber, type BigNumber } from 'mathjs';

// Each pair is an explicit numerator/denominator contract. Production is
// not sales, orders are not deliveries, and company profit is not segment
// profit. Adding a new industry should only require a compatible row pair.
const pairs = [
  ['销量', '销售收入'],
  ['销售量', '销售收入'],
  ['业务量', '业务收入'],
  ['业务完成量', '业务归母净利润'],
  ['处理量', '处理费用'],
  ['产量', '生产耗电量'],
] as const;
const compact = (s: string) => s.normalize('NFKC').replace(/\s/g, '');
const split = (s: string) =>
  s
    .normalize('NFKC')
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/\s*\|\s*|\t+| {2,}/)
    .map((v) => v.trim());
const measure = /^([亿万千]?)(件|辆|吨|部|台|架|套|片|立方米|元|千瓦时)$/;
const number =
  /^(?:0|[1-9]\d{0,15}|[1-9]\d{0,2}(?:,\d{3}){1,5})(?:\.\d{1,6})?$/;
const uncertain =
  /调整|重述|更正|不可比|试算|未经审计|估计|估算|预算|预测|假设|预计|目标|计划|季度|半年|累计|变更|口径不同|待核/;
const factor = (prefix: string) =>
  bignumber({ 亿: 1e8, 万: 1e4, 千: 1e3 }[prefix] ?? 1);
const value = (s: string) => bignumber(s.replaceAll(',', ''));
const signed = (n: BigNumber) =>
  (n.isPositive() ? '+' : '−') + n.abs().toFixed();

// Scaled and decimal observations represent rounded intervals. Avoid a
// directional claim if the printed precision could reverse its sign.
function reading(s: string, unit: string) {
  const digits = s.split('.')[1] ?? '';
  const error =
    digits || /^[亿万千]/.test(unit)
      ? bignumber(0.5).div(bignumber(10).pow(digits.length))
      : bignumber(0);
  const center = value(s);
  return { center, low: center.minus(error), high: center.plus(error) };
}

// A single native panel. Title, scope, units, two adjacent annual columns
// and both rows must all belong to this page or this one web paragraph.
export function annualUnitPanel(body: string) {
  const lines = body.trim().split('\n');
  if (lines.length < 4 || uncertain.test(compact(body))) return [];
  const title = compact(lines[0]);
  const filing = title.match(
    /^([\p{L}·()]{2,30}(?:股份有限公司|有限责任公司|有限公司))((?:19|20)\d{2})年年度报告(?:摘要)?$/u,
  );
  const bulletin = title.match(
    /^((?:19|20)\d{2})年(全国|中国|[\p{Script=Han}]{2,10}省|[\p{Script=Han}]{2,10}市)[\p{Script=Han}]{2,20}统计(?:公报|表|年鉴)$/u,
  );
  if (!filing && !bulletin) return [];
  const year = filing?.[2] ?? bulletin![1];
  const owner = filing?.[1] ?? bulletin![2];
  const prior = String(Number(year) - 1);
  const header = split(lines[1]).map(compact);
  if (
    header.length !== 4 ||
    !/^(?:指标名称|指标|项目)$/.test(header[0]) ||
    header[1] !== '单位' ||
    !header.slice(2).every((h) => /^(?:19|20)\d{2}年度?$/.test(h))
  )
    return [];
  const current = header.findIndex((v) => v.startsWith(year + '年'));
  const previous = header.findIndex((v) => v.startsWith(prior + '年'));
  if (current < 2 || previous < 2) return [];
  const raw = lines.slice(2).filter((line) => !/^[:| -]+$/.test(line));
  const rows = raw.map(split);
  if (
    rows.some((r) => r.length !== 4 || !r[0] || !r[1]) ||
    new Set(rows.map((r) => r[0])).size !== rows.length
  )
    return [];
  return pairs.flatMap(([quantity, metric]) =>
    rows.flatMap((q) => {
      if (!q[0].endsWith(quantity)) return [];
      const segment = q[0].slice(0, -quantity.length);
      if (
        !/^[\p{Script=Han}]{2,16}$/u.test(segment) ||
        /其他|合计|总计/.test(segment)
      )
        return [];
      const a = rows.find((r) => r[0] === segment + metric);
      if (
        !a ||
        ![q[current], q[previous], a[current], a[previous]].every((n) =>
          number.test(n),
        )
      )
        return [];
      const qUnit = q[1].match(measure),
        aUnit = a[1].match(measure);
      if (
        !qUnit ||
        !aUnit ||
        /元|千瓦时/.test(qUnit[2]) ||
        aUnit[2] !== (metric === '生产耗电量' ? '千瓦时' : '元')
      )
        return [];
      const q0 = reading(q[previous], q[1]),
        q1 = reading(q[current], q[1]),
        a0 = reading(a[previous], a[1]),
        a1 = reading(a[current], a[1]);
      if (
        [q0, q1, a0, a1].some((n) => n.low.lte(0)) ||
        (q0.low.lte(q1.high) && q1.low.lte(q0.high)) ||
        (a0.low.lte(a1.high) && a1.low.lte(a0.high)) ||
        (a0.low.times(q1.low).lte(a1.high.times(q0.high)) &&
          a1.low.times(q0.low).lte(a0.high.times(q1.high)))
      )
        return [];
      // ΔA = U0·ΔQ + Q1·ΔU. Compute the first term in the amount
      // denomination and assign the interaction to the current-volume term.
      const delta = a1.center.minus(a0.center);
      const exactVolume = a0.center
        .times(q1.center.minus(q0.center))
        .div(q0.center);
      // Keep the printed terms additive at the displayed precision.
      const volume = exactVolume.toDecimalPlaces(
        Math.max(2, a0.center.decimalPlaces(), a1.center.decimalPlaces()),
      );
      const result = delta.minus(volume);
      const scale = factor(aUnit[1]).div(factor(qUnit[1]));
      const before = a0.center
        .times(scale)
        .div(q0.center)
        .toSignificantDigits(4);
      const after = a1.center
        .times(scale)
        .div(q1.center)
        .toSignificantDigits(4);
      if (
        volume.isZero() ||
        result.isZero() ||
        before.eq(after) ||
        result.gt(0) !== after.gt(before)
      )
        return [];
      const label = metric.replace(/^业务|^生产/, '');
      const scope = metric.endsWith('收入')
        ? '产品组合会影响均值，不能据此认定同类产品调价。'
        : metric.endsWith('净利润')
          ? '分解仅限该业务，不能据此判断全行业利润。'
          : '处理对象或产品构成也能改变单位消耗，不能据此认定效率变化。';
      return [
        {
          owner,
          year,
          segment,
          kind: metric.endsWith('收入')
            ? ('unitRevenue' as const)
            : metric.endsWith('净利润')
              ? ('unitProfit' as const)
              : ('unitUse' as const),
          observations: [q[current] + q[1], a[current] + a[1]],
          quotes: [raw[rows.indexOf(q)], raw[rows.indexOf(a)]],
          labels: [q[0], a[0]],
          signature: [metric, ...q, ...a].join('|'),
          text(ref: string) {
            return (
              `按${owner}${segment}原表推算${ref}，${prior}年至${year}年每${qUnit[2]}${label}` +
              `由约${before.toFixed()}${aUnit[2]}变为约${after.toFixed()}${aUnit[2]}。` +
              `${metric}变动为${signed(delta)}${a[1]}。按上年单位${label}计算，` +
              `${quantity}变动对应约${signed(volume)}${a[1]}（上年${metric} × ${quantity}增速），` +
              `余下约${signed(result)}${a[1]}对应本年${quantity}下的单位${label}变动。${scope}`
            );
          },
        },
      ];
    }),
  );
}
