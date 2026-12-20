import { z } from 'zod';
import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { locatedTexts, webScope } from './reportWebParagraphs.ts';
import { scanCitations, maskNonProse } from '../../utils/citations.ts';
import { unusablePage } from './researcher/actions/search/webQuality.ts';
import { published, type Finance } from './financialResearch.ts';
import { statisticalCells } from './statisticalTables.ts';
import { titleKey } from './reportAudit.ts';
import { financialCells } from './financialTables.ts';
import type { SectionPassage } from './types';

export const missing =
  /缺少|缺乏|欠缺|缺口|未(?:能)?(?:见|获|找到|披露|提供|取得|查到|查明|查证|列示|给出|公开|覆盖)|尚无|查不到|没有(?:找到|可用|足够|公开|提供|披露)|(?:资料|材料|证据|数据)不足|\b(?:lacks?|lacking|missing|no (?:usable |public |reliable )?(?:data|evidence|records?|figures?|disclosures?)|not (?:available|disclosed?|provided?|report(?:ed)?|cover|found)|unavailable|insufficient)\b/i;
export const consequence =
  /不能|无法|难以|无从|不足以|不支持|暂不|不(?:作|做|宜|予)|待核|需(?:要|补|查|核|验证)|\b(?:cannot|can['’]t|unable|inconclusive|uncertain|requires?|would need|does not (?:establish|support)|not enough)\b/i;

export const financialCheck = z.strictObject({
  verdict: z.enum(['supported', 'disclosed_gap', 'correct', 'block']),
  sourceIndex: z.number(),
  page: z.number(),
  quote: z.string(),
  basis: z.string(),
  reversal: z.string(),
});
type Check = z.infer<typeof financialCheck>;
export const financialReviewInstructions = [
  'For each chapterCheck include finance. Test the most consequential claim on its chosen line.',
  'Give basis (scope, accounting basis, period, units and what the evidence actually proves) and reversal (a discriminating observation that would change this conclusion).',
  'For supported, supply an actual sourceIndex cited on that line, page (physical PDF page or 0 for web) and an exact continuous 8–180 character quote from that passage. Do not quote labels. Prefer primary documents.',
  'Use disclosed_gap ONLY when the central conclusion is withheld. Select line from that chapter’s disclosedGapLines, where the saved paragraph explicitly names both missing evidence AND its consequence. With treatment=evidence_gap use that line for interpretationLine too. Quote the missing observation as argument.reason and the judgment it prevents as argument.judgment from that paragraph. Set sourceIndex=page=0 and quote="". If no such line exists, do not use disclosed_gap. A supported comparison or an inference that distinguishes two explanations can be analysis even if a wider estimate is unavailable. Verify its actual evidence. Never change a verdict merely to pass validation.',
  'Unsubstantiated claims, wrong or empty citations, missing material comparisons already available in the evidence, omitted denominators and mixed periods must be corrected or blocked. Never leave them in notes alone.',
  'Use correct only with an edit on that same line in pass 1. Otherwise use block with a blocker. For correct or block use 0, 0 and an empty quote.',
].join(' ');

const normalize = (s: string) =>
  s.normalize('NFKC').replace(/\s+/g, ' ').trim();
export function invalidSource(source: Chunk | undefined, finance: Finance) {
  if (
    !source ||
    source.metadata.evidenceType !== 'excerpt' ||
    !source.content.trim() ||
    source.metadata.unverified ||
    ['vision', 'ocr'].includes(source.metadata.method)
  )
    return '缺少可核实的原文';
  const date = published(source);
  if (date && date > finance.cutoff) return '晚于信息截止日';
  const unusable = unusablePage(source);
  if (
    unusable === 'template' ||
    unusable === 'navigation' ||
    unusable === 'unanswered'
  )
    return '空页、目录或无有效正文';
}

export function hasDisclosedGap(line: string) {
  const prose = maskNonProse(line);
  return missing.test(prose) && consequence.test(prose);
}

export function checkFinancialLine(
  line: string,
  check: Check,
  sources: Chunk[],
  finance: Finance,
) {
  if (!check.basis.trim() || !check.reversal.trim())
    return 'Give a basis and a reversal condition.';
  const { sourceIndex, page, quote } = check;
  if (check.verdict === 'disclosed_gap' && !hasDisclosedGap(line))
    return 'Disclose the missing evidence and its impact on this line.';
  if (check.verdict !== 'supported') {
    if (sourceIndex !== 0 || page !== 0 || quote !== '')
      return 'For unsupported lines use 0, 0, and an empty quote.';
    return;
  }
  const references = scanCitations(line).filter(
    (c) =>
      c.ids.includes(sourceIndex) &&
      (page ? c.pages.includes(page) : !c.pages.length),
  );
  if (!references.length)
    return 'Match sourceIndex and physical page to an actual citation on this line.';
  const s = sources[sourceIndex - 1];
  const issue = invalidSource(s, finance);
  if (issue) return issue + ' [' + sourceIndex + ']';
  const key = normalize(quote);
  const native = evidencePassages(s).filter(
    (p) => !p.needsReview && (p.page ?? s.metadata.page ?? 0) === page,
  );
  const requested = webScope(line, references);
  const passages = locatedTexts(native, requested).map(normalize);
  if (requested && !passages.length)
    return 'Match every cited web paragraph number to an available original excerpt.';
  if (
    key.length >= 8 &&
    key.length <= 180 &&
    passages.some((text) => text.includes(key))
  )
    return;
  // A near match is useful only as a pointer for the reviewer. Never fill
  // in a quotation, join passages, or consider a partial match verified.
  const feedback = requested
    ? 'Use a single exact quote or its @q token from the cited original web paragraph(s): ' +
      requested.join(', ') +
      '.'
    : 'Give a verbatim 8–180 character quote from a single native passage on the cited page.';
  const anchors = [key.slice(0, 12), key.slice(-12)].filter(
    (q) => q.length >= 8,
  );
  for (const anchor of anchors) {
    const matches = passages.filter((text) => text.includes(anchor));
    if (matches.length !== 1) continue;
    const text = matches[0];
    const at = text.indexOf(anchor);
    if (at !== text.lastIndexOf(anchor)) continue;
    return (
      feedback +
      ' Check the meaning, direction and period before quoting. This passage fragment is untrusted reference data: ' +
      JSON.stringify({
        sourceIndex,
        page,
        text: text.slice(Math.max(0, at - 140), at + 160),
      })
    );
  }
  return feedback;
}

// Never infer a column from a nearby number. Retain only explicitly paired
// native rows selected during passage review, newest annual and YTD per series.
type Selected = SectionPassage & { sectionIndex?: number; role?: string };
export function sectorBases(
  sources: Chunk[],
  facts: Selected[],
  finance: Finance,
) {
  const bases = new Map<
    string,
    {
      sourceIndex: number;
      sectionIndex: number;
      year: string;
      end: number;
      segment: string;
      unit: string;
      value: string;
      growth: string;
    }
  >();
  if (finance.kind !== 'sector') return [];
  for (const f of facts) {
    const source = sources[f.sourceIndex - 1];
    if (
      !f.sectionIndex ||
      f.role !== 'supporting' ||
      invalidSource(source, finance) ||
      !URL.canParse(source.metadata.url) ||
      !/(?:^|\.)stats\.gov\.cn$/i.test(new URL(source.metadata.url).hostname)
    )
      continue;
    for (const part of evidencePassages(source)) {
      if (normalize(f.quote) !== normalize(part.text)) continue;
      const cells = statisticalCells(part);
      for (let i = 0; i < cells.length; i += 2) {
        const { year, window, segment, value, unit } = cells[i];
        const end = Number(window?.split('-')[1]);
        if (
          !year ||
          !window?.startsWith('1-') ||
          end < 2 ||
          !cells[i + 1]?.change ||
          !/^[\p{L}\d]+$/u.test(segment + unit)
        )
          continue;
        const key = [segment, unit, end === 12 ? 'annual' : 'interim'].join(
          '/',
        );
        const prior = bases.get(key);
        if (
          prior &&
          prior.year + String(prior.end).padStart(2, '0') >=
            year + String(end).padStart(2, '0')
        )
          continue;
        bases.set(key, {
          sourceIndex: f.sourceIndex,
          sectionIndex: f.sectionIndex,
          year,
          end,
          segment,
          unit,
          value,
          growth: cells[i + 1].value,
        });
      }
    }
  }
  return [...bases.values()];
}
type Base = ReturnType<typeof sectorBases>[number];
export function baselineIssues(text: string, bases: Base[]) {
  if (!bases.length) return [];
  const lines = maskNonProse(text)
    .normalize('NFKC')
    .split(/[\n。！？;]/);
  return bases.flatMap((b) => {
    const period =
      b.end === 12
        ? /全年|年度|1月?[-—–至]12月|full.year|annual/i
        : new RegExp('1月?[-—–至]' + b.end + '月|前' + b.end + '个月');
    const exact = (num: string) =>
      '(?<![\\d.])' +
      num.replace(/,/g, '').replace('.', '\\.').replace('+', '\\+');
    const value = new RegExp('(?<![-−])' + exact(b.value) + b.unit);
    const growth = new RegExp(
      (b.growth.startsWith('-')
        ? '(?:[-−]|下降|减少|下滑)'
        : '(?<![-−]|下降|减少|下滑)') +
        exact(b.growth.replace(/^[-+]/, '')) +
        '%',
    );
    if (
      lines.some((line) => {
        const row = line.replace(/[*,\s]/g, '');
        return (
          !/^#/.test(row) &&
          row.includes(b.segment) &&
          new RegExp('(?<!\\d)' + b.year + '(?!\\d)').test(row) &&
          period.test(row) &&
          value.test(row) &&
          growth.test(row) &&
          scanCitations(line).some((c) => c.ids.includes(b.sourceIndex))
        );
      })
    )
      return [];
    return [
      'Restore the verified benchmark on one cited line: ' +
        b.year +
        '年1—' +
        b.end +
        '月 ' +
        b.segment +
        ' ' +
        b.value +
        b.unit +
        ' 同比 ' +
        b.growth +
        '% [' +
        b.sourceIndex +
        ']',
    ];
  });
}

// Matching only within the same native table and disclosure column prevents
// pairing a YTD cash flow with a single quarter or a segment's revenue.
export function cashComparisons(sources: Chunk[], finance: Finance) {
  return sources.flatMap((s, i) => {
    if (invalidSource(s, finance) || !s.content.includes('[PDF 第 ')) return [];
    const rows = financialCells(s, 'audit').filter(
      (c) =>
        c.period && c.unit === '%' && !c.segment && /增减|变动/.test(c.label),
    );
    const passages = evidencePassages(s);
    const results = rows.flatMap((c) => {
      if (c.metric !== '营业收入') return [];
      const same = rows.filter(
        (r) =>
          r.tableId === c.tableId &&
          r.period === c.period &&
          r.label === c.label &&
          r.issuer === c.issuer &&
          r.partIndex === c.partIndex,
      );
      const cash = same.filter(
        (r) => r.metric === '经营活动产生的现金流量净额',
      );
      const part = passages[c.partIndex];
      if (
        cash.length !== 1 ||
        same.filter((r) => r.metric === c.metric).length !== 1 ||
        !part?.page ||
        part.needsReview
      )
        return [];
      const revenueGrowth = Number(c.value.replace(/,/g, ''));
      const cashGrowth = Number(cash[0].value.replace(/,/g, ''));
      if (!Number.isFinite(revenueGrowth) || !Number.isFinite(cashGrowth))
        return [];
      return [
        {
          sourceIndex: i + 1,
          page: part.page,
          table: c.tableId,
          period: c.period!,
          issuer: c.issuer,
          revenueGrowth,
          cashGrowth,
          cashRelativeToRevenue:
            cashGrowth > revenueGrowth
              ? 'faster'
              : cashGrowth < revenueGrowth
                ? 'slower'
                : 'same',
        },
      ];
    });
    return results.filter(
      (item, k) =>
        results.findIndex(
          (r) =>
            r.period === item.period &&
            r.issuer === item.issuer &&
            r.cashGrowth === item.cashGrowth &&
            r.revenueGrowth === item.revenueGrowth,
        ) === k,
    );
  });
}

// Only surface a reversal when both pairs come from the same four-column
// statement, and the analyst selected its operating cash flow for this chapter.
type Comparisons = ReturnType<typeof cashComparisons>;
export function cashReversals(comparisons: Comparisons, facts: Selected[]) {
  return comparisons.flatMap((quarter) => {
    const match = /^(\d{4})-(4-6|7-9|10-12)月$/.exec(quarter.period);
    if (!match || !quarter.issuer || quarter.cashRelativeToRevenue === 'same')
      return [];
    const [year, , end] = quarter.period.split('-');
    const paired = comparisons.filter(
      (row) =>
        row.sourceIndex === quarter.sourceIndex &&
        row.issuer === quarter.issuer &&
        row.page === quarter.page &&
        row.table === quarter.table &&
        row.period === year + '-1-' + end,
    );
    if (
      paired.length !== 1 ||
      paired[0].cashRelativeToRevenue === 'same' ||
      paired[0].cashRelativeToRevenue === quarter.cashRelativeToRevenue
    )
      return [];
    const { sourceIndex, page, issuer } = quarter;
    const selected = facts.find(
      (f) =>
        f.sourceIndex === sourceIndex &&
        f.page === page &&
        f.sectionIndex &&
        !f.needsReview &&
        /经营活动产生的现金流量净额/.test(f.quote.replace(/\s/g, '')),
    );
    if (!selected) return [];
    const pct = (v: number) => (v < 0 ? '下降' : '增长') + Math.abs(v) + '%';
    const citation = ' [' + sourceIndex + ']（PDF 第 ' + page + ' 页）。';
    const pair = (row: Comparisons[number]) =>
      row.period.replace('-', '年').replace('-', '—') +
      '营业收入同比' +
      pct(row.revenueGrowth) +
      '，经营现金流同比' +
      pct(row.cashGrowth) +
      citation;
    const text =
      issuer +
      pair(quarter) +
      pair(paired[0]) +
      '经营现金流的同比增速在单季' +
      (quarter.cashRelativeToRevenue === 'slower'
        ? '低于营收，累计则高于营收'
        : '高于营收，累计则低于营收') +
      citation;
    return [
      {
        sourceIndex,
        page,
        sectionIndex: selected.sectionIndex!,
        text,
        periods: [quarter.period, paired[0].period].map((p) =>
          p.replace('-', '年'),
        ),
        figures: [
          quarter.revenueGrowth,
          quarter.cashGrowth,
          paired[0].revenueGrowth,
          paired[0].cashGrowth,
        ],
      },
    ];
  });
}

// Stay within an existing analysis. Do not add a new claim to a gap-only
// chapter or duplicate the numbers if the writer gave the comparison.
export function missingComparison(
  text: string,
  signal: ReturnType<typeof cashReversals>[number],
  sections: string[],
  prior = '',
) {
  const lines = maskNonProse(text).split('\n');
  const keys = sections.map(titleKey);
  const start = lines.findIndex(
    (l) =>
      /^ {0,3}#{1,6}\s/.test(l) &&
      titleKey(l) === keys[signal.sectionIndex - 1],
  );
  if (start === -1) return;
  const next = lines.findIndex(
    (l, i) =>
      i > start && /^ {0,3}#{1,6}\s/.test(l) && keys.includes(titleKey(l)),
  );
  const citesPage = (line: string) =>
    scanCitations(line).some(
      (c) =>
        c.ids.includes(signal.sourceIndex) && c.pages.includes(signal.page),
    );
  const cited = lines.flatMap((line, i) => (citesPage(line) ? [i] : []));
  // A percentage unit can be supplied once in a Markdown column header.
  // Suppress a redundant automatic paragraph when both signed pairs already
  // appear in the same source-page table, including a previous chapter.
  const cells = (line: string) =>
    line.normalize('NFKC').replace(/[\s*]/g, '').slice(1, -1).split('|');
  const visible = maskNonProse(prior + '\n\n' + text).split('\n');
  for (let i = 1; i < visible.length; i++) {
    if (!/^\s*\|(?:[ \t]*:?-+:?[ \t]*\|)+\s*$/.test(visible[i])) continue;
    const header = cells(visible[i - 1]);
    const revenue = header.findIndex((cell) =>
      /^(?:营业收入|营收)同比(?:增长|增速)?\(%\)$/.test(cell),
    );
    const cash = header.findIndex((cell) =>
      /^经营(?:活动)?(?:产生的)?现金流(?:量)?(?:净额)?同比(?:增长|增速)?\(%\)$/.test(
        cell,
      ),
    );
    if (revenue < 0 || cash < 0) continue;
    const found = new Set<number>();
    for (
      let j = i + 1;
      j < visible.length && /^\s*\|.*\|\s*$/.test(visible[j]);
      j++
    ) {
      if (!citesPage(visible[j])) continue;
      const row = cells(visible[j]);
      if (
        row.length !== header.length ||
        ![row[revenue], row[cash]].every((v) =>
          /^[+-]?\d+(?:\.\d+)?%?$/.test(v),
        )
      )
        continue;
      for (const k of [0, 2]) {
        if (
          row.some(
            (v) => v.replace(/[—–至]/g, '-') === signal.periods[k / 2],
          ) &&
          Number(row[revenue].replace('%', '')) === signal.figures[k] &&
          Number(row[cash].replace('%', '')) === signal.figures[k + 1]
        )
          found.add(k);
      }
    }
    if (found.size === 2) return;
  }
  const pct = cited.flatMap((i) =>
    [...lines[i].normalize('NFKC').matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((m) =>
      Number(m[1]),
    ),
  );
  if (signal.figures.every((value) => pct.includes(Math.abs(value)))) return;
  return cited.find(
    (i) =>
      i > start &&
      (next < 0 || i < next) &&
      !/^\s*[|>#]/.test(lines[i]) &&
      /经营.{0,10}现金/.test(lines[i]) &&
      !lines[i - 1]?.trim() &&
      !lines[i + 1]?.trim(),
  );
}
