import { z } from 'zod';
import type { Chunk } from '../../types';
import { maskNonProse, scanCitations } from '../../utils/citations.ts';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { sentences } from './reportProse.ts';
import { webScope, webParagraphParts } from './reportWebParagraphs.ts';

export function measuredProductivity(claim: string) {
  // Limit negation to the measurement claim. Words such as “不同”
  // elsewhere in the sentence do not negate the study's reported scope.
  const measurement =
    /(?:研究|试验|实验|论文)(?:也|还|同时|直接|明确|已经?|实际|确实|进一步)*(?:测量|分析|测算|实测|验证|证实|测得)了?(?:企业|公司)(?:整体|总体)生产率/.exec(
      claim,
    );
  return !!(
    measurement &&
    !/若|如果|假设|假如|即使|可能|能否|是否|据称|(?:报道|原文|作者)(?:称|指出|认为)|未(?:能|曾|见|经|证实|确认|证明)|不(?:能|足|是|代表|应)|并非|没有|无法|难以|缺乏|否认/.test(
      claim.slice(0, measurement.index),
    ) &&
    !/[?“”「」"]|待核|待验证|的说法|的假[设说]|尚未|未经证实|的证据不足/.test(
      claim,
    )
  );
}

// Selection is deliberately more inclusive than the deterministic checks.
// A connective only nominates a sentence. It cannot establish an error.
const signal =
  /导致|造成|促成|引发|归因|归功|得益于|受益于|源于|决定了|驱动|推动|带动|拉动|使得|主因|主要(?:原因|来自|取决于|由)|之所以|摊薄|贡献更大|解释力更强|排除(?:了)?其他|证明了?|足以断定|由此可见|(?:因此|因而|据此|所以|由此|表明|说明|意味着).{0,52}(?:提高|降低|减少|产生|实现|已经|来自|改善|下降|盈利|亏损|回本|回报|增长|摊薄|得出)|(?:扩产|产线|项目)(?:的)?(?:已经?|一定|必然|整体|全部)?(?:回报|盈利|亏损|回本)|\b(?:caus(?:e[sd]?|ing|al)|result(?:s|ed)? in|attribut(?:ed|able) to|led to|driven by|because of|due to|prov(?:e[sd]?|ing)|responsible for|the reason|explains? (?:the|why))\b/i;
const limited =
  /^(?:如果|即使|即便|假设|例如假定|要检验|若|只有|if |even if |suppose )|(?:不足以|不能|不应|不得|不宜|没有|无法|未能|并未|尚未|尚不足以|难以|不代表|不等于|不意味着|是否|能否|cannot |unable to |does not |did not )[^。；，,]{0,18}$/i;
function selected(sentence: string) {
  if (/[?？]$/.test(sentence)) return false;
  const plain = sentence.replace(/\*+/g, '');
  // The review must see claims about which outcome a study measured even
  // when the writer never uses an explicit causal connective.
  if (measuredProductivity(plain.normalize('NFKC').replace(/\s+/g, '')))
    return true;
  // A decision rule may be conditional and still use the wrong outcome.
  const decisions =
    /(?:下调|上调|推翻|转而支持|认定|确认)(?=.{0,28}(?:回报|盈利|亏损|回本|盈亏|因果|主因|生产率|收益率|归因|持续性))|(?:足以|即可)(?=.{0,12}(?:归因|证明|断定))|(?:would|should) (?:upgrade|downgrade|prove|establish)/gi;
  for (const m of plain.matchAll(decisions)) {
    const before = plain.slice(0, m.index);
    if (
      !/(?:不|不能|不应|不宜|不可|不得|不足以|无法|未能|未|没有|尚难|难以)(?:据此|直接|轻易|简单|就|贸然){0,3}$/.test(
        before,
      )
    )
      return true;
  }
  for (const m of plain.matchAll(new RegExp(signal, 'gi'))) {
    const before = plain
      .slice(0, m.index)
      .split(/[；;]|但是|然而|事实上|实际上|\bbut\b/i)
      .at(-1)!
      .trim();
    if (!before.endsWith('不') && !limited.test(before)) return true;
  }
  return false;
}

export const resultSchema = z.strictObject({
  reviews: z.array(
    z.strictObject({
      id: z.number(),
      verdict: z.enum([
        'identified_effect',
        'attributed_explanation',
        'bounded',
        'unsupported',
      ]),
      evidence: z.array(z.string()),
      basis: z.string(),
      alternative: z.string(),
      test: z.string(),
    }),
  ),
});
export type Review = z.infer<typeof resultSchema>['reviews'][number];
export type Target = {
  id: number;
  line: number;
  claim: string;
  paragraph: string;
  evidence: string[];
};
type Records = ReturnType<typeof citedRecords>;

function citedRecords(sources: Chunk[]) {
  return sources.map((s, i) =>
    evidencePassages(s).flatMap((p, j) => {
      if (
        s.metadata.evidenceType !== 'excerpt' ||
        s.metadata.unverified ||
        s.metadata.needsReview ||
        ['ocr', 'vision'].includes(s.metadata.method) ||
        p.needsReview
      )
        return [];
      const page = p.page ?? s.metadata.page ?? 0;
      const parts = !page ? webParagraphParts(p.content) : [];
      return (parts.length ? parts : [{ paragraph: 0, text: p.text }]).map(
        ({ paragraph, text }, k) => ({
          id: i + 1 + '.' + (j + 1) + (k ? '.' + (k + 1) : ''),
          page,
          paragraph,
          text,
        }),
      );
    }),
  );
}

function citedIds(line: string, records: Records) {
  const ids = new Set<string>();
  const refs = scanCitations(line);
  for (const ref of refs) {
    for (const i of ref.ids) {
      const paragraphs = webScope(
        line,
        refs.filter((c) => c.ids.includes(i)),
      );
      const available = records[i - 1] ?? [];
      if (
        paragraphs &&
        paragraphs.some((n) => !available.some((r) => r.paragraph === n))
      )
        continue;
      for (const part of available)
        if (
          (ref.pages.length ? ref.pages.includes(part.page) : !part.page) &&
          (!paragraphs || paragraphs.includes(part.paragraph))
        )
          ids.add(part.id);
    }
  }
  return [...ids];
}

export function inferenceScope(sources: Chunk[], protectedText: string[]) {
  const records = citedRecords(sources);
  const index = new Map(records.flat().map((r) => [r.id, r]));
  const excluded = new Set(protectedText.flatMap((t) => t.split('\n')));
  function select(report: string) {
    const targets: Target[] = [];
    const raw = report.split('\n');
    for (const [i, paragraph] of maskNonProse(report).split('\n').entries()) {
      if (!paragraph.trim() || excluded.has(raw[i])) continue;
      const parts = sentences(paragraph);
      for (const claim of parts) {
        if (!selected(claim)) continue;
        // Never borrow a different page for a direct citation. An uncited
        // inference can only be tested against the premises in its paragraph.
        const refs =
          scanCitations(claim).length ||
          /\]\((?!\s*(?:PDF|第|p\.))/i.test(raw[i])
            ? claim
            : paragraph;
        targets.push({
          id: targets.length + 1,
          line: i + 1,
          claim,
          paragraph,
          evidence: citedIds(refs, records),
        });
      }
    }
    return targets;
  }
  return { select, index };
}

export function invalidAssessment(batch: Target[], reviews: Review[]) {
  if (
    reviews.length !== batch.length ||
    reviews.some((r, i) => r.id !== batch[i].id)
  )
    return 'Check every supplied target exactly once in order, using the original id.';
  for (const [i, r] of reviews.entries()) {
    if (![r.basis, r.test, r.alternative].every((s) => s.trim().length >= 4))
      return (
        'For id ' +
        r.id +
        ' state the observation, a specific alternative and a distinguishing test.'
      );
    if (
      r.evidence.some((id) => !batch[i].evidence.includes(id)) ||
      (!r.evidence.length &&
        ['identified_effect', 'attributed_explanation'].includes(r.verdict))
    )
      return (
        'For id ' +
        r.id +
        ' cite only its actual evidence IDs. An effect or attribution needs at least one. Without support use unsupported.'
      );
  }
}

const rebuttal = z.strictObject({
  id: z.number(),
  error: z.enum([
    'reversed_meaning',
    'invented_stronger_claim',
    'misread_attribution',
    'arithmetic_identity',
  ]),
  token: z.string(),
  reason: z.string(),
});
export const rebuttals = z.array(rebuttal);
export type Rebuttal = z.infer<typeof rebuttal>;
type Quote = { sourceIndex: number; page: number; text: string };
export function rebuttalProof(
  t: Target | undefined,
  r: Rebuttal,
  q: Quote | undefined,
  index: ReturnType<typeof inferenceScope>['index'],
) {
  if (!q || !t || t.id !== r.id || r.reason.trim().length < 16) return;
  const part = t.evidence.find((id) => {
    const p = index.get(id);
    return (
      Number(id.split('.')[0]) === q.sourceIndex &&
      p?.page === q.page &&
      p.text.includes(q.text)
    );
  });
  if (part)
    return { id: r.id, error: r.error, reason: r.reason, part, quote: q.text };
}

const savedReviews = z.array(
  resultSchema.shape.reviews.element.extend({
    line: z.number(),
    claim: z.string(),
  }),
);
const savedProof = z.array(
  rebuttal
    .omit({ token: true })
    .extend({ part: z.string(), quote: z.string() }),
);

// Rebind verdicts and any dissent to the exact final lines and original
// passages. A matching trace verifies scope, not the truth of a judgment.
export function verifyInferences(
  report: string,
  sources: Chunk[],
  protectedText: string[],
  saved: unknown,
  proofs: unknown,
) {
  const { select, index } = inferenceScope(sources, protectedText);
  const targets = select(report);
  const reviews = savedReviews.safeParse(saved);
  const proof = savedProof.safeParse(proofs ?? []);
  if (
    !reviews.success ||
    !proof.success ||
    invalidAssessment(targets, reviews.data) ||
    reviews.data.some(
      (r, i) => r.line !== targets[i].line || r.claim !== targets[i].claim,
    )
  )
    return '推论复核记录缺失，或与正文和原文位置不符。';
  const rejected = reviews.data.filter((r) => r.verdict === 'unsupported');
  if (
    rejected.length !== proof.data.length ||
    rejected.some(
      (r) =>
        !proof.data.some(
          (p) =>
            p.id === r.id &&
            p.reason.trim().length >= 16 &&
            p.quote.trim().length >= 8 &&
            targets[r.id - 1].evidence.includes(p.part) &&
            index.get(p.part)?.text.includes(p.quote),
        ),
    )
  )
    return '终稿仍有未经解决的推论质疑。';
}
