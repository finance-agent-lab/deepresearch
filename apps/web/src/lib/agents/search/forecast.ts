import { scanCitations } from '../../utils/citations.ts';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { z } from 'zod';
import { nativeQuote, nativeSource } from './semanticCalculations.ts';
import {
  growthSensitivity,
  projectGrowth,
  validAmount,
  validGrowthRate,
  validHorizon,
} from './financialMath.ts';
import type { Chunk } from '@/lib/types';

// Keep the schema suitable for structured model output. Cross-field checks
// belong in calculateForecast so rejecting a forecast needn't discard a report.
export const forecastSchema = z.object({
  sectionIndex: z
    .number()
    .describe('One-based substantive section where this forecast belongs'),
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
scope 逐字使用原文中含地区、产品和指标的市场名称。sourceIndex 是原始来源编号，从 1 起。quote 从该来源逐字摘录含单个基年、金额和单位的连续短句，至多 240 字，须能定位到唯一实绩页。baseYear、baseValue、unit 必须原样对应（含币种和数量级，不换算）。endYear 为推演终年。
按悲观、基准、乐观顺序给出三组恒定年增速假设，终值严格递增。百分数填百分值。能拆量价时 method=volume_price，growthPct 为销量增速，priceGrowthPct 为单价增速；否则 method=growth，growthPct 为市场金额增速，priceGrowthPct 填 null。各组 rationale 写明增速假设的驱动、约束和依据，事实依据附 [编号]，不把假设说成已披露事实。不得在 rationale 中复写预测值或假设增速，事实数字逐句匹配原文并在 PDF 引注后标页。无法解释取值则填 null。
`;

export function calculateForecast(
  raw: unknown,
  sources: Chunk[],
  asOfYear = new Date().getUTCFullYear(),
  onReject?: (reason: string) => void,
  confirmation?: { verified: boolean },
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
  if (!validHorizon(horizon)) return reject('invalid_horizon');
  if (!Number.isInteger(sourceIndex)) return reject('invalid_source_index');
  if (!validAmount(baseValue)) return reject('invalid_base_value');
  const source = sources[sourceIndex - 1];
  if (!source) return reject('base_source_missing');
  const quote = input.quote;
  if (!quote || quote.length > 240) return reject('base_quote_length');
  const matching = evidencePassages(source).filter((p) =>
    p.text.includes(quote),
  );
  const base = matching.find((p) => !p.needsReview);
  if (!base)
    return reject(
      matching.length ? 'base_pdf_unverified' : 'base_quote_not_found',
    );
  if (matching.some((p) => !p.needsReview && p.page !== base.page))
    return reject('ambiguous_base_page');
  if (!confirmation?.verified || !nativeQuote(source, quote, base.page))
    return reject('unconfirmed_base');
  if (!Number.isSafeInteger(input.sectionIndex) || input.sectionIndex < 1)
    return reject('invalid_section');
  if (input.scenarios.length !== 3) return reject('scenario_count');
  for (const s of input.scenarios) {
    if (
      !validGrowthRate(s.growthPct) ||
      !validGrowthRate(s.priceGrowthPct ?? 0)
    )
      return reject('invalid_growth_rate');
    if ((s.priceGrowthPct !== null) !== split)
      return reject('price_growth_method_mismatch');
    if (!s.rationale || s.rationale.length > 600 || /[\r\n`]/.test(s.rationale))
      return reject('invalid_rationale');

    for (const { ids, pages } of scanCitations(s.rationale)) {
      for (const id of ids) {
        const cited = sources[id - 1];
        if (!cited) return reject('rationale_source_missing');
        const m = cited.metadata;
        if (!nativeSource(cited)) return reject('rationale_unverified');
        const native = new Set(
          evidencePassages(cited)
            .filter((p) => !p.needsReview)
            .map((p) => p.page ?? m.page ?? 0),
        );
        if (pages.length ? pages.some((p) => !native.has(p)) : !native.has(0))
          return reject('rationale_unverified');
      }
    }
  }

  const years = Array.from({ length: horizon + 1 }, (_, i) => baseYear + i);
  const scenarios = [];
  for (const [i, assumptions] of input.scenarios.entries()) {
    const projection = projectGrowth(baseValue, horizon, assumptions);
    if (!projection) return reject('terminal_value_out_of_range');
    scenarios.push({
      ...assumptions,
      name: ['悲观', '基准', '乐观'][i],
      ...projection,
    });
  }
  const [low, mid, high] = scenarios.map((s) => s.values[horizon]);
  if (!(low < mid && mid < high)) return reject('invalid_scenario_order');

  const sensitivity = growthSensitivity(baseValue, horizon, input.scenarios[1]);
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
