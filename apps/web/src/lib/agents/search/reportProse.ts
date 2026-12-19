import { z } from 'zod';
import {
  maskNonProse,
  replaceCitations,
  scanCitations,
} from '../../utils/citations.ts';
import { hasCitation, titleKey } from './reportAudit.ts';
import { isFormatSection, briefRequested } from './reportDesign.ts';
import { missing, consequence } from './financialReview.ts';
import type { SectionEvidence } from './types';

const strip = (text: string) =>
  replaceCitations(text, () => '')
    .replace(
      /[(（](?:PDF\s*)?(?:第\s*\d+(?:[,、]\s*\d+)*\s*页|p{1,2}\.\s*\d+)[）)]/gi,
      '',
    )
    .replace(/[*_]/g, '')
    .trim();
const key = (text: string) =>
  strip(text).normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
const words = (s: string) => key(s).replace(/[^\p{L}]/gu, '');

function isProse(line: string) {
  const s = strip(line);
  return (
    !/^\s*(?:[|>#]|\[\[VANE_|!\[|图表?\s*\d+\s*[:：]|资料来源[：:]|source:|按原表计算[，,]|(?:figure|table)\s+\d+[.:])/i.test(
      line,
    ) &&
    !line.includes('|') &&
    /\p{L}/u.test(s) &&
    !(hasCitation(line) && words(s).length < 15 && !/[。！？.!?]/.test(s))
  );
}

// A gap-only chapter must name what is missing and the effect on its
// conclusion. The editor still checks the actual claim, including overreach
// in prose that happens to contain a citation or a caveat.

export function chapterLines(
  text: string,
  sections: SectionEvidence[],
  protectedText: string[] = [],
) {
  if (!sections.length) return [];
  const chapters = sections.map((row) => ({
    ...row,
    citationLines: [] as number[],
    gapLines: [] as number[],
    proseLines: [] as number[],
    limited: false,
  }));
  // Preserve saved line numbers, excluding code, math and link labels.
  const lines = maskNonProse(text).split('\n');
  const protectedLines = new Set(protectedText.flatMap((t) => t.split('\n')));
  const original = text.split('\n');
  let current = -1;
  for (const [i, line] of lines.entries()) {
    if (/^ {0,3}#{1,6}[ \t]/.test(line)) {
      // A requested heading may itself contain a link or inline code.
      const heading = original[i].replace(/[ \t]*#*[ \t]*$/, '');
      const next = chapters[current + 1];
      if (next && titleKey(heading) === titleKey(next.section)) current++;
      continue;
    }
    const chapter = chapters[current];
    if (!chapter) continue;
    if (protectedLines.has(original[i])) continue;
    if (hasCitation(line)) chapter.citationLines.push(i + 1);
    if (!isProse(line)) continue;
    chapter.proseLines.push(i + 1);
    if (missing.test(line)) chapter.gapLines.push(i + 1);
    if (consequence.test(line)) chapter.limited = true;
  }
  return chapters
    .filter((c) => !isFormatSection(c.section))
    .map(({ citationLines, gapLines, limited, ...row }) => ({
      ...row,
      citationLines,
      gapLines,
      limited,
      eligibleLines:
        citationLines.length || !limited ? citationLines : gapLines,
    }));
}

type Chapter = ReturnType<typeof chapterLines>[number];

// Quoted spans are public report text. The reviewer cannot substitute a new
// interpretation in the review notes for analysis missing from the manuscript.
export const argumentSchema = z.strictObject({
  judgment: z.string(),
  reason: z.string(),
  challenge: z.string(),
});
export const integrationSchema = z
  .strictObject({
    opening: z.string(),
    conclusion: z.string(),
    connections: z.array(
      z.strictObject({ fromLine: z.number(), phrase: z.string() }),
    ),
  })
  .nullable();
type Check = {
  line: number;
  treatment?: string;
  interpretationLine?: number;
  argument?: z.infer<typeof argumentSchema>;
};

export function narrativeScope(chapters: Chapter[], request: string) {
  const core = chapters.filter(
    (c) =>
      !/^(?:附录|附件|参考文献|数据来源|资料来源|注释|appendix|references|sources\b)/i.test(
        titleKey(c.section),
      ),
  );
  const body = core.length ? core : chapters;
  const last =
    body.findLast((c) =>
      /^(?:结论|综合判断|综合研判|总结|conclusions?\b|synthesis\b)/i.test(
        titleKey(c.section),
      ),
    ) ?? body.at(-1);
  const closingLines = last?.proseLines.slice(-3) ?? [];
  // A concluding sentence cannot be the evidence for its own inference.
  // A short last chapter may have no independent premise of its own.
  const premiseLines = body.map((c) =>
    c.citationLines.filter((n) => n < (closingLines.at(-1) ?? 0)),
  );
  const n = Math.min(2, premiseLines.filter((rows) => rows.length).length);
  return {
    compact: briefRequested(request),
    openingLines: body[0]?.proseLines.slice(0, 2) ?? [],
    closingLines,
    premiseLines,
    bridge: body.length >= 2 && !briefRequested(request),
    premises: n,
  };
}

// A narrow diagnostic for conspicuous digests. No score or mandatory
// connective. A paragraph may contain several reports and genuine reasoning.
const announcement =
  /据.{0,24}(?:报道|消息|披露|显示)|宣布|发布|公告|获悉|新华社|记者|公司称|报道称|表示|报告显示|数据显示|同比(?:增长|下降|上升)|\b(?:reported|announced|according to|stated|published|released|unveiled)\b/i;
const reasoning =
  /因为|由于|使得|意味着|导致|解释|原因|从而|反映|对应|推断|判断|表明|说明|取决于|受制于|假如|如果|若|除非|更可能|即便|即使|抵消|挤压|放大|削弱|拖累|受益|摊薄|瓶颈|约束|无法|不足以|何以|因而|因此|反而|相反|却|转化为|归因|只有|可见|优先|并不|未必|分化|\b(?:because|therefore|implies|suggests?|explains?|if|unless|despite|constrains?|instead|whereas|limits?|cannot|which means|likely|would)\b/i;
const emptyJudgment =
  /^(?:综上(?:所述)?|由此可见|总体来看|综合来看|这(?:意味着|说明|表明))?[，,]?(?:行业|市场|公司|产业)?(?:未来)?(?:发展)?(?:前景广阔|值得(?:持续|进一步)?关注|机遇与挑战并存|仍需持续关注|有待进一步观察|未来可期|趋势向好|具有重要意义|具有重要的意义|存在不确定性|需要持续跟踪|值得持续观察)[。.!！]?$/;

function digestOnly(text: string) {
  const parts = strip(text)
    .split(/[。！？\n]|[.!?](?=\s|$)/u)
    .filter((p) => words(p).length >= 5);
  return (
    parts.length > 0 &&
    parts.every(
      (p) =>
        emptyJudgment.test(key(p)) ||
        (announcement.test(p) && !reasoning.test(p)),
    )
  );
}
export function digestIssue(prose: string[]) {
  const sentences = prose.filter((s) => words(s).length >= 8);
  return sentences.length >= 2 && sentences.every(digestOnly);
}

// Carry the interpretation forward, including uncited conditional reasoning
// near the end of a chapter. This is previous prose, never a source.
export function argumentMemory(text: string, sections: SectionEvidence[]) {
  const lines = maskNonProse(text).split('\n');
  return chapterLines(text, sections).map((c) => {
    const prose = c.proseLines.map((n) => lines[n - 1].trim());
    const decisive = prose.filter((p) => reasoning.test(p) && !digestOnly(p));
    return {
      section: c.section,
      finding: prose[0]?.slice(0, 220),
      comparison: decisive
        .find((p) => p !== prose[0] && hasCitation(p))
        ?.slice(0, 260),
      consequence: (decisive.at(-1) ?? prose.at(-1))?.slice(-280),
    };
  });
}

export const proseInstructions = [
  'Evaluate what the READER learns, not how many citations or words appear. Assess the chapter as a whole. A limitation alone, repeating the headline or saying what to check later is not analysis. Require a specific inference, a reason grounded in an observed contrast, and a rival explanation or observation that narrows or reverses that inference. Do not force causal claims.',
  'For each chapterCheck include argument with three SHORT verbatim excerpts of manuscript prose in this chapter: judgment (author’s answer), reason (how the evidence leads there), challenge (boundary, rival or reversal). Each is 6–120 characters, exact continuous text from one proseLines entry without Markdown, ellipses, or citation markers. Distinct, non-overlapping spans. Choose interpretationLine containing reason or judgment. A report of what a source said cannot by itself serve as the author’s inference.',
  'For evidence_gap quote the specific missing comparison as reason and the exact inference it prevents as judgment. challenge can be empty for a gap or a compact request. Do not classify supported analysis with caveats as a gap.',
  'If narrative.bridge is true give integration with an exact opening answer from openingLines, a distinct final implication from closingLines, and connections for narrative.premises different chapters. Each connection gives a cited fromLine from a different array in premiseLines and a short verbatim phrase in a LATER line of closingLines using that premise. Explain in the actual conclusion how the findings together change the answer. Use different phrases, not just names, and do not repeat the opening. Otherwise integration=null.',
  'A digest, a summary missing that link, or an evasive repeated caveat is a material defect. On the first pass actively rewrite the exact weak paragraph on an editable line, preserving valid evidence and the user’s limits. When submitting edits or blockers you may leave unavailable excerpts empty and integration null. The confirmation pass must point to the corrected text. Never address these defects only in notes.',
].join(' ');

function locate(fragment: string, candidates: number[], lines: string[]) {
  const excerpt = key(fragment);
  if (
    words(fragment).length < 5 ||
    excerpt.length > 160 ||
    /[\r\n]/.test(fragment) ||
    emptyJudgment.test(excerpt)
  )
    return;
  return candidates.find((n) => key(lines[n - 1]).includes(excerpt));
}
function overlap(first: string, second: string) {
  const a = words(first),
    b = words(second);
  return a.includes(b) || b.includes(a);
}

export function auditProse(
  text: string,
  sections: SectionEvidence[],
  request: string,
  checks: Check[] | undefined,
  integration: z.infer<typeof integrationSchema> | undefined,
  protectedText: string[] = [],
) {
  const lines = maskNonProse(text).split('\n');
  const chapters = chapterLines(text, sections, protectedText);
  const scope = narrativeScope(chapters, request);
  const issues: string[] = [];
  const warnings: string[] = [];
  const used = new Set<string>();
  const legacy = integration === undefined && !checks?.some((c) => c.argument);
  let analyzed = 0,
    gaps = 0;
  const results = chapters.map((c, i) => {
    const check = checks?.[i];
    const prose = c.proseLines.map((n) => lines[n - 1]);
    const fail = (msg: string) => issues.push(c.section + ' · ' + msg);
    const dispatches = prose.filter(digestOnly).length;
    if (digestIssue(prose)) fail('正文只有事件转述或空泛评价，缺少解释和判断');
    else if (dispatches >= 2 && dispatches * 2 >= prose.length)
      warnings.push(
        c.section + ' · 至少一半段落在转述事件，请核对比较能否支撑本章判断',
      );
    const a = argumentSchema.safeParse(check?.argument);
    const gap = check?.treatment === 'evidence_gap';
    const cited = prose.flatMap((p) => scanCitations(p).flatMap((c) => c.ids));
    if (
      c.counter.length &&
      !c.counter.some((q) => cited.includes(q.sourceIndex))
    )
      warnings.push(
        c.section + ' · 已选反例未直接见于正文引文，请核对处理理由',
      );
    if (!a.success || !check) {
      if (!legacy) fail('缺少逐章正文分析定位');
      return { section: c.section, verified: false };
    }
    const { judgment, reason, challenge } = a.data;
    const judgmentLine = locate(judgment, c.proseLines, lines);
    const reasonLine = locate(reason, c.proseLines, lines);
    const challengeLine = locate(challenge, c.proseLines, lines);
    const claims = [judgment, reason, ...(challenge ? [challenge] : [])];
    if (
      !judgmentLine ||
      !reasonLine ||
      !check.interpretationLine ||
      ![judgmentLine, reasonLine].includes(check.interpretationLine)
    )
      fail('判断和理由必须取自本章正文，分析行须包含其中之一');
    else if (
      claims.some((q, k) => claims.slice(0, k).some((p) => overlap(p, q))) ||
      used.has(words(reason))
    )
      fail('分析摘录重复，请分别指出判断、推导和边界');
    else if (
      gap &&
      !(
        c.eligibleLines.includes(check.line) &&
        missing.test(lines[reasonLine - 1]) &&
        consequence.test(lines[judgmentLine - 1])
      )
    )
      fail('缺口须同时定位到缺失的观测和不能作出的判断');
    else if (
      !gap &&
      (check.treatment !== 'analysis' || !c.citationLines.includes(check.line))
    )
      fail('分析缺少本章事实依据');
    else if (!gap && (!scope.compact || challenge) && !challengeLine)
      fail('正文缺少可定位的替代解释、反证或适用条件');
    else if (!gap && digestOnly(judgment) && digestOnly(reason))
      fail('原文摘录只转述消息，未说明为什么能得出判断');
    else {
      used.add(words(reason));
      if (gap) gaps++;
      else analyzed++;
      return {
        section: c.section,
        verified: true,
        judgmentLine,
        reasonLine,
        challengeLine,
      };
    }
    return { section: c.section, verified: false };
  });
  if (!legacy && checks?.length !== chapters.length)
    issues.push('逐章分析记录与实质章节数量不符');
  const refs = new Set<number>();
  if (scope.bridge && !legacy) {
    const bridge = integrationSchema.safeParse(integration);
    const b = bridge.success && bridge.data;
    if (
      !b ||
      !locate(b.opening, scope.openingLines, lines) ||
      !locate(b.conclusion, scope.closingLines, lines) ||
      overlap(b.opening, b.conclusion)
    )
      issues.push('首尾缺少可定位的回答与新增综合判断');
    if (b) {
      const claimed: string[] = [];
      for (const link of b.connections) {
        const source = scope.premiseLines.findIndex((rows) =>
          rows.includes(link.fromLine),
        );
        if (
          source < 0 ||
          !locate(
            link.phrase,
            scope.closingLines.filter((n) => n > link.fromLine),
            lines,
          ) ||
          claimed.some((p) => overlap(p, link.phrase))
        ) {
          issues.push(
            '收束段的跨章依据须来自前面的实际引文行，并在结尾分别体现',
          );
          break;
        }
        claimed.push(link.phrase);
        refs.add(source);
      }
      if (refs.size < scope.premises)
        issues.push('结尾缺少来自不同章节的证据联系');
    }
  }
  if (scope.bridge) {
    const start = scope.openingLines.map((n) => words(lines[n - 1]));
    if (scope.closingLines.some((n) => start.includes(words(lines[n - 1]))))
      issues.push('结尾逐字复用了开篇段落，需综合前文更新判断');
    // Reusing sources is often appropriate. Flag for reading, never force
    // another citation merely to improve the apparent breadth of a report.
    const ids = (n: number) =>
      scanCitations(lines[n - 1]).flatMap((s) => s.ids);
    const first = scope.openingLines.at(0),
      last = scope.closingLines.at(-1);
    if (first && last) {
      const opening = new Set(ids(first)),
        ending = new Set(ids(last));
      const shared = [...opening].filter((id) => ending.has(id));
      const interior = chapters.flatMap((c) => c.citationLines).flatMap(ids);
      if (
        shared.length >= 2 &&
        shared.length >= 0.75 * opening.size &&
        shared.length >= 0.75 * ending.size &&
        interior.some((id) => !opening.has(id) && !ending.has(id))
      ) {
        warnings.push(
          '第 ' +
            first +
            '、' +
            last +
            ' 行引用高度重合，请检查中间章节的相反证据是否改变了结尾判断',
        );
      }
    }
  }
  if (legacy)
    warnings.push('缺少逐章论证与首尾联系的原文定位，不能据此认定分析已通过');
  return {
    status: !chapters.length
      ? 'unavailable'
      : legacy
        ? 'legacy'
        : issues.length
          ? 'failed'
          : 'verified',
    chapters: chapters.length,
    analyzed,
    gaps,
    linkedChapters: refs.size,
    issues,
    warnings,
    results,
  };
}
