import z from 'zod';
export { isFormatSection } from './requestScope.ts';

// These are questions to investigate, never evidence or pre-written findings.
export const designSchema = z.strictObject({
  question: z
    .string()
    .describe(
      'The specific question the reader needs answered, resolved from the topic and relevant history.',
    ),
  scope: z
    .string()
    .describe(
      'Object, geography, period or cutoff, exclusions and provisional assumptions.',
    ),
  method: z.enum([
    'industry',
    'empirical',
    'policy',
    'comparison',
    'historical',
    'explanatory',
  ]),
  chapters: z.array(
    z.strictObject({
      question: z
        .string()
        .describe(
          'Ask whether a specific proposition holds for the named objects, period and measure. Include the proposition even if the user only asks about counterevidence.',
        ),
      comparison: z
        .string()
        .describe(
          'Name the baseline, comparator, conflicting account or control to look for. Leave the values and outcomes unknown until retrieval.',
        ),
      alternative: z
        .string()
        .describe('Plausible rival explanation or boundary case to test.'),
      evidence: z
        .string()
        .describe(
          'A discriminating observation and the primary source that can supply it.',
        ),
      query: z
        .string()
        .describe(
          'A short standalone public query targeting that primary source or the rival.',
        ),
    }),
  ),
});
export type ResearchDesign = z.infer<typeof designSchema>;

export const designInstructions = `
Resolve follow-ups against relevant history and retain the user's constraints. In design.question pose the central unresolved issue in the user's language. If no geography is stated, use the natural scope of the topic and make it explicit. Do not invent a local focus, client, investment mandate, date or requested decision.
Choose a method to fit the question. Preserve the user's headings and chapter count. For a requested short report or a narrow document question, combine closely related tasks under the fewest useful headings. A single chapter can contain a finding, its limit and the evidence needed to resolve it. For an open, unconstrained topic, even a one-word topic, plan a full investigation. Aim for 6–8 distinct substantive headings covering the question, comparable evidence, mechanism, strongest challenge, implications and boundaries. Adapt to the discipline. No generic chapter labels or news chronology. A short introduction or abstract alone does not shorten the investigation.
You have not received the primary sources yet. Specify which observations, denominators and comparisons to seek. Do not fill in actual quantities, rates, rankings, or disclosure gaps from memory, earlier answers or a URL. Preserve user-supplied values only as constraints or claims to check. This applies to every field, including comparison, alternative and queries.
Choose neutral headings. Unless the user specified an exact heading, avoid presupposing a change, an event, a causal effect or a piece of evidence's role. Name the claim and comparison under examination. A request to assess an objection leaves its validity open. After retrieval, narrow any unsupported premise while respecting the user’s outline.
Return one sections entry per top-level heading in order. Pair each heading with its chapter object. Do not create a heading for an opening sentence unless explicitly requested. Group related tasks and retain all requested comparisons. Only requestScope.headings entries with role=format are formatting. Use empty strings for all chapter fields there. Investigate every other heading, including substantive supplements. Every substantive entry needs a distinct question, comparison, alternative, evidence test and focused query. Give each observation a primary home. Merge overlapping questions unless the user fixed the outline, in which case distinguish their evidence tests. In a multi-chapter study order questions so that later judgments build on earlier comparisons. Use public subject terms only, never quote private text. Write questions in the user's language and queries in the primary source language.
If testing a challenge, state the original proposition in chapter.question (including quantifier, comparator and scope) only when explicit. For an ambiguous target, distinguish the candidate propositions as hypotheses without assuming any speaker or direction. A label like "is the objection valid?" does not identify it. State what finding could count against it in evidence. Distinguish a claim about one case from all cases and an observed pattern from its explanation. The hypothesis is provisional, never an assertion of fact.
Where a question asks what caused a change, search for the link itself. Specify exposure, outcome, comparison group or counterfactual, timing and population. Seek a direct test of the mechanism, null results or a rival cause in the original study or filing.
For an industry, target actual volume AND value and the previous comparable period, composition, costs, customers, and a contrast between participants. Seek original statistical tables, full filings and independent checks, not a news roundup. For empirical work look for methods, systematic evidence, effect sizes, limits and null results. For policy compare text and measured implementation. For history distinguish contemporary sources and competing interpretations. For comparisons use matched conditions and failure cases. For explanation test the mechanism with a worked case and a case where it breaks. Do not impose market, financial or forecast sections on unrelated topics.`;

// Preserve meaningful symbols and numbers (e.g. C++ vs C, or a different year).
const statementKey = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(?<!\d)[.,]|[.,](?!\d)|[\s。!?:;*_]/gu, '');

// The initial agenda is visible before the first source is read. Prevent
// invented rates or scaled amounts from seeding later prompts. Leave dates,
// identifiers, counts and post-retrieval redesign to their own checks.
export function initialPlanIssue(fields: string[], requests: string[]) {
  // Only the scale factor of an explicit ratio is exempt. Keep its operands
  // and any stated result in the scan. A multiplier in the user's formula
  // must never authorize a standalone rate in the plan.
  const ratio =
    /[\p{L}\p{N})]\s*[÷/]\s*[\p{L}\p{N}_][\p{L}\p{N}_ \t]*(?:[-−]\s*1\s*\)|\)?)\s*$/u;
  const measures = (text: string, request = false) => {
    const clean = text
      .normalize('NFKC')
      .replace(/https?:\/\/[^\s<>"，。；]+/gi, ' ');
    const unscaled = request
      ? clean.replace(
          /(?:×|(?<!\*)\*)\s*100\s*%|(?<![\d.,])100\s*%(?=\s*(?:×|\*(?!\*)))/gu,
          ' ',
        )
      : clean.replace(/(?:×|(?<!\*)\*)\s*100\s*%/gu, (factor, index) =>
          ratio.test(clean.slice(Math.max(0, index - 160), index))
            ? ' '
            : factor,
        );
    return (
      unscaled
        .match(
          /(?:\p{Sc}\s*[+-]?\d+(?:,\d{3})*(?:\.\d+)?|(?<![\d.])[+-]?\d+(?:,\d{3})*(?:\.\d+)?\s*(?:[%‰]|个百分点|万亿|亿|万|元|percent\b|million\b|billion\b))/giu,
        )
        ?.map((s) => s.replace(/[\s,]/g, '').toLowerCase()) ?? []
    );
  };
  const supplied = new Set(requests.flatMap((text) => measures(text, true)));
  if (fields.some((text) => measures(text).some((m) => !supplied.has(m))))
    return 'No source has been read yet. Remove numerical results from the plan, including comparisons, rates and amounts. Keep the requested dates and describe which metrics to retrieve and compare without presuming their values.';
}

export function validateDesign(
  design: ResearchDesign,
  sections: string[],
  _request: string,
  formatting: (s: string) => boolean,
  safe: (s: string) => boolean,
  constrained = false,
) {
  if (!design.question.trim() || !design.scope.trim())
    return 'Supply a central question in design.question and boundaries in design.scope.';
  if (design.chapters.length !== sections.length)
    return 'Supply one chapter per heading in order.';
  const seen = new Set<string>();
  const tests = new Map<string, number>();
  for (const [i, row] of design.chapters.entries()) {
    if (formatting(sections[i])) {
      if (Object.values(row).some((v) => v.trim()))
        return 'Formatting entries cannot contain an investigation or query.';
      continue;
    }
    const key = statementKey(row.question);
    if (
      !/[\p{L}\p{N}]/u.test(key) ||
      seen.has(key) ||
      Object.values(row).some((v) => !v.trim()) ||
      !safe(row.query)
    )
      return (
        'Chapter ' +
        (i + 1) +
        ' needs a distinct question, specific comparison, rival, discriminating evidence and a safe public query.'
      );
    seen.add(key);
    // Renumbering a placeholder does not create a new investigation.
    // Preserve years, legal provisions and numerical identifiers in queries.
    const observation = row.evidence.replace(
      /(?:第\s*[一二三四五六七八九十0-9]+\s*项|(?:证据|材料|资料|观察|evidence|item)\s*#?\s*\d{1,2})\s*$/i,
      '',
    );
    const test = JSON.stringify(
      [row.comparison, row.alternative, observation, row.query].map(
        statementKey,
      ),
    );
    const earlier = tests.get(test);
    if (earlier && !constrained)
      return `Chapters ${earlier} and ${i + 1} have the same comparison, rival, observation and query. Merge the duplicate investigation or design a distinct test for each.`;
    tests.set(test, i + 1);
  }
  if (!seen.size || (!constrained && seen.size < 4))
    return 'For this open-ended research question use at least four substantive chapters. Expand the comparison, mechanisms and rival evidence, without filler.';
}

export function researchAgenda(
  design: ResearchDesign,
  sections: string[] = [],
) {
  // Public-facing agenda, not hidden reasoning or source content.
  return [
    design.question,
    design.scope,
    ...design.chapters.flatMap((c, i) => {
      const title = sections[i];
      if (!c.question.trim()) return [];
      const label =
        title && statementKey(title) !== statementKey(c.question)
          ? title + ' · '
          : '';
      return [`${i + 1}. ${label}${c.question}  ↔  ${c.comparison}`];
    }),
  ].join('\n');
}

// The synthesis is formed only after retrieval. Keep it separate from the
// verified passages so that a proposed explanation can never become a source.
export const synthesisSchema = z.strictObject({
  answer: z.string(),
  tension: z.string(),
  chapters: z.array(
    z.strictObject({
      sectionIndex: z.number(),
      finding: z.string(),
      explanation: z.string(),
      challenge: z.string(),
      implication: z.string(),
      sourceIndices: z.array(z.number()),
    }),
  ),
});
// Multi-chapter writing needs a second, evidence-informed plan. Collect it
// during passage review, before any prose, without a separate model call.
// Single chapters and historical traces use the original schema.
export const linkedSynthesisSchema = synthesisSchema.extend({
  chapters: z.array(
    synthesisSchema.shape.chapters.element.extend({
      buildsOn: z
        .array(z.number())
        .describe(
          'Earlier substantive section indices used here, or [] for an independent starting point.',
        ),
      contribution: z
        .string()
        .describe(
          'What this chapter uniquely adds to the central answer, given the earlier findings and limits.',
        ),
    }),
  ),
});
// Persist the full source index for inspection and replay. The model selects
// a source exactly once, with the verbatim passage and its section in facts.
// These chapter objects stay strict so an extra source list cannot override it.
export const synthesisDraftSchema = synthesisSchema.extend({
  chapters: z.array(
    synthesisSchema.shape.chapters.element.omit({ sourceIndices: true }),
  ),
});
export const linkedSynthesisDraftSchema = linkedSynthesisSchema.extend({
  chapters: z.array(
    linkedSynthesisSchema.shape.chapters.element.omit({ sourceIndices: true }),
  ),
});
type Summary = z.infer<typeof synthesisSchema>;
type Linked = z.infer<typeof linkedSynthesisSchema>;
export type Synthesis = Omit<Summary, 'chapters'> & {
  chapters: (Summary['chapters'][number] | Linked['chapters'][number])[];
};

export const progressionInstructions = `
Preserve the assigned headings, excluding formatting sections. In buildsOn list only earlier substantive section indices whose results this chapter tests, qualifies or uses. Independent comparisons can start with []. Connect at least one later chapter to an earlier one. In contribution state the new inference or the narrower question resolved by this chapter. Give the main measured contrast a single home in the analytical body. Integrate earlier results in the final judgment. Where comparable data exist, use them to test the explanations now. A future research checklist cannot substitute for that comparison.`;

export function synthesisIssues(
  synthesis: Synthesis,
  chapters: number[],
  supported: (sectionIndex: number) => Set<number>,
) {
  const issues: string[] = [];
  const contributions = new Set<string>();
  const argumentsUsed = new Set<string>();
  let connected = false;
  if (
    !synthesis.answer.trim() ||
    !synthesis.tension.trim() ||
    chapters.length !== synthesis.chapters.length
  )
    issues.push(
      'Give a provisional answer, the principal tension and one synthesis per substantive chapter.',
    );
  for (const [i, c] of synthesis.chapters.entries()) {
    if (
      chapters[i] !== c.sectionIndex ||
      ![c.finding, c.explanation, c.challenge, c.implication].every((s) =>
        s.trim(),
      )
    ) {
      issues.push(
        'Incomplete or misordered analysis for chapter ' + chapters[i],
      );
      continue;
    }
    const roles = [c.finding, c.explanation, c.challenge, c.implication].map(
      statementKey,
    );
    if (new Set(roles).size < roles.length)
      issues.push(
        'Chapter ' +
          c.sectionIndex +
          ' repeats an assertion across roles. Explain why the observed comparison favors or weakens one explanation and what that changes.',
      );
    const argument = JSON.stringify([roles[0], roles[1]]);
    if (argumentsUsed.has(argument))
      issues.push(
        'Chapter ' +
          c.sectionIndex +
          ' repeats the same finding and explanation. Use a distinct comparison or resolve a different implication.',
      );
    argumentsUsed.add(argument);
    if ('buildsOn' in c) {
      const step = statementKey(c.contribution);
      if (!step || contributions.has(step) || roles.includes(step))
        issues.push(
          `Chapter ${c.sectionIndex} needs a unique contribution to the central question. Explain how it changes the argument instead of repeating a finding.`,
        );
      contributions.add(step);
      const earlier = chapters.slice(0, i);
      if (
        new Set(c.buildsOn).size !== c.buildsOn.length ||
        c.buildsOn.some((n) => !earlier.includes(n))
      )
        issues.push(
          `Chapter ${c.sectionIndex} buildsOn must use distinct earlier substantive indices from [${earlier}], or [].`,
        );
      else if (c.buildsOn.length) connected = true;
    }
    const ids = supported(c.sectionIndex);
    if (
      (ids.size && !c.sourceIndices.length) ||
      c.sourceIndices.some((id) => !ids.has(id)) ||
      new Set(c.sourceIndices).size !== c.sourceIndices.length
    )
      issues.push(
        'For chapter ' +
          c.sectionIndex +
          ' reference only distinct selected fact sources for this chapter. Use at least one if selected, otherwise [].',
      );
  }
  if (contributions.size && chapters.length > 1 && !connected)
    issues.push(
      'The plan has no links between chapters. In buildsOn identify the earlier result(s) the synthesis uses and explain their combined implication.',
    );
  return issues;
}

export const synthesisInstructions = `
Develop a concise, provisional synthesis from the selected passages in the user's language. In answer give the most defensible answer to the central question. In tension reconcile any material disagreement. If observations agree, state the scope in which they agree or the remaining uncertainty. Do not invent a dispute, outside fact or number.
Treat the strongest counterexample as an input to your answer. When selecting passages, prefer a matched comparator that can actually distinguish competing explanations over a second account of the same event. Rank explanations only when a matched observation distinguishes them. A source explaining its own results is an attribution. Separate it from independent evidence for the mechanism. If they cannot be separated, say why, then state the narrower result that does survive. Avoid repeating the same uncertainty across unrelated sections.
For each substantive section index in order, give a finding, its explanation using the relevant comparison, the strongest challenge or boundary, and the implication for the answer. Keep observations, inferences and assumptions separate. For a descriptive question, check the measure and its scope without inventing a cause. Assign every direct observation to that section in facts with its exact quote. Write source IDs only in facts, never in synthesis. Without a selected passage, limit that chapter to a specific gap or a conditional inference from earlier comparisons. Correct any unsupported premise in the question or design.`;

const methods: Record<ResearchDesign['method'], string> = {
  industry:
    'Compare like periods, units and market boundaries. Separate mix, price, volume and base effects where relevant. Check how representative the observed participants are.',
  empirical:
    'Check the sample, denominator, timing, controls and outcome definitions. Compare effects directly. Different significance levels alone do not establish a difference, and lack of significance does not establish equivalence. A shared intervention cannot be isolated by a between-group difference.',
  historical:
    'Distinguish contemporary evidence from retrospective interpretation. Compare provenance, omissions and incentives of competing accounts. Explain the turning point and the strongest rival reading.',
  policy:
    'Separate stated policy, actual implementation and measured outcomes. Compare affected groups, an appropriate baseline and alternative explanations. Identify distributional effects, costs and limits of transfer.',
  comparison:
    'Compare alternatives under matched constraints. Explain which differences matter to the requested judgment and how priorities could change it.',
  explanatory:
    'Use a concrete observation to explain the relationship and where it stops holding. Distinguish an observed association from a mechanism.',
};

// Writer and reviewer must agree on where the argument opens and closes.
// The caller has already removed covers and other formatting sections.
export function narrativeBody<T extends { section: string; role?: string }>(
  chapters: T[],
) {
  return chapters.filter((c) => c.role !== 'supplement' && c.role !== 'format');
}

export function depthInstructions(
  design: ResearchDesign,
  scope: {
    concise: boolean;
    opening?: string;
    closing?: string;
    contrast?: string;
  },
) {
  const { concise, opening, closing, contrast } = scope;
  const instructions = [
    opening &&
      'Lead ' +
        JSON.stringify(opening) +
        ' with the answer and its decisive evidence. If the user requested a separate opening sentence, develop it here without restating it. Include scope and cutoff where material.',
    !concise &&
      'Develop each assigned question in connected paragraphs. Compare the decisive observations, explain what follows and address the strongest relevant objection. Resolve what the evidence permits now before proposing a future check. Give each detailed comparison one home.',
    !concise && methods[design.method],
    'Match subjects, periods, units, denominators and scope. Separate attribution from evidence of cause. When explanations fit the observations equally well, narrow the finding. If proposing a test, specify the controlled contrast, outcome and implication. One useful test may be only one of several valid approaches.',
    contrast &&
      'In ' +
        JSON.stringify(contrast) +
        ' develop the central discriminating comparison once. Start from a cited observation and identify a plausible rival. Explain what each of two different outcomes would change or leave intact, keeping unobserved outcomes conditional. Use actual contrasts where available. Do not repeat an earlier test.',
    closing &&
      'End ' +
        JSON.stringify(closing) +
        ' with the implication of the earlier results taken together. Use cited premises from two chapters when available. Show how the evidence narrows or changes the answer without repeating the opening.',
  ];
  return '\n' + instructions.filter(Boolean).join('\n') + '\n';
}
