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
import { focusedClaim } from './reportQuoteLocations.ts';

// Keep source/page coverage and bind separate material assertions on that
// page to their actual sentences. Rebuild from the saved text after edits.
export const evidenceChecks = z.array(
  z.strictObject({
    id: z.number(),
    line: z.number(),
    claim: z.string(),
    quote: z.string(),
  }),
);
// A page cited by a large table still needs multiple checkable locations.
// This bound is independent of the model so saved targets replay identically.
export const pageReviewRows = 16;

export const groundingScope = [
  'Check EVERY material factual statement in the manuscript, including headings, uncited claims, tables and all uses in citationTargets. Treat a citation as a lead. Read the actual passages. A title, navigation or legal boilerplate cannot establish an event or even an absence of disclosures.',
  'When publicationStatus flags a pre-publication copy, check that the text identifies its status and does not infer entry into force or applicability from that copy alone. Check named examples, actor, timing, direction, scope, status and causal force. A rise in production does not prove capacity expansion. A proposal, trial, forecast or candidate does not prove implementation, adoption, delivery or a result. In case studies distinguish designing a workflow from actually changing it, even if other participants in the same study made changes. Check subsequent references for the same assumption. Repeated reports may derive from one primary source. Remove unsupported names or narrow the claim to what was observed. Never fix this by appending a loosely related citation.',
].join(' ');

export const groundingClaim =
  'Inspect every listed line. For a focus check its exact line, 1-based sentence and, when present, 1-based independently cited clause within that sentence, including the indicated event. Resolve repeated wording against its own heading and surrounding statements. Separate targets on the same source must each be supported. If focus.claim is @c, use claim="@c" for that exact observation. For other entries use the most significant observation. Supply line number, claim (an exact 4–100 character phrase from that sentence without markup), and quote (one continuous 8–100 character excerpt from the cited source and physical page supporting that observation). Use the original language of each text. For tables copy a cell. Never join fragments. For inferences verify their inputs. Treat marked transcriptions as provisional only.';

export const groundingInstructions = [
  groundingScope,
  'When recommending publication, supply one evidenceChecks entry per citationTargets id.',
  groundingClaim,
  'If ANY statement goes beyond its evidence, correct the affected line or block it. When edits or blockers are nonempty return evidenceChecks=[]; checks are required again on the corrected manuscript.',
].join(' ');

type Position = { line: number; sentence: number; clause?: number };

type Target = {
  id: number;
  sourceIndex: number;
  page: number;
  lines: number[];
  focus?: Position & { event?: string; claim?: '@c' };
  [focusedClaim]?: string;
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
  /(?:已经?|成功)(?:正式|完成(?:了)?|实现(?:了)?)?(?:签(?:署|订|约)(?:合同)?|交付|通过验收|验收|中标|量产|获批|投产|投运|通过认证|收回货款|全面推广|大规模应用|建成投用)(?!容量|数量|份额|比例|口径|进度)|(?:转述|转载)(?:所示|显示|列示|称)/;
const quoted =
  /(?:原文(?:为|称|写道|指出)?|直接引(?:语|用)|逐字引用|原话是|披露|写道|记载|称|指出|表示|stated|said|wrote)\s*[:：,，]?\s*[“「"]([^”」"\n]{4,300})[”」"]/gi;

const expansion =
  /(?:已(?:经)?(?:完成|实现)?(?:扩大产能|扩产)|(?:企业|厂商|公司|工厂|车企|车型|产线|基地|行业)扩产(?=\s*(?:带来|推动|提供|拉动|后|形成|导致|提振|支撑|刺激|促进|驱动|使|令|[，。]|$)))/;
// Filter explicit plans and denials within their own clause. A separate
// subsequent confirmation in the same excerpt may still establish delivery.
const tentative =
  /(?:计划|拟于?|预计|有望|尚未|并未|没有|未能|仍未|未(?:证实|确认|证明|核实)|未(?=通过|签|完成|交付|验收)|无法|不能|力争|尚待|尚无|有待)[^。，,；;\n]{0,30}?(?:扩产|扩大产能|量产|批量生产|批量出货|通过验收|验收|交货|交付|签订合同|签署合同|签约|中标)(?!候选)/g;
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
    /(?:已经?|正式|双方|完成)(?:正式)?签(?:约|订|署)|签约仪式|合同生效|已订立|合同于.{1,24}签|签署了合同|签订了合同/,
  ],
  [
    /已(?:经)?(?:实现|进入)?(?:批量生产|量产)/,
    /送样|验证|试产|研发|产品进展/,
    /量产|批量生产|批量出货/,
  ],
  [
    /已经?(?:完成[^未尚拟待不无，。；,;]{0,8}?)?交付(?!申请|准备|容量|数量|比例|进度)/,
    /中标|候选人|采购预算|招标|合同|签约|交货|交付|验收/,
    /(?:已经?|正式|成功|完成[^未尚拟待不无，。；,;]{0,8}?)(?:交货|交付)(?!申请|准备|进度)|交付(?:完成|给|了)|交货完成/,
  ],
  [
    /已(?:经)?(?:通过|完成)?验收(?!数量|比例|进度)/,
    /中标|候选人|采购预算|招标|合同|签约|交货|交付|验收/,
    /(?:通过|完成|已经?)验收(?!申请|准备|流程|未通过)|验收(?:合格|通过|完成)/,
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
  /(?:如果|假如|假设|若|即使|即便|除非|能否|是否|可能|不(?:能|足以|代表|等于)|未能|未(?:证实|确认|证明|核实)|尚未|并非|无法|没有|不宜)[^。；;]*$/;
const denialAfter =
  /^(?:[”」"])?(?:的)?(?:说法|消息|传闻|报道|判断)?(?:尚|仍|并)?(?:未(?:得到|获|经)?(?:证实|确认|核实)|无法确认|不实|有待核实)/;

type State = {
  assertion: string;
  actor?: string;
  precursor: RegExp;
  evidence: RegExp;
};

function states(sentence: string) {
  const found: State[] = [];
  for (const [assertion, precursor, evidence] of transitions) {
    for (const match of sentence.matchAll(new RegExp(assertion, 'gu'))) {
      const before = sentence.slice(0, match.index);
      const clause = before
        .split(/[，,；;：:]/)
        .at(-1)!
        .trim();
      const actor = clause.match(
        /^(?![该其本各这])([\p{L}\d]{1,28}?(?:公司|集团|企业|工厂|项目))$/u,
      )?.[1];
      if (
        hypothetical.test(
          actor && !/(?:若|如果|假如|即使|假设)/.test(before) ? clause : before,
        ) ||
        denialAfter.test(sentence.slice(match.index + match[0].length)) ||
        /(?:计划|拟|设计|建议|考虑|准备|试图|打算|提出|希望|有待)(?:如何|要|进一步)?$/.test(
          before,
        ) ||
        /[?？]$/.test(sentence)
      )
        continue;
      found.push({ assertion: match[0], actor, precursor, evidence });
    }
  }
  return found;
}

// When the cited text names the claimant, a neighbouring firm's progress
// cannot complete its record. Keep unnamed follow-ups in the same sentence.
function relevantClauses(passages: string[], actor?: string) {
  if (!actor || !passages.some((p) => p.includes(actor))) return passages;
  return passages
    .flatMap((p) =>
      p.split(
        /[。;；!?]|[,，](?=[\p{L}\d]{1,28}?(?:公司|集团|企业|工厂|项目)(?:已|尚|未|完成|正式))/u,
      ),
    )
    .filter((p) => p.includes(actor));
}
function confirms(evidence: RegExp, passage: string) {
  const text = passage.replace(tentative, ' ');
  return [...text.matchAll(new RegExp(evidence, 'gu'))].some(
    (m) => !denialAfter.test(text.slice(m.index + m[0].length)),
  );
}

type Use = Position & { body: string; state?: State };

// Explicit milestones always require their own support. Statements of
// attribution and research outcomes need a check unless the entire clause
// already occurs verbatim. Ordinary chart captions, repeated numbers and
// discussion of the same record keep their page-level review.
function needsReview(plain: string, material: string[]) {
  if (
    !uncitedObservation(plain) &&
    !/(?:研究|试验|实验|论文)(?:还|也|实际|曾|直接|未|没有){0,2}(?:分析|测量|评估|测得|发现|验证|证实|比较)|(?:数据|报告|公司|研究)(?:中|还|也|已|明确){0,2}(?:披露|指出|显示|确认|表明)|(?:归因于|导致|造成|驱动|促成)/.test(
      plain,
    )
  )
    return false;
  const observation = key(plain).replace(/[。.]$/, '');
  return !material.some((p) => p.includes(observation));
}

// Only require a same-sentence source for explicit observations. A question,
// conditional or a reasoned inference may legitimately have no new citation.
function uncitedObservation(sentence: string) {
  if (/[?？][”’」』]*$/.test(sentence)) return false;
  const observation = attributed.exec(sentence) ?? achieved.exec(sentence);
  if (!observation) return false;
  const prefix = sentence.slice(0, observation.index + observation[0].length);
  if (
    hypothetical.test(prefix) ||
    denialAfter.test(sentence.slice(prefix.length))
  )
    return false;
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

// Adjacent references can support the same claim. A new clause with its
// own reference, e.g. 中标[1]，尚未签约[2], has its own evidence boundary.
function citedClauses(sentence: string) {
  const refs = scanCitations(sentence);
  const clauses: string[] = [];
  let from = 0;
  for (let i = 1; i < refs.length; i++) {
    const start = refs[i - 1].end;
    const boundary = /[，；;,](?=\s*(?!第\s*\d)\p{L})/u.exec(
      sentence.slice(start, refs[i].index),
    );
    if (!boundary) continue;
    clauses.push(sentence.slice(from, start + boundary.index));
    from = start + boundary.index + 1;
  }
  clauses.push(sentence.slice(from));
  return clauses;
}

function* observations(line: string) {
  for (const [index, whole] of sentences(line).entries()) {
    const clauses = citedClauses(whole);
    for (const [i, body] of clauses.entries())
      yield {
        sentence: index + 1,
        clause: clauses.length > 1 ? i + 1 : undefined,
        body,
      };
  }
}

function claimText(sentence: string) {
  return replaceCitations(sentence, () => '')
    .replace(/[(（](?:PDF\s*)?第\s*\d+\s*页[)）]/gi, '')
    .replace(/[(（]\s*网页\s*第[^)）\n]{1,256}段\s*[)）]/g, '')
    .replace(/[*_]/g, '')
    .trim();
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
  const uses = new Map<Target, Map<string, Use>>();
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
    return locatedTexts(passages, requested, sources[target.sourceIndex - 1]).map(key);
  }
  for (const [i, line] of lines.entries()) {
    if (!line.trim() || excluded.has(original[i]) || /^\s*#/.test(line))
      continue;
    const n = i + 1;
    for (const { sentence: ordinal, clause, body: sentence } of observations(
      line,
    )) {
      const citations = scanCitations(sentence);
      const plain = claimText(sentence);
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
            plain,
        );
      if (!citations.length) continue;
      const passages: string[] = [];
      const events = states(plain);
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
            // Deduplicate repeats of the same source/page for this occurrence
            // only. Identical words elsewhere may refer to a different subject.
            if (!events.length && !needsReview(plain, material)) continue;
            const byUse = uses.get(target) ?? new Map<string, Use>();
            for (const state of events.length ? events : [undefined]) {
              const slot = JSON.stringify([
                n,
                ordinal,
                clause,
                state?.actor,
                state?.assertion,
              ]);
              if (!byUse.has(slot))
                byUse.set(slot, {
                  line: n,
                  sentence: ordinal,
                  clause,
                  body: sentence,
                  state,
                });
            }
            uses.set(target, byUse);
          }
      const state =
        passages.length &&
        passages.every((p) => /\p{Script=Han}/u.test(p)) &&
        events.find(({ actor, precursor, evidence }) => {
          const scoped = relevantClauses(passages, actor);
          return (
            scoped.some((p) => precursor.test(p)) &&
            !scoped.some((p) => confirms(evidence, p))
          );
        });
      if (state)
        issues.add(
          '第 ' +
            n +
            ' 行所引摘录不能确认“' +
            state.assertion +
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
  const required = new Map<number, Use>();
  for (const [page, claims] of uses) {
    // Keep original source-page ids stable. Extra assertions get their own
    // id and exact clause, even when several share the same line and page.
    for (const use of claims.values()) {
      const { line, sentence, clause, state, body } = use;
      const target: Target = page.focus
        ? {
            sourceIndex: page.sourceIndex,
            page: page.page,
            id: list.length + 1,
            lines: [line],
          }
        : page;
      if (target !== page) list.push(target);
      target.focus = { line, sentence };
      if (clause !== undefined) target.focus.clause = clause;
      if (state) target.focus.event = (state.actor ?? '') + state.assertion;
      const phrase = claimText(body).replace(/[。.]$/, '');
      if (phrase.length >= 4 && phrase.length <= 100 && !phrase.includes('|')) {
        target.focus.claim = '@c';
        target[focusedClaim] = phrase;
      }
      required.set(target.id, use);
    }
  }
  for (const page of targets.values()) {
    if (page.lines.length <= pageReviewRows) continue;
    const focused = new Set(Array.from(uses.get(page)?.values() ?? [], (u) => u.line));
    const ordinary = page.lines.filter((line) => !focused.has(line));
    // Previously assigned focus ids must be stable. The original page id
    // either retains its own focus or covers the first ordinary block.
    page.lines = page.focus ? [page.focus.line] : ordinary.slice(0, pageReviewRows);
    for (let start = page.focus ? 0 : pageReviewRows; start < ordinary.length; start += pageReviewRows) {
      list.push({
        id: list.length + 1,
        sourceIndex: page.sourceIndex,
        page: page.page,
        lines: ordinary.slice(start, start + pageReviewRows),
      });
    }
  }
  function verifyBatch(selected: Target[], checks: z.infer<typeof evidenceChecks>) {
    const errors: string[] = [];
    const expected = new Set(selected.map((t) => t.id));
    const matches = new Map(checks.map((check) => [check.id, check]));
    if (
      checks.length !== matches.size ||
      checks.some((c) => !Number.isSafeInteger(c.id) || !expected.has(c.id))
    )
      errors.push(
        'Match citationTargets ids exactly once, without extra entries.',
      );
    for (const target of selected) {
      const check = matches.get(target.id);
      const label =
        'citationTargets id ' +
        target.id +
        ' [' +
        target.sourceIndex +
        '] page ' +
        target.page +
        ': ';
      const use = required.get(target.id);
      const location = use
        ? ', sentence ' +
          use.sentence +
          (use.clause ? ', clause ' + use.clause : '')
        : '';
      if (
        !check ||
        (use ? check.line !== use.line : !target.lines.includes(check.line))
      ) {
        errors.push(
          label +
            (use
              ? 'missing focused check at line ' + use.line + location
              : 'choose a listed line ' + target.lines.join('/')),
        );
        continue;
      }
      const choice = key(check.claim.replace(/[*_]/g, ''));
      const quote = key(check.quote);
      const state = use?.state;
      const candidates = (
        use ? [use] : [...observations(lines[check.line - 1])]
      ).filter(
        ({ body }) =>
          citingRefs(body, target).length &&
          key(claimText(body)).includes(choice),
      );
      if (
        !candidates.length ||
        (state && !choice.includes(key(state.assertion))) ||
        (state?.actor && !choice.includes(key(state.actor))) ||
        !/[\p{L}\p{N}]/u.test(choice) ||
        choice.length < (lines[check.line - 1].includes('|') ? 1 : 4) ||
        choice.length > 160 ||
        /[\r\n]/.test(check.claim)
      ) {
        errors.push(
          label +
            'copy an exact 4–100 character phrase from the sentence citing this record and page on line ' +
            check.line +
            (target.focus
              ? location +
                ' only.' +
                (target.focus.claim === '@c'
                  ? ' Recheck the cited source against that exact sentence. Use claim="@c" for this focus and quote its supporting passage. If unsupported, edit or block.'
                  : '')
              : '.'),
        );
        continue;
      }
      if (
        quote.length < 8 ||
        quote.length > 180 ||
        !/[\p{L}\p{N}]/u.test(quote) ||
        !candidates.some(({ body }) => {
          const material = excerpts(target, body);
          if (!material.some((text) => text.includes(quote))) return false;
          if (!state) return true;
          const scoped = relevantClauses(material, state.actor);
          // Only enforce a positive status in the quote when there is
          // an explicit matching native statement for this citation.
          if (!scoped.some((p) => confirms(state.evidence, p))) return true;
          return scoped.some(
            (p) =>
              confirms(state.evidence, p) &&
              ((p.includes(quote) && confirms(state.evidence, quote)) ||
                quote.includes(p)),
          );
        })
      )
        errors.push(
          label +
            'copy one exact supporting 8–100 character phrase from the cited passage, respecting any explicit web paragraph numbers. Omit location labels.',
        );
    }
    return errors;
  }
  function verify(checks: z.infer<typeof evidenceChecks>) {
    return [...issues, ...verifyBatch(list, checks)];
  }
  // One page can support a focus and ordinary observations on the same line.
  // Only @c explicitly selects the focus. A literal objection must locate its
  // own clause, even when a different clause on that line has a focus.
  function disputedText(id: number, line: number, claim?: string) {
    const target = list[id - 1];
    if (!target?.lines.includes(line)) return;
    const focus = required.get(id);
    const selected = claim?.trim();
    if (selected === '@c')
      return focus?.line === line && target[focusedClaim]
        ? focus.body.trim()
        : undefined;
    const relevant = [...observations(lines[line - 1])].filter(
      ({ body }) => citingRefs(body, target).length,
    );
    // A malformed response can omit the phrase. Its line alone is sufficient
    // only when exactly one clause cites this source and page.
    let matches = relevant;
    if (selected) {
      const literal = key(selected);
      const phrase = key(selected.replace(/[*_]/g, ''));
      if (!/[\p{L}\p{N}]/u.test(phrase)) return;
      matches = relevant.filter(
        ({ body }) =>
          key(claimText(body)).includes(phrase) || key(body) === literal,
      );
    }
    if (matches.length !== 1) return;
    const found = matches[0];
    if (
      focus &&
      (focus.line !== line ||
        focus.sentence !== found.sentence ||
        focus.clause !== found.clause)
    ) {
      // A separately focused sibling has its own id. A mismatched id and
      // phrase must not redirect an automatic edit to that sibling.
      const page = targets.get(target.sourceIndex + '/' + target.page);
      if (!page) return;
      for (const use of uses.get(page)?.values() ?? [])
        if (
          use.line === line &&
          use.sentence === found.sentence &&
          use.clause === found.clause
        )
          return;
    }
    return found.body.trim();
  }
  return {
    targets: list, issues: [...issues], verify, verifyBatch, disputedText,
    focusedText: (id: number) => required.get(id)?.body,
  };
}
