import { matchesSegmentNote } from './financialNote.ts';
import {
  amountKey,
  scales,
  electrical,
  scalePattern,
  electricalUnit,
  energyKey,
} from '../../utils/measurement.ts';
import type { Chunk } from '@/lib/types';
import {
  annualIssuer,
  annualAmountIssuer,
  annualTableLine,
  bindAnnualOrder,
  sameIssuer,
} from './reportAnnualClaims.ts';
import { webScope, webParagraphs } from './reportWebParagraphs.ts';
import { corroboratedFlows } from './annualFlows.ts';
import { reportPeriod } from './financialSegments.ts';
import {
  financialCells,
  financialColumn,
  physicalUnit,
  quarterlyQuantities,
  type FinancialCell,
} from './financialTables.ts';
import {
  annualBulletinCells,
  annualRevenueCell,
  matchesAnnualRevenue,
  annualTradeColumns,
  annualVolumeChange,
  annualVolumeRows,
  categoryRatePair,
  continuedAnnualRate,
  matchesCategoryRate,
  matchesTradeTable,
  pairedTradeHeaders,
  statisticalCells,
  statisticalWindow,
  tradeTableRow,
  type CategoryRate,
} from './statisticalTables.ts';
import { monthlyTradeComparison, tradeNarrative } from './tradeNarrative.ts';
import { volumeRowProduct, volumeTableRows } from './productVolumes.ts';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import {
  withoutFences,
  markdownFences,
  maskNonProse,
  scanCitations,
  replaceCitations,
} from '../../utils/citations.ts';
import {
  claimContext,
  compatibleScope,
  commercialMetric,
  financialWindow,
  localScope,
  type ClaimContext,
} from './claimContext.ts';

const currencies: Record<string, string> = {
  元: 'cny',
  人民币: 'cny',
  rmb: 'cny',
  美元: 'usd',
  us$: 'usd',
  港元: 'hkd',
  港币: 'hkd',
  欧元: 'eur',
  日元: 'jpy',
  英镑: 'gbp',
};
export const normalize = (s: string) => s.normalize('NFKC').replace(/−/g, '-');
const amountPattern = new RegExp(
  String.raw`(人民币|美元|USD|CNY|RMB|EUR|HKD|GBP|JPY|US\$|\$)?[ \t]*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)[ \t]*(${scalePattern})?[ \t]*(美元|港元|港币|欧元|日元|英镑|人民币|元|吨|台|辆|件|套|块(?!钱)|片|颗|座|家(?!庭)|户|架|个百分点|个(?![ \t]*(?:月|季度|小时|工作日|星期|年度))|%|(?:USD|CNY|RMB|EUR|HKD|GBP|JPY)\b(?!\s*\d)|${electrical})?`,
  'gi',
);

// Only bind an explicit metric immediately preceding a value. If that
// context is ambiguous, leave interpretation to the reader.
function metricBefore(prefix: string) {
  const label = prefix
    .trim()
    .replace(
      /(?:(?:同比|较上年(?:同期)?)仅?)?(?:增长|下降|减少|下滑|上升|增加|提升|增|降|同比)\s*$/,
      '',
    )
    .replace(/(?:为|达到|达|是|约|[:=]|was|of|at|totaled)\s*$/i, '')
    .replace(/(?:由|从)?(?:上年同期|去年同期|上期|本报告期|本期)的?\s*$/, '')
    .trim();
  if (/(?:毛利率|gross margin)$/i.test(label)) return 'gross_margin';
  if (/(?:净利率|net margin)$/i.test(label)) return 'net_margin';
  if (/营业利润率$/.test(label)) return 'operating_margin';
  if (/净资产收益率$/.test(label)) return 'return_on_equity';
  if (/资产负债率$/.test(label)) return 'debt_ratio';
  if (/(?:销量|销售量|销售[\p{Script=Han}]{1,10}数量)$/u.test(label))
    return 'units_sold';
  if (/产能$/.test(label)) return 'capacity';
  if (/(?:产量|生产量)$/.test(label)) return 'output';
  if (/库存(?:量)?$/.test(label)) return 'inventory_volume';
  if (
    /(?:营业收入|主营业务收入|代工收入|营收|销售额|revenue|sales)$/i.test(label)
  )
    return 'sales';
  if (
    /(?:扣非(?:后)?(?:归母)?|扣除非经常性损益(?:后)?(?:的)?)净利润$/.test(label)
  )
    return 'adjusted_income';
  if (/(?:归母|归属于(?:上市公司|母公司)股东的?)净利(?:润)?$/.test(label))
    return 'attributable_income';
  if (/(?:净利润|net income|net profit)$/i.test(label)) return 'net_income';
  if (/(?:研发费用|R&D expense[s]?)$/i.test(label)) return 'research_expense';
  if (/(?:营业成本|主营业务成本|代工成本|cost of sales)$/i.test(label))
    return 'cost_of_sales';
  if (/折旧[及与]摊销(?:合计|总额)?(?:也?由)?$/.test(label))
    return 'depreciation_and_amortization';
  if (/(?:息税折旧及摊销前利润|EBITDA)$/i.test(label)) return 'ebitda';
  if (/折旧(?:额|费用)?(?:也?由)?$/.test(label)) return 'depreciation';
  if (/摊销(?:额|费用)?(?:也?由)?$/.test(label)) return 'amortization';
  if (/(?:销售费用|selling expenses?)$/i.test(label)) return 'selling_expense';
  if (/(?:管理费用|administrative expenses?)$/i.test(label))
    return 'administrative_expense';
  if (/(?:财务费用|finance costs?)$/i.test(label)) return 'finance_expense';
  if (/(?:资产总计|总资产|资产总额|total assets)$/i.test(label))
    return 'assets';
  if (/(?:净资产|股东权益|所有者权益)$/i.test(label)) return 'net_assets';
  if (/(?:应收账款|accounts receivable)$/i.test(label)) return 'receivables';
  if (/(?:合同负债|contract liabilities)$/i.test(label))
    return 'contract_liabilities';
  if (/(?:营业利润|operating profit)$/i.test(label)) return 'operating_profit';
  if (/(?:利润总额|税前利润|profit before tax)$/i.test(label))
    return 'pretax_profit';
  if (
    /购建(?:固定资产、\s*无形资产和其他)?长期资产(?:支付的现金|的?现金支出)$/.test(
      label,
    )
  )
    return 'long_term_asset_purchases';
  if (/投资(?:活动(?:产生的)?)?现金流(?:量)?(?:净额)?$/.test(label))
    return 'investing_cash_flow';
  if (/筹资(?:活动(?:产生的)?)?现金流(?:量)?(?:净额)?$/.test(label))
    return 'financing_cash_flow';
  if (
    /(?:经营(?:活动(?:产生的)?)?现金流(?:量)?(?:净额)?|经营性现金净流入|operating cash flow)$/i.test(
      label,
    )
  )
    return 'operating_cash_flow';
}

// Typed sample keys never enter the ordinary number/amount namespace.
// An institution count is not an employee count, and a comparison group
// cannot support a claim about participants in the intervention.
function sampleKey(value: string, noun: string, control: boolean) {
  const kind = /^(?:员工|雇员|职工|employees?|workers?)$/i.test(noun)
    ? 'worker'
    : /^(?:组织|机构|organi[sz]ations?)$/i.test(noun)
      ? 'organization'
      : 'company';
  return [
    'sample',
    kind,
    control ? 'control' : 'study',
    value.replaceAll(',', ''),
  ].join(':');
}

function chineseSamples(text: string, source = false) {
  const counts = new Map<number, { label: string; key: string }>();
  for (const m of text.matchAll(
    /(?<![\d+\-])(?<!\d[.,])([1-9]\d{0,2}(?:,\d{3})+|[1-9]\d{0,8})\s*(家|名|位|个)\s*(?:(比较|对照|参与|参试|试验|试点|实验|干预)(?:组)?(?:的)?)?(组织|机构|企业|公司|员工|雇员|职工)/gu,
  )) {
    const [, value, unit, role, noun] = m;
    const left = text.slice(Math.max(0, m.index - 20), m.index).trimEnd();
    const right = text.slice(m.index + m[0].length, m.index + m[0].length + 12);
    const control =
      /比较|对照/.test(role ?? '') ||
      /(?:对照|比较)组(?:中|的)?(?:共计|共|包含|有|为|纳入|包括|涉及|选取|设有)*(?:了)?$/.test(
        left,
      ) ||
      /^(?:作为|被选为|属于|为)(?:比较|对照)组/.test(right);
    if (source && /(?:约|逾|超过|至少|将近|近|不满|不足)$/.test(left)) continue;
    const compatible = /员工|雇员|职工/.test(noun)
      ? unit !== '家'
      : unit !== '名' && unit !== '位';
    counts.set(m.index, {
      label: value.replaceAll(',', '') + unit,
      key: compatible ? sampleKey(value, noun, control) : 'invalid-sample-unit',
    });
  }
  return counts;
}

// Only the passage itself can establish that these numbers describe a
// study. A recruitment target, fraction or a bare numeral is insufficient.
function studyCounts(text: string) {
  const keys = new Set<string>();
  for (const sentence of normalize(text).split(/(?<=[。!?])|(?<=\.)\s+|\n/)) {
    for (const { key } of chineseSamples(sentence, true).values())
      if (key.startsWith('sample:')) keys.add(key);
    // Retain the printed qualifier. Only a claim with the same qualifier
    // can resolve this count; do not strip arbitrary text before “公司”.
    for (const [, count, region, noun] of sentence.matchAll(
      /(?:^|(?<!\d)[,;])\s*([1-9]\d{0,7})家([\p{Script=Han}]{1,4}国)(公司|企业)的(?:约|逾)?[\d,]+名(?:员工|职工)参加(?:了)?[^。;,]{0,20}(?:试点|试验|实验)/gu,
    ))
      keys.add(sampleKey(count, noun, false) + ':' + region);
    if (
      !/\b(?:trial|study|experiment|survey|pilot|intervention)\b/i.test(
        sentence,
      ) ||
      /\b(?:target|planned|aims?|expects?|intends?|projected|proposed)\b/i.test(
        sentence,
      )
    )
      continue;
    for (const m of sentence.matchAll(
      /(?<![\w+./-])(?<!\d,)([1-9]\d{0,2}(?:,\d{3})+|[1-9]\d{0,8})\s+(?:(control|comparison|participating|intervention|experimental|pilot|trial)\s+)?(employees?|workers?|organi[sz]ations?|compan(?:y|ies)|firms?|business(?:es)?)\b/gi,
    )) {
      const left = sentence.slice(0, m.index).trimEnd();
      const right = sentence.slice(m.index + m[0].length);
      if (
        /\b(?:out of|up to|over|about|roughly|approximately|nearly|more than|at least|under|at most)$/i.test(
          left,
        )
      )
        continue;
      const control =
        /^(?:control|comparison)$/i.test(m[2] ?? '') ||
        /\b(?:control|comparison) group (?:of|included|comprised)$/i.test(
          left,
        ) ||
        /^\s+in (?:the )?(?:comparison|control) group\b/i.test(right);
      if (
        !control &&
        !/\b(?:data from|study of|sample of|included|involves?|involved|enrolled|surveyed|recruited|(?:employees?|workers?) (?:spanning|across))$/i.test(
          left,
        )
      )
        continue;
      keys.add(sampleKey(m[1], m[3], control));
    }
  }
  return keys;
}

function numeric(s: string, sampleScope = false) {
  const tokens: {
    label: string;
    key: string;
    metric?: string;
    prefix?: string;
  }[] = [];
  // Chinese research notes often shorten a change in a rate to "pct".
  // An English percentage or a growth rate alone is not a percentage point.
  const text = normalize(s)
    // A postposed currency precedes its scale in “1,200人民币千元”.
    .replace(/(?<=\d)[ \t]*人民币[ \t]*(?=(?:万亿|百万|亿|万|千)?元)/g, '')
    .replace(/\\%/g, '%')
    .replace(/\{,\}/g, ',')
    .replace(
      /((?:毛利率|净利率|费用率|占比|市占率|渗透率|负债率|覆盖率)[^。！？；\n]{0,24}?(?:同比|环比|增加|提升|下降|上升|减少|下滑|回落|降低)\s*[+-]?\d+(?:\.\d+)?)\s*pct\b/gi,
      '$1个百分点',
    );
  const counts = sampleScope ? chineseSamples(text) : undefined;
  for (const match of text.matchAll(amountPattern)) {
    const [, prefix = '', value, scale = '', suffix = ''] = match;
    const sample = counts?.get(match.index + match[0].indexOf(value));
    if (sample && !prefix && !scale) {
      tokens.push(sample);
      continue;
    }
    if (!prefix && !suffix && !/^[a-z]/i.test(scale)) continue;
    if (!scale && /^[块片套]$/.test(suffix)) {
      const before = text.slice(0, match.index).trimEnd();
      const after = text.slice(match.index + match[0].length).trimStart();
      if (
        /第$/.test(before) ||
        /^(?:方案|方法|计划|策略|流程|标准|模型|框架|问题|内容|地区|区域)/.test(
          after,
        )
      )
        continue;
    }
    // 个 is also the counter for months, examples, chapters and other
    // prose. Count named business objects and explicit table cells only.
    if (suffix === '个' && !scale) {
      const before = text.slice(0, match.index).trimEnd();
      const after = text.slice(match.index + match[0].length).trimStart();
      if (
        !/^[^,;。|\n\d]{0,14}(?:项目|试点|站点|园区|企业|用户|虚拟电厂|数据中心)/.test(
          after,
        ) &&
        !/(?:项目|试点|站点|园区|企业|用户|虚拟电厂|数据中心)(?:数[量目]?|共计|累计|合计|已达|总计|达到|共|为|达|有|约|:|已投运|已建成)*$/.test(
          before,
        ) &&
        !((!before || before.endsWith('|')) && (!after || /^[|\[]/.test(after)))
      )
        continue;
    }
    const raw = match[0].replace(/[,\s]/g, '');
    const shift = scales[scale.toLowerCase()] ?? 0;
    const energy = !prefix && energyKey(value, scale + suffix);
    if (energy) {
      tokens.push({ label: raw, key: energy });
      continue;
    }
    const label = raw.toLowerCase();
    const left = currencies[prefix.toLowerCase()] ?? prefix.toLowerCase();
    const right = currencies[suffix.toLowerCase()] ?? suffix.toLowerCase();
    const unit =
      left && right && left !== right ? left + '/' + right : left || right;
    // '同比下降 13%' is the negative observation printed as -13% in filings.
    // In “甲和乙产量分别同比下降…%和…%” the same direction
    // applies to both unsigned rates, not to the next independent claim.
    const preceding = text.slice(Math.max(0, match.index - 40), match.index);
    const decline =
      (unit === '%' || unit === '个百分点') &&
      !/^[+-]/.test(value) &&
      (/(?:(?:下降|减少|下滑|降低|回落|下跌|收窄)了?|decreased by|declined by|fell by)\s*$/i.test(
        preceding,
      ) ||
        (unit === '%' &&
          /产量分别(?:同比)?(?:下降|减少)\s*\d+(?:\.\d+)?\s*%\s*[和与及、]\s*$/.test(
            preceding,
          )));
    tokens.push({
      label,
      prefix: text.slice(Math.max(0, match.index - 80), match.index),
      key: amountKey(decline ? '-' + value : value, unit, shift),
      metric: metricBefore(
        text.slice(Math.max(0, match.index - 40), match.index),
      ),
    });
  }
  return tokens;
}

export const tableUnit = new RegExp(
  `^(?:${scalePattern})?(?:美元|港元|欧元|日元|英镑|元|吨|台|辆|件|套|块(?!钱)|片|颗|座|家|户|架|个|个百分点|%|${electrical})$`,
  'i',
);
const tableNumber = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
export function columnUnit(label: string) {
  const unit = label.match(/\((?:单位[: ]*)?([^()]+)\)$/)?.[1] ?? label;
  return tableUnit.test(unit) ? unit : '';
}

function evidenceNumbers(text: string, needsReview: boolean) {
  const found = new Set(numeric(text).map((t) => t.key));
  let headers: string[] = [];
  for (const line of normalize(text).split('\n')) {
    // Never carry units across unrelated paragraphs or excerpt boundaries.
    if (!line.includes('|')) {
      headers = [];
      continue;
    }
    const cells = line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((s) => s.trim());
    const add = (value: string, unit: string) => {
      if (unit && tableNumber.test(value))
        for (const token of numeric(value + unit)) found.add(token.key);
    };
    // A trailing value/unit pair is a data row, never a header for later rows.
    const last = cells.at(-1)!;
    if (
      cells.length >= 3 &&
      tableNumber.test(cells.at(-2)!) &&
      (electricalUnit.test(last) || (needsReview && tableUnit.test(last)))
    ) {
      add(cells.at(-2)!, last);
      headers = [];
      continue;
    }
    if (cells[0] === '表格' || /^续表 \[PDF 第 \d+ 页\] 表头$/.test(cells[0])) {
      headers = [];
      // Extracted PDF rows are self-contained. Never infer currency on a
      // ratio or quantity just because the table has a monetary unit.
      const declaration = cells[1]?.match(
        /^单位:\s*(\S+)(?:\s+币种:\s*(\S+))?$/,
      );
      const [, unit = '', currency = '人民币'] = declaration ?? [];
      const row = cells[declaration ? 2 : 1] ?? '';
      for (const cell of cells.slice(1)) {
        const [label, raw] = cell.split(':');
        if (!raw) continue;
        const explicit = columnUnit(label);
        if (explicit) add(raw.trim(), explicit);
        else if (
          electricalUnit.test(unit) &&
          /电量|充电|放电|功率|装机|容量|负荷|发电|耗电|power|energy|capacity/i.test(
            label + row,
          ) &&
          !/(?<!功)率|占比|同比|增减|增长|增幅|单价|序号|日期|[%/]|change|ratio|margin/i.test(
            label + row,
          )
        )
          add(raw.trim(), unit);
        else if (
          currency === '人民币' &&
          tableUnit.test(unit) &&
          unit.endsWith('元') &&
          !/率|占比|增减|同比|数量|每股|[%/]/.test(label + row) &&
          /金额|限价|收入|利润|净额|现金|资产|负债|成本|费用|账款|余额|销售额/.test(
            label + row,
          )
        )
          add(raw.trim(), unit);
      }
      continue;
    }
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    const units = cells.map(columnUnit);
    if (units.some(Boolean)) headers = units;
    else if (
      headers.length !== cells.length ||
      !cells.some((c) => tableNumber.test(c))
    )
      headers = [];
    else cells.forEach((value, i) => add(value, headers[i]));
  }
  return found;
}
// A figure row has a named series, category, displayed number and unit.
// Bind the labels when they are explicit. Checking presence of a number
// alone would accept a swap between two series in the same chart.
function visualRows(text: string) {
  return normalize(text)
    .split('\n')
    .flatMap((line) => {
      const cells = line.split('|').map((s) => s.trim());
      if (cells.length < 4) return [];
      const [series, category, value, unit] = cells.slice(-4);
      if (
        !series ||
        !category ||
        !tableUnit.test(unit) ||
        !tableNumber.test(value)
      )
        return [];
      return [{ series, category, unit, value }];
    });
}

function checkSeries(
  line: string,
  rows: ReturnType<typeof visualRows>,
  issues: Set<string>,
) {
  if (!rows.length) return;
  const text = normalize(line);
  const candidates = rows.filter(
    (row) => text.includes(row.category) && text.includes(row.series),
  );
  // Several periods or units in a single clause need contextual interpretation.
  if (new Set(candidates.map((c) => c.category)).size !== 1) return;
  for (const { series, category, value, unit } of candidates) {
    if (candidates.filter((c) => c.series === series).length !== 1) continue;
    const start = text.indexOf(series);
    const suffix = text.slice(start + series.length);
    const amount = suffix.match(
      /^\s*(?:为|是|[:=])?\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(?![\d.])/,
    );
    if (!amount) continue;
    const displayed = amount[1];
    const pair = suffix
      .slice(amount[0].length - displayed.length)
      .match(amountPattern)?.[0];
    const key =
      numeric(pair ?? '')[0]?.key ?? numeric(displayed + unit)[0]?.key;
    if (key && key !== numeric(value + unit)[0]?.key)
      issues.add([category, series, displayed].join(' '));
  }
}

// Annual comparisons sometimes put the denomination once at the start
// of the paragraph. Restore it for auditing both bare operands only. No
// declaration can carry into another paragraph, a code block or a table.
function groupedMoney(row: string, unbound: (pair: string) => void) {
  if (row.includes('|') || !/,\d{3}/.test(row)) return row;
  const denominations = (prefix: string) =>
    new Set(
      [
        ...prefix
          .replace(/[\s*]/g, '')
          .matchAll(
            /(?:以|按|单位[:为])(?:人民币)?((?:千|万|百万|亿)?元)(?=列示|列报|计|为单位|[,;:。])/g,
          ),
      ].map((m) => m[1]),
    );
  // "分别为 A 和 B" can omit both units after a paragraph declaration.
  // Reconstruct the suffix for the existing year-pair check. Do not allow
  // removing a unit to turn a rejected financial comparison into plain text.
  row = row.replace(
    /(?:营业收入|营收|(?:扣非)?(?:归母)?净利润|利润总额|经营现金流净额)(?:分别|依次)为\s*[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?\s*[和及与、]\s*[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?=\s*(?:,(?!\d)|[;。\[]|$))/g,
    (pair, index) => {
      const units = denominations(row.slice(0, index));
      if (units.size === 1) return pair + [...units][0];
      unbound(pair);
      return pair;
    },
  );
  return row.replace(
    /(营业收入|营收|(?:扣非)?(?:归母)?净利润|利润总额|经营现金流净额)(?:从|由)((?:19|20)\d{2}年的?)?([+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?)(?:升至|增至|降至|减至|转为)((?:19|20)\d{2}年的?)?([+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?)(?:人民币)?((?:千|万|百万|亿)?元)?(?=[,;。\s\[]|$)/g,
    (pair, metric, from, a, to, b, suffix, index) => {
      const units = denominations(row.slice(0, index));
      if (suffix) units.add(suffix);
      if (units.size !== 1) {
        unbound(pair);
        return pair;
      }
      const [unit] = units;
      // Retain each printed year and bind the metric to both operands.
      return (
        ',' +
        (from ?? '') +
        metric +
        a +
        unit +
        ',' +
        (to ?? '') +
        metric +
        b +
        unit
      );
    },
  );
}

// An explicit two-year order can govern adjacent metric pairs in the
// same claim. Restore only the printed shared denomination, never the
// amount, and never carry the order across another clause or citation.
function annualMoneyPairs(line: string) {
  if (!/(?:分别|依次)为/.test(line)) return line;
  let years: string[] | undefined;
  let last = 0;
  return line.replace(
    /(?:(?<!\d|年[、,和及与])((?:19|20)\d{2}年)\s*[、,和及与]\s*((?:19|20)\d{2}年)的?)?((?:合并)?(?:营业收入|营收|(?:扣非)?(?:归母)?净利润|利润总额|经营现金流净额))(?:分别|依次)为\s*([+-]?[\d,]+(?:\.\d+)?)\s*(?:(?:人民币)?((?:万亿|千|万|百万|亿)?元))?\s*[和及与、]\s*([+-]?[\d,]+(?:\.\d+)?)\s*(?:人民币)?((?:万亿|千|万|百万|亿)?元)(?!\s*[和及与、]\s*[+-]?\d)/g,
    (pair, first, second, metric, a, firstUnit, b, unit, offset) => {
      if (!tableNumber.test(a) || !tableNumber.test(b)) return pair;
      if (first && second) years = [first, second];
      else if (!/^\s*,\s*$/.test(line.slice(last, offset))) years = undefined;
      last = offset + pair.length;
      if (!years)
        return metric + '分别为' + a + (firstUnit ?? unit) + '和' + b + unit;
      return (
        years[0] +
        metric +
        a +
        (firstUnit ?? unit) +
        ',' +
        years[1] +
        metric +
        b +
        unit
      );
    },
  );
}

// Interpret a numeric table cell with its column's unit, never its neighbor's.
function* sentences(
  markdown: string,
  unresolved?: (cell: string) => void,
  unbound?: (pair: string) => void,
  ambiguous?: (issue: string) => void,
) {
  let headers: string[] = [];
  let flows: string[] | undefined;
  let units: string[] = [];
  let changes: string[] = [];
  // Resolve protected spans before splitting sentences. Keep amounts in math
  // visible to the audit, but never promote a subscript or a link to a citation.
  const visible = maskNonProse(markdown);
  const prose = withoutFences(
    markdown.replace(/[［\[]/g, (mark, index) =>
      visible[index] === '[' ? mark : ' ',
    ),
  ).replace(/`+[^`\n]*`+/g, '');
  // NFKC would turn a Chinese web paragraph locator into a Markdown link.
  // Only separate a printed full-width locator after masking genuine links.
  const located = prose.replace(/\]（(?=\s*网页\s*第\s*\d)/g, '] （');
  for (const raw of located.split('\n')) {
    const row = normalize(raw);
    if (row.includes('|')) {
      // “公司｜业务” inside a Markdown cell uses a full-width separator.
      // Resolve actual column boundaries before normalizing its text.
      const cells = (raw.includes('|') ? raw : row)
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((s) => normalize(s.trim()));
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      const horizontal = annualTradeColumns(cells);
      const labels = cells.map((label) =>
        columnUnit(horizontal ? label.replace(/元人民币\)$/, '元)') : label),
      );
      // Bind each percentage to its own printed YoY column. A shared
      // citation at the end of the row cannot make the columns fungible.
      const metrics = cells.map((cell) => {
        const name = cell
          .replace(/[\s*]/g, '')
          .match(
            /^([\p{Script=Han}]{2,32})同比(?:增减|增长|或(?:跨零)?变化)?(?:\(%\))?$/u,
          )?.[1];
        return name && metricBefore(name) ? name : '';
      });
      if (
        horizontal ||
        labels.some(Boolean) ||
        metrics.some(Boolean) ||
        pairedTradeHeaders(cells)
      ) {
        flows = horizontal;
        headers = cells;
        units = labels;
        changes = metrics;
      } else if (units.length === cells.length) {
        const bound = cells.map((cell, i) => {
          // A signed prior-to-current comparison can occupy a single
          // financial column. Keep its metric with both monetary amounts.
          if (changes[i] && /^(?:由|从)(?:上年同期|去年同期|上期)/.test(cell))
            return changes[i] + cell;
          if (
            changes[i] &&
            /^(?:增长|上升|增加|下降|下滑|减少)\s*\d+(?:\.\d+)?%/.test(cell)
          )
            return changes[i] + '同比' + cell;
          if (metricBefore(headers[i]) && /^同比[+-]?\d/.test(cell))
            return headers[i] + cell;
          // Period labels can appear in either order in one cash-flow
          // cell. Bind the first amount here, before the local comparison
          // can inherit the preceding revenue column's metric.
          if (
            (metricBefore(headers[i]) ||
              (changes[i] && /上年同期|去年同期/.test(cell))) &&
            /^(?:上年同期|去年同期|上期|本报告期|本期)(?:为|是|达)?\s*[+-]?\d/.test(
              cell,
            )
          )
            return (changes[i] || headers[i]) + cell;
          // The comparison period can be printed once in a separate
          // column. Do not assume a prior period for an undated transition.
          if (
            metricBefore(headers[i]) === 'operating_cash_flow' &&
            cells.some(
              (s, j) =>
                /^(?:对比期间|比较期)$/.test(headers[j]) &&
                /对上年同期$/.test(s),
            ) &&
            /^由[+-]?[\d,.]+(万?元)转为[+-]?[\d,.]+\1/.test(cell)
          )
            return headers[i] + cell.replace(/^由/, '由上年同期的');
          const amount =
            changes[i] && cell.match(/^\**([+-]?[\d,.]+)(%?)\**\s*(?=\[|$)/);
          if (
            amount &&
            tableNumber.test(amount[1]) &&
            (amount[2] || units[i] === '%')
          )
            return (
              changes[i] +
              '同比' +
              amount[1] +
              '% ' +
              cell.slice(amount[0].length)
            );
          const value = replaceCitations(cell, () => '')
            .replace(/\*/g, '')
            .trim();
          return units[i] && tableNumber.test(value)
            ? cell.replace(value, value + units[i])
            : cell;
        });
        if (flows) {
          const year = replaceCitations(bound[0], () => '').trim();
          if (/^(?:19|20)\d{2}年$/.test(year)) {
            // A per-cell citation takes precedence over the source column.
            // Keep the year but never borrow a sibling cell's direction or citation.
            const shared = headers.at(-1) === '来源' ? bound.pop()! : '';
            yield bound[0] + ' | ' + shared;
            for (let i = 1; i < bound.length; i++) {
              const ref = scanCitations(bound[i]).length ? '' : shared;
              yield year + ' | ' + flows[i] + bound[i] + ' ' + ref;
            }
            continue;
          }
        }
        const table =
          tradeTableRow(headers, bound, unresolved) ??
          volumeTableRows(headers, bound);
        if (table) yield* table;
        else if (
          cells.length > 2 &&
          !changes[0] &&
          !scanCitations(cells[0]).length &&
          cells
            .slice(1)
            .every((cell, i) => changes[i + 1] && scanCitations(cell).length)
        )
          yield* bound.slice(1).map((cell) => bound[0] + ' | ' + cell);
        else yield bound.join(' | ');
        continue;
      } else units = [];
    } else units = [];
    // A sentence-final mark inside a quotation may precede the attribution
    // and citation in the same enclosing sentence. Never cross an ordinary stop.
    const amounts = unbound ? groupedMoney(row, unbound) : row;
    yield* (ambiguous ? bindAnnualOrder(amounts, ambiguous) : amounts).split(
      /(?<=[。！？!?])(?![”’」』"])|(?<!\b(?:p|pp|vs|dr|mr|ms)\.)(?<=\.)\s+(?=[A-Z\d])/i,
    );
  }
}

// Separate adjacent cited clauses. A single citation may still support a list
// of amounts in one clause, and a recognition warning applies to its sentence.
function claims(sentence: string) {
  return sentence.split(/(?<=[\])])\s*[,;、]\s*(?=[^;]*\[\d)/);
}

// Compare only attributed verbatim passages. Short quoted names, slogans
// and paraphrases are not direct quotations.
function compactQuote(value: string) {
  return normalize(value).replace(/[\s*_]/g, '');
}

const unverified =
  /待核|尚未核实|未经核实|未核验|未经验证|unverified|pending verification/i;
// Reference codes are literal keys, including their leading zeroes. Restrict
// this check to requests for file identifiers, not arbitrary prose or dates.
const identifier = /\b[A-Z][A-Z0-9]{0,23}-\d{3,12}\b/g;

type Observation = ClaimContext & {
  segmentNote?: FinancialCell['segmentNote'];
  column?: ReturnType<typeof financialColumn>;
  continued?: boolean;
  scopedAnnual?: boolean | 'quarter';
  annualRow?: string;
  annualRevenue?: NonNullable<ReturnType<typeof annualRevenueCell>>;
  quotedMetric?: string;
  filingYear?: string;
  statistical?: boolean;
  category?: CategoryRate;
  shareOf?: string;
  restated?: FinancialCell['restated'];
  trade?: string;
  rmbRate?: boolean;
  table?: string;
};

// Use the exact row name. If the author supplies a named subject, the
// company name must match the running title. A stock ticker, a nickname,
// or "该指标" cannot establish an additional annual value.
function matchesAnnualQuote(
  context: string,
  item: Observation,
  change: boolean,
) {
  if (!item.issuer || !item.year || /归母|归属|重述|调整/.test(context))
    return false;
  let lead = context.replace(/\*/g, '');
  // "A 2025 annual report, 2024 metric" names two different dates.
  // Bind the document date and owner to the repeated printed heading
  // before checking the observation against the actual year column.
  const heading = lead.match(
    /^(?:据|根据|按)?([\p{L}]{2,30})((?:19|20)\d{2})年(?:年度报告|年报)摘要的?主要指标表(?:列示|显示|披露)?,/u,
  );
  if (heading) {
    if (heading[2] !== item.filingYear || !sameIssuer(heading[1], item.issuer))
      return false;
    lead = heading[1] + lead.slice(heading[0].length);
  }
  const label = lead.match(
    /[“「"]([\p{L}]{2,28})[”」"]((?:同比|较(?:19|20)\d{2}年)?(?:增加|增长|减少|下降)|为|列示为|达到)$/u,
  );
  if (!label || label[1] !== item.quotedMetric) return false;
  const rate = item.column === 'change';
  if (rate !== change || rate !== /增加|增长|减少|下降/.test(label[2]))
    return false;
  const compared = label[2].match(/^较(\d{4})年/);
  if (compared && Number(compared[1]) + 1 !== Number(item.year)) return false;
  const before = lead.slice(0, label.index);
  const stem = item.issuer.replace(
    /(?:股份有限公司|有限责任公司|有限公司)$/,
    '',
  );
  const owner = before
    .replace(
      /^(?:据|根据)?(?:年报)?摘要(?:主要指标表)?(?:另列|列示|显示|披露)?,?/,
      '',
    )
    .replace(/(?:年报)?摘要另列$/, '');
  if (rate && !owner) return true;
  return [item.issuer, stem].some(
    (name) => name.length >= 2 && owner === name + item.year + '年',
  );
}

// “营收和经营现金流净额分别同比增长 X% 和 Y%” is an ordered
// comparison. Carry only the explicit labels to an immediately adjacent
// “其…两项增速” continuation. Dates and references stay in their own claim.
function ratePair(sentence: string) {
  const pair = sentence
    .replace(/[\s*]/g, '')
    .match(
      /(营收|营业收入|经营(?:活动(?:产生的)?)?现金流(?:量)?(?:净额)?)[和与及](营收|营业收入|经营(?:活动(?:产生的)?)?现金流(?:量)?(?:净额)?)分别(?:同比)?(?:增长|增加|为)[+-]?\d+(?:\.\d+)?%[和与及][+-]?\d+(?:\.\d+)?%/,
    );
  if (!pair) return;
  const first = metricBefore(pair[1]);
  const second = metricBefore(pair[2]);
  if (first && second && first !== second) return [first, second];
}

// A three-year summary may print the newest year first and the comparison
// year after the change column. For an ordered list in prose, require all
// years, units and amounts to resolve together in one native row and page.
function matchesAnnualPanel(
  line: string,
  claim: Observation,
  item: Observation,
  index: Map<string, Observation[]>,
) {
  if (!item.metric || !item.year || claim.trade) return false;
  const compact = line.replace(/[\s*]/g, '');
  if (!/(?:依次|分别)为/.test(compact))
    return (
      !!claim.year &&
      claim.metric === item.metric &&
      compatibleScope(claim, item) &&
      (!claim.column || claim.column === item.column)
    );
  const series = compact.match(
    /(?<!\d|年[、,和及与])((?:(?:19|20)\d{2}年[、,和及与]){1,2}(?:19|20)\d{2}年)的?(经营(?:活动(?:产生的)?)?现金流(?:量?净额)?|营业收入|利润总额|归母净利润|归属于上市公司股东的净利润)(?:依次|分别)为/,
  );
  if (
    !series ||
    metricBefore(series[2]) !== item.metric ||
    !compatibleScope({ ...claim, year: undefined }, item)
  )
    return false;
  const years = series[1].match(/\d{4}/g)!;
  const values = compact
    .slice(series.index! + series[0].length)
    .split(/[。;\[]|,(?!\d)/, 1)[0]
    .split(/[、和及与]/);
  if (
    values.length !== years.length ||
    !values.every((v) =>
      /^(?:人民币)?[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:万亿|百万|亿|万|千)?元$/.test(
        v,
      ),
    )
  )
    return false;
  const amounts = numeric(compact);
  if (new Set(years).size !== years.length || years.length !== amounts.length)
    return false;
  return amounts.every(
    ({ key }, i) =>
      key.startsWith('cny:') &&
      index
        .get(key)
        ?.some(
          (cell) =>
            cell.annualRow === item.annualRow &&
            cell.year === years[i] &&
            cell.metric === item.metric &&
            cell.column !== 'change',
        ),
  );
}

// “本报告期” and “年初至报告期末” can share the same dated
// quarterly heading. Check their local qualifiers as well as the dates.
function matchesContinuation(
  claim: Observation,
  item: Observation,
  prefix: string,
) {
  if (!item.metric || !item.window) return false;
  const text = prefix.replace(/\s/g, '');
  // Only elide the metric for an adjacent comparison of the same
  // measure, e.g. a quarterly rate followed by “前三季度累计同比增长…”.
  if (!claim.metric) {
    const pair = text.match(
      /([^,;|]+?)[+-]?\d+(?:\.\d+)?%,(?:前三季度|前九个月|年初至报告期末|第三季度|当季|单季)(?:累计)?同比(?:增长|下降|增加|减少)$/,
    );
    if (!pair || metricBefore(pair[1]) !== item.metric) return false;
  }
  const [from, to] = item.window.split('-').map(Number);
  const clause = text.split(/[,;|、]/).at(-1)!;
  if (/累计|年初至报告期末/.test(clause) && from !== 1) return false;
  if (
    (/单季|当季|本季度/.test(clause) ||
      (to !== 12 && clause.includes('本报告期'))) &&
    to - from !== 2
  )
    return false;
  return true;
}

// The restatement basis can introduce several clauses, while the particular
// quarter or cumulative period belongs to the metric in the current clause.
function matchesRestatement(
  claim: Observation,
  item: Observation,
  prefix: string,
) {
  const text = prefix.replace(/\s/g, '').replace(/(?<=\d),(?=\d{3}\b)/g, '');
  const local = text.split(/[,;、|]/).at(-1)!;
  if (
    !item.restated ||
    !item.issuer ||
    !item.year ||
    !item.window ||
    claim.trade ||
    /(?:重述|调整)前|(?:未|不)(?:按|采用|经)?(?:追溯)?(?:重述|调整)|原口径/.test(
      text,
    )
  )
    return false;
  // An elided metric is valid only for an adjacent current → adjusted
  // comparison → growth sequence whose amounts match this exact native row.
  const pair = text.match(
    /(?:^|[,;、|])([^,;、|]*?(?:营业收入|营收|利润总额))(?:为)?([+-]?\d+\.\d{2})元,(?:上年同期|去年同期)(?:重述|调整)后(?:为)?(?:([+-]?\d+\.\d{2})元,(?:(?:重述|调整)后口径)?同比(?:增长|下降))?$/,
  );
  if (
    pair &&
    (pair[2] !== item.restated.current ||
      (pair[3] && pair[3] !== item.restated.prior))
  )
    return false;
  // “营收较调整后的上年同期增长” inserts the basis between the
  // metric and the change verb. Require the complete comparator here.
  const adjusted = local.match(
    /^(.+?)(?:较|比)(?:重述|调整)后的?(?:上年|去年)同期(?:增长|下降|增加|减少)$/,
  );
  const subject = pair?.[1] ?? adjusted?.[1];
  if ((subject ? metricBefore(subject) : claim.metric) !== item.metric)
    return false;
  if (item.column === 'current') {
    if (claim.column && claim.column !== 'current') return false;
  } else if (item.column === 'prior') {
    if (
      claim.column !== 'prior' ||
      !/(?:上年同期|去年同期)(?:重述|调整)后/.test(local)
    )
      return false;
  } else if (
    claim.column !== 'change' ||
    (!adjusted && !/(?:同比|比上年同期)/.test(local)) ||
    !/(?:重述后|调整后|经(?:追溯)?(?:重述|调整)|按重述口径|(?:^|[,;|])按(?:人民币)?(?:合并)?(?:报表的?)?重述同期口径,)/.test(
      text,
    )
  )
    return false;
  // A separately stated period in the opening qualification still applies.
  // Do not inherit a different metric's period across a prior percentage.
  const window = claimContext(text.split('%').at(-1)!).window;
  const quarter = /当季|单季|本报告期/.test(pair?.[1] ?? local);
  const cumulative = /累计|年初至报告期末/.test(pair?.[1] ?? local);
  if (!window && !quarter && !cumulative) return false;
  const [start, end] = item.window.split('-').map(Number);
  if (
    (quarter && (cumulative || end - start !== 2)) ||
    (cumulative && start !== 1)
  )
    return false;
  return compatibleScope({ ...claim, window }, item);
}

// Bind the direction and measure to their own change rate. In a paired
// comparison the two rates follow the same order as the two observations.
function tradeMeasure(prefix: string, label: string) {
  // A Markdown row often labels the flow once, followed by separate cells
  // for quantity and value. Keep the flow but use only the current cell's
  // measure, so a percentage cannot borrow the other column's unit.
  const clause = prefix.replace(/\s/g, '').split(';').at(-1)!;
  const flow = [...clause.matchAll(/进出口|进口|出口/g)].at(-1);
  if (!flow || flow[0] === '进出口') return;
  const tail = clause
    .slice(flow.index! + flow[0].length)
    .split('|')
    .at(-1)!;
  const pair = tail.match(
    /(?:个|块|台|件|片|吨|辆)[、,](?:金额|总额|货值)[^%]*分别(?:同比)?(?:增长|下降|增加|减少|为)?([+-]?[\d.]+%[和与及、])?$/,
  );
  if (pair) return flow[0] + (pair[1] ? '金额' : '数量');
  const kind = [
    ...tail.matchAll(
      /金额|总额|额|货值|数量|量|(?:千|万|亿)(?:块|个|台|件|片|吨|辆)|(?:美|港|欧)?元/g,
    ),
  ].at(-1)?.[0];
  if (kind) return flow[0] + (/[额值元]$/.test(kind) ? '金额' : '数量');
  if (/元$/.test(label)) return flow[0] + '金额';
  if (/[个块台件片吨辆]$/.test(label)) return flow[0] + '数量';
}

// Distinguish the period columns even when the prose gives no calendar
// year. In "本期毛利率为…，上年同期为…" only the second value is prior.
function observation(
  scope: ClaimContext,
  strict: boolean,
  token: ReturnType<typeof numeric>[number],
): Observation {
  const { prefix, metric } = token;
  if (!strict || !prefix) return { ...scope, metric };
  const localClaim = localScope(scope, prefix);
  const monthly = monthlyTradeComparison(prefix, token.label);
  const trade = monthly?.trade ?? tradeMeasure(prefix, token.label);
  if (trade)
    localClaim.window =
      statisticalWindow(monthly?.before ?? prefix) ?? localClaim.window;
  const clauses = prefix.replace(/(?<=\d),(?=\d{3}\b)/g, '').split(/[,;、|]/);
  const local = clauses.at(-1)!.replace(/\s/g, '');
  // In "销量由上年同期的…万片增至…万片" the prior marker modifies only
  // the first value. Filings may insert a growth rate before the endpoint.
  const transition = local.match(
    /^(.*)(?:由|从)(?:上年同期|去年同期|上期)的?(?:人民币)?[+-]?\d+(?:\.\d+)?(?:%|(?:百万|亿|万|千)?(?:元|吨|台|辆|件|套|块|片|颗|架))(?:(?:上升|下降|增长|增加|减少|升|降|增|减)(?:[\d.]+%)?至|变为|转为)(?:本期的?)?$/,
  );
  const change =
    /(?:%|个百分点)$/.test(token.label) &&
    /(?:增长|下降|减少|下滑|上升|增加|提升|提高|变动|增减|同比)(?:了|为|约)?$/.test(
      local,
    );
  let column: Observation['column'];
  if (change) column = 'change';
  else if (transition) column = 'current';
  else if (/(?:上年|去年)同[期季]|上期/.test(local)) column = 'prior';
  else if (
    /本报告期|本期|当期/.test(local) ||
    (!localClaim.year && /^同期/.test(local))
  )
    column = 'current';
  const previous = clauses.at(-2);
  const paired =
    previous &&
    (/^(?:(?:上年|去年)同[期季]|上期|本期|本报告期)(?:为|是|达)?$/.test(
      local,
    ) ||
      (change && /^(?:同比|较上年)/.test(local)));
  if (column === 'prior' && localClaim.year) {
    localClaim.year = String(Number(localClaim.year) - 1);
    // "本年三季度…，高于二季度的…及上年同期的…" compares against the
    // explicitly dated base quarter, not the intervening comparator.
    if (physicalUnit.test(token.label) && /上年同期|去年同期/.test(local)) {
      const base = prefix.match(/(?:19|20)\d{2}年\s*第?[一二三四]季度/g);
      if (base?.length === 1) localClaim.window = claimContext(base[0]).window;
    }
  }
  return {
    ...localClaim,
    trade,
    rmbRate:
      !!trade && /人民币金额同比(?:增长|增减|增速|增长率)?\**$/.test(local),
    column,
    metric:
      metric ??
      (transition && metricBefore(transition[1])) ??
      (paired ? numeric(previous).at(-1)?.metric : commercialMetric(prefix)),
  };
}

// A native PDF may wrap anywhere inside a metric, or directly between its
// label and amount. Recognize a closed list of contiguous label–amount pairs,
// never a whole paragraph. One soft wrap is allowed at each word boundary,
// but a blank line, table cell, citation, or sentence boundary stops it.
const softWrap = String.raw`[ \t]*(?:\n[ \t]*)?`;
const proseMetrics = [
  '归属于上市公司股东的净利润',
  '归属于母公司股东的净利润',
  '归母净利润',
  '营业收入',
  '利润总额',
  '经营活动产生的现金流量净额',
  '经营活动所得现金流量净额',
  '经营活动现金流量净额',
  '经营性现金净流入',
  '经营现金流',
]
  .map((label) => [...label].join(softWrap))
  .join('|');
const proseAmount = new RegExp(
  '(?:' +
    proseMetrics +
    ')' +
    softWrap +
    '(?:(?:为|达|达到|约)' +
    softWrap +
    ')?' +
    '(?:人民币' +
    softWrap +
    ')?' +
    String.raw`[+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?[ \t]*(?:万亿|亿|百万|万|千)?元(?=[，。；、,;\s]|$)`,
  'g',
);

// Canonical forms only enter the observation index, never quotations, source
// text, or the set of supported numbers. Keep the rate with its own metric.
function financialProse(text: string) {
  // A filing may state the reporting period in a section lead and then
  // print a growth figure on the next line. Require agreement with the
  // native filing heading. Cross at most one undated numbered subheading.
  const lines = text.split('\n');
  const title = normalize(lines[0]).replace(/\s/g, '');
  const report = reportPeriod(title);
  if (report && claimContext(title).issuer) {
    const date = report.year + (report.firstHalf ? '年上半年' : '年全年');
    for (const [i, line] of lines.entries()) {
      const lead = normalize(line)
        .replace(/\s/g, '')
        .match(
          /^(?:现将)?((?:19|20)\d{2}年(?:上半年|全年))(?:公司|本集团)?(?:经营|业务|财务)情况(?:总结|概述|分析)?(?:如下)?:$/,
        );
      if (lead?.[1] !== date) continue;
      let next = i + 1;
      if (
        /^\([一二三四五六七八九十]+\)[^。\d%]{1,80}$/.test(
          normalize(lines[next] ?? ''),
        )
      )
        next++;
      const row = lines[next]?.replace(/\s/g, '');
      if (
        row &&
        /^(?:公司|本集团)[\p{L}]{0,24}(?:营收|收入|利润|销量|产量)同比(?:大幅|小幅)?(?:增长|下降|上升|减少|增加)[+-]?\d+(?:\.\d+)?%/u.test(
          row,
        )
      )
        lines[next] = date + lines[next];
    }
    text = lines.join('\n');
  }
  return text
    .replace(proseAmount, (pair) =>
      pair
        .replace(/\s/g, '')
        .replace('经营活动所得现金流量净额', '经营活动现金流量净额'),
    )
    .replace(
      /元[ \t]*[,，][ \t]*(?:\n[ \t]*)?(比上年同期|较上年同期|同比)(?=增长|上升|下降|减少|增加)/g,
      (_, basis: string) =>
        '元，' + (basis === '比上年同期' ? '较上年同期' : basis),
    );
}

// Preserve unambiguous associations within a sentence even if the same
// excerpt includes other years, amounts or metrics.
function observations(text: string, strict: boolean, article: boolean) {
  const index = new Map<string, Observation[]>();
  const phrases = [...sentences(text)];
  let detail: CategoryRate | undefined;
  for (const [i, sentence] of phrases.entries()) {
    const pair =
      strict && article
        ? categoryRatePair(sentence, phrases[i + 1])
        : undefined;
    let category = pair?.total ?? detail;
    detail = pair?.detail;
    const scope = strict ? claimContext(sentence) : {};
    for (const token of numeric(sentence)) {
      const rows = index.get(token.key) ?? [];
      const item = observation(scope, strict, token);
      if (
        category &&
        token.label.endsWith('%') &&
        /同比(?:增长|下降|增加|减少)$/.test(token.prefix?.trimEnd() ?? '')
      ) {
        item.category = category;
        item.statistical = true;
        item.year = category.year;
        item.window = category.window;
        category = undefined;
      }
      // A lead may mention a prior year only AFTER the current growth
      // figure. It cannot supply the current period in a dated comparison.
      if (
        item.trade &&
        !claimContext(token.prefix ?? '').year &&
        /(?:已超|高于|低于|不及)(?:过)?(?:19|20)\d\d年全年/.test(sentence)
      )
        item.year = undefined;
      rows.push(item);
      index.set(token.key, rows);
    }
  }
  return index;
}

// A quantity row named “晶圆” can coexist with “集成电路晶圆制造代工”
// in one filing. Match the full foundry label before the shorter product.
const segmentContext = (value: string) =>
  normalize(value)
    .replace(/\s/g, '')
    .toLowerCase()
    .replace(/(?<=\d)毫米/g, 'mm')
    .replace(/(?:集成电路)?晶圆(?:制造)?代工/g, '晶圆代工');
const segmentKey = (value: string) =>
  segmentContext(value).replace(/^(.{2,})业务$/, '$1');

// In “甲和乙销量分别增长…%和…%” keep the named order for both
// observations. Resolve only explicit two-item comparisons in one clause.
function pairedProduct(context: string, names: string[]) {
  const pair = context.match(
    /([^,;|、]+?)(?:和|与|及|、)([^,;|、]+?)(?:销量|销售量|产量|生产量|库存量)分别(?:同比)?(?:增长|增加|下降|减少|为)(?:[+-]?\d+(?:\.\d+)?%(?:和|与|及|、))?$/,
  );
  if (!pair) return;
  const left = names.filter((n) => pair[1].endsWith(n));
  if (left.length !== 1 || !names.includes(pair[2])) return;
  return /%(?:和|与|及|、)$/.test(context) ? pair[2] : left[0];
}

export function createNumberAudit(
  sources: Chunk[],
  query: string,
  strict = false,
) {
  const listedNames = new Map<string, string>();
  const checkCodes =
    strict &&
    sources.some((source) => source.metadata.fileId) &&
    /编号|批次|序列号|交付码|项目代码|\b(?:identifier|batch|serial|project code|delivery code)\b/i.test(
      query,
    );
  const numbers = sources.map((source) => {
    const parts = evidencePassages(source);
    // Some older uploads have only a document-level review flag. Where
    // passage markers exist, preserve the verified native portions.
    if (
      source.metadata.method === 'ocr' ||
      (source.metadata.unverified && !parts.some((p) => p.needsReview))
    )
      for (const part of parts) part.needsReview = true;
    const cells = financialCells(source, 'audit');
    if (strict)
      for (const cell of cells) {
        if (!cell.issuer || !cell.listedName) continue;
        const prior = listedNames.get(cell.issuer);
        listedNames.set(
          cell.issuer,
          prior !== undefined && prior !== cell.listedName
            ? ''
            : cell.listedName,
        );
      }
    // A comparison may use the stock abbreviation instead of the full
    // issuer. Bind only names printed beside a code on a native cover.
    const cover = parts[0];
    if (
      strict &&
      cover?.page === 1 &&
      !cover.needsReview &&
      source.metadata.method !== 'vision' &&
      !source.metadata.unverified
    ) {
      const name = normalize(cover.text).match(
        /^(?:证券|公司)代码:\s*\d{6}[ \t]+(?:证券|公司)简称:\s*([\p{L}\d]{2,12})(?=\s|$)/mu,
      )?.[1];
      const issuer = claimContext(cover.text.split('\n', 1)[0]).issuer;
      if (name && issuer && cells.some((c) => c.issuer === issuer)) {
        const prior = listedNames.get(issuer);
        listedNames.set(
          issuer,
          prior !== undefined && prior !== name ? '' : name,
        );
      }
    }
    if (source.metadata.evidenceType === 'excerpt')
      cells.push(...parts.flatMap(quarterlyQuantities));
    const statistics = parts.map((part) => [
      ...statisticalCells(part),
      ...annualBulletinCells(part),
    ]);
    if (!source.metadata.unverified && source.metadata.method !== 'vision')
      cells.push(...corroboratedFlows(parts, cells));
    // A cover and its statements can be cited through separate excerpts.
    // Never infer the issuer from a file name, a URL or a mixed-issuer file.
    const issuers = new Set(
      cells.flatMap((cell) => (cell.issuer ? [cell.issuer] : [])),
    );
    const filingIssuer =
      strict &&
      !source.metadata.unverified &&
      source.metadata.method !== 'vision' &&
      issuers.size === 1
        ? [...issuers][0]
        : undefined;
    const segments = [
      ...new Set(
        [...cells, ...statistics.flat()].flatMap((c) =>
          c.segment ? [segmentKey(c.segment)] : [],
        ),
      ),
    ];
    const trustedWeb =
      strict &&
      source.metadata.evidenceType === 'excerpt' &&
      !source.metadata.unverified &&
      !source.metadata.page &&
      !source.metadata.fileId;
    const receipts = trustedWeb
      ? parts.map((part) => annualRevenueCell(part, parts))
      : [];
    // An explicit date on a trade release can contradict a claimed year.
    // Publication metadata alone never supplies an observation year.
    const tradeYears = new Set(
      trustedWeb
        ? parts.flatMap((part) =>
            part.needsReview
              ? []
              : [
                  ...part.text.matchAll(
                    /((?:19|20)\d{2})年(?:1[0-2]|[1-9])月[^。；\n]{0,48}(?:进口|出口)(?:金额|数量)/g,
                  ),
                ].map((m) => m[1]),
          )
        : [],
    );
    // A second occurrence in prose or a regional grid on the same page
    // cannot turn the reported monthly figure into the cumulative one.
    const receiptPeriods = new Map<string, string>();
    for (const item of receipts)
      if (item) {
        for (const [value, window] of [
          [item.value, '1-12'],
          [item.monthValue, '12-12'],
        ]) {
          const key = numeric(value + item.unit)[0]?.key;
          if (key) receiptPeriods.set(key, item.year + window);
        }
      }
    return parts.map(({ text, page, needsReview }, partIndex) => {
      const local = cells.filter((c) => c.partIndex === partIndex);
      // Bind metrics and years to their own columns, never to the entire row.
      const tableRows = new Set(local.map((c) => c.row));
      // A damaged or incomplete share panel cannot become stronger evidence
      // than a complete one by falling back to a bag of undated percentages.
      if (
        strict &&
        page &&
        !needsReview &&
        /收入分析\s*以[\p{L}]{2,12}分类/u.test(text)
      ) {
        for (const line of text.split('\n'))
          if (
            /^[\p{L}\d·-]{2,24}(?:\s+\d{1,3}(?:\.\d+)?%){2,4}$/u.test(
              normalize(line.trim()),
            )
          )
            tableRows.add(line.trim());
      }
      // A reconstructed copy can truncate a wrapped metric. If the native
      // row supplies all three cells on this page, use its dated contexts.
      if (strict && page && text.includes('表格 |')) {
        for (const line of text.split('\n')) {
          const pair = normalize(line).match(
            /^表格 \| .+ \| 本报告期:([\d,.-]+) \| 上年同期:([\d,.-]+) \| 同期增减\(%\):([\d,.-]+)$/,
          );
          if (
            pair &&
            cells.some(
              (c) =>
                parts[c.partIndex]?.page === page &&
                c.period &&
                c.issuer &&
                c.unit === '%' &&
                c.value === pair[3] &&
                c.row
                  .trim()
                  .split(/\s{2,}|\t+/)
                  .slice(-3)
                  .join('|') === pair.slice(1).join('|'),
            )
          )
            tableRows.add(line.trim());
        }
      }
      // The compact portal copy may contain many rows on a single line.
      // A validated subrow must not also supply unscoped percentages or
      // spurious suffixes through the ordinary narrative number scanner.
      let narrative = strict
        ? text
            .split('\n')
            .map((line) => (annualTableLine(line) ? '' : line))
            .join('\n')
        : text;
      for (const row of new Set(
        local.filter((c) => c.packedAnnual).map((c) => c.row),
      )) {
        narrative = narrative.replaceAll(row, '\n');
      }
      const prose = narrative
        .split('\n')
        .map((line) => (tableRows.has(line.trim()) ? '' : line))
        .join('\n');
      const native =
        (page ?? source.metadata.page) && !needsReview
          ? prose
              .replace(
                /(\d)[ \t]*\n[ \t]*((?:万亿|百万|亿|万|千)?(?:元|片|吨|台|辆|件|套|块|颗|架))(?=[，。；、,;\s]|$)/g,
                '$1$2',
              )
              .replace(
                /(\d)[ \t]*(万亿|亿|万|千)[ \t]*\n[ \t]*元(?=[，。；、,;\s]|$)/g,
                '$1$2元',
              )
          : prose;
      const keys = evidenceNumbers(native, needsReview);
      if (
        strict &&
        !needsReview &&
        !source.metadata.unverified &&
        source.metadata.evidenceType === 'excerpt'
      )
        for (const key of studyCounts(native)) keys.add(key);
      const index = observations(
        strict && !needsReview
          ? (page ?? source.metadata.page)
            ? financialProse(native)
            : tradeNarrative(native)
          : native,
        strict,
        !page &&
          !source.metadata.page &&
          !needsReview &&
          !source.metadata.fileId &&
          source.metadata.evidenceType === 'excerpt',
      );
      const receipt = receipts[partIndex];
      if (receipt) {
        const key = numeric(receipt.value + receipt.unit)[0]?.key;
        if (key) {
          keys.add(key);
          index.set(key, [
            ...(index.get(key) ?? []),
            { annualRevenue: receipt },
          ]);
        }
      }
      const reported = trustedWeb
        ? continuedAnnualRate(parts, partIndex)
        : undefined;
      if (reported) {
        // The year columns and the growth column were verified together.
        // Keep the printed label intact, including any omitted qualifiers.
        for (const entry of reported.amounts) {
          const key = numeric(entry.value)[0]?.key;
          if (!key) continue;
          keys.add(key);
          index.set(key, [
            ...(index.get(key) ?? []),
            {
              year: entry.year,
              issuer: reported.issuer,
              quotedMetric: reported.metric,
              filingYear: reported.year,
              window: '1-12',
            },
          ]);
        }
        const key = numeric(reported.value + '%')[0]?.key;
        if (key) {
          keys.add(key);
          index.set(key, [
            ...(index.get(key) ?? []),
            {
              year: reported.year,
              issuer: reported.issuer,
              quotedMetric: reported.metric,
              filingYear: reported.year,
              column: 'change',
              window: '1-12',
            },
          ]);
        }
      }
      for (const cell of statistics[partIndex]) {
        if (!tableUnit.test(cell.unit)) continue;
        const key = numeric(cell.value + cell.unit)[0]?.key;
        if (!key) continue;
        keys.add(key);
        const contexts = index.get(key) ?? [];
        contexts.push({
          statistical: true,
          ...('metric' in cell &&
            typeof cell.metric === 'string' &&
            (cell.metric === 'output'
              ? { metric: cell.metric }
              : {
                  trade: cell.metric,
                  // annualBulletinCells accepts only the 金额(亿元) column.
                  rmbRate: cell.change && cell.metric.endsWith('金额'),
                  table:
                    'table' in cell && typeof cell.table === 'string'
                      ? cell.table
                      : undefined,
                })),
          year: cell.year,
          window: cell.window,
          column: cell.change ? 'change' : 'current',
          segment: segmentKey(cell.segment),
        });
        index.set(key, contexts);
      }
      for (const cell of local) {
        const key = numeric(cell.value + cell.unit)[0]?.key;
        if (!key) continue;
        keys.add(key);
        const contexts = index.get(key) ?? [];
        contexts.push({
          year: cell.year,
          issuer: cell.issuer,
          shareOf: cell.shareOf,
          segmentNote: cell.segmentNote,
          scopedAnnual:
            (cell.listedName || cell.annualSummary) &&
            /^第[一二三四]季度$/.test(cell.label)
              ? 'quarter'
              : cell.packedAnnual ||
                cell.typedAnnual ||
                cell.annualSummary ||
                !!cell.listedName,
          annualRow: cell.annualPanel
            ? cell.tableId + '|' + cell.row
            : undefined,
          continued: cell.continued,
          restated: cell.restated,
          column:
            cell.segment &&
            (cell.metric.endsWith('同比增长') || cell.unit === '个百分点')
              ? 'change'
              : financialColumn(cell.label),
          window: financialWindow(cell.label, cell.period),
          metric: metricBefore(cell.metric),
          segment: cell.segment && segmentKey(cell.segment),
        });
        index.set(key, contexts);
      }
      return {
        page: page ?? source.metadata.page,
        // A '同表' continuation carries its header for context. The
        // header paragraph alone does not contain the row's amounts.
        webParagraphs: webParagraphs(parts[partIndex].content),
        tradeYears,
        filingIssuer,
        receiptPeriods,
        volumes: trustedWeb ? annualVolumeRows(parts[partIndex]) : [],
        codes: checkCodes
          ? new Set(normalize(text).match(identifier))
          : undefined,
        needsReview,
        quote: strict ? compactQuote(text) : '',
        keys,
        observations: index,
        segments,
        rows: needsReview ? visualRows(text) : [],
      };
    });
  });
  const aliases = [...new Set(listedNames.values())].filter(Boolean);
  const supplied = new Set(numeric(query).map((t) => t.key));
  return (text: string, diagnostics?: string[]) => {
    const issues = new Set<string>();
    const prose = checkCodes
      ? text.replace(/`([A-Z][A-Z0-9]{0,23}-\d{3,12})`/g, '$1')
      : text;
    const unresolved = (cell: string) => {
      if (!strict) return;
      const issue = '无法核验贸易表的数值与单位 ' + cell.slice(0, 120);
      issues.add(issue);
      if (diagnostics && diagnostics.length < 24) diagnostics.push(issue);
    };
    let previousPair: ReturnType<typeof ratePair>;
    const unbound = (pair: string) => {
      const issue = '财务金额缺少可核验的单位 ' + pair.slice(0, 120);
      issues.add(issue);
      if (diagnostics && diagnostics.length < 24) diagnostics.push(issue);
    };
    for (const sentence of sentences(
      prose,
      unresolved,
      strict ? unbound : undefined,
      strict ? (issue) => issues.add(issue) : undefined,
    )) {
      const disclosed = unverified.test(sentence);
      const continuation = previousPair;
      previousPair = undefined;
      for (const line of claims(sentence)) {
        if (strict) {
          for (const [range] of line.matchAll(
            /\[\s*\d+\s*[-–—至~]\s*\d+\s*\]/g,
          ))
            issues.add(range);
        }
        const citations = scanCitations(line);
        const refs = citations.flatMap(({ ids, pages }) => {
          return ids.flatMap((id) => {
            const index = id - 1;
            const parts = numbers[index];
            const label = '[' + id + ']';
            if (
              !parts?.length ||
              (strict && sources[index].metadata.evidenceType === 'snippet')
            ) {
              issues.add(label);
              return [];
            }
            if (!pages.length) {
              if (strict && parts.some((part) => part.page))
                issues.add(label + ' missing PDF page');
              const requested =
                strict &&
                webScope(
                  line,
                  citations.filter((c) => c.ids.includes(id)),
                );
              if (requested) {
                if (
                  !requested.length ||
                  requested.some(
                    (n) => !parts.some((p) => p.webParagraphs.includes(n)),
                  )
                )
                  issues.add(label + ' 网页段号不符');
                return parts.filter((p) =>
                  requested.includes(p.webParagraphs.at(-1) ?? -1),
                );
              }
              return parts;
            }
            return pages.flatMap((page) => {
              const located = parts.filter((part) => part.page === page);
              if (!located.length) issues.add(label + ' p.' + page);
              return located;
            });
          });
        });
        if (
          strict &&
          refs.length &&
          refs.every((r) => r.needsReview) &&
          !disclosed
        )
          issues.add('unverified transcription');
        if (strict) {
          for (const [, raw] of line.matchAll(
            /(?:原文(?:为|称|写道|指出)?|逐字引用|原话是)[: ]*[“「"]([^”」"\n]{18,500})[”」"]/g,
          )) {
            const quote = compactQuote(raw);
            if (!refs.some((ref) => ref.quote.includes(quote)))
              issues.add('引文未匹配原文：' + quote.slice(0, 64));
          }
        }
        if (checkCodes) {
          for (const code of line.match(identifier) ?? [])
            if (!refs.some((ref) => ref.codes?.has(code))) issues.add(code);
        }
        const modeled =
          /假设|情景|测算|推算|推演|敏感性|按.+计算|scenario|assum|derived/i.test(
            line,
          );
        const hypothesis =
          /假设|假定|assum(?:e|ing|ption)/i.test(line) &&
          !/实绩|实际|披露|已达|historical|reported|actual/i.test(line);
        checkSeries(
          line,
          refs.flatMap((part) => part.rows),
          issues,
        );
        const scope = strict ? claimContext(line) : {};
        const namedAnnualAmount = strict ? annualAmountIssuer(line) : undefined;
        // A direct attribution must match the same filing on native tables
        // and on archived tables whose column separators were lost.
        const owners = strict
          ? [annualIssuer(line), namedAnnualAmount].filter(
              (v): v is string => !!v,
            )
          : [];
        const ownerMatches = (issuer: string) =>
          owners.every(
            (owner) =>
              sameIssuer(owner, issuer) || listedNames.get(issuer) === owner,
          );
        previousPair =
          strict && line.includes('分别') ? ratePair(line) : undefined;
        const ordered =
          previousPair ??
          (continuation &&
          /^\s*其(?:\d{4}年)?\d{1,2}[-—至]\d{1,2}月两项增速分别为/.test(line)
            ? continuation
            : undefined);
        const product = strict ? volumeRowProduct(line) : undefined;
        const rowCompany =
          strict && !scope.issuer && /经营(?:活动(?:产生的)?)?现金流/.test(line)
            ? line.match(
                /^\s*\|?\s*([\p{L}\d]{2,12})\s*(?:\|\s*(?:19|20)\d{2}年(?:[^|]*对上年同期|\d{1,2}[-—至]\d{1,2}月|全年|上半年|第?[一二三四]季度)|,\s*(?:19|20)\d{2}年\d{1,2}[-—至]\d{1,2}月)\s*\|/u,
              )?.[1]
            : undefined;
        const named = !scope.issuer
          ? aliases.filter((name) => line.includes(name))
          : [];
        const movement =
          strict && /(?:增至|升至|降至|减至)/.test(line)
            ? annualVolumeChange(
                line,
                refs.flatMap((part) => part.volumes),
              )
            : undefined;
        const sampleScope =
          strict &&
          /研究|试点|试验|实验|样本|调查|参试|对照|比较(?:组|企业|公司|机构|组织)|干预|\d\s*(?:名|位)\s*(?:员工|雇员|职工)/.test(
            line,
          );
        const region =
          sampleScope &&
          line
            .trim()
            .match(
              /^([\p{Script=Han}]{1,4}国)(?:报道|试点|研究|试验|实验)/u,
            )?.[1];
        const amounts = numeric(
          strict ? annualMoneyPairs(line) : line,
          sampleScope,
        );
        for (const [tokenIndex, token] of amounts.entries()) {
          const { label, key, prefix } = token;
          const claim = observation(scope, strict, token);
          if (movement && amounts.length === 3)
            claim.year = tokenIndex ? movement.year : movement.from;
          const position =
            ordered &&
            label.endsWith('%') &&
            prefix
              ?.replace(/[\s*]/g, '')
              .match(
                /分别(?:同比)?(?:增长|增加|为)([+-]?\d+(?:\.\d+)?%[和与及])?$/,
              );
          if (ordered && position) {
            claim.metric = ordered[position[1] ? 1 : 0];
            claim.column = 'change';
          }
          const company =
            rowCompany ??
            (named.length === 1 && prefix?.includes(named[0])
              ? named[0]
              : undefined);
          const listed = company && aliases.includes(company);
          // A repeated percentage in unrelated prose cannot override a
          // dated commodity row or a dated trade passage in the same citation.
          const tradeRows = claim.trade
            ? refs
                .flatMap((ref) => ref.observations.get(key) ?? [])
                .filter((item) => item.trade)
            : [];
          const datedTrade = tradeRows.some((row) => row.year && row.window);
          const support = refs.filter((part) => {
            if (movement && !movement.valid) return false;
            if (
              claim.trade &&
              claim.year &&
              part.tradeYears.size === 1 &&
              !part.tradeYears.has(claim.year) &&
              !part.observations.get(key)?.some((o) => o.year === claim.year)
            )
              return false;
            if (
              !part.keys.has(key) &&
              !(region && part.keys.has(key + ':' + region))
            )
              return false;
            if (part.filingIssuer && !ownerMatches(part.filingIssuer))
              return false;
            if (company && part.filingIssuer) {
              const name = listedNames.get(part.filingIssuer);
              if ((listed || name) && name !== company) return false;
            }
            const observations = part.observations.get(key);
            if (claim.rmbRate && !observations) return false;
            const context = segmentContext(prefix ?? '');
            const receiptPeriod = part.receiptPeriods.get(key);
            if (receiptPeriod && /收入/.test(context)) {
              const lead = context.split(';').at(-1)!;
              const year = claimContext(lead).year;
              const window =
                statisticalWindow(lead) ?? (year ? '1-12' : undefined);
              if (
                (year && !receiptPeriod.startsWith(year + '年')) ||
                (window && !receiptPeriod.endsWith('年' + window))
              )
                return false;
            }
            if (product)
              return observations?.some(
                (item) =>
                  item.segment === segmentKey(product) &&
                  !!claim.year &&
                  !!item.year &&
                  !!item.metric &&
                  item.metric === claim.metric &&
                  (!claim.column || item.column === claim.column) &&
                  compatibleScope(claim, item),
              );
            // Resolve overlapping product names by the last complete label,
            // preferring the longer one when two end at the same position.
            let segment = '',
              last = -1;
            for (const name of part.segments) {
              const start = context.lastIndexOf(name);
              const end = start + name.length;
              if (
                start < 0 ||
                end < last ||
                (end === last && segment.length >= name.length)
              )
                continue;
              segment = name;
              last = end;
            }
            segment = pairedProduct(context, part.segments) ?? segment;
            return (
              !observations ||
              observations.some((item) => {
                if (item.segmentNote)
                  return matchesSegmentNote(prefix ?? '', item);
                return item.scopedAnnual && strict
                  ? !!item.issuer &&
                      !!item.metric &&
                      ownerMatches(item.issuer) &&
                      compatibleScope(claim, item) &&
                      !/(?:分部|子公司|母公司单体|单体报表|主营业务|调整后口径|重述后|重述前|上半年|下半年)/.test(
                        line,
                      ) &&
                      (item.scopedAnnual === 'quarter'
                        ? !!claim.window && item.window === claim.window
                        : !/季度/.test(line)) &&
                      (item.column === 'change'
                        ? /%$/.test(label) &&
                          (claim.column === 'change' ||
                            /(?:增长|下降|增速|增幅|同比|降幅)/.test(line)) &&
                          (claim.metric ??
                            metricBefore(
                              context.replace(
                                /(?:的|仅|增长|下降|增幅|增速|降幅)+$/,
                                '',
                              ),
                            )) === item.metric
                        : !!claim.year &&
                          claim.metric === item.metric &&
                          claim.column !== 'change')
                  : item.annualRevenue
                    ? matchesAnnualRevenue(context, item.annualRevenue)
                    : strict && item.annualRow
                      ? matchesAnnualPanel(line, claim, item, part.observations)
                      : strict && item.restated
                        ? matchesRestatement(claim, item, prefix ?? '')
                        : compatibleScope(
                            strict && item.statistical
                              ? {
                                  ...claim,
                                  window:
                                    statisticalWindow(context) ??
                                    (line.includes(';') &&
                                    claimContext(context).year
                                      ? undefined
                                      : claim.window),
                                }
                              : claim,
                            item,
                          ) &&
                          (!claim.column ||
                            !item.column ||
                            claim.column === item.column) &&
                          (!claim.metric ||
                            !item.metric ||
                            item.metric === claim.metric) &&
                          (!claim.rmbRate || item.rmbRate) &&
                          (!item.quotedMetric ||
                            matchesAnnualQuote(
                              context,
                              item,
                              claim.column === 'change',
                            )) &&
                          (!item.category ||
                            matchesCategoryRate(context, item.category)) &&
                          (!strict ||
                            !item.shareOf ||
                            (segment === item.segment &&
                              !claim.metric &&
                              claim.column !== 'change' &&
                              /占|权重/.test(context) &&
                              (!context.includes('收入') ||
                                context.includes(item.shareOf)))) &&
                          (!company ||
                            !item.issuer ||
                            (!listed && !listedNames.get(item.issuer)) ||
                            listedNames.get(item.issuer) === company) &&
                          (!strict ||
                            !item.continued ||
                            matchesContinuation(claim, item, prefix ?? '')) &&
                          (!strict ||
                            (item.trade
                              ? claim.trade === item.trade &&
                                (!item.statistical ||
                                  matchesTradeTable(
                                    context,
                                    item.segment,
                                    item.table,
                                  )) &&
                                (!datedTrade || (!!item.year && !!item.window))
                              : !tradeRows.length)) &&
                          (!segment ||
                            !item.segment ||
                            item.segment === segment);
              })
            );
          });
          if (support.some((part) => !part.needsReview)) continue;
          if (support.length) {
            if (!disclosed || modeled) issues.add(label);
            continue;
          }
          // A model cannot make an invented amount factual by calling it an
          // estimate. Uncited hypothetical rates must be explicitly identified.
          if (
            !refs.length &&
            (supplied.has(key) || (hypothesis && label.endsWith('%')))
          )
            continue;
          issues.add(label);
          if (diagnostics && diagnostics.length < 24) {
            // Give the writer a precise location and a short index of possible
            // matches. These hints cannot authorize, insert or repair a citation.
            const candidates: string[] = [];
            for (const [i, parts] of numbers.entries()) {
              if (candidates.length >= 5) break;
              const part = parts.find((p) => p.keys.has(key));
              if (!part || sources[i].metadata.evidenceType !== 'excerpt')
                continue;
              candidates.push(
                '[' +
                  (i + 1) +
                  ']' +
                  (part.page ? '（PDF 第 ' + part.page + ' 页）' : '') +
                  (part.needsReview ? ' 识别待核' : ''),
              );
            }
            diagnostics.push(
              (hasCitation(line) ? '未获同句引注支持' : '本句内缺少引注') +
                '。数值 ' +
                label +
                '，原句 ' +
                line.trim().slice(0, 260) +
                (candidates.length
                  ? '。含该数值的候选位置 ' +
                    candidates.join('、') +
                    '，需复核对象和口径'
                  : '。未找到该数值，删去无法确证的断言'),
            );
          }
        }
      }
    }
    return [...issues];
  };
}

export function auditNumbers(text: string, sources: Chunk[], query: string) {
  return createNumberAudit(sources, query)(text);
}

// After a full correction, a PDF can still have an isolated amount without
// its unit (e.g. a balance table split across pages). Only omit a standalone
// statement, never infer its denomination or modify a reported number.
export function omitUnverifiedAmounts(
  draft: string,
  issues: string[],
  sources: Chunk[],
  audit: ReturnType<typeof createNumberAudit>,
) {
  if (
    !issues.length ||
    issues.length > 3 ||
    !issues.every((s) => /^-?\d+(?:\.\d+)?元$/.test(s))
  )
    return;
  const lines = draft.split('\n');
  const notes: string[] = [];
  const resolved = new Set<string>();
  let fenced = false;
  for (const [i, line] of lines.entries()) {
    if (/^\s*(?:\x60{3}|~~~)/.test(line)) fenced = !fenced;
    if (
      fenced ||
      /[|\x60<>]|^\s*(?:[#>+-]|\d+[.)]\s)|\[\[|!\[|https?:/.test(line) ||
      lines[i - 1]?.trim() ||
      lines[i + 1]?.trim()
    )
      continue;
    const sentences = line.split(/(?<=。)/);
    const keep: string[] = [];
    for (const [j, sentence] of sentences.entries()) {
      const match = sentence
        .trim()
        .match(
          /^([\p{L}\d·]{2,40}?(?:营业收入|归母净利润|营业成本|经营活动产生的现金流量净额|研发费用|净利润))为\s*(-?[\d,]+(?:\.\d+)?)\s*元\s*\[(\d+)\]\s*[（(]PDF\s*第\s*(\d+)\s*页[）)]。$/u,
        );
      if (!match) {
        keep.push(sentence);
        continue;
      }
      const [, subject, value, id, page] = match;
      const key = value.replaceAll(',', '') + '元';
      if (!issues.includes(key) || !audit(sentence).includes(key)) {
        keep.push(sentence);
        continue;
      }
      const source = sources[+id - 1];
      if (
        !source ||
        source.metadata.evidenceType !== 'excerpt' ||
        source.metadata.unverified ||
        source.metadata.method === 'ocr' ||
        !evidencePassages(source).some(
          (p) =>
            !p.needsReview &&
            (p.page ?? source.metadata.page) === +page &&
            [...normalize(p.text).matchAll(/[+-]?\d[\d,]*(?:\.\d+)?/g)].some(
              (m) => m[0].replaceAll(',', '') + '元' === key,
            ),
        )
      )
        return;
      if (
        /^(?:上述|该|因此|由此|据此|这|前者|后者|两者|二者|相较|分别|其|受此)/.test(
          sentences[j + 1]?.trim() ?? '',
        )
      )
        return;
      notes.push(
        subject +
          ' [' +
          id +
          ']（PDF 第 ' +
          page +
          ' 页）未能同时核实金额、单位及口径，已删去该句。',
      );
      resolved.add(key);
    }
    if (keep.length === sentences.length) continue;
    const remaining = keep.join('').trim();
    if (
      remaining.length < 60 ||
      !hasCitation(remaining) ||
      audit(remaining).length
    )
      return;
    lines[i] = remaining;
  }
  const content = lines.join('\n');
  if (
    notes.length > 3 ||
    resolved.size !== issues.length ||
    content.length < draft.length * 0.9 ||
    audit(content).length
  )
    return;
  return { content, notes };
}

export function titleKey(text: string) {
  return normalize(text)
    .trim()
    .replace(/^#+\s*/, '')
    .replace(/[*_]/g, '')
    .replace(
      /^(?:第[一二三四五六七八九十百零〇\d]+[章节部分]|(?:[一二三四五六七八九十]+|\d{1,2}(?:\.\d+)*)[、.\s:])\s*/,
      '',
    )
    .replace(/\s+/g, '')
    .toLowerCase();
}

export function hasCitation(text: string) {
  return scanCitations(text).length > 0;
}

// Check the exact assigned heading sequence. Extra subheadings are allowed,
// but cannot replace or repeat a heading assigned to another part.
export function outlineIssues(
  text: string,
  assigned: string[],
  outline: string[],
  query = '',
) {
  const prose = withoutFences(text).replace(
    /\[\[VANE_(?:FORECAST|FIGURE_[A-Z])\]\]/g,
    '',
  );
  const issues = [];
  for (const fence of markdownFences(text)) {
    if (!fence.closed) issues.push('Incomplete Markdown fence at end of draft');
  }
  const heads = [
    ...prose.matchAll(/^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm),
  ];
  const children = new Map<string, string[]>();
  let parent = '';
  const number = (s: string) =>
    normalize(s)
      .trim()
      .replace(/\*/g, '')
      .match(/^\d+(?:\.\d+)+(?=\s)/)?.[0];
  for (const line of withoutFences(query).split('\n')) {
    const head = line.match(/^(#{1,6})[ \t]+(.+)$/);
    if (head && head[1].length <= 2) {
      parent = head[1] === '##' ? titleKey(head[2]) : '';
      continue;
    }
    if (!parent) continue;
    const heading = (head?.[2] ?? line).split('[[')[0].trim();
    if (!head && !number(heading) && !/^附录\s*[A-Z][：:\s]/i.test(heading))
      continue;
    const list = children.get(parent) ?? [];
    list.push(heading);
    children.set(parent, list);
  }
  const expand = (s: string) => [s, ...(children.get(titleKey(s)) ?? [])];
  const required = assigned.flatMap(expand);
  const known = new Set(outline.flatMap(expand).map(titleKey));
  const matched = heads.filter((m) => known.has(titleKey(m[1])));
  if (
    matched.length !== required.length ||
    required.some((s, i) => {
      const actual = matched[i]?.[1] ?? '';
      return (
        titleKey(s) !== titleKey(actual) ||
        (number(s) && number(s) !== number(actual))
      );
    })
  )
    issues.push(
      'Missing, duplicate or out-of-order headings. Required: ' +
        JSON.stringify(required),
    );
  const body = (value: string) =>
    replaceCitations(value, () => '')
      .replace(/^\s*#{1,6}[ \t]+.*$/gm, '')
      .trim();
  if (!/\p{L}/u.test(body(prose))) issues.push('No substantive prose');
  const perSection =
    /(?:每一?|逐|各)(?:个)?(?:章|节|部分).{0,18}(?:引[用注文]|来源|原文编号)|(?:cite|citation|source).{0,28}(?:each|every) (?:section|chapter)/i.test(
      query,
    );
  const topLevel = new Set(assigned.map(titleKey));
  const depth = (h: RegExpMatchArray) =>
    h[0].trimStart().match(/^#+/)![0].length;
  // Never count the prose and citations of an invented peer chapter towards
  // the preceding assigned chapter. Allow one leading report title and any
  // genuine subheadings below an assigned heading.
  if (assigned.length) {
    let level = 0;
    for (const [i, h] of heads.entries()) {
      const name = titleKey(h[1]);
      if (topLevel.has(name)) level = depth(h);
      else if (!known.has(name) && (!level || depth(h) <= level)) {
        if (
          !i &&
          depth(h) === 1 &&
          titleKey(assigned[0]) === titleKey(outline[0])
        )
          continue;
        issues.push('Unexpected chapter heading: ' + h[1]);
      }
    }
  }
  // A provider may report a normal stop after an unfinished section.
  // Require positive evidence of a broken ending, not a final full stop.
  const tail = heads.at(-1);
  if (
    tail &&
    !prose.slice(tail.index! + tail[0].length).trim() &&
    !known.has(titleKey(tail[1]))
  )
    issues.push('Empty trailing heading: ' + tail[1]);
  for (const [i, heading] of matched.entries()) {
    const next = matched.slice(i + 1).find((m) => depth(m) <= depth(heading));
    const section = prose.slice(heading.index + heading[0].length, next?.index);
    if (!/\p{L}/u.test(body(section)))
      issues.push('Empty section: ' + heading[1]);
    else if (
      /(?:[，、,]|\[\d+(?:[,，、]\s*\d*)*|\[\d+\]\s*[(（]\s*(?:PDF\s*)?(?:第|pp?\.)\s*\d*)$/i.test(
        section.trimEnd(),
      )
    )
      issues.push('Incomplete ending in section: ' + heading[1]);
    else if (
      perSection &&
      topLevel.has(titleKey(heading[1])) &&
      !hasCitation(section)
    )
      issues.push('Missing section citation: ' + heading[1]);
  }
  return issues;
}
