import type { Chunk } from '../../types';
import { maskNonProse, scanCitations } from '../../utils/citations.ts';
import { invalidSource } from './financialReview.ts';
import type { Finance } from './financialResearch.ts';
import { noCalculation } from './reportChange.ts';
import { hasLengthRequest } from './reportDesign.ts';
import { sentences } from './reportProse.ts';
import { titleKey } from './reportAudit.ts';
import { cashRatios } from './reportRatios.ts';
import { tradeRatios } from './reportTradeRatios.ts';

type Pointer = {
  sectionIndex?: number;
  sourceIndex: number;
  page?: number;
  quote: string;
};
export type Comparison = {
  kind: 'cash' | 'trade';
  section: string;
  sourceIndex: number;
  page?: number;
  segment?: string;
  text: string;
};

// The arithmetic is grounded in a verified table, never in a model label or
// a generated paragraph. Only offer a calculation where the author chose the
// underlying material. Attach the result once, within its original chapter.
export function planComparisons(
  sources: Chunk[],
  finance: Finance,
  titles: string[],
  facts: Pointer[],
  request: string,
): Comparison[] {
  if (
    hasLengthRequest(request) ||
    noCalculation.test(request) ||
    !/\p{Script=Han}/u.test(request) ||
    /英文|英语|in English|字数限制|不要.{0,5}推算/i.test(request)
  )
    return [];
  const result: Comparison[] = [];
  for (const item of [...cashRatios(sources), ...tradeRatios(sources)]) {
    const trade = 'segment' in item;
    if (invalidSource(sources[item.sourceIndex - 1], finance)) continue;
    const fact = facts.find(
      (f) =>
        f.sectionIndex &&
        titles[f.sectionIndex - 1] &&
        f.sourceIndex === item.sourceIndex &&
        f.page === item.page &&
        (trade
          ? f.quote.includes(item.segment) && /(?:进|出)口/.test(f.quote)
          : /经营活动产生的现金流量净额|营业收入/.test(
              f.quote.replace(/\s/g, ''),
            )),
    );
    if (!fact?.sectionIndex) continue;
    result.push({
      ...item,
      section: titles[fact.sectionIndex - 1],
      kind: trade ? 'trade' : 'cash',
    });
  }
  return result;
}

export function comparisonGuidance(items: Comparison[]) {
  if (!items.length) return '';
  return (
    '\n下列结果已由程序按原表计算，仅在对应章节引用该资料并讨论相关问题时自动附上。不要手抄计算值、公式或占位符，不要为插入计算强加引文。以原始观测为依据，用正文解释变化背后的不同原因及区分方法。现金占比需检验收付时点和营运资金变动，单位货值需检验同规格价格与品类构成。计算不能证明归因。\n' +
    JSON.stringify(items)
  );
}

// Use an observation in this sentence. A year, a page number or another
// company's adjacent statistic cannot supply the basis for a calculation.
function citesMeasurement(sentence: string, item: Comparison) {
  if (
    !scanCitations(sentence).some(
      (c) =>
        c.ids.includes(item.sourceIndex) &&
        (item.page ? c.pages.includes(item.page) : !c.pages.length),
    )
  )
    return false;
  if (
    !/\d\s*(?:[%％]|个|件|台|吨|[亿万千]|元|美元|人民币|辆|套|箱|平方米)/.test(
      sentence,
    )
  )
    return false;
  return item.kind === 'cash'
    ? /经营(?:活动(?:产生的)?)?(?:现金|净现金)|现金流量净额/.test(sentence)
    : !!item.segment &&
        sentence.includes(item.segment) &&
        /(?:进|出)口/.test(sentence) &&
        /金额|数量|货值|量价/.test(sentence);
}

// Recheck after editing and during trace replay. The calculation must be
// a full line outside fences, in the intended chapter, exactly once.
export function comparisonInSection(
  text: string,
  titles: string[],
  item: Comparison,
) {
  if (text.split(item.text).length !== 2) return false;
  const lines = text.split('\n');
  const masked = maskNonProse(text).split('\n');
  const headings = new Set(titles.map(titleKey));
  let chapter = '';
  for (const [i, line] of masked.entries()) {
    if (/^ {0,3}#{1,6}\s/.test(line)) {
      const name = titleKey(lines[i].replace(/[ \t]*#*[ \t]*$/, ''));
      if (headings.has(name)) chapter = name;
    }
    if (lines[i] === item.text)
      return !!line.trim() && chapter === titleKey(item.section);
  }
  return false;
}

export function insertComparisons(
  content: string,
  titles: string[],
  candidates: Comparison[],
) {
  const lines = content.split('\n');
  const masked = maskNonProse(content).split('\n');
  const headings = new Set(titles.map(titleKey));
  const added: Comparison[] = [];
  const insertions = new Map<number, string>();
  let chapter = '';
  for (const [i, line] of masked.entries()) {
    if (/^ {0,3}#{1,6}\s/.test(line)) {
      const name = titleKey(lines[i].replace(/[ \t]*#*[ \t]*$/, ''));
      if (headings.has(name)) chapter = name;
      continue;
    }
    if (
      !chapter ||
      !line.trim() ||
      /^\s*(?:[|>]|\[\[VANE_)/.test(line) ||
      line.includes('|')
    )
      continue;
    const observed = sentences(line);
    for (const item of candidates) {
      if (
        titleKey(item.section) !== chapter ||
        added.some((r) => r.kind === item.kind) ||
        !observed.some((sentence) => citesMeasurement(sentence, item))
      )
        continue;
      // Do not split a contiguous set of Markdown rows or a hard-wrapped
      // comparison. Avoid a stand-alone derivation under a missing-evidence line.
      let end = i;
      while (
        masked[end + 1]?.trim() &&
        !/^\s*(?:#|\||>|\[\[VANE_)/.test(masked[end + 1])
      )
        end++;
      if (insertions.has(end)) continue;
      added.push(item);
      insertions.set(end, item.text);
      break;
    }
  }
  return {
    content: lines
      .flatMap((line, i) =>
        insertions.has(i) ? [line, '', insertions.get(i)!] : [line],
      )
      .join('\n'),
    added,
  };
}
