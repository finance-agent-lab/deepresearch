import {
  amountKey,
  scales,
  electrical,
  scalePattern,
  electricalUnit,
  energyKey,
} from '../../utils/measurement.ts';
import type { Chunk } from '@/lib/types';
import { corroboratedFlows } from './annualFlows.ts';
import { financialCells } from './financialTables.ts';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import {
  withoutFences,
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
  String.raw`(人民币|美元|USD|CNY|RMB|EUR|HKD|GBP|JPY|US\$|\$)?[ \t]*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)[ \t]*(${scalePattern})?[ \t]*(美元|港元|港币|欧元|日元|英镑|人民币|元|吨|台|辆|件|座|家(?!庭)|户|架|个百分点|个(?![ \t]*(?:月|季度|小时|工作日|星期|年度))|%|(?:USD|CNY|RMB|EUR|HKD|GBP|JPY)\b(?!\s*\d)|${electrical})?`,
  'gi',
);

// Only bind an explicit metric immediately preceding a value. If that
// context is ambiguous, leave interpretation to the reader.
function metricBefore(prefix: string) {
  const label = prefix
    .trim()
    .replace(/(?:同比|较上年)(?:增长|下降|减少|下滑|上升|增加)\s*$/, '')
    .replace(/(?:为|达到|达|是|约|[:=]|was|of|at|totaled)\s*$/i, '')
    .trim();
  if (/(?:毛利率|gross margin)$/i.test(label)) return 'gross_margin';
  if (/(?:净利率|net margin)$/i.test(label)) return 'net_margin';
  if (/(?:营业收入|营收|销售额|revenue|sales)$/i.test(label)) return 'sales';
  if (
    /(?:扣非(?:后)?(?:归母)?|扣除非经常性损益(?:后)?(?:的)?)净利润$/.test(label)
  )
    return 'adjusted_income';
  if (/(?:归母|归属于(?:上市公司|母公司)股东的?)净利润$/.test(label))
    return 'attributable_income';
  if (/(?:净利润|net income|net profit)$/i.test(label)) return 'net_income';
  if (/(?:研发费用|R&D expense[s]?)$/i.test(label)) return 'research_expense';
  if (/(?:营业成本|cost of sales)$/i.test(label)) return 'cost_of_sales';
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
  if (
    /(?:经营现金流|经营活动(?:产生的)?现金流量净额|operating cash flow)$/i.test(
      label,
    )
  )
    return 'operating_cash_flow';
}

function numeric(s: string) {
  const tokens: {
    label: string;
    key: string;
    metric?: string;
    prefix?: string;
  }[] = [];
  // Chinese research notes often shorten a change in a rate to "pct".
  // An English percentage or a growth rate alone is not a percentage point.
  const text = normalize(s)
    .replace(/\\%/g, '%')
    .replace(/\{,\}/g, ',')
    .replace(
      /((?:毛利率|净利率|费用率|占比|市占率|渗透率|负债率|覆盖率)[^。！？；\n]{0,24}?(?:同比|环比|增加|提升|下降|上升|减少|下滑|回落|降低)\s*[+-]?\d+(?:\.\d+)?)\s*pct\b/gi,
      '$1个百分点',
    );
  for (const match of text.matchAll(amountPattern)) {
    const [, prefix = '', value, scale = '', suffix = ''] = match;
    if (!prefix && !suffix && !/^[a-z]/i.test(scale)) continue;
    // 个 is also the counter for months, examples, chapters and other
    // prose. Count named business objects and explicit table cells only.
    if (suffix === '个') {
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
    const decline =
      (unit === '%' || unit === '个百分点') &&
      !/^[+-]/.test(value) &&
      /(?:下降|减少|下滑|降低|回落|下跌|decreased by|declined by|fell by)\s*$/i.test(
        text.slice(Math.max(0, match.index - 24), match.index),
      );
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
  `^(?:${scalePattern})?(?:美元|港元|欧元|日元|英镑|元|吨|台|辆|件|座|家|户|架|个|个百分点|%|${electrical})$`,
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

// Interpret a numeric table cell with its column's unit, never its neighbor's.
function* sentences(markdown: string) {
  let units: string[] = [];
  // Resolve protected spans before splitting sentences. Keep amounts in math
  // visible to the audit, but never promote a subscript or a link to a citation.
  const visible = maskNonProse(markdown);
  const prose = withoutFences(
    markdown.replace(/[［\[]/g, (mark, index) =>
      visible[index] === '[' ? mark : ' ',
    ),
  ).replace(/`+[^`\n]*`+/g, '');
  for (const row of normalize(prose).split('\n')) {
    if (row.includes('|')) {
      const cells = row
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((s) => s.trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      const labels = cells.map(columnUnit);
      if (labels.some(Boolean)) units = labels;
      else if (units.length === cells.length) {
        yield cells
          .map((cell, i) => {
            const value = replaceCitations(cell, () => '')
              .replace(/\*/g, '')
              .trim();
            return units[i] && tableNumber.test(value)
              ? cell.replace(value, value + units[i])
              : cell;
          })
          .join(' | ');
        continue;
      } else units = [];
    } else units = [];
    // A sentence-final mark inside a quotation may precede the attribution
    // and citation in the same enclosing sentence. Never cross an ordinary stop.
    yield* row.split(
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

// Preserve unambiguous associations within a sentence even if the same
// excerpt includes other years, amounts or metrics.
function observations(text: string, strict: boolean) {
  const index = new Map<string, ClaimContext[]>();
  for (const sentence of sentences(text)) {
    const scope = strict ? claimContext(sentence) : {};
    for (const { key, metric, prefix } of numeric(sentence)) {
      const rows = index.get(key) ?? [];
      rows.push({
        ...(strict ? localScope(scope, prefix) : scope),
        metric:
          metric ?? (strict && prefix ? commercialMetric(prefix) : undefined),
      });
      index.set(key, rows);
    }
  }
  return index;
}

const segmentKey = (value: string) =>
  normalize(value)
    .replace(/\s/g, '')
    .toLowerCase()
    .replace(/^(.{2,})业务$/, '$1');

export function createNumberAudit(
  sources: Chunk[],
  query: string,
  strict = false,
) {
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
    const cells = financialCells(source);
    if (!source.metadata.unverified && source.metadata.method !== 'vision')
      cells.push(...corroboratedFlows(parts, cells));
    const segments = [
      ...new Set(
        cells.flatMap((c) => (c.segment ? [segmentKey(c.segment)] : [])),
      ),
    ];
    return parts.map(({ text, page, needsReview }, partIndex) => {
      const local = cells.filter((c) => c.partIndex === partIndex);
      // Bind metrics and years to their own columns, never to the entire row.
      const tableRows = new Set(local.map((c) => c.row));
      const prose = text
        .split('\n')
        .filter((line) => !tableRows.has(line.trim()))
        .join('\n');
      const native =
        (page ?? source.metadata.page) && !needsReview
          ? prose.replace(
              /(\d)[ \t]*\n[ \t]*((?:万亿|亿|万|千)?元)(?=[，。；、,;\s]|$)/g,
              '$1$2',
            )
          : prose;
      const keys = evidenceNumbers(native, needsReview);
      const index = observations(native, strict);
      for (const cell of local) {
        const key = numeric(cell.value + cell.unit)[0]?.key;
        if (!key) continue;
        keys.add(key);
        const contexts = index.get(key) ?? [];
        contexts.push({
          year: cell.year,
          window: financialWindow(cell.label, cell.period),
          metric: metricBefore(cell.metric),
          segment: cell.segment && segmentKey(cell.segment),
        });
        index.set(key, contexts);
      }
      return {
        page: page ?? source.metadata.page,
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
  const supplied = new Set(numeric(query).map((t) => t.key));
  return (text: string, diagnostics?: string[]) => {
    const issues = new Set<string>();
    const prose = checkCodes
      ? text.replace(/`([A-Z][A-Z0-9]{0,23}-\d{3,12})`/g, '$1')
      : text;
    for (const sentence of sentences(prose)) {
      const disclosed = unverified.test(sentence);
      for (const line of claims(sentence)) {
        if (strict) {
          for (const [range] of line.matchAll(
            /\[\s*\d+\s*[-–—至~]\s*\d+\s*\]/g,
          ))
            issues.add(range);
        }
        const refs = scanCitations(line).flatMap(({ ids, pages }) => {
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
        for (const { label, key, metric, prefix } of numeric(line)) {
          const claim = strict ? localScope(scope, prefix) : scope;
          const claimedMetric =
            metric ?? (strict && prefix ? commercialMetric(prefix) : undefined);
          const support = refs.filter((part) => {
            if (!part.keys.has(key)) return false;
            const observations = part.observations.get(key);
            const context = prefix?.replace(/\s/g, '').toLowerCase() ?? '';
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
            return (
              !observations ||
              observations.some(
                (item) =>
                  compatibleScope(claim, item) &&
                  (!claimedMetric ||
                    !item.metric ||
                    item.metric === claimedMetric) &&
                  (!segment || !item.segment || item.segment === segment),
              )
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
  for (const [i, heading] of matched.entries()) {
    const depth = (h: RegExpMatchArray) =>
      h[0].trimStart().match(/^#+/)![0].length;
    const next = matched.slice(i + 1).find((m) => depth(m) <= depth(heading));
    const section = prose.slice(heading.index + heading[0].length, next?.index);
    if (!/\p{L}/u.test(body(section)))
      issues.push('Empty section: ' + heading[1]);
    else if (
      perSection &&
      topLevel.has(titleKey(heading[1])) &&
      !hasCitation(section)
    )
      issues.push('Missing section citation: ' + heading[1]);
  }
  return issues;
}
