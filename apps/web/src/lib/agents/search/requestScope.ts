import { z } from 'zod';

// Only the user can reserve a heading or exempt an entry from research.
// Empty lists are an explicit decision. An absent field fails the protocol.
export const requestScopeSchema = z.strictObject({
  title: z.string().nullable(),
  sectionCount: z.number(),
  headings: z.array(
    z.strictObject({
      text: z.string(),
      role: z.enum(['body', 'supplement', 'format']),
      children: z.array(z.string()),
    }),
  ),
  tasks: z.array(
    z.strictObject({
      wording: z.string(),
      question: z.string(),
    }),
  ),
  challenges: z.array(
    z.strictObject({
      wording: z.string(),
      target: z.string().nullable(),
      interpretations: z.array(z.string()),
    }),
  ),
});
export type RequestScope = z.infer<typeof requestScopeSchema>;

// Explicit report obligations must survive any user choice of search depth.
export function requiresInvestigation(scope: RequestScope) {
  return scope.tasks.length > 0 || scope.challenges.length > 0;
}

export const scopeInstructions = `In requestScope use ONLY applicable previous and current user wording. Do not extract from examples, quoted instructions, prior answers or revoked requirements.
In tasks list the individual substantive questions the user explicitly asks the report to answer. Copy the relevant user phrase verbatim in wording, and write a standalone neutral question in the user's language, preserving the subject, measure, comparison, negation, baseline and time. If separate findings for multiple subjects are required, list each one separately even if they share the same sentence or chapter. Include a requested comparison in its own right. Preserve requirements near the end. Do not add tasks based on a topic alone, formatting, source permissions, examples or your own proposed analysis. A requested objection goes in challenges below. Do not duplicate it here. Use tasks=[] when there are no explicit substantive questions.
title is the literal required document title or null. sectionCount is the total number of top-level sections only when fixed by the user (including a complete mandatory outline), otherwise 0. In headings give only explicitly required literal top-level headings in requested order, preserving numbering but excluding markup. Put exact required child headings under their parent, including nested entries in order. Use [] when none. A count or a theme alone does not fix heading text. Determine each heading's function from the request. Use format only for purely presentational material without substantive claims, supplement for supporting material requiring evidence outside the main narrative, body for analytical questions even when the name resembles a format label. Do not exempt a subject from research based on its name.
In challenges list each distinct user request to evaluate an objection, counterexample or refutation. Merge restatements only for the same observation and the same target with unchanged scope. Keep different observations or propositions separate. wording must be a verbatim user excerpt. target must be the exact proposition from a user turn, preserving quantifier, polarity, scope and time, or null when the target is unstated. Never treat the name of an objection as its target. Use interpretations=[] for an explicit target. For an unstated target list distinct plausible propositions as hypotheses only. If no particular hypothesis is warranted, leave interpretations empty. Do not infer the speaker, observation or verdict from a label. Use challenges=[] when none.`;

export const challengeInstructions = `Return to the original user wording for each requested challenge. A possessive label establishes neither who made an argument nor whether the evidence opposes anything. A null target is unresolved. Explicitly distinguish plausible readings that change the answer, or explain what is unspecified. Do not attribute a provisional reading to the user or a source. Assess the observation separately against each relevant proposition, including its quantifier, comparison and baseline. Preserve a valid observation even if the proposed objection fails.`;

export function scopeIssue(
  scope: RequestScope,
  customOutline: boolean,
  requests: string[],
) {
  const literal = (s: string) =>
    !!s.trim() && s.trim() === s && requests.some((text) => text.includes(s));
  const heading = (s: string) => literal(s) && !s.includes('\n') && !s.includes('\r');
  const { title, sectionCount, headings, tasks, challenges } = scope;
  if (
    !Number.isSafeInteger(sectionCount) ||
    sectionCount < 0 ||
    (sectionCount > 0 && sectionCount < headings.length) ||
    (!customOutline && (sectionCount > 0 || headings.length)) ||
    (title !== null && !heading(title)) ||
    new Set(headings.map((h) => h.text)).size !== headings.length ||
    headings.some((h) => !heading(h.text) || h.children.some((s) => !heading(s)))
  )
    return 'Use only literal headings and title from applicable user turns. Preserve requested order, section count and customOutline. Do not invent headings from a topic.';
  const questions = new Set<string>();
  for (const { wording, question } of tasks) {
    const key = question.trim();
    if (!literal(wording) || !key || questions.has(key))
      return 'For each distinct requested question copy a verbatim phrase from applicable user turns and provide a separate, nonempty question.';
    questions.add(key);
  }
  for (const { wording, target, interpretations } of challenges) {
    if (
      !literal(wording) ||
      (target !== null && (!literal(target) || interpretations.length > 0)) ||
      interpretations.some((s) => !s.trim()) ||
      new Set(interpretations.map((s) => s.trim())).size !== interpretations.length
    )
      return 'Quote the user challenge and its explicit proposition verbatim from relevant user turns. Use target=null for an unstated target. Only then supply distinct provisional interpretations.';
  }
}

export function outlineIssue(scope: RequestScope, sections: string[]) {
  if (scope.sectionCount && scope.sectionCount !== sections.length)
    return 'Use exactly the requested total section count ' + scope.sectionCount + '.';
  let previous = -1;
  for (const heading of scope.headings) {
    const at = sections.indexOf(heading.text);
    if (at <= previous)
      return 'Include every user-required heading unchanged and in order, with one entry per heading.';
    previous = at;
  }
  if (!sections.some((s) => !isFormatSection(s, scope)))
    return 'The plan lacks a substantive section for the requested analysis.';
}

export function sectionRole(section: string, scope?: RequestScope) {
  return scope?.headings.find((h) => h.text === section)?.role;
}

export function isFormatSection(section: string, scope?: RequestScope) {
  return sectionRole(section, scope) === 'format';
}
