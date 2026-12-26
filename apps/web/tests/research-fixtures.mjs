export function intent(overrides = {}) {
  return {
    firstRelevantTurn: 0,
    allowPriorAnswers: false,
    policy: 'open',
    requirePublic: false,
    requireFiles: false,
    excludeFiles: false,
    approvedLinks: [],
    report: true,
    customOutline: false,
    requestScope: { title: null, sectionCount: 0, headings: [], tasks: [], challenges: [] },
    citeEachSection: false,
    textOnly: false,
    chinese: true,
    allowCalculation: true,
    forecastRequested: false,
    finance: null,
    ...overrides,
    writing: {
      concise: false,
      split: false,
      unit: 'characters',
      target: 0,
      minimum: 0,
      maximum: 0,
      ...overrides.writing,
    },
  };
}
// Explicit heading requirements supplied by the test author, independent of
// what the mock planner eventually proposes.
export function requiredBody(...titles) {
  return {
    customOutline: true,
    requestScope: {
      title: null,
      sectionCount: titles.length,
      headings: titles.map((text) => ({ text, role: 'body', children: [] })),
      tasks: [],
      challenges: [],
    },
  };
}
export function decline() {
  return { reason: '仅转述原文，不需要派生指标', inputs: [], steps: [] };
}
export function unresolved(sectionIndex = 1) {
  return {
    sectionIndex,
    status: 'partial',
    scope: '仅限原文样本',
    primary: true,
    rival: 'untested',
    contrast: null,
    counter: false,
    impact: '样本不足以区分其他解释',
    priority: 'decisive',
    next: 'unavailable',
  };
}

import { replayAnalysis } from '../src/lib/agents/search/semanticCalculations.ts';
import { isFormatSection } from '../src/lib/agents/search/reportDesign.ts';

export function questionTests(sections, coverage, scope) {
  return sections.flatMap((s, i) =>
    isFormatSection(s, scope)
      ? []
      : [
          {
            ...unresolved(i + 1),
            next: coverage?.[i]?.gap ? 'original' : 'unavailable',
          },
        ],
  );
}

export function descriptiveClauses({ units }) {
  return {
    relations: units.map(({ id }) => ({ id, kind: 'statement', links: [] })),
  };
}
export function approvedAgenda(messages) {
  const { sections, headings, tasks, challenges } = JSON.parse(messages[1].content);
  const body = sections.findIndex((s) => !isFormatSection(s, { headings }));
  return {
    agendaChecks: Array.from(
      { length: sections.length + 1 },
      (_, sectionIndex) => ({ sectionIndex, issue: '' }),
    ),
    taskChecks: tasks.map((_, i) => ({
      requestIndex: i + 1,
      sectionIndex: body + 1,
      childIndex: 0,
      issue: '',
    })),
    challengeChecks: challenges.map((_, i) => ({
      requestIndex: i + 1,
      sectionIndex: body + 1,
      childIndex: 0,
      issue: '',
    })),
  };
}
export function neutralReview({ id }) {
  return {
    id,
    verdict: 'noncausal',
    basis: 'Descriptive statement',
    alternative: '',
    test: '',
    evidence: [],
  };
}
export function checked(messages, problems = []) {
  const { lines } = JSON.parse(messages[1].content.split('\n')[0]);
  return {
    checkedLines: lines.map((l) => l.line),
    problems: problems.map((quote) => ({
      line: lines.find((l) => l.text.includes(quote)).line,
      quote,
      reason: '缺少同口径原文依据',
    })),
    quantities: [],
  };
}

// Fixtures for tests of individual downstream stages. Tests of the
// protocols themselves call production entry points with raw model replies.
export function fixtureInput(input, options = {}) {
  const { llm } = input.config;
  const selected = intent({ ...options, ...input.decision });
  let headings = input.headings ?? [];
  return {
    ...input,
    config: {
      ...input.config,
      llm: {
        modelId: 'gpt-4o',
        ...llm,
        async generateObject(call) {
          const {
            schema: { shape },
            messages,
          } = call;
          if (shape.firstRelevantTurn) return selected;
          if (shape.agendaChecks && !input.reviewAgenda)
            return approvedAgenda(messages);
          if (shape.checkedLines && !input.reviewQuantities) {
            const { lines } = JSON.parse(messages[1].content.split('\n')[0]);
            return checked(
              messages,
              (input.disputes ?? []).filter((value) =>
                lines.some((l) => l.text.includes(value)),
              ),
            );
          }
          if (shape.relations && !input.reviewLogic)
            return descriptiveClauses(JSON.parse(messages[1].content));
          if (shape.reviews && !input.reviewCounters && JSON.parse(messages[1].content).objections)
            return {
              reviews: JSON.parse(messages[1].content).objections.map(({ id }) => ({
                id, verdict: 'supported', relation: 'contradicts', fault: 'none',
                basis: '所引观察直接否定了目标命题。',
              })),
            };
          if (shape.reviews && JSON.parse(messages[1].content).amounts)
            return llm.generateObject(call);
          if (shape.reviews && !input.reviewInferences)
            return {
              reviews: JSON.parse(messages[1].content).targets.map(
                neutralReview,
              ),
            };
          if (shape.figures && !input.reviewFigures) return { figures: [] };
          if (shape.forecastAllowed)
            return { forecastAllowed: true, baseYear: 2024, decimal: '100' };
          if (shape.analysis && !shape.coverage) return { analysis: decline() };
          if (shape.reopen) return { reopen: [] };
          const result = await llm.generateObject(call);
          if (shape.synthesis && result?.synthesis) {
            // Stored reviews include the derived IDs. Only remove them if
            // the fixture would produce exactly the same sources today.
            const { synthesis } = result;
            const chapters = synthesis.chapters.map((row) => {
              if (!('sourceIndices' in row)) return row;
              const { sourceIndices, ...chapter } = row;
              const facts = result.facts.filter(
                (f) => f.sectionIndex === row.sectionIndex,
              );
              const ids = [...new Set(facts.map((f) => f.sourceIndex))];
              return JSON.stringify(ids) === JSON.stringify(sourceIndices)
                ? chapter
                : row;
            });
            return { ...result, synthesis: { ...synthesis, chapters } };
          }
          if (shape.sections && result?.sections) {
            headings = result.sections.map((s) =>
              typeof s === 'string' ? s : s.heading,
            );
            if (shape.design && result.design?.chapters) {
              const { chapters, ...design } = result.design;
              if (chapters.length !== headings.length)
                throw new Error('Mismatched headings in research fixture');
              return {
                ...result,
                design,
                sections: headings.map((heading, i) => ({
                  heading,
                  chapter: chapters[i],
                })),
              };
            }
          }
          if (shape.coverage)
            return {
              analysis: decline(),
              ...(shape.tests
                ? {
                    tests: questionTests(
                      headings,
                      result?.coverage,
                      selected.requestScope,
                    ),
                  }
                : {}),
              ...(shape.revisions ? { revisions: [] } : {}),
              ...result,
            };
          if (shape.chapterChecks && result?.chapterChecks) {
            const fields = shape.chapterChecks.element.shape;
            return {
              ...(shape.researchNeeds ? { researchNeeds: [] } : {}),
              ...result,
              chapterChecks: result.chapterChecks.map((c) => ({
                ...(fields.counterChecks ? { counterChecks: [] } : {}),
                ...c,
              })),
            };
          }
          return result;
        },
      },
    },
  };
}
export function fixtureBrief(sources, brief, options) {
  const selected = intent(options);
  return {
    ...brief,
    intent: selected,
    analysis: replayAnalysis(
      decline(),
      null,
      sources,
      brief.sections,
      selected.requestScope,
    ),
  };
}

import { quantityDigest } from '../src/lib/agents/search/semanticCalculations.ts';
export function finalReview(manuscript, sources, problems = []) {
  return {
    previousUserTurns: [],
    issues: [],
    digest: quantityDigest(manuscript, sources),
    quantityReview: {
      checkedLines: manuscript
        .split('\n')
        .flatMap((line, i) => (line.trim() ? [i + 1] : [])),
      problems,
      quantities: [],
    },
  };
}

// A single local read exceeds the small model's context. Rows excluded from
// the first pass must remain available to later question and editor reviews.
export function fullArchive(first, ...additional) {
  return [
    first,
    ...Array.from({ length: 70 }, (_, i) => ({
      ...first,
      content: '无关记录' + i + '随附项目目录。'.repeat(8),
    })),
    ...additional.map((content) => ({ ...first, content })),
  ].map((r, i) => ({
    ...r,
    metadata: { ...r.metadata, chunkIndex: i },
  }));
}
export function selectWindows(messages, choose) {
  const prompt = messages[1].content;
  const rows = prompt
    .split('\n')
    .filter((s) => s.startsWith('{"index":'))
    .map(JSON.parse);
  const need = prompt.slice(0, prompt.indexOf('{"index":'));
  return reviewedWindows(rows, (row) => choose(row.content, need));
}

export function reviewedWindows(rows, choose) {
  const reviewed = rows.map((row) => {
    const selected = choose(row);
    return {
      index: row.index,
      relevance: selected === 'decisive' ? selected : selected ? 'useful' : 'unrelated',
      quote: selected ? Array.from(row.content.trim()).slice(0, 40).join('') : '',
    };
  });
  return {
    reviewed,
    priority: reviewed.filter((r) => r.relevance !== 'unrelated').map((r) => r.index),
  };
}
