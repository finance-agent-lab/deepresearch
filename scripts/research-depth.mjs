// Independent of the writer's verdict. Replay locators and derivations on
// the final sources and manuscript. Unknown denominators stay unscored.
import { sectionRole } from '../apps/web/src/lib/agents/search/requestScope.ts';
import { evidencePassages } from '../apps/web/src/lib/utils/pdfEvidence.ts';
import { maskNonProse, scanCitations } from '../apps/web/src/lib/utils/citations.ts';
import { eligibleObservation, quoteKey } from '../apps/web/src/lib/agents/search/evidence.ts';
import { locateQuote } from '../apps/web/src/lib/agents/search/reportQuestions.ts';
import { retainedContext } from '../apps/web/src/lib/agents/search/sourceWindows.ts';
import { locatedTexts, webScope } from '../apps/web/src/lib/agents/search/reportWebParagraphs.ts';
import {
  contrastSchema,
  contrastIssue,
  chapterLines,
  narrativeScope,
  sentences,
} from '../apps/web/src/lib/agents/search/reportProse.ts';

export function located(p, sources) {
  if (typeof p?.quote !== 'string' || p.needsReview) return false;
  const hit = locateQuote(p, sources);
  // A saved question contains the resolved address, even when the original
  // selection omitted its page. Do not infer a lost PDF page during replay.
  return !!hit && !hit.needsReview && hit.page === p.page;
}

// Synthesis can add a longer fact to the chapter's objections. Its 360
// character allowance must never broaden the question selection contract.
export function locatedCounter(p, sources) {
  if (typeof p?.quote !== 'string' || p.needsReview) return false;
  const key = quoteKey(p.quote);
  if (key.length <= 180) return located(p, sources);
  const source = sources[p.sourceIndex - 1];
  if (!Number.isSafeInteger(p.sourceIndex) || p.quote.length > 360 ||
      !source || !eligibleObservation(source)) return false;
  const matches = evidencePassages(source).filter(
    (part) => (part.page ?? source.metadata.page) === p.page &&
      quoteKey(part.text).includes(key),
  );
  return matches.length > 0 && matches.every((part) => !part.needsReview);
}

// Rebuild only the dependencies of each chapter. A missing header in one
// comparison does not invalidate an independent observation elsewhere.
function incompleteSections(brief, sources, complete) {
  const affected = new Set();
  function requests(sections, rows, index) {
    if (!Array.isArray(sections)) return;
    for (const [i, section] of sections.entries()) {
      const row = rows?.[i];
      // The wire format uses zero for an unpaged request. locateQuote
      // resolves that sentinel to the same address as the saved questions.
      const hit = typeof row?.quote === 'string' && locateQuote(row, sources);
      if (!hit || hit.needsReview || row[index] !== i + 1 ||
          typeof row.gap !== 'string' || row.gap.trim() || !complete(hit))
        affected.add(section);
    }
  }
  requests(brief?.taskSections, brief?.taskEvidence, 'taskIndex');
  requests(brief?.challengeSections, brief?.challengeEvidence, 'requestIndex');
  // An input can feed an intermediate result in a different chapter.
  const plan = brief?.analysis?.plan;
  const operands = new Set();
  if (Array.isArray(plan?.inputs) && Array.isArray(plan.steps)) {
    for (const input of plan.inputs) {
      if (input && !complete(input)) operands.add(input.id);
    }
    for (const step of plan.steps) {
      if (!step || (!operands.has(step.left) && !operands.has(step.right))) continue;
      operands.add(step.id);
      affected.add(step.sectionIndex);
    }
  }
  return affected;
}

function replayQuestions(questions, sources, brief) {
  const missing = retainedContext(sources);
  const complete = (p) => {
    const source = sources[p.sourceIndex - 1];
    return !!source && typeof p.quote === 'string' && !missing([{
      source, quote: p.quote, page: p.page, required: true,
    }]).length;
  };
  const affected = incompleteSections(brief, sources, complete);
  const comparisons = new Set(),
    anchors = new Set(),
    originals = [],
    completeOriginals = [],
    resolved = [];
  for (const q of questions) {
    if (!located(q?.support, sources)) continue;
    const a = quoteKey(q.support.quote);
    const independent = !anchors.has(a);
    anchors.add(a);
    const intact = complete(q.support);
    if (q.primary === true) {
      originals.push(q);
      if (intact) completeOriginals.push(q);
    }
    if (!located(q.contrast, sources)) continue;
    const b = quoteKey(q.contrast.quote);
    const pair = JSON.stringify([a, b].sort());
    if (a.includes(b) || b.includes(a) || comparisons.has(pair)) continue;
    // A comparison using a repeated main observation still consumes the
    // pair. Its reversal later cannot settle a different question.
    comparisons.add(pair);
    if (
      independent && intact && !affected.has(q.sectionIndex) &&
      q.primary === true &&
      q.status === 'verified' &&
      q.missing === '' &&
      q.next === 'none' &&
      ['weakened', 'supported'].includes(q.rival) &&
      complete(q.contrast) &&
      (!q.comparisonLead || (located(q.comparisonLead, sources) && complete(q.comparisonLead))) &&
      Array.isArray(q.counter) &&
      q.counter.every((p) => located(p, sources) && complete(p))
    )
      resolved.push(q);
  }
  return { originals, completeOriginals, resolved };
}

export function resolvedQuestions(questions, sources, brief) {
  return replayQuestions(questions, sources, brief).resolved;
}

// Scope explicit web paragraph labels to their own sentence, as in the
// manuscript grounding review. A bare reference cannot erase a bad locator.
function citedInLine(p, line, sources) {
  return sentences(line).some((sentence) => {
    const refs = scanCitations(sentence).filter((ref) =>
      ref.ids.includes(p.sourceIndex) &&
      (p.page ? ref.pages.includes(p.page) : !ref.pages.length),
    );
    if (!refs.length) return false;
    if (p.page) return true;
    const paragraphs = webScope(sentence, refs);
    if (!paragraphs) return true;
    const passages = evidencePassages(sources[p.sourceIndex - 1])
      .filter((part) => !part.page && !part.needsReview);
    return locatedTexts(passages, paragraphs)
      .some((text) => quoteKey(text).includes(quoteKey(p.quote)));
  });
}

const tally = (passed, total) => (total ? { passed, total } : null);

export function logicSummary(logic) {
  if (logic?.status === 'verified')
    return `命题方向复核通过，覆盖 ${logic.units} 个分句、${logic.pairs} 对关系，隔离检查 ${logic.isolated} 对。`;
  if (logic?.status === 'failed')
    return '命题方向复核未通过。请核对记录、审稿轮次和推论依据。';
  return '命题方向未核验，缺少独立复核记录。';
}

export function counterSummary(review) {
  if (review?.status === 'failed')
    return '反证独立复核未通过。请核对候选反证、原文版本和终稿处置记录。';
  if (!review?.count) return '本次没有可独立复核的候选反证。';
  if (review.status === 'verified')
    return '已独立复核 ' + review.count + ' 条候选反证的原文、命题和处置方向。';
  return '反证处置方向未核验，缺少独立复核记录。';
}

export async function depthIndicators({
  sources,
  answer,
  prompt,
  brief,
  mandate,
  comparisons = null,
  prose,
  logic,
  counterReview,
  editor,
  protectedText,
  run,
  restarts,
}) {
  const questions = brief?.questions ?? [];
  const { originals, completeOriginals, resolved: matched } =
    replayQuestions(questions, sources, brief);
  const chapters = chapterLines(
    answer,
    (brief?.sections ?? []).map((section, i) => ({
      section,
      sectionIndex: i + 1,
      role: sectionRole(section, brief?.intent?.requestScope),
    })),
    protectedText,
  );
  // Mask before splitting to preserve multiline fences, math and link
  // definitions. chapterLines excludes headings and protected text, and
  // removes format-only chapters without changing their original indices.
  const body = maskNonProse(answer).split('\n');
  const citations = new Map(chapters.map((c) => [c.sectionIndex, c.citationLines]));
  const used = originals.filter((q) => citations.get(q.sectionIndex)?.some(
    (n) => citedInLine(q.support, body[n - 1], sources),
  ));
  const counter = prose?.counterEvidence ?? [];
  const addressed = counter.filter(
    (c) =>
      prose.status === 'verified' &&
      c.decision &&
      citations.get(c.sectionIndex)?.includes(c.decision.line) &&
      locatedCounter(c, sources) &&
      citedInLine(c, body[c.decision.line - 1], sources),
  );
  const test = contrastSchema.safeParse(editor?.contrast).data;
  const verified = prose?.status === 'verified';
  const scope = narrativeScope(chapters, !!brief?.intent?.writing?.concise);
  return {
    originals: tally(originals.length, questions.length),
    completeOriginalContext: tally(completeOriginals.length, questions.length),
    citedOriginals: tally(used.length, questions.length),
    comparisons,
    resolved: tally(matched.length, questions.length),
    causalTest:
      editor?.contrast || (scope.bridge && prose?.analyzed > 0)
        ? tally(Number(!!test && !contrastIssue(answer, chapters, test)), 1)
        : null,
    // A prose locator check cannot certify its argument. Conversely, a
    // logic issue elsewhere does not imply every objection was reversed.
    counter: tally(addressed.length, counter.length),
    counterReview,
    logic,
    synthesis: scope.bridge && prose
      ? tally(Number(verified && scope.premises > 0 && prose.linkedChapters >= scope.premises), 1)
      : null,
    evidenceUpdates: restarts,
    delivered: !!answer.trim() && run.status === 'completed',
    durationMs: run.durationMs ?? null,
    modelCalls: run.modelCalls ?? null,
    usage: run.usage ?? null,
  };
}
