import z from 'zod';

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
        .describe('One distinct question this section must settle.'),
      comparison: z
        .string()
        .describe(
          'A specific baseline, comparator, conflicting account or control.',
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

export function summaryOnly(text: string) {
  return (
    /(?:仅需|只需|只要|仅写|只写|输出|生成|提供|给我|撰写|写一份)[^，。；,;\n]{0,40}摘要(?!版)/.test(
      text,
    ) &&
    !/正文|附录|分章|全文|完整(?:的)?(?:研究|分析|报告|研报)|另(?:附|写|列)|(?:包含?|带|附|加上?|含)(?:有|一段|一份)?(?:执行)?摘要|摘要.{0,8}的(?:研究)?报告/.test(
      text,
    )
  );
}

export function briefRequested(text: string) {
  if (summaryOnly(text)) return true;
  // A short abstract or a per-section cap says nothing about the size of
  // the whole investigation. Do not collapse its search and writing groups.
  const request = text
    .normalize('NFKC')
    .replace(/(\d),(?=\d{3})/g, '$1')
    .replace(
      /(?:每(?:一|个)?(?:章节?|节|部分|段)|各章|各节|摘要(?!版)|标题|开头|引言|附录)[^，,。；;\n]{0,16}?(?:\d+\s*(?:个)?(?:汉?字|字符)(?:以?内)?|简短|简要|简述|精简|一页|一句话)/g,
      '',
    )
    .replace(
      /\bunder \d+ words (?:per|for each) (?:section|chapter|paragraph)\b/gi,
      '',
    );
  return (
    !/长篇|万(?:汉)?字|(?<!\d)(?:[5-9]\d{3}|\d{5,})\s*(?:汉?字|words)|long.form/i.test(
      request,
    ) &&
    /简要|简短|简报|摘要版|精简|一页|一句话|简述|字以内|字内|不超过\s*\d+\s*字(?!节)|\b(?:brief|concise|one.page|under \d+ words)\b/i.test(
      request,
    )
  );
}

// Do not impose the open-ended outline or default prose volume on a
// requested length, a supplied outline, or an explicitly bounded deliverable.
export function hasLengthRequest(text: string) {
  return (
    briefRequested(text) ||
    /(?:\d[\d,]*|[一二三四五六七八九十百千万两]+)\s*(?:万|千)?\s*(?:个)?(?:汉?字(?!节)|字符|段话|页纸|words?\b|paragraphs?\b|pages?\b)/i.test(
      text,
    )
  );
}

export function customOutline(text: string) {
  return /(?:^|\n)\s*(?:#{1,4}\s|[一二三四五六七八九十0-9]+[、.)．])|提纲|目录|标题|大纲|按.{0,8}(?:结构|框架|格式|要求)|[一二三四五六七八九十两\d]+\s*(?:个)?(?:章|节|部分|段|点)|\b(?:outline|headings?|sections?|chapters?|parts?)\b/i.test(
    text,
  );
}

export const designInstructions = `
A topic as short as one noun still calls for a full investigation. Resolve follow-ups against relevant history and retain the user's constraints. In design.question pose the central unresolved issue in the user's language. If no geography is stated, use the natural scope of the topic and make it explicit. Do not invent a local focus, client, investment mandate, date or requested decision.
Choose a method to fit the question. For an unconstrained topic propose 6–8 substantive headings that build an argument: decisive finding and scope, comparable base and change over time, evidence for a mechanism, a matched contrast or negative case, consequences and boundaries, and observable tests of the outlook. Adapt this sequence to the discipline. No generic chapter labels or news chronology. A user outline or a length constraint takes priority.
Choose provisional neutral headings. After retrieval, narrow any unsupported premise, respecting the user’s outline. Unless supplied verbatim, avoid presupposing a direction of change, an event or a causal effect. Ask how the measures changed, not what offset an assumed decline.
Return exactly one design.chapters entry per heading, in order. For pure formatting entries use empty strings. Every substantive entry needs a distinct question, specific comparison, alternative, evidence test and focused public query. Give each observation a primary home. Order questions so that resolving one changes what needs testing next. Merge overlapping questions, unless the user fixed the outline, in which case distinguish their evidence tests. Reserve the ending for a judgment that requires earlier comparisons together. In all fields keep public subject terms only, never quote private text. Write the research questions in the user's language. Use the primary source language for queries.
Where a question asks what caused a change, search for the link itself. Specify exposure, outcome, comparison group or counterfactual, timing and population. Seek a direct test of the mechanism, null results or a rival cause in the original study or filing.
For an industry, target actual volume AND value and the previous comparable period, composition, costs, customers, and a contrast between participants. Seek original statistical tables, full filings and independent checks, not a news roundup. For empirical work look for methods, systematic evidence, effect sizes, limits and null results. For policy compare text and measured implementation. For history distinguish contemporary sources and competing interpretations. For comparisons use matched conditions and failure cases. For explanation test the mechanism with a worked case and a case where it breaks. Do not impose market, financial or forecast sections on unrelated topics.`;

// Preserve meaningful symbols and numbers (e.g. C++ vs C, or a different year).
const statementKey = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(?<!\d)[.,]|[.,](?!\d)|[\s。!?:;*_]/gu, '');

export function validateDesign(
  design: ResearchDesign,
  sections: string[],
  request: string,
  formatting: (s: string) => boolean,
  safe: (s: string) => boolean,
  constrained = false,
) {
  if (
    !design.question.trim() ||
    !design.scope.trim() ||
    design.chapters.length !== sections.length
  )
    return 'Supply a central question, scope and one design.chapters entry per heading in order.';
  const seen = new Set<string>();
  const tests = new Map<string, number>();
  for (const [i, row] of design.chapters.entries()) {
    if (formatting(sections[i])) continue;
    // The manuscript editor cannot rewrite a locked chapter title. A question
    // about the consequence of a movement still asserts that it occurred.
    const premise =
      /(?:收入|价格|成本|利润率?|毛利率|交付量|销量|产量|出货量|份额)(?:持续|大幅|同比)?(?:下降|下滑|上升|上涨|回落|萎缩|反弹|下跌|攀升)(?=(?:之后|后|能否|是否|如何|为何|的原因|的影响))/.exec(
        sections[i],
      );
    if (
      premise &&
      !request.includes(sections[i]) &&
      !/(?:若|假设|假如|如果|一旦|倘若|即使|可能|是否|能否)[^：，。？]{0,16}$/.test(
        sections[i].slice(0, premise.index),
      )
    )
      return `Chapter ${i + 1} assumes a change before evidence is available. Use a direction-neutral heading and test the proposed change in the chapter.`;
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
    if (earlier && !constrained && !customOutline(request))
      return `Chapters ${earlier} and ${i + 1} have the same comparison, rival, observation and query. Merge the duplicate investigation or design a distinct test for each.`;
    tests.set(test, i + 1);
  }
  if (
    !seen.size ||
    (!constrained &&
      seen.size < 4 &&
      !hasLengthRequest(request) &&
      !customOutline(request))
  )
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
      if (!c.question.trim() || (title && isFormatSection(title))) return [];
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
type Summary = z.infer<typeof synthesisSchema>;
type Linked = z.infer<typeof linkedSynthesisSchema>;
export type Synthesis = Omit<Summary, 'chapters'> & {
  chapters: (Summary['chapters'][number] | Linked['chapters'][number])[];
};

export const progressionInstructions = `
Plan the argument again in light of the retrieved evidence. Preserve the assigned headings. In buildsOn list only earlier substantive section indices whose results this chapter tests, qualifies or uses. Independent comparisons can start with []. Connect at least one later chapter to an earlier one. In contribution state the new inference that this step makes possible, or the narrower question it can resolve in light of a gap. Use the user's language. Give each chapter a different job. A repeated finding, renamed heading, recap or generic recommendation is insufficient. The final synthesis should resolve a tension using earlier results. Give the main measured contrast a single home in the analytical body. The opening states its consequence, the closing resolves the remaining dispute. Where comparable data exist, perform the test now using the observations, identify which rival loses support and why. Never substitute a future research checklist for that comparison. Leave formatting sections out.`;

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
Develop a concise, provisional synthesis from the selected passages in the user's language. Do not draft a news digest. In answer give the most defensible answer to the central question. In tension reconcile the two most important observations that appear inconsistent, or explain why they cannot be compared. Do not import outside facts or numbers.
Treat the strongest counterexample as an input to your answer. When selecting passages, prefer a matched comparator that can actually distinguish competing explanations over a second account of the same event. Rank explanations only when a matched observation distinguishes them. A source explaining its own results is an attribution. Separate it from independent evidence for the mechanism. If they cannot be separated, say why, then state the narrower result that does survive. Avoid repeating the same uncertainty across unrelated sections.
For each substantive section index in the supplied order, give a finding, an explanation of the mechanism using its baseline, a challenge from contradictory evidence or another plausible interpretation, and the implication including an observation that would change the finding. Distinguish direct observations from inferences and assumptions. In sourceIndices cite only source IDs from facts selected for that same section. If evidence is missing leave the sources empty and identify the missing comparison and how it limits the inference. The design is a set of questions, not evidence. The primary question may be ill-posed. Correct it if the evidence warrants.`;

const methods: Record<ResearchDesign['method'], string> = {
  industry:
    'Compare like periods and actual units, separate mix, price, quantity and base effects. Connect demand to production, deliveries, margins and cash where data permit. Test a sector claim on contrasting participants and explain the sample bias. Distinguish domestic output, domestic sales, trade flows and local sourcing.',
  empirical:
    'Use study or sample design, outcome definition, comparator and uncertainty. Weigh replication and selection effects. State what can identify a mechanism and what remains an association. Compare the strongest conflicting results.',
  historical:
    'Distinguish contemporary evidence from retrospective interpretation. Compare provenance, omissions and incentives of competing accounts. Explain the turning point and the strongest rival reading.',
  policy:
    'Separate stated policy, actual implementation and measured outcomes. Compare affected groups, an appropriate baseline and alternative explanations. Identify distributional effects, costs and limits of transfer.',
  comparison:
    'Compare alternatives under matched constraints, including adoption costs, sensitivity to priorities and a case where the recommendation reverses. Treat vendor claims as claims.',
  explanatory:
    'Build the explanation around a concrete worked case, then vary one condition to show where the explanation breaks. Connect the observed evidence to a mechanism and alternatives, with limits on generalization.',
};

export function depthInstructions(design: ResearchDesign, request: string) {
  return `
Write in the language of the user. A short topic asks for a complete study unless the user specifies a short answer. ${methods[design.method]}
Lead the first substantive chapter with the direct answer, its strongest evidence, a limiting observation and why it matters. State the actual evidence cutoff and inferred scope. Give the report a specific title. Do not open with an announcement, generic industry history, or list of recent events.
Do not jump from association to effect or from a change in aggregates to an individual result. A conditional decision rule must distinguish the proposed cause from alternatives. For instance, group cash coverage tests financing capacity. Assess project returns with matched incremental project flows. State the narrower result if a link is missing. Never turn an unlabeled amount into revenue. In annual comparisons repeat the years, subject, metric, unit and source for each pair.
Build each chapter around its own question. Put comparable observations side by side, interpret the difference and test at least one rival explanation. Describe a concrete transmission mechanism or worked example. When different primary datasets are relevant, bring them together in the same analysis. Distinguish the scope of each source, especially when they disagree. Isolated event summaries or a list of company profiles are inadequate. Separate reported facts, your inferences and conditional scenarios. A reported view is evidence of that view only. Use descriptive subheadings and, when appropriate, cited comparison tables followed by interpretation. Do not print internal field names or a repeated checklist.
Write a research argument, not commentary underneath a table. When two observations point in different directions, identify the link in the causal chain which could reconcile them. Say which explanation fits better and why, how the strongest competing interpretation would change the outcome and what would distinguish it. Do not infer causation from co-movement. For weak evidence give the narrow conclusion that survives before naming the unresolved comparison. Do not end every paragraph with a list of missing data. Integrate analysis into natural prose, not recurring rubric headings.
For the central dispute work through ONE test in depth. Start from a cited observation. Name a plausible competing explanation. In one chapter identify the specific comparison that separates them, then explain both directions: if one result obtains, what does it imply and why? If the opposite obtains, which part of the conclusion changes and which survives? Ask whether the two explanations predict different results in the test you describe. Name the variable that changes, the outcome measured, the comparable population and the other conditions that must remain fixed. If both explanations predict the same result, narrow the conclusion to the contrast actually identified. Paired outcomes require a matched sample and observation period. A different proxy, shifting denominator or bundled intervention can break the comparison. Prefer the strongest actual counterexample to a hypothetical. When a required comparison is missing, keep both possible outcomes explicitly conditional. Use a qualitative direction when verified calculations are absent. Never invent a threshold. Do not repeat this exercise as a template in every chapter.
Use only named cases found in the body of the source material or explicitly requested by the user. Never infer a company's activity from its name, a title, related issuer, or the research plan. Name only what the source establishes. Separate volume from capacity, progress from milestones, and comparison from causal attribution. Lack of verification is a limitation of this investigation. Do not cite a blank page, an inaccessible record or an unrelated firm to illustrate that limitation.
Keep the evidence next to the inference it supports. Separate a dense concluding comparison from the paragraph on what to check next. Prefer one decisive comparison with explicit subjects, periods and units to successive recitals of a table.
For example, explaining that faster collections could reflect prior invoices rather than stronger current demand, and comparing aging with new orders to separate them, adds information. Repeating that cash rose or saying only “more data needed” adds none. This is a method illustration, never a fact for this report.
Close the last substantive chapter by answering the central question across chapters. Identify decision-relevant tradeoffs, the most important uncertainty, what to monitor, where and when to check, and which observations would reverse the conclusion. Bring together evidence already cited in at least two different chapters when available. Make explicit which observation carries more weight and how a prior contradiction narrows the opening thesis. Identify a single high-value check and say what opposite results would change. Leave no major inference solely in a caption or appendix. Do not merely recap. Avoid repeated claims and unsupported forecasts.
${hasLengthRequest(request) ? 'The user’s length and format limits take priority.' : 'Aim for 800–1200 Chinese characters or 450–700 English words of analysis per substantive chapter when evidence permits. Give the executive synthesis less space than core analysis. Use distinct developed paragraphs for the evidence, its interpretation and the strongest limitation. If evidence is thin explain exactly what remains unproved and why. Never pad to a length.'}
`;
}

export function isFormatSection(title: string) {
  const name = title
    .normalize('NFKC')
    .trim()
    .replace(
      /^(?:第[一二三四五六七八九十百零〇\d]+章|附录\s*[a-z]|\d+[.、])[\s:－-]*/i,
      '',
    );
  return /^(?:封面页?|扉页|目录|图表目录|免责声明|利益冲突声明|分析师声明|致谢|(?:访谈|调研)问题清单|cover(?: page)?|title page|(?:table of )?contents|disclaimers?|acknowledg[e]?ments|interview questions)$/i.test(
    name,
  );
}
