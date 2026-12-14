import { z } from 'zod';
import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { parseChart } from '../../../components/MessageRenderer/EChart/parse.ts';
import { projectServiceRevenue, serviceSensitivity } from './financialMath.ts';

// The model may select an observation and propose explicit stress parameters.
// It cannot supply the base quantity, years, conversion factor or results.
export const serviceInputs = z.strictObject({
  services: z.array(
    z.strictObject({
      observation: z.number(),
      scope: z.string(),
      payer: z.string(),
      assumption: z.string(),
      annualFeeCny: z.number(),
      annualVolumeGrowthPct: z.number(),
      annualFeeGrowthPct: z.number(),
      downsidePaidPct: z.number(),
      basePaidPct: z.number(),
      upsidePaidPct: z.number(),
      annualPaidStepPp: z.number(),
    }),
  ),
});
type Proposal = z.infer<typeof serviceInputs>['services'][number];

export function servicePeriod(question: string) {
  if (
    !/市场(?:规模|空间)|市场.{0,10}测算/.test(question) ||
    !/假设|敏感性|情景/.test(question) ||
    !/服务|软件|平台|运维|订阅|SaaS/i.test(question) ||
    /(?:禁[止用]|严禁|不得|不要|不做|不准|拒绝|不能|不允许|无需|不应|不可|避免|不)[^，。；\n]{0,6}(?:假设|测算|推算|预测|情景)|仅(?:用|限|列|使用)(?:公开)?(?:披露|实绩|实际)|美元|外币|欧元|日元|港币|USD|EUR/i.test(
      question,
    )
  )
    return;
  const periods = [
    ...question.matchAll(/(20\d{2})\s*年?\s*[-‐‑–—~～至到]\s*(20\d{2})/g),
  ].filter((m) => +m[2] > +m[1] && +m[2] - +m[1] <= 10);
  const target =
    periods.find((m) =>
      /预测|情景|测算/.test(question.slice(Math.max(0, m.index - 18), m.index)),
    ) ??
    periods.find((m) =>
      /预测|情景|测算/.test(
        question.slice(m.index + m[0].length, m.index + m[0].length + 18),
      ),
    ) ??
    (periods.length === 1 ? periods[0] : undefined);
  if (!target) return;
  return { startYear: +target[1], endYear: +target[2] };
}

const count =
  /(?<![.\d,+%约近超余负\-−≥])((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(亿|万)?(千瓦|兆瓦|公里|台|套|家|户|架|座|个|辆|站|处|MW|GW|kW)(?!时|小时|次|月|人|国|省|市|县|地区|工作日|年度|行业|项目目标|多|余|以上|以下|左右|[a-z/～~—–-])/gi;
const uncertain =
  /有望|预[测计期]|不[高低少超]|超过|高于|低于|估[算计]|力争|规划|拟建|目标|约为|大约|假设|推演|可达|将达|计划|至少|至多|逾|上限|下限|将于|新增|每年新增|增长至约|突破|接近|累计新增/;
const inventory =
  /在用|建成|运营|在运|投运|装机|注册|持证|用户|客户|投产|已接入|机架|保有|线路|在网|总数|存量|并网|开通|站点|总容量|调节能力|已安装|已部署|(?:电站|站点|设备|网点|终端)数量/;
// Preserve the words and digits of a source quote. Remove layout whitespace
// at Chinese text boundaries only, never merge two adjacent numeric cells.
function normalizeInventory(value: string) {
  return value
    .trim()
    .replace(/(?<=\p{Script=Han})[ \t]+(?=[\p{Script=Han}\d])/gu, '')
    .replace(/(?<=\d)[ \t]+(?=\p{Script=Han}|[GMk]W\b)/gu, '');
}
const years = /(?<!\d)(20\d{2})年/g;
const safe = (s: string, max: number) =>
  s.length <= max &&
  !!s.trim() &&
  !/[\p{C}|<>{}\[\]\\*\x60#]|https?:|VANE_/iu.test(s);

// Secondary articles remain available to the writer for comparison. They
// cannot establish the physical denominator of an automatic revenue curve.
function inventorySource({ metadata }: Chunk) {
  if (metadata.fileId) return true;
  try {
    const { protocol, hostname } = new URL(metadata.url);
    return (
      /^https?:$/.test(protocol) &&
      /(?:^|\.)(?:gov(?:\.cn|\.hk|\.uk)?|cninfo\.com\.cn|sse\.com\.cn|szse\.cn|bse\.cn|hkexnews\.hk)$/i.test(
        hostname,
      )
    );
  } catch {
    return false;
  }
}

export function findServiceBases(sources: Chunk[], startYear: number) {
  const bases: {
    id: number;
    sourceIndex: number;
    page?: number;
    period: number;
    quantity: number;
    unit: string;
    scale: string;
    quote: string;
    title: string;
  }[] = [];
  const seen = new Set<string>();
  for (const [i, s] of sources.entries()) {
    if (
      !inventorySource(s) ||
      s.metadata.evidenceType !== 'excerpt' ||
      s.metadata.method === 'ocr' ||
      s.metadata.unverified
    )
      continue;
    for (const part of evidencePassages(s)) {
      if (part.needsReview) continue;
      for (const sentence of part.text.split(/[。；！？\n]/)) {
        const quote = normalizeInventory(sentence);
        if (
          !safe(quote, 220) ||
          !inventory.test(quote) ||
          /获批|审批|核准|待投运|尚未|在建|拟建|签约|意向|预售|未投产|备案|招标|候选|批复|试点名单/.test(
            quote,
          )
        )
          continue;
        const dates = [...quote.matchAll(years)];
        if (!dates.length || new Set(dates.map((d) => d[1])).size !== 1)
          continue;
        const period = +dates[0][1];
        if (
          period > Math.min(startYear, new Date().getUTCFullYear()) ||
          period < startYear - 2
        )
          continue;
        for (const m of quote.matchAll(count)) {
          const prefix = quote
            .slice(0, m.index)
            .replace(/(?:功率|负荷|气象|电价)预测(?=服务|系统|产品|软件)/g, '');
          const clause = prefix.split(/[，,]/).at(-1) ?? '';
          if (
            uncertain.test(clause) ||
            /预计|预测|规划|拟建|力争|目标|假设|将达到|\d\s+$/.test(prefix)
          )
            continue;
          if (
            m.index < dates[0].index ||
            /(?:约|近|超|余|多|[<>≤≥～~—–−-]|\d(?:\.\d+)?(?:万|亿)?(?:至|到))\s*$/.test(
              prefix,
            ) ||
            /同比(?:增加|减少)|净增|新接入|减少|新增|增量|新建|年度投运|年内投运|本年投运/.test(
              clause,
            )
          )
            continue;
          const unit = m[3],
            scale = m[2] ?? '';
          if (
            /^(?:家|户|台|架|站|座|个|处|辆|套)$/.test(unit) &&
            !scale &&
            m[1].includes('.')
          )
            continue;
          const quantity = Number(m[1].replaceAll(',', ''));
          if (
            !Number.isFinite(quantity) ||
            quantity <= 0 ||
            quantity > Number.MAX_SAFE_INTEGER
          )
            continue;
          if (m[1].replace(/[,.]/g, '').length > 15) continue;
          const key = JSON.stringify([quote, m[0]]);
          if (seen.has(key)) continue;
          seen.add(key);
          bases.push({
            id: bases.length + 1,
            sourceIndex: i + 1,
            page: part.page ?? s.metadata.page,
            period,
            quote,
            quantity,
            scale,
            unit,
            title: s.metadata.title,
          });
        }
      }
    }
  }
  return bases;
}

type Base = ReturnType<typeof findServiceBases>[number];
type Period = NonNullable<ReturnType<typeof servicePeriod>>;
const fmt = (n: number) => String(Number(n.toPrecision(6)));
const reference = (b: Base) =>
  '[' + b.sourceIndex + ']' + (b.page ? '（PDF 第 ' + b.page + ' 页）' : '');
const names = ['悲观', '基准', '乐观'];

function project(spec: Proposal, base: Base, period: Period) {
  if (
    !safe(spec.scope, 36) ||
    !safe(spec.payer, 48) ||
    !safe(spec.assumption, 180) ||
    /[\d%％]|实测|已披露|官方|中标价|真实价格|合同价为/.test(
      spec.assumption + spec.scope + spec.payer,
    )
  )
    return;
  const coverage = [spec.downsidePaidPct, spec.basePaidPct, spec.upsidePaidPct];
  if (!(
    coverage[0] > 0 &&
    coverage[0] < coverage[1] &&
    coverage[1] < coverage[2]
  ))
    return;
  const unitFactor =
    base.scale === '亿' ? 1 : base.scale === '万' ? 0.0001 : 0.00000001;
  const input = {
    ...period,
    quantity: base.quantity,
    quantityUnit: base.scale + base.unit,
    quantityGrowthPct: spec.annualVolumeGrowthPct,
    price: spec.annualFeeCny,
    priceUnit: '元/' + base.unit,
    priceGrowthPct: spec.annualFeeGrowthPct,
    coveragePct: coverage[1],
    coverageStepPp: spec.annualPaidStepPp,
    unitFactor,
    revenueUnit: '亿元',
  };
  const scenarios = coverage.map((coveragePct) =>
    projectServiceRevenue({ ...input, coveragePct }),
  );
  if (!scenarios.every((s) => s !== null)) return;
  const sensitivity = serviceSensitivity(input, {
    driver: 'coveragePct',
    shiftPp: 1,
  });
  const terminal = scenarios.map((s) => s.values.at(-1)!);
  if (
    !sensitivity ||
    terminal[0] <= 0 ||
    !(terminal[0] < terminal[1] && terminal[1] < terminal[2])
  )
    return;
  const code = JSON.stringify({
    basis: 'estimate',
    title: { text: spec.scope + ' · 付费率情景测算' },
    xAxis: {
      type: 'category',
      data: scenarios[0].rows.map((r) => r.year + 'E'),
    },
    yAxis: { type: 'value', name: '亿元' },
    series: scenarios.map((s, i) => ({
      name: names[i],
      type: 'line',
      data: s.values.map((v) => Number(fmt(v))),
    })),
  });
  const parsed = parseChart(code, []);
  if (!parsed.data || !parsed.scenario) return;
  return {
    base,
    spec,
    input,
    coverage,
    scenarios,
    code,
    delta: sensitivity.deltas.at(-1)!,
  };
}

export function calculateServices(
  plan: z.infer<typeof serviceInputs>,
  bases: Base[],
  period: Period,
  plainText: boolean,
) {
  const services: NonNullable<ReturnType<typeof project>>[] = [];
  const rejected: number[] = [];
  for (const spec of plan.services) {
    const base = bases[spec.observation - 1];
    const result =
      base && Number.isInteger(spec.observation) && project(spec, base, period);
    if (
      !result ||
      services.length >= 5 ||
      services.some(
        (s) =>
          s.spec.scope === spec.scope ||
          (s.base.quantity === base.quantity &&
            s.base.unit === base.unit &&
            s.base.scale === base.scale),
      )
    ) {
      rejected.push(spec.observation);
    } else services.push(result);
  }
  if (!services.length) return;
  const years = services[0].scenarios[0].rows.map((r) => r.year + 'E');
  const lines = [
    '**分项付费敏感性测算（人民币亿元）**',
    '以下只回答给定价格和付费率时可形成多少年费。引文仅支持各自的实物基数。首年沿用原统计时点的数量，未将其认定为预测首年的实绩。测试单价、付费率、增长及变化幅度均为分析假设，缺少可比合同验证。各项可能重叠，禁止加总为全行业规模或视作公司收入。',
    '第 n 年年费 = 起算数量 × (1 + 数量年增速)ⁿ × (起始付费率 + n × 付费率年变化) × 测试单价 × (1 + 单价年增速)ⁿ × 单位换算系数。n 从零开始，显示值取六位有效数字。',
  ];
  for (const {
    base: b,
    spec: s,
    input,
    coverage,
    scenarios,
    code,
    delta,
  } of services) {
    lines.push(
      '**' + s.scope + '**　假设付费方为' + s.payer + '。',
      '起算量 ' +
        b.quantity +
        b.scale +
        b.unit +
        '，原文“' +
        b.quote +
        '”' +
        reference(b) +
        '。',
      '测试单价 ' +
        input.price +
        ' 元/' +
        b.unit +
        '，数量年增速 ' +
        input.quantityGrowthPct +
        '%，单价年增速 ' +
        input.priceGrowthPct +
        '%。悲观、基准、乐观起始付费率依次为 ' +
        coverage.join('%、') +
        '%，每年变化 ' +
        input.coverageStepPp +
        ' 个百分点，换算系数 ' +
        input.unitFactor +
        '。假设依据与核查重点为' +
        s.assumption +
        '。',
      [
        '| 情景 | ' + years.join(' | ') + ' |',
        '| --- |' + ' ---: |'.repeat(years.length),
        ...scenarios.map(
          (series, i) =>
            '| ' + names[i] + ' | ' + series.values.map(fmt).join(' | ') + ' |',
        ),
      ].join('\n'),
      '基准下各年付费率同时提高一个百分点，' +
        period.endYear +
        ' 年等效年费增加 ' +
        fmt(delta) +
        ' 亿元。',
    );
    if (!plainText)
      lines.push('\x60\x60\x60echart\n' + code + '\n\x60\x60\x60');
  }
  return { markdown: lines.join('\n\n'), rejected, services };
}
