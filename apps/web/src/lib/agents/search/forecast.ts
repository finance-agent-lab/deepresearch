import { evidencePassages, calculationText } from '../../utils/pdfEvidence.ts';
import { z } from 'zod';
import { createNumberAudit } from './reportAudit.ts';
import type { Chunk } from '@/lib/types';

// Keep the schema suitable for structured model output. Cross-field checks
// belong in calculateForecast so rejecting a forecast needn't discard a report.
export const forecastSchema = z.object({
  scope: z.string().trim(),
  baseYear: z.number(),
  endYear: z.number(),
  baseValue: z.number(),
  unit: z.string().trim(),
  sourceIndex: z.number(),
  quote: z.string().trim(),
  method: z.enum(['growth', 'volume_price']),
  scenarios: z.array(
    z.object({
      growthPct: z.number(),
      priceGrowthPct: z.number().nullable(),
      rationale: z.string().trim(),
    }),
  ),
});

export const forecastInstructions = `
仅在需要预测市场规模、且原文或上传文件披露了同口径完整年度实绩时填写 forecast，否则填 null。待核的视觉识别、OCR 和损坏文字不能用作基期或假设依据。不得以搜索摘要、规划目标、未来预测、公司收入代替市场实绩。
scope 写清市场边界和地区。sourceIndex 是原始来源编号，从 1 起。quote 从该来源逐字摘录含单个基年、金额和单位的连续短句，至多 240 字。baseYear、baseValue、unit 必须原样对应（含币种和数量级，不换算）。endYear 为推演终年。
按悲观、基准、乐观顺序给出三组恒定年增速假设，终值严格递增。百分数填百分值。能拆量价时 method=volume_price，growthPct 为销量增速，priceGrowthPct 为单价增速；否则 method=growth，growthPct 为市场金额增速，priceGrowthPct 填 null。各组 rationale 写明增速假设的驱动、约束和依据，事实依据附 [编号]，不把假设说成已披露事实。不得在 rationale 中复写预测值或假设增速，事实数字逐句匹配原文并在 PDF 引注后标页。无法解释取值则填 null。
`;

type Forecast = z.infer<typeof forecastSchema>;
type Assumption = Forecast['scenarios'][number];

function normalize(text: string) {
  return text.normalize('NFKC').replace(/−/g, '-').replace(/\s+/g, ' ').trim();
}

// Check the year and the entire monetary amount in a single quoted passage.
// This detects transcription errors, not semantic equivalence of market scopes.
function baseIssue(input: Forecast, source: Chunk, text: string) {
  const { evidenceType, fileId, url } = source.metadata;
  if (
    evidenceType === 'snippet' ||
    (evidenceType !== 'excerpt' &&
      !fileId &&
      !(typeof url === 'string' && url.startsWith('file_id://')))
  )
    return 'base_source_not_excerpt';
  const quote = normalize(input.quote);
  const content = normalize(text);
  const offset = content.indexOf(quote);
  const lead = content
    .slice(Math.max(0, offset - 30), offset)
    .split(/[。.!?;]/)
    .pop();
  if (/预计|预测|目标|有望|forecast|projected|expected/i.test(lead + quote))
    return 'base_quote_mentions_projection';

  if (
    /季度|半年|前[一二三四五六七八九十\d]+个?月|\b(?:Q[1-4]|H[12]|quarter|half.year|YTD)\b/i.test(
      lead + quote,
    )
  )
    return 'base_period_not_annual';
  if (
    /本公司|本集团|公司(?:实现|营业|主营)|归母净利润|company revenue|net income/i.test(
      quote,
    )
  )
    return 'base_company_metric';
  const unit = normalize(input.unit).replace(/ /g, '').toLowerCase();
  // Scan the source, so a partial quote cannot turn "USD 100 million" into "USD 100".
  const money =
    /(人民币|USD|CNY|RMB|EUR|HKD|US\$|[$¥€£])? *([-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?) *(万亿|千亿|百亿|十亿|亿|千万|百万|万|千|trillion|billion|million|thousand)? *(美元|人民币|欧元|港元|日元|元人民币|元|英镑|USD|CNY|RMB|EUR|HKD|US dollars|dollars)?/gi;
  const amounts = [...quote.matchAll(money)].filter((m) => m[1] || m[4]);
  if (amounts.length > 1) return 'base_amount_ambiguous';
  let issue = 'base_amount_not_found';
  for (const match of content.matchAll(money)) {
    const [, prefix = '', digits, scale = '', currency = ''] = match;
    if (!prefix && !currency) continue;
    if (Number(digits.replace(/,/g, '')) !== input.baseValue) continue;
    const start = match.index + match[0].search(/\S/) - offset;
    const end = start + match[0].trim().length;
    if (start < 0 || end > quote.length) continue;
    if (issue === 'base_amount_not_found') issue = 'base_unit_mismatch';
    const label = (prefix + scale + currency).replace(/ /g, '').toLowerCase();
    if (
      unit !== label &&
      !(
        (prefix === '人民币' || currency === '元人民币') &&
        unit === scale + '元' &&
        currency.startsWith('元')
      )
    )
      continue;
    const remaining = quote.slice(0, start) + ' ' + quote.slice(end);
    const years = remaining.match(/(?<!\d)(?:19|20)\d{2}(?![\dEe]|[.,]\d)/g);
    if (years?.every((year) => Number(year) === input.baseYear)) return null;
    issue = 'base_year_missing_or_ambiguous';
  }
  return issue;
}

// Retain precision during compounding. Round only the displayed outputs.
const display = (n: number) => Number(n.toPrecision(12));
const factor = (s: Assumption) =>
  (1 + s.growthPct / 100) * (1 + (s.priceGrowthPct ?? 0) / 100);
const validAmount = (n: number) => n > 0 && n <= Number.MAX_SAFE_INTEGER;

export function calculateForecast(
  raw: unknown,
  sources: Chunk[],
  asOfYear = new Date().getUTCFullYear(),
  onReject?: (reason: string) => void,
) {
  const reject = (reason: string) => {
    onReject?.(reason);
    return null;
  };
  const parsed = forecastSchema.safeParse(raw);
  if (!parsed.success)
    return reject(raw === null ? 'no_proposal' : 'invalid_schema');
  const input = parsed.data;
  const { baseYear, endYear, baseValue, sourceIndex, scope, unit, method } =
    input;
  const horizon = endYear - baseYear;
  const split = method === 'volume_price';
  if (!scope || scope.length > 100 || /[\[\]\r\n]/.test(scope))
    return reject('invalid_scope');
  if (!unit || unit.length > 32) return reject('invalid_unit');
  if (!Number.isInteger(baseYear) || baseYear < 1000 || baseYear >= asOfYear)
    return reject('invalid_base_year');
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > 59)
    return reject('invalid_horizon');
  if (!Number.isInteger(sourceIndex)) return reject('invalid_source_index');
  if (!validAmount(baseValue)) return reject('invalid_base_value');
  const source = sources[sourceIndex - 1];
  if (!source) return reject('base_source_missing');
  const quote = normalize(input.quote);
  if (!quote || quote.length > 240) return reject('base_quote_length');
  const matching = evidencePassages(source).filter((p) =>
    normalize(p.text).includes(quote),
  );
  const base = matching.find((p) => !p.needsReview);
  if (!base)
    return reject(
      matching.length ? 'base_pdf_unverified' : 'base_quote_not_found',
    );
  const issue = baseIssue(input, source, base.text);
  if (issue) return reject(issue);
  if (input.scenarios.length !== 3) return reject('scenario_count');
  const checkRationale = createNumberAudit(sources, '', true);
  for (const s of input.scenarios) {
    if (s.growthPct <= -100 || (s.priceGrowthPct ?? 0) <= -100)
      return reject('invalid_growth_rate');
    if ((s.priceGrowthPct !== null) !== split)
      return reject('price_growth_method_mismatch');
    if (!s.rationale || s.rationale.length > 600 || /[\r\n`]/.test(s.rationale))
      return reject('invalid_rationale');
    if (checkRationale(s.rationale).length)
      return reject('rationale_unsupported_claim');
    for (const [, ids] of s.rationale.matchAll(
      /\[(\d+(?:\s*[,，、]\s*\d+)*)\]/g,
    )) {
      for (const id of ids.split(/[,，、]/)) {
        const cited = sources[Number(id) - 1];
        if (!cited) return reject('rationale_source_missing');
        if (!calculationText(cited)) return reject('rationale_unverified');
      }
    }
  }

  const years = Array.from({ length: horizon + 1 }, (_, i) => baseYear + i);
  const scenarios = input.scenarios.map((s, i) => ({
    ...s,
    name: ['悲观', '基准', '乐观'][i],
    cagrPct: display((factor(s) - 1) * 100),
    values: years.map((_, n) => display(baseValue * factor(s) ** n)),
  }));
  const [low, mid, high] = scenarios.map((s) => s.values[horizon]);
  if (!validAmount(low) || !validAmount(high))
    return reject('terminal_value_out_of_range');
  if (!(low < mid && mid < high)) return reject('invalid_scenario_order');

  // Vary one annual driver at a time, holding the other fixed.
  const central = input.scenarios[1];
  const drivers: ('growthPct' | 'priceGrowthPct')[] = split
    ? ['growthPct', 'priceGrowthPct']
    : ['growthPct'];
  const sensitivity = drivers.flatMap((driver) =>
    [-1, 1].flatMap((shiftPp) => {
      const rate = central[driver]! + shiftPp;
      if (rate <= -100) return [];
      const shifted = { ...central, [driver]: rate };
      const endValue = display(baseValue * factor(shifted) ** horizon);
      return validAmount(endValue) ? [{ driver, shiftPp, endValue }] : [];
    }),
  );
  return {
    ...input,
    basePage: base.page,
    formula: split
      ? 'baseValue × [(1 + growthPct/100) × (1 + priceGrowthPct/100)]^(year − baseYear)'
      : 'baseValue × (1 + growthPct/100)^(year − baseYear)',
    scenarios,
    sensitivity,
    chart: {
      basis: 'estimate',
      title: { text: scope + '三情景预测' },
      xAxis: {
        type: 'category',
        data: years.map((year, i) => String(year) + (i ? 'E' : '')),
      },
      yAxis: { type: 'value', name: unit },
      series: scenarios.map((s) => ({
        name: s.name,
        type: 'line',
        data: s.values,
      })),
    },
  };
}
