import { z } from 'zod';
import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { locatedTexts, webScope } from './reportWebParagraphs.ts';
import { scanCitations, maskNonProse } from '../../utils/citations.ts';
import { unusablePage } from './researcher/actions/search/webQuality.ts';
import { published, type Finance } from './financialResearch.ts';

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
  const passages = locatedTexts(native, requested, s).map(normalize);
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
