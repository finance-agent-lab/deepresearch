import type { Chunk } from '../../types';
import type { ResearchDesign } from './reportDesign';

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

function researchKind(text: string): Finance['kind'] | undefined {
  const intent = text
    .replace(
      /(?:无须|不做|无需|不要|不需要|禁止|不涉及|不提供)(?:给出|进行|做)?\s*(?:DCF\s*)?(?:估值|目标价|市盈率|信用分析|债券研究|业绩点评)(?:[、或和与 ]*(?:DCF\s*)?(?:估值|目标价|市盈率))*/gi,
      '',
    )
    .replace(
      /\b(?:no|without|exclude|avoid)\s+(?:a\s+)?(?:valuation|dcf|price target|credit research)\b/gi,
      '',
    );
  const sector =
    /行业研报|行业研究|产业研究|行业趋势|sector research|industry analysis/i.test(
      intent,
    );
  return /偿债|债券|信用分析|债务风险|credit research|debt service|bond analysis/i.test(
    intent,
  )
    ? 'credit'
    : /估值|目标价|市盈率|\b(?:valuation|price target|dcf)\b/i.test(intent)
      ? 'valuation'
      : sector
        ? 'sector'
        : /季报|业绩快报|业绩点评|业绩预告|财报点评|业绩复盘|\bearnings\b/i.test(
              intent,
            )
          ? 'earnings'
          : /基本面|个股|公司研究|首次覆盖|财报|年报|营业收入|经营现金流|equity research|fundamental analysis|initiating coverage/i.test(
                intent,
              )
            ? 'issuer'
            : undefined;
}

const cutoff =
  /(?:截至|截止(?:到|至|日|时间)?|as of|information through|cutoff)\s*(?:改为|更新为|[:为])?\s*((?:19|20)\d{2})[年./-](\d{1,2})(?:[月./-](\d{1,2}))?(?!\d)/i;
const resetCutoff =
  /截至(?:今天|今日|目前)|(?:更新|延长|放宽)(?:到|至)(?:今天|今日|最新|现在)|取消(?:资料|时间)?截止|as of today|update (?:through|to) today/i;

// Only explicit information cutoffs restrict a historical study. Fiscal
// 2024 accounts may legitimately be published in 2025.
export function financialResearch(
  request: string,
  design?: Pick<ResearchDesign, 'method'>,
  today = new Date().toISOString().slice(0, 10),
  previous: string[] = [],
): Finance | undefined {
  if (!design) return;

  const turns = [...previous, request].map((s) => s.normalize('NFKC'));
  const latest = turns.at(-1)!;
  // A change of mandate supersedes the prior one, including a request
  // to stop a particular type of analysis.
  let kind: Finance['kind'] | undefined;
  for (let i = turns.length - 1; i >= 0; i--) {
    kind = researchKind(turns[i]);
    if (
      kind ||
      /(?:不要|不做|无需|不需要|no |without ).{0,10}(?:估值|信用分析|目标价|业绩点评|valuation|dcf|credit research)/i.test(
        turns[i],
      )
    )
      break;
  }
  if (!kind && design.method === 'industry') kind = 'sector';
  if (!kind) return;
  const scope = turns.findLast((s) => cutoff.test(s) || resetCutoff.test(s));
  const asOf = scope?.match(cutoff);
  const text =
    turns.findLast((s) =>
      /(?:19|20)\d{2}|历史回顾|历史研究|historical|目前|最新|当前|至今|现状|latest|current/i.test(
        s,
      ),
    ) ?? latest;
  const date =
    asOf &&
    day(
      [
        asOf[1],
        asOf[2].padStart(2, '0'),
        (
          asOf[3] ??
          String(
            new Date(
              Date.UTC(Number(asOf[1]), Number(asOf[2]), 0),
            ).getUTCDate(),
          )
        ).padStart(2, '0'),
      ].join('-'),
    );
  const current =
    !!date ||
    !/(?:19|20)\d{2}|历史回顾|历史研究|historical/i.test(text) ||
    /目前|最新|当前|至今|现状|latest|current/i.test(text);
  return { kind, cutoff: date && date < today ? date : today, current };
}

export function financeInstructions(finance?: Finance) {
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

const frequency =
  /产量|销量|出货量|进出口|出口额|销售额|零售额|生产量|发电量|装机容量|吞吐量|\b(?:output|shipments|sales|exports|imports|production)\b/i;

// A range starting in January already denotes year-to-date. Normalize the
// entire expression before removing dates so no dangling “1—11月” survives.
function cumulativeMonth(query: string) {
  return query
    .normalize('NFKC')
    .replace(
      /((?:19|20)\d{2})\s*年\s*0?1\s*月?\s*(?:[-—–~]|至|到)\s*0?([1-9]|1[0-2])\s*月份?/g,
      '$1年$2月 累计 ',
    );
}

// Transform only a pre-screened public query. Previous month is a search
// target, never evidence that a release exists or is the latest available.
export function currentSeries(finance: Finance | undefined, queries: string[]) {
  if (!finance?.current || finance.kind !== 'sector') return;
  const base = queries.find(
    (q) =>
      frequency.test(q) &&
      !/公司|年报|财报|股份|annual report|\b(?:inc|corp|ltd)\b/i.test(q),
  );
  if (!base) return;
  const [year, month] = finance.cutoff.split('-').map(Number);
  const y = month === 1 ? year - 1 : year;
  const m = month === 1 ? 12 : month - 1;
  const topic = cumulativeMonth(base)
    .replace(
      /(?:19|20)\d{2}(?:年(?:\d{1,2}月份?)?|[-/]\d{1,2})?|年度|全年|累计|同比|最新|\b(?:annual|yearly)\b/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  if (
    !topic ||
    /(?:第?[一二三四1-4]季度|[上下]半年|\bQ[1-4]\b|\d{1,2}\s*月)/i.test(topic)
  )
    return;
  return /\p{Script=Han}/u.test(topic)
    ? y + '年' + m + '月 ' + topic + ' 累计 同比'
    : y + '-' + String(m).padStart(2, '0') + ' ' + topic + ' year to date';
}

// The planner may already have placed the target month inside its query.
// Compare only the automatic addition, keeping the public wording unchanged.
// Other periods, geographical scopes, units and cumulative qualifiers matter.
export function additionalSeries(finance: Finance, queries: string[]) {
  const target = currentSeries(finance, queries);
  if (!target) return;
  const month = target.match(/^(\d{4}年\d{1,2}月|\d{4}-\d{2})\s/)?.[1];
  if (!month) return target;
  const key = (s: string) => {
    const text = cumulativeMonth(s).toLowerCase();
    if (!text.includes(month)) return;
    const topic = text.replace(month, ' ').trim();
    return /\p{Script=Han}/u.test(topic)
      ? topic.replace(/\s+/g, '').replace(/累计/g, '') +
          (topic.includes('累计') ? '累计' : '')
      : topic.replace(/\s+/g, ' ');
  };
  const expected = key(target);
  if (!queries.some((q) => key(q) === expected)) return target;
}

// A product search can find only syndicated copies, including mistranscribed
// rates. Look up the original monthly release by publication title, using
// only the month of an already-issued public industrial-production query.
export function productionRelease(
  finance: Finance,
  sent: string[],
  results: Chunk[],
) {
  const supply = sent.filter(
    (q) =>
      /国家统计局/.test(q) &&
      /产量/.test(q) &&
      /工业|(?:亿|万|千)(?:块|片|台|辆|吨|件|套|千瓦时)/.test(q) &&
      !/公司|年报|农业|粮食|畜牧|渔业|水产/.test(q),
  );
  const target = currentSeries(finance, supply);
  const month = target?.match(/^((?:19|20)\d{2}年\d{1,2}月) /)?.[1];
  if (!month || !supply.some((q) => q.replace(/\s/g, '').includes(month)))
    return;
  if (
    sent.some((q) => q.includes(month) && /规模以上工业增加值/.test(q)) ||
    results.some(
      ({ metadata: m, content }) =>
        m.evidenceType === 'excerpt' &&
        !m.unverified &&
        URL.canParse(m.url) &&
        /(?:^|\.)stats\.gov\.cn$/i.test(new URL(m.url).hostname) &&
        content.includes(month + '份规模以上工业生产主要数据') &&
        /同表 \[网页 第 \d+ 段\]\n[^|\n]+[（(][^|\n]+[）)]\s*\|/.test(content),
    )
  )
    return;
  return '国家统计局 ' + month + '份规模以上工业增加值 主要产品产量';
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
