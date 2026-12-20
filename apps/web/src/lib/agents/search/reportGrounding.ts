import { z } from 'zod';
import type { Chunk } from '../../types';
import {
  maskNonProse,
  replaceCitations,
  scanCitations,
} from '../../utils/citations.ts';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { locatedTexts, webScope } from './reportWebParagraphs.ts';
import { sentences } from './reportProse.ts';

// A chapter-level review can miss a citation in another paragraph or a second
// page of the same filing. Assign each distinct record/page a stable task.
// Include every place it is used. Rebuild from the saved text after edits.
export const evidenceChecks = z.array(
  z.strictObject({
    id: z.number(),
    line: z.number(),
    claim: z.string(),
    quote: z.string(),
  }),
);

export const groundingInstructions = [
  'Check EVERY material factual statement in the manuscript, including headings, uncited claims, tables and all uses in citationTargets. Treat a citation as a lead. Read the actual passages. A title, navigation or legal boilerplate cannot establish an event or even an absence of disclosures.',
  'When publicationStatus flags a pre-publication copy, check that the text identifies its status and does not infer entry into force or applicability from that copy alone. Check named examples, actor, timing, direction, scope, status and causal force. A rise in production does not prove capacity expansion. A proposal, trial, forecast or candidate does not prove implementation, adoption, delivery or a result. In case studies distinguish designing a workflow from actually changing it, even if other participants in the same study made changes. Check subsequent references for the same assumption. Repeated reports may derive from one primary source. Remove unsupported names or narrow the claim to what was observed. Never fix this by appending a loosely related citation.',
  'When recommending publication, supply one evidenceChecks entry per citationTargets id. Inspect every listed line. For its most significant use copy line number, claim (an exact 4–100 character phrase from the sentence citing that source and physical page, without markup), and quote (a continuous 8–100 character excerpt from that source on that page that supports the factual premise, excluding labels). Use the original language of each text. For tables copy a cell. Never join fragments. For inferences verify their inputs. Treat marked transcriptions as provisional only.',
  'If ANY statement goes beyond its evidence, correct the affected line or block it. When edits or blockers are nonempty return evidenceChecks=[]; checks are required again on the corrected manuscript.',
].join(' ');

type Target = {
  id: number;
  sourceIndex: number;
  page: number;
  lines: number[];
};

function key(text: string) {
  // Keep boundaries between words and adjacent numeric columns.
  return text
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu, '');
}

const marked = /待核|未经核实|尚未核实|未核验|unverified|pending verification/i;
const attributed =
  /(?:年报|季报|半年报|财报|公告|研究|原文|摘录|公报|报告|数据|招标结果|调查|实验|论文|统计局|监管机构)(?:中|已|还|明确|直接|也)?(?:显示|指出|证实|确认|发现|称[，：]|表明|公布|证[明实]|披露[，：])|(?:据|根据)[^，。；]{2,40}(?:披露|报道|报导|转述|公告|调查|统计|通报)[，：]|(?:公司|集团|企业|团队|机构|[\p{Script=Han}]{2,12})(?:披露|宣布|通报|宣称)[，：]|\b(?:according to|(?:study|report|data|survey|researchers?) (?:found|revealed|reported|showed|confirms?)|announced that)\b/iu;
const achieved =
  /(?:已经?|成功)(?:完成(?:了)?|实现(?:了)?)?(?:签(?:署|订|约)|交付|验收|中标|量产|获批|投产|投运|通过认证|收回货款|全面推广|大规模应用|建成投用)(?!容量|数量|份额|比例|口径|进度)|(?:转述|转载)(?:所示|显示|列示|称)/;
const quoted =
  /(?:原文(?:为|称|写道|指出)?|直接引(?:语|用)|逐字引用|原话是|披露|写道|记载|称|指出|表示|stated|said|wrote)\s*[:：,，]?\s*[“「"]([^”」"\n]{4,300})[”」"]/gi;

const expansion =
  /(?:已(?:经)?(?:完成|实现)?(?:扩大产能|扩产)|(?:企业|厂商|公司|工厂|车企|车型|产线|基地|行业)扩产(?=\s*(?:带来|推动|提供|拉动|后|形成|导致|提振|支撑|刺激|促进|驱动|使|令|[，。]|$)))/;
// Filter explicit plans and denials within their own clause. A separate
// subsequent confirmation in the same excerpt may still establish delivery.
const tentative =
  /(?:计划|拟于?|预计|有望|尚未|并未|没有|未能|仍未|无法|不能|力争|尚待|尚无)[^。，,；;\n]{0,30}?(?:扩产|扩大产能|量产|批量生产|批量出货|通过验收|验收|交货|交付|签订合同|签署合同|签约|中标)(?!候选)/g;
// High-confidence state changes only. A reference to the previous stage is
// a common cause of invented progress. Do not attempt to infer the true state
// from a missing word or from an untranslated document.
const transitions = [
  [
    /已(?:经)?(?:正式)?中标/,
    /中标候选|评标结果|候选人/,
    /中标人(?:为|:)|中标单位|中标通知书|确定.{0,18}中标|已中标/,
  ],
  [
    /已(?:经)?(?:正式)?(?:签约|签署合同|签订合同)/,
    /中标|招标|候选人|拟签|未签/,
    /已签|已正式签|正式签|双方签|签约仪式|完成签|合同生效|已订立|合同于.{1,24}签|签署了合同|签订了合同/,
  ],
  [
    /已(?:经)?(?:实现|进入)?(?:批量生产|量产)/,
    /送样|验证|试产|研发|产品进展/,
    /量产|批量生产|批量出货/,
  ],
  [
    /已(?:经)?(?:完成交付|交付|通过验收|完成验收)/,
    /中标|候选人|采购预算|招标/,
    /交货|交付|验收/,
  ],
  [expansion, /产量|生产量/, /扩产|产能|扩建/],
  [
    /(?:重排|调整|改造|重组|重整|改进)(?:了)?[\p{Script=Han}]{0,8}?(?:生产流程|工序|流程)|(?:已|实际)(?:采用|执行|实施|启用)了?(?:这套|该|新)?(?:方案|工艺)/u,
    /(?:提出|设计|制定|拟定|起草)了?[^。，；\n]{0,18}(?:方案|计划)/,
    /(?:重排|调整|改造|重组|重整|改进)(?:了)?[^。，；\n]{0,8}(?:流程|工序)|(?:已|实际)(?:采用|执行|实施|启用)/,
  ],
  [/同名转载|系转载|确认为转载/, /公告|项目名称/, /转载|转发|原文链接/],
] as const;
const hypothetical =
  /(?:如果|假如|假设|若|即使|即便|除非|能否|是否|可能|不(?:能|足以|代表|等于)|未能|尚未|并非|无法|没有|不宜)[^。；]*$/;
function unsupportedTransition(sentence: string, passages: string[]) {
  if (!passages.length || passages.some((p) => !/\p{Script=Han}/u.test(p)))
    return;
  for (const [assertion, precursor, evidence] of transitions) {
    const match = assertion.exec(sentence);
    if (
      !match ||
      hypothetical.test(sentence.slice(0, match.index)) ||
      /(?:计划|拟|设计|建议|考虑|准备|试图|打算|提出|希望|有待)(?:如何|要|进一步)?$/.test(
        sentence.slice(0, match.index),
      ) ||
      /[?？]$/.test(sentence)
    )
      continue;
    if (
      passages.some((p) => precursor.test(p)) &&
      !passages.some((p) => evidence.test(p.replace(tentative, ' ')))
    )
      return match[0];
  }
}

// Only require a same-sentence source for explicit observations. A question,
// conditional or a reasoned inference may legitimately have no new citation.
function uncitedObservation(sentence: string) {
  if (/[?？][”’」』]*$/.test(sentence)) return false;
  const observation = attributed.exec(sentence) ?? achieved.exec(sentence);
  if (!observation) return false;
  const prefix = sentence.slice(0, observation.index + observation[0].length);
  // A proposed test can name a subset ("核对已验收设备的数量") without
  // asserting that the event occurred for a particular project.
  if (
    /^(?:已|已经)/.test(observation[0]) &&
    /(?:须|需|应|可|建议|有待)(?:要|当)?(?:另行|进一步|逐项)?(?:核实|核对|检查|对照|比较|统计|追踪|区分)$/.test(
      sentence.slice(0, observation.index),
    )
  )
    return false;
  return !/(?:如果|假如|假设|若(?:要|能|是)?|即使|即便|除非|能否|是否|例如假定|未能|无法|不(?:能|足以|代表|等于)|并非|不宜|尚未|没有|缺乏|\b(?:if|suppose|whether|unless|would|could|cannot|not)\b)[^。；]*$/i.test(
    prefix,
  );
}

// A quotation can end with punctuation inside the closing quote followed by
// its reference. Do not lend the next sentence's source to ordinary prose.
function statements(line: string) {
  const groups: string[] = [];
  for (const part of sentences(line)) {
    if (/[。！？][”」』]\**$/.test(groups.at(-1) ?? '') && /^\[\d/.test(part)) {
      groups[groups.length - 1] += part;
    } else groups.push(part);
  }
  return groups;
}

function citingRefs(sentence: string, target: Target) {
  return scanCitations(sentence).filter(
    (c) =>
      c.ids.includes(target.sourceIndex) &&
      (target.page ? c.pages.includes(target.page) : !c.pages.length),
  );
}

export function citationReview(
  text: string,
  sources: Chunk[],
  protectedText: string[] = [],
) {
  const original = text.split('\n');
  const excluded = new Set(protectedText.flatMap((p) => p.split('\n')));
  const lines = maskNonProse(text).split('\n');
  const records = sources.map((source) =>
    evidencePassages(source).map((part) => ({
      page: part.page ?? source.metadata.page ?? 0,
      provisional:
        part.needsReview ||
        source.metadata.unverified ||
        ['vision', 'ocr'].includes(source.metadata.method),
      content: part.content,
      text: part.text,
    })),
  );
  const targets = new Map<string, Target>();
  const issues = new Set<string>();
  function excerpts(target: Target, sentence: string) {
    if (sources[target.sourceIndex - 1]?.metadata.evidenceType !== 'excerpt')
      return [];
    const passages = records[target.sourceIndex - 1].filter(
      (p) =>
        p.page === target.page && (!p.provisional || marked.test(sentence)),
    );
    const requested = target.page
      ? undefined
      : webScope(sentence, citingRefs(sentence, target));
    return locatedTexts(passages, requested).map(key);
  }
  for (const [i, line] of lines.entries()) {
    if (!line.trim() || excluded.has(original[i]) || /^\s*#/.test(line))
      continue;
    const n = i + 1;
    for (const sentence of statements(line)) {
      const citations = scanCitations(sentence);
      const plain = replaceCitations(sentence, () => '')
        .replace(/[*_]/g, '')
        .trim();
      const direct = [...plain.matchAll(quoted)];
      if (
        !citations.length &&
        !line.includes('|') &&
        expansion.test(plain) &&
        !hypothetical.test(plain.split(expansion)[0]) &&
        !/[?？]$/.test(plain)
      )
        issues.add(
          '第 ' +
            n +
            ' 行扩产判断须在同句提供产能依据，不能仅凭产量变化推断扩产。',
        );
      if (
        !citations.length &&
        !line.includes('|') &&
        (uncitedObservation(plain) || direct.length)
      )
        issues.add(
          '第 ' +
            n +
            ' 行的归因或已发生事件缺少同句引文。回到原文核对主体和进展，补上实际出处或删改无依据的事实。待核句段 ' +
            plain.slice(0, 150),
        );
      const passages: string[] = [];
      for (const c of citations)
        for (const sourceIndex of c.ids)
          for (const page of c.pages.length ? c.pages : [0]) {
            const code = sourceIndex + '/' + page;
            const target = targets.get(code) ?? {
              id: targets.size + 1,
              sourceIndex,
              page,
              lines: [] as number[],
            };
            targets.set(code, target);
            if (target.lines.at(-1) !== n) target.lines.push(n);
            const material = excerpts(target, sentence);
            if (!material.length)
              issues.add(
                '第 ' +
                  n +
                  ' 行 [' +
                  sourceIndex +
                  '] 缺少该位置可用的原文，请核对编号、物理页、网页段号及待核标记。',
              );
            passages.push(...material);
          }
      const state = unsupportedTransition(plain, passages);
      if (state)
        issues.add(
          '第 ' +
            n +
            ' 行所引摘录不能确认“' +
            state +
            '”，请回到实际进度、原口径或明确的不确定性。',
        );
      if (
        citations.length &&
        direct.some(
          ([, quote]) => !passages.some((p) => p.includes(key(quote))),
        )
      )
        issues.add(
          '第 ' +
            n +
            ' 行的直接引语与所引原文不符，请核对原句，避免把推断写成引语。',
        );
    }
  }
  const list = [...targets.values()];
  function verify(checks: z.infer<typeof evidenceChecks>) {
    const errors = [...issues];
    const matches = new Map(checks.map((check) => [check.id, check]));
    if (
      checks.length !== matches.size ||
      checks.some((c) => !Number.isSafeInteger(c.id) || !list[c.id - 1])
    )
      errors.push(
        'Match citationTargets ids exactly once, without extra entries.',
      );
    for (const target of list) {
      const check = matches.get(target.id);
      const label =
        'citationTargets id ' +
        target.id +
        ' [' +
        target.sourceIndex +
        '] page ' +
        target.page +
        ': ';
      if (!check || !target.lines.includes(check.line)) {
        errors.push(label + 'choose a listed line ' + target.lines.join('/'));
        continue;
      }
      const choice = key(check.claim.replace(/[*_]/g, ''));
      const quote = key(check.quote);
      const candidates = statements(lines[check.line - 1]).filter(
        (s) =>
          citingRefs(s, target).length &&
          key(
            replaceCitations(s, () => '')
              .replace(/[(（](?:PDF\s*)?第\s*\d+\s*页[)）]/gi, '')
              .replace(/[(（]\s*网页\s*第[^)）\n]{1,256}段\s*[)）]/g, '')
              .replace(/[*_]/g, ''),
          ).includes(choice),
      );
      if (
        !candidates.length ||
        !/[\p{L}\p{N}]/u.test(choice) ||
        choice.length < (lines[check.line - 1].includes('|') ? 1 : 4) ||
        choice.length > 160 ||
        /[\r\n]/.test(check.claim)
      ) {
        errors.push(
          label +
            'copy an exact 4–100 character phrase from the sentence citing this record and page on line ' +
            check.line +
            '.',
        );
        continue;
      }
      if (
        quote.length < 8 ||
        quote.length > 180 ||
        !/[\p{L}\p{N}]/u.test(quote) ||
        !candidates.some((s) =>
          excerpts(target, s).some((text) => text.includes(quote)),
        )
      )
        errors.push(
          label +
            'copy one exact supporting 8–100 character phrase from the cited passage, respecting any explicit web paragraph numbers. Omit location labels.',
        );
    }
    return errors;
  }
  return { targets: list, issues: [...issues], verify };
}
