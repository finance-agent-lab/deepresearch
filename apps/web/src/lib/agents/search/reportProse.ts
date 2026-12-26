import { z } from 'zod';
import {
  maskNonProse,
  replaceCitations,
  scanCitations,
  trailingCitations,
} from '../../utils/citations.ts';
import { hasCitation, titleKey } from './reportAudit.ts';
import { narrativeBody } from './reportDesign.ts';
import { missing, consequence } from './financialReview.ts';
import type { SectionEvidence } from './types';

const strip = (text: string) =>
  replaceCitations(text, () => '')
    .replace(
      /[(（](?:PDF\s*)?(?:物理\s*)?(?:第\s*\d+(?:[,，、–—至~-]\s*\d+)*\s*页|(?:pp?|pages?)\.?\s*\d+(?:[,，–—~-]\s*\d+)*)[）)]/gi,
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

// Keep complete sentences, including punctuation, decimal points and PDF
// locators. These boundaries are shared by memory, grounding and numeric audits.
export function sentenceRanges(line: string) {
  const parts: { start: number; end: number; text: string }[] = [];
  let start = 0;
  function append(end: number) {
    const raw = line.slice(start, end);
    const text = raw.trim();
    if (text) {
      const offset = start + raw.length - raw.trimStart().length;
      parts.push({ start: offset, end: offset + text.length, text });
    }
    start = end;
  }
  for (const m of line.matchAll(
    /[。！？]+[”’」』]*\**|(?<!\b(?:pp?|dr|mrs?|ms|prof|e\.g|i\.e))[.!?](?=\s|$)/giu,
  )) {
    if (m.index < start) continue;
    let end = m.index + m[0].length;
    if (/[”’」』]\**$/u.test(m[0])) {
      end += trailingCitations(line.slice(end));
      if (/[。！？]/u.test(line[end] ?? '')) end++;
    }
    append(end);
  }
  append(line.length);
  return parts;
}

export function sentences(line: string) {
  return sentenceRanges(line).map((part) => part.text);
}

// Ignore typographic differences and citation changes, but preserve years,
// signs and decimal points so a parallel comparison is not treated as a copy.
function proseKey(text: string) {
  return key(text).replace(
    /[。！？!?，、,:;：；“”’‘]|(?<!\d)\.|\.(?!\d)/gu,
    '',
  );
}

export function repeatedProseIssues(
  text: string,
  prior = '',
  protectedText: string[] = [],
) {
  const protectedLines = new Set(protectedText.flatMap((s) => s.split('\n')));
  const seen = new Map<string, string>();
  const issues: string[] = [];
  const cells = (row: string) =>
    row
      .trim()
      .replace(/^\||\|$/g, '')
      .split(/(?<!\\)\|/)
      .map((s) => s.trim().normalize('NFKC'));
  const numericCell = (cell: string) =>
    /^(?!(?:19|20)\d{2}(?:年|$))[+−-]?\d[\d,.]*(?:%|‰|\p{L}+)?$/u.test(
      strip(cell),
    );
  function scan(value: string, previous: boolean) {
    const raw = value.split('\n');
    const lines = maskNonProse(value).split('\n');
    // Compare only complete rectangular tables. Sort whole rows so each
    // amount stays attached to its subject, period, source and page.
    for (let i = 0; i + 3 < lines.length; i++) {
      if (!/^ {0,3}\S.*\|/.test(lines[i]) || !/^[\s|:-]+$/.test(lines[i + 1]))
        continue;
      const header = cells(lines[i]).map((s) =>
        s === '报告期间' ? '报告期' : s,
      );
      const alignment = cells(lines[i + 1]);
      if (
        header.length < 2 ||
        alignment.length !== header.length ||
        !alignment.every((c) => /^:?-+:?$/.test(c))
      )
        continue;
      const start = i;
      let end = start + 2;
      while (lines[end]?.includes('|')) end++;
      i = end - 1;
      const block = lines.slice(start, end);
      if (
        block.some(
          (s, j) => s !== raw[start + j] || (j > 1 && protectedLines.has(s)),
        )
      )
        continue;
      const rows = block.slice(2).map(cells);
      if (
        rows.some((r) => r.length !== header.length) ||
        rows.filter((r) => r.some(numericCell)).length < 2
      )
        continue;
      const id =
        'table:' +
        JSON.stringify([header, rows.map((r) => JSON.stringify(r)).sort()]);
      const location =
        (previous ? '前文' : '') + '第 ' + (start + 1) + '–' + end + ' 行';
      const source = seen.get(id);
      if (source && !previous)
        issues.push(
          location +
            '与' +
            source +
            '的数表完全重复。删除后表，引用前表并保留必要的原始引注，说明本节新增的判断。',
        );
      else seen.set(id, location);
    }
    for (const [i, line] of lines.entries()) {
      if (protectedLines.has(raw[i]) || !isProse(line)) continue;
      const parts = sentences(strip(line));
      // A single observation may legitimately anchor two different arguments.
      // Look for a copied whole paragraph or two consecutive copied sentences.
      const excerpts = [line, ...parts.slice(1).map((s, j) => parts[j] + s)];
      const location = (previous ? '前文' : '') + '第 ' + (i + 1) + ' 行';
      for (const [j, excerpt] of excerpts.entries()) {
        const token = proseKey(excerpt);
        const minimum =
          /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
            token,
          )
            ? 28
            : 64;
        if (token.length < minimum) continue;
        const id = (j ? 'pair:' : 'line:') + token;
        const source = seen.get(id);
        if (source && !previous) {
          issues.push(
            location +
              '与' +
              source +
              '有重复论述。保留必要依据并说明本段独有的推论。',
          );
          break;
        }
        seen.set(id, location);
      }
    }
  }
  if (prior) scan(prior, true);
  scan(text, false);
  return issues;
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
      if (!/^ {0,3}##[ \t]/.test(line)) continue;
      const heading = original[i];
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
    .filter((c) => c.role !== 'format')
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

// Compare a cited observation together with its immediate qualification.
// Require substantial overlap in BOTH directions so a brief recap within
// a new comparison does not look like a repeated passage.
type Point = { chapter: Chapter; line: number; grams: Set<string> };
function similarPoint(a: Set<string>, b: Set<string>) {
  const needed = Math.max(a.size, b.size) * 0.74;
  if (Math.min(a.size, b.size) < needed) return false;
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared++;
  return shared >= needed;
}

// The same pair of measurements may legitimately support a second inference.
// Give the editor locations to compare, without treating reuse as a defect.
export function reusedComparisons(text: string, chapters: Chapter[]) {
  const lines = maskNonProse(text).split('\n');
  const previous = new Map<number, Map<string, number>[]>();
  const points = new Map<string, Point[]>();
  const warnings: string[] = [];
  for (const chapter of chapters) {
    const current = new Map<number, Map<string, number>>();
    const flagged = new Set<number>();
    for (const n of chapter.proseLines) {
      const line = lines[n - 1];
      const length = Array.from(strip(line).replace(/\s+/g, '')).length;
      if (length > 500)
        warnings.push(
          `第 ${n} 行单段过长（${length} 个可读字符）。请保留核心判断、依据和关键限制，精简反复列举的检验条件。`,
        );
      const parts = sentences(line);
      for (const [i, sentence] of parts.entries()) {
        const citations = scanCitations(sentence);
        const sources = new Set(citations.flatMap((c) => c.ids));
        if (sources.size !== 1) continue;
        const [id] = sources;
        const next = parts[i + 1];
        const point = proseKey(
          sentence + (next && !hasCitation(next) ? next : ''),
        );
        if (
          !flagged.has(id) &&
          point.length >= 36 &&
          /\p{Script=Han}/u.test(point)
        ) {
          const pages = [...new Set(citations.flatMap((c) => c.pages))].sort();
          const anchors = point.match(
            /[+−-]?\d+(?:\.\d+)?(?:%|个百分点|万?亿元|万元)?|高于|低于|上升|下降|增长|减少|相比|对比|相反/g,
          );
          const ref = JSON.stringify([id, pages, anchors]);
          const grams = new Set(
            Array.from({ length: point.length - 2 }, (_, j) =>
              point.slice(j, j + 3),
            ),
          );
          const history = points.get(ref) ?? [];
          const other = history.find(
            (p) => p.chapter !== chapter && similarPoint(grams, p.grams),
          );
          if (other) {
            warnings.push(
              `第 ${other.line} 行和第 ${n} 行对来源 [${id}] 的同一要点表述相近。保留新增比较或推论，压缩重复的事实和限定。`,
            );
            flagged.add(id);
          }
          history.push({ chapter, line: n, grams });
          points.set(ref, history);
        }
        for (const [value] of key(sentence).matchAll(
          /[-−]?\d+(?:,\d{3})*(?:\.\d+)?(?:%|个百分点|万?亿元|万元|亿块|万台|万辆|万吨)/gu,
        )) {
          const metrics = current.get(id) ?? new Map<string, number>();
          metrics.set(value.replaceAll(',', '').replace('−', '-'), n);
          current.set(id, metrics);
        }
      }
    }
    for (const [id, metrics] of current) {
      if (metrics.size < 2) continue;
      const history = previous.get(id) ?? [];
      for (const other of history) {
        const shared = [...metrics.keys()].filter((v) => other.has(v));
        if (shared.length < 2) continue;
        const locations = (rows: Map<string, number>) =>
          [...new Set(shared.map((v) => rows.get(v)!))]
            .sort((a, b) => a - b)
            .join('、');
        warnings.push(
          `第 ${locations(other)} 行和第 ${locations(metrics)} 行复用了来源 [${id}] 的多项数值，请核对后文是否有新增推论`,
        );
        break;
      }
      history.push(metrics);
      previous.set(id, history);
    }
  }
  return warnings;
}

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

// Locate a test of the central explanation in the manuscript itself. Both
// outcomes must be developed together, not assembled from unrelated chapters.
export const contrastSchema = z
  .strictObject({
    observationLine: z.number(),
    alternative: z.string(),
    test: z.string(),
    firstOutcome: z.string(),
    secondOutcome: z.string(),
  })
  .nullable();

export function contrastIssue(
  text: string,
  chapters: Chapter[],
  contrast: z.infer<typeof contrastSchema>,
) {
  if (!contrast) return '缺少可定位的竞争解释及区分两种解释的检验。';
  const lines = maskNonProse(text).split('\n');
  const { observationLine, alternative, test, firstOutcome, secondOutcome } =
    contrast;
  if (!chapters.some((c) => c.citationLines.includes(observationLine)))
    return '检验必须从正文实际引用过的观测出发。';
  const parts = [alternative, test, firstOutcome, secondOutcome];
  if (parts.some((s, i) => parts.slice(0, i).some((p) => overlap(p, s))))
    return '请分别指出竞争解释、检验方法和两种结果，不能复用同一句话。';
  if (
    !locate(
      alternative,
      chapters.flatMap((c) => c.proseLines),
      lines,
    )
  )
    return '竞争解释须出自正文，不能由审稿意见补写。';
  for (const chapter of chapters) {
    const candidates = chapter.proseLines.filter((n) => n >= observationLine);
    const fields = [test, firstOutcome, secondOutcome];
    const rows = fields.map((s) => locate(s, candidates, lines));
    if (!rows.every(Boolean)) continue;
    if (
      !fields.some((s, i) =>
        fields
          .slice(0, i)
          .some(
            (p, j) =>
              rows[i] === rows[j] && intersect(p, s, lines[rows[i]! - 1]),
          ),
      )
    )
      return;
  }
  return '请在同一章正文定位检验方法和两种不同结果对判断的影响，必须在引文行或其后，且摘录不能重叠。';
}
// The counter index binds a decision to one exact passage, including two
// different paragraphs on the same page of a single publication.
export const counterChecks = z.array(
  z.strictObject({
    counterIndex: z.number(),
    disposition: z.enum(['accepted', 'weakened', 'excluded', 'unresolved']),
    line: z.number(),
    quote: z
      .string()
      .describe(
        'Source only. Use the exact quoteToken from chapter.counter[counterIndex-1] or its verbatim original passage.',
      ),
    observation: z
      .string()
      .describe(
        'Manuscript only. A verbatim excerpt or @m token on the cited line showing this observation.',
      ),
    reason: z
      .string()
      .describe(
        'Distinct verbatim manuscript excerpt or @m token explaining why the evidence matters.',
      ),
    effect: z
      .string()
      .describe(
        'Distinct verbatim manuscript excerpt or @m token showing the effect on the conclusion. No reviewer commentary.',
      ),
  }),
);

// Only the resolver adds these addresses after strict model validation.
// Replay must recheck each address against the saved text and chapter.
const resolvedCounters = z.array(counterChecks.element.extend({
  reasonLine: z.number().int().positive().optional(),
  effectLine: z.number().int().positive().optional(),
}));

type Check = {
  counterChecks?: z.infer<typeof counterChecks>;
  line: number;
  treatment?: string;
  interpretationLine?: number;
  argument?: z.infer<typeof argumentSchema>;
};

export function narrativeScope(chapters: Chapter[], concise: boolean) {
  const body = narrativeBody(chapters);
  // Executive summaries often start with “综合判断” or “Conclusions”.
  // Use the actual end of the argument, never its opening as its own close.
  const last = body.at(-1);
  const closingLines = last?.proseLines.slice(-3) ?? [];
  // A concluding sentence cannot be the evidence for its own inference.
  // A short last chapter may have no independent premise of its own.
  const premiseLines = body.map((c) =>
    c.citationLines.filter((n) => n < (closingLines.at(-1) ?? 0)),
  );
  const n = Math.min(2, premiseLines.filter((rows) => rows.length).length);
  return {
    compact: concise,
    openingLines: body[0]?.proseLines.slice(0, 2) ?? [],
    closingLines,
    premiseLines,
    bridge: body.length >= 2 && !concise,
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
  const statements = prose
    .flatMap((s) => sentences(strip(s)))
    .filter((s) => words(s).length >= 5);
  return statements.length >= 2 && statements.every(digestOnly);
}

// Budgets are soft for a single sentence. Never cut a qualifier, number,
// citation or page locator in half to meet a character target.
function memoryExcerpt(line: string | undefined, budget: number, tail = false) {
  if (!line || line.length <= budget) return line;
  const parts = sentences(line);
  if (tail) parts.reverse();
  let result = '';
  for (const part of parts) {
    if (result && part.length + result.length + 1 > budget) break;
    result = (tail ? part + ' ' + result : result + ' ' + part).trim();
  }
  return result;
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
      finding: memoryExcerpt(prose[0], 220),
      comparison: memoryExcerpt(
        decisive.find((p) => p !== prose[0] && hasCitation(p)),
        260,
      ),
      consequence: memoryExcerpt(decisive.at(-1) ?? prose.at(-1), 280, true),
    };
  });
}

export const proseInstructions = [
  'In counterChecks, disposition describes the effect of the candidate objection on its exact proposition, not acceptance of a source. Use accepted for a decisive counterexample, weakened for evidence reducing plausibility without contradiction, excluded when the observation is not contrary evidence on this basis, and unresolved when its effect cannot be assessed. Distinguish a true negative from an unavailable measurement. The manuscript itself must explain the effect.',
  'For a long report with narrative.bridge and at least one analysis chapter, require ONE consequential test of the central uncertainty. Give contrast with observationLine (a cited premise), alternative (credible rival interpretation from prose), test (one concrete discriminating comparison), firstOutcome and secondOutcome (how two different possible results change what can be concluded). Use four separate short verbatim phrases, 6–120 characters each. Locate test and both implications in the SAME substantive chapter, on or after observationLine. Check that this comparison actually separates the stated rivals. Ask what each rival predicts, and whether an unmeasured change could produce either outcome. A mismatch between a proxy and the target does not identify its cause. Where several factors move together, do not attribute the result to one component. Require matched scope, time and outcomes or a narrowed inference. Reject generic calls to monitor, ungrounded predictions, and tautologies. If missing, improve the prose. With edits, blockers, no analysis or no bridge use contrast=null.',
  'Treat reusedComparisons as leads only. Keep new comparisons and inferences. Where a later passage merely restates an earlier contrast, develop its distinct implication using existing evidence. In a long paragraph trim repeated conditions before adding more qualifications. Preserve supported observations and citations. Length and reuse alone are never blockers.',
  'Stress-test the decision rule with a counterexample. Could a decline meet the stated success criterion? Lack of an increase includes declines. Lack of significance does not demonstrate equivalence. For joint outcomes check all conditions on the same units. Check group counts, timing, denominator changes, and whether the actual contrast identifies the effect claimed. A component shared by both arms cannot be judged effective from their difference. Narrow conclusions and recommendations accordingly.',
  'Evaluate what the READER learns, not how many citations or words appear. Assess the chapter as a whole. A limitation alone, repeating the headline or saying what to check later is not analysis. Require a specific inference, a reason grounded in an observed contrast, and a rival explanation or observation that narrows or reverses that inference. Do not force causal claims.',
  'Return counterChecks in chapter.counter order, [] when empty or proposing edits. Each counterIndex is 1-based. Recheck each challenge under its own definition. A historical challenge does not establish a current conflict. A passage can be compatible with one proposition and exclude another. Do not demand opposition where there is none. Quote only the source in quote (6–100 continuous characters). Select separate verbatim spans in the chapter for observation (with its cited line), reason and effect (6–120 characters each). They can be in one sentence. Use line-specific @m tokens for repeated wording, or choose literal reason and effect excerpts unique to this chapter. Explain in limitation which inference survives and which changes. Never invent a missing effect or accept a citation about a different observation. Correct or block an overlooked material change.',
  'For each chapterCheck include argument with three SHORT verbatim excerpts of manuscript prose in this chapter: judgment (author’s specific conclusion, never a bare yes or no), reason (how the evidence leads there), challenge (boundary, rival or reversal). Each is 6–120 characters including at least five letters or Han characters, exact continuous text from one proseLines entry without Markdown, ellipses, or citation markers. Distinct, non-overlapping spans. Choose interpretationLine containing reason or judgment. A report of what a source said cannot by itself serve as the author’s inference.',
  'For evidence_gap quote the specific missing comparison as reason and the exact inference it prevents as judgment. challenge can be empty for a gap or a compact request. Do not classify supported analysis with caveats as a gap.',
  'If narrative.bridge is true give integration with an exact opening answer from openingLines, a distinct final implication from closingLines, and connections for narrative.premises different chapters. Each connection gives a cited fromLine from a different array in premiseLines and a short verbatim phrase in a LATER line of closingLines using that premise. Explain in the actual conclusion how the findings together change the answer. Use different phrases, not just names, and do not repeat the opening. Otherwise integration=null.',
  'A digest, a summary missing that link, or an evasive repeated caveat is a material defect. On the first pass actively rewrite the exact weak paragraph on an editable line, preserving valid evidence and the user’s limits. When submitting edits or blockers you may leave unavailable excerpts empty and integration null. The confirmation pass must point to the corrected text. Never address these defects only in notes.',
].join(' ');

export function excerptProblem(fragment: string) {
  const count = words(fragment).length;
  if (count < 5)
    return (
      '仅有' +
      count +
      '个文字字符，至少需要5个，标点、数字和引用不计。请摘录完整的具体判断或推理。'
    );
  if (key(fragment).length > 160)
    return '摘录过长，请选取6至120字符的连续短语。';
  if (/[\r\n]/.test(fragment)) return '摘录跨行，请选取同一行的连续原文。';
  if (emptyJudgment.test(key(fragment)))
    return '内容空泛，请选择能表达具体推论的正文。';
}

function locate(
  fragment: string,
  candidates: number[],
  lines: string[],
  preferred?: number,
) {
  if (excerptProblem(fragment)) return;
  const excerpt = key(fragment);
  const matches = (n: number) => key(lines[n - 1]).includes(excerpt);
  // A question and its answer can repeat a phrase. Honour the reviewer's
  // actual interpretation line only if this chapter contains the span there.
  if (preferred && candidates.includes(preferred) && matches(preferred))
    return preferred;
  return candidates.find(matches);
}
function overlap(first: string, second: string) {
  const a = proseKey(first),
    b = proseKey(second);
  return a.includes(b) || b.includes(a);
}

function counterLine(fragment: string, chapter: number[], lines: string[], address?: number) {
  if (excerptProblem(fragment)) return;
  const text = key(fragment);
  if (address !== undefined)
    return chapter.includes(address) && key(lines[address - 1]).includes(text)
      ? address
      : undefined;
  // A repeated phrase in a hypothesis and a conclusion has no unique
  // address. Never move it to the first paragraph during resolution.
  const matches = chapter.filter((n) => key(lines[n - 1]).includes(text));
  return matches.length === 1 ? matches[0] : undefined;
}

// Even the earliest possible first quotation must end before the latest
// possible second one starts (or vice versa). A shared line alone is fine.
function intersect(first: string, second: string, line: string) {
  const text = key(line);
  const a = key(first),
    b = key(second);
  return (
    text.indexOf(a) + a.length > text.lastIndexOf(b) &&
    text.indexOf(b) + b.length > text.lastIndexOf(a)
  );
}

export function auditProse(
  text: string,
  sections: SectionEvidence[],
  concise: boolean,
  checks: Check[] | undefined,
  integration: z.infer<typeof integrationSchema> | undefined,
  protectedText: string[] = [],
) {
  const lines = maskNonProse(text).split('\n');
  const chapters = chapterLines(text, sections, protectedText);
  const scope = narrativeScope(chapters, concise);
  const issues = repeatedProseIssues(text, '', protectedText);
  const warnings = reusedComparisons(text, chapters);
  const counterLines = new Map<string, { reasonLine: number; effectLine: number }>();
  const used = new Set<string>();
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
    const decisions = resolvedCounters.safeParse(check?.counterChecks);
    const handled = decisions.success ? decisions.data : [];
    if (!decisions.success || handled.length !== c.counter.length)
      fail('每条反证都须定位到原文、正文观测、处置理由和对判断的影响');
    for (const [j, pointer] of c.counter.entries()) {
      const d = handled[j];
      if (!d) continue;
      const reason = counterLine(d.reason, c.proseLines, lines, d.reasonLine);
      const effect = counterLine(d.effect, c.proseLines, lines, d.effectLine);
      if (reason && effect) counterLines.set(i + '/' + j, { reasonLine: reason, effectLine: effect });
      const target = key(d.quote);
      const observation = key(d.observation);
      const cited =
        c.proseLines.includes(d.line) &&
        sentences(lines[d.line - 1]).some(
          (sentence) =>
            key(sentence).includes(observation) &&
            scanCitations(sentence).some(
              (ref) =>
                ref.ids.includes(pointer.sourceIndex) &&
                (pointer.page
                  ? ref.pages.includes(pointer.page)
                  : !ref.pages.length),
            ),
        );
      const otherPassage = c.supporting.some(
        (s) =>
          s.sourceIndex === pointer.sourceIndex &&
          s.page === pointer.page &&
          key(s.quote).includes(observation) &&
          !key(pointer.quote).includes(observation),
      );
      const errors = [];
      if (d.counterIndex !== j + 1) errors.push('counterIndex 顺序错误');
      if (
        pointer.needsReview ||
        target.length < 6 ||
        target.length > 120 ||
        !key(pointer.quote).includes(target)
      )
        errors.push('quote 须匹配此条原文');
      if (!cited || observation.length < 4 || otherPassage)
        errors.push('observation 须定位到引用此条原文的正文句');
      if (!reason) errors.push('reason 未唯一定位到正文，请选对应行的 @m 或本章唯一的原文片段');
      if (!effect) errors.push('effect 未唯一定位到正文，请选对应行的 @m 或本章唯一的原文片段');
      if (
        overlap(d.observation, d.reason) ||
        overlap(d.observation, d.effect) ||
        overlap(d.reason, d.effect) ||
        (reason &&
          reason === effect &&
          intersect(d.reason, d.effect, lines[reason - 1]))
      )
        errors.push('observation、reason、effect 须分别摘录，不能重叠');
      if (errors.length) fail('反证 ' + (j + 1) + ' ' + errors.join('，'));
    }
    if (!a.success || !check) {
      fail('缺少逐章正文分析定位');
      return { section: c.section, verified: false };
    }
    const { judgment, reason, challenge } = a.data;
    const judgmentLine = locate(
      judgment,
      c.proseLines,
      lines,
      check.interpretationLine,
    );
    const reasonLine = locate(
      reason,
      c.proseLines,
      lines,
      check.interpretationLine,
    );
    const challengeLine = locate(challenge, c.proseLines, lines);
    const claims = [judgment, reason, ...(challenge ? [challenge] : [])];
    const locations = [judgmentLine, reasonLine, challengeLine];
    if (
      !judgmentLine ||
      !reasonLine ||
      !check.interpretationLine ||
      ![judgmentLine, reasonLine].includes(check.interpretationLine)
    ) {
      if (!judgmentLine)
        fail(
          'argument.judgment ' +
            (excerptProblem(judgment) ??
              '未逐字定位到本章正文，请核对标点及引文位置。'),
        );
      if (!reasonLine)
        fail(
          'argument.reason ' +
            (excerptProblem(reason) ??
              '未逐字定位到本章正文，请核对标点及引文位置。'),
        );
      if (![judgmentLine, reasonLine].includes(check.interpretationLine))
        fail('分析行须包含有效判断或理由，不能仅包含边界。');
    } else if (
      claims.some((q, k) =>
        claims.slice(0, k).some((p, j) => {
          const row = locations[k];
          return (
            overlap(p, q) ||
            (row && row === locations[j] && intersect(p, q, lines[row - 1]))
          );
        }),
      ) ||
      used.has(proseKey(reason))
    )
      fail('分析摘录重复或重叠，请分别指出判断、推导和边界');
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
      used.add(proseKey(reason));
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
    // Apply the same length, citation and markup rules to retry hints.
    // An excerpt may occur in several paragraphs. Do not select one for the editor.
    const matches = (s: string) =>
      c.proseLines.filter((n) => locate(s, [n], lines));
    return {
      section: c.section,
      verified: false,
      judgmentLines: matches(judgment),
      reasonLines: matches(reason),
    };
  });
  if (checks?.length !== chapters.length)
    issues.push('逐章分析记录与实质章节数量不符');
  const refs = new Set<number>();
  if (scope.bridge) {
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
    const start = scope.openingLines.map((n) => proseKey(lines[n - 1]));
    if (scope.closingLines.some((n) => start.includes(proseKey(lines[n - 1]))))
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
  return {
    status: !chapters.length
      ? 'unavailable'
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
    counterEvidence: chapters.flatMap((c, i) =>
      c.counter.map((p, j) => ({
        section: c.section,
        sectionIndex: sections.findIndex((s) => s.section === c.section) + 1,
        counterIndex: j + 1,
        ...counterLines.get(i + '/' + j),
        sourceIndex: p.sourceIndex,
        page: p.page,
        quote: p.quote,
        challenge: p.challenge,
        decision: checks?.[i]?.counterChecks?.[j],
      })),
    ),
  };
}
