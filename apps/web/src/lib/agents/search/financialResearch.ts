import type { Chunk } from '../../types';

const mandates = {
  sector:
    'Separate domestic output, addressable demand, imports/exports and sales by domicile. Give the original annual denominator and the latest available interim comparison. Test mix, inventory and export explanations. Never sum overlapping supply-chain revenues or extrapolate an issuer to a sector.',
  issuer:
    'Reconcile segment and consolidated results, volume, price and mix, margin, working capital, operating cash and capex. Test against comparable peers. Identify restatements and changes to consolidation before comparing.',
  earnings:
    'Separate quarter and YTD, reported and adjusted results, guidance and analyst estimates. Only claim a beat or miss with same-basis dated pre-release consensus. Test profits against cash conversion and one-offs.',
  valuation:
    'Separate reported actuals, issuer guidance, dated consensus and assumptions. Reconcile equity vs enterprise value, net debt, diluted shares, currency, reference date, peer basis, sensitivities and downside. Withhold targets when inputs or verified calculations are missing.',
  credit:
    'Evaluate cash available for debt service, restricted cash, maturity schedule, interest coverage, covenants and refinancing under stress. Do not infer solvency from earnings or a credit rating alone.',
};

export type Finance = {
  kind: keyof typeof mandates;
  cutoff: string;
  current: boolean;
};

function day(value: string) {
  const time = Date.parse(value);
  return Number.isFinite(time) &&
    new Date(time).toISOString().slice(0, 10) === value
    ? value
    : undefined;
}

export function financeInstructions(finance?: Finance | null) {
  if (!finance) return '';
  return (
    '\nFinancial research. Information cutoff ' +
    finance.cutoff +
    '. Follow explicit exclusions, constraints and the requested language. Undated sources cannot prove timeliness. ' +
    mandates[finance.kind] +
    (finance.current
      ? ' Check for more recent primary publications through the cutoff. Distinguish unavailable in this corpus from not published.'
      : ' Stay within requested observation periods.') +
    ' Present an explicit thesis, the best disconfirming observation, and a measurable reversal condition. Distinguish observed facts, interpretation and assumptions. Prefer original tables and revised comparatives. State what cannot be inferred from any material gap. Do not invent financial advice, numbers, prices or estimates.\n'
  );
}

export function published(source: Chunk) {
  const m = source.metadata;
  if (m.fileId) return;
  const date = day(String(m.publishedDate ?? '').slice(0, 10));
  if (!URL.canParse(m.url)) return date;
  const { hostname, pathname } = new URL(m.url);
  const stamp =
    hostname === 'static.cninfo.com.cn'
      ? pathname.match(/^\/finalpage\/(\d{4}-\d\d-\d\d)\//)?.[1]
      : /(?:^|\.)stats\.gov\.cn$/.test(hostname)
        ? pathname
            .match(/\/t(\d{8})_\d+\.html$/)?.[1]
            ?.replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3')
        : undefined;
  const dated = stamp && day(stamp);
  return dated && (!date || dated > date) ? dated : date;
}
