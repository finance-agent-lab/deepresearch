import { reportLength } from '../apps/web/src/lib/agents/search/reportBlocks.ts';
import {
  intentSchema,
  intentIssue,
} from '../apps/web/src/lib/agents/search/reportIntent.ts';
import {
  replayAnalysis,
  quantityDigest,
  quantityIssue,
  citationIssues,
  comparisonCoverage,
  comparisonIssues,
} from '../apps/web/src/lib/agents/search/semanticCalculations.ts';
import { replayComparisons } from '../apps/web/src/lib/agents/search/reportComparisonReview.ts';
import { addObjection } from '../apps/web/src/lib/agents/search/reportQuestions.ts';
import { replayCounters } from '../apps/web/src/lib/agents/search/reportCounterScope.ts';
import {
  depthIndicators,
  located,
  locatedCounter,
  resolvedQuestions,
} from './research-depth.mjs';
import { sectionRole } from '../apps/web/src/lib/agents/search/requestScope.ts';
import {
  assignedTasks,
  taskAnswerIssue,
  taskRecordIssue,
} from '../apps/web/src/lib/agents/search/reportTasks.ts';
import { challengeEvidencePlan } from '../apps/web/src/lib/agents/search/reportChallengeEvidence.ts';
import { replayChallenges, verifyLogic } from '../apps/web/src/lib/agents/search/reportLogicScope.ts';
import { verifyInferences } from '../apps/web/src/lib/agents/search/reportInferenceScope.ts';
import {
  auditProse,
  chapterLines,
  narrativeScope,
  contrastSchema,
  contrastIssue,
} from '../apps/web/src/lib/agents/search/reportProse.ts';
import {
  citationReview,
  evidenceChecks,
} from '../apps/web/src/lib/agents/search/reportGrounding.ts';
import {
  checkFinancialLine,
  financialCheck,
  invalidSource,
} from '../apps/web/src/lib/agents/search/financialReview.ts';
// Offline trace checks. Inspect published text, never substitute drafts or
// an editor's proposed interpretation for the author's actual paragraphs.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join, resolve } from 'node:path';
import { lstat, readFile } from 'node:fs/promises';
import { isDeepStrictEqual as same } from 'node:util';
import {
  maskNonProse,
  scanCitations,
  replaceCitations,
} from '../apps/web/src/lib/utils/citations.ts';
import { reportMarkdown } from '../apps/web/src/lib/utils/reportMarkdown.ts';
import { reportDigest } from '../apps/web/src/lib/utils/reportIntegrity.ts';
import { sourceReference } from '../apps/web/src/lib/utils/answerMarkdown.ts';
import { evidencePassages } from '../apps/web/src/lib/utils/pdfEvidence.ts';
import {
  outlineIssues,
  titleKey,
} from '../apps/web/src/lib/agents/search/reportAudit.ts';
import {
  designSchema,
  isFormatSection,
  synthesisIssues,
  synthesisSchema,
  linkedSynthesisSchema,
} from '../apps/web/src/lib/agents/search/reportDesign.ts';

const unique = (items) => [...new Set(items)];
const nonempty = (s) => typeof s === 'string' && !!s.trim();

export async function readOptional(dir, name) {
  try {
    return await readFile(join(dir, name), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

// Model and search payloads can be large and may contain private excerpts.
// Only retain the decisions relevant to this review, one JSON line at a time.
async function* events(dir, issues) {
  const file = createReadStream(join(dir, 'events.jsonl'));
  try {
    const lines = createInterface({ input: file, crlfDelay: Infinity });
    let n = 0;
    for await (const line of lines) {
      n++;
      if (!line.trim()) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        issues.push('运行记录第 ' + n + ' 行无法解析');
        continue;
      }
      yield event;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    issues.push('缺少 events.jsonl');
  } finally {
    file.destroy();
  }
}

const searchSummary = ({ round, name, results }) => ({
  round,
  tool: name,
  results: results.length,
});

// Count work at its original stage, including runs that never published.
// Only allow fixed labels and counts into the cross-run monitor.
const stages = new Map([
  ['report.research.start', '规划'],
  ['report.plan', '规划'],
  ['report.agenda', '研究范围复核'],
  ['report.search.start', '检索'],
  ['report.windows.batch', '原文分块阅读'],
  ['report.windows.split', '原文拆批'],
  ['report.windows.capacity', '关键原文容量检查'],
  ['report.logic.counters', '反证处置独立复核'],
  ['report.logic.targets', '质疑对象复核'],
  ['report.gaps.start', '证据覆盖'],
  ['report.observations', '引文与问题逐项核对'],
  ['report.comparison.read', '正文数值归属复核'],
  ['report.citations.read', '逐项引文复核'],
  ['report.review.start', '写前分析'],
  ['report.figures.start', '图表'],
  ['report.group.start', '分组写作'],
  ['report.draft.start', '分组写作'],
  ['report.audit', '分组核验'],
  ['report.rewrite', '分组核验'],
  ['report.editor.start', '全文审稿'],
  ['report.final_review', '终审'],
  ['report.writer.end', '发布'],
]);

// Structured checks can fail after a normal provider stop. Never put arbitrary
// stage names, validation feedback or provider errors in monitor output.
const checkStages = new Map([
  ['classification', '分类'],
  ['research.intent', '意图识别'],
  ['answer.analysis', '回答分析'],
  ['report.plan', '规划'],
  ['report.agenda', '研究范围复核'],
  ['report.readWindows', '证据选段'],
  ['report.gaps', '证据覆盖'],
  ['report.observations', '引文与问题逐项核对'],
  ['report.comparison.read', '正文数值归属复核'],
  ['report.citations.read', '逐项引文复核'],
  ['report.gaps.quote', '引文核对'],
  ['report.reassess', '证据复核'],
  ['report.confirmReadings', '原始数据复核'],
  ['report.reconsider', '计算复核'],
  ['report.forecastBase', '预测基数'],
  ['report.review', '写前分析'],
  ['report.figures', '图表'],
  ['report.figureReadings', '图表复核'],
  ['report.quantities', '数量核验'],
  ['report.inference', '推论核验'],
  ['report.logic.read', '逐句提取命题'],
  ['report.logic.test', '独立判断证据方向'],
  ['report.logic.isolate', '隔离复核命题'],
  ['report.logic.counters', '反证处置独立复核'],
  ['report.logic.targets', '质疑对象复核'],
  ['report.editor', '全文审稿'],
  ['report.editor.corrections', '局部修订'],
]);
const isCount = (n) => Number.isSafeInteger(n) && n >= 0;

function recordModelResult(model, name, { response, usage }) {
  const reason =
    response?.finishReason ?? response?.additionalInfo?.finishReason;
  if (name === 'model.error') model.errors++;
  if (reason === 'length' || reason === 'max_output_tokens') model.length++;
  else if (!nonempty(reason)) model.missing++;
  else if (name === 'model.response' && reason === 'stop') model.stop++;
  else if (name === 'model.response' && reason === 'tool_calls')
    model.toolCalls++;
  else model.other++;

  // The largest prompt and completion need not belong to the same call.
  const input = usage?.prompt_tokens;
  const output = usage?.completion_tokens;
  const peak = (field, n) => {
    if (isCount(n)) model[field] = Math.max(model[field] ?? 0, n);
  };
  peak('maxPromptTokens', input);
  peak('maxCompletionTokens', output);
  peak(
    'maxTotalTokens',
    usage?.total_tokens ??
      (isCount(input) && isCount(output) ? input + output : undefined),
  );
}

function pipelineCounters() {
  const queries = new Set();
  const dispatched = new Set();
  const keyOf = (query) =>
    query.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  let planned = [];
  const counts = {
    queries: 0,
    duplicateQueries: 0,
    draftResponses: 0,
    lengthStops: 0,
    continuationOverlaps: 0,
    rewrites: 0,
    groupsSaved: 0,
    modelRetries: 0,
  };
  let stage, budget, partial, capacity, omittedWindows, previousLimit;
  const pending = new Set();
  const model = {
    stop: 0,
    toolCalls: 0,
    length: 0,
    missing: 0,
    other: 0,
    errors: 0,
  };
  const invalidOutputs = {};
  const outputLimits = {};
  const reads = {
    attempts: 0,
    cached: 0,
    reduced: 0,
    notRetained: 0,
    reread: 0,
    added: 0,
    unavailable: 0,
  };
  const context = {};
  return {
    record(name, data) {
      stage = stages.get(name) ?? stage;
      const limit = previousLimit;
      previousLimit = undefined;
      // Vision uses its own status protocol and never reports a finish reason.
      if (
        name === 'model.request' &&
        data.kind !== 'vision' &&
        isCount(data.callId)
      )
        pending.add(data.callId);
      else if (
        (name === 'model.response' || name === 'model.error') &&
        data.kind !== 'vision'
      ) {
        pending.delete(data.callId);
        recordModelResult(model, name, data);
      } else if (
        name === 'research.invalid_output' ||
        name === 'research.output_limit'
      ) {
        const key = checkStages.has(data.stage) ? data.stage : 'other';
        stage = checkStages.get(key) ?? stage ?? '其他核验';
        // The same failed attempt can emit both events in sequence.
        if (name === 'research.output_limit') {
          previousLimit = { key, attempt: data.attempt };
          outputLimits[key] = (outputLimits[key] ?? 0) + 1;
        } else if (limit?.key !== key || limit?.attempt !== data.attempt)
          invalidOutputs[key] = (invalidOutputs[key] ?? 0) + 1;
      } else if (
        name === 'report.plan' &&
        Array.isArray(data.plan?.design?.chapters)
      ) {
        planned = data.plan.design.chapters.flatMap((chapter) =>
          nonempty(chapter?.query)
            ? [keyOf(chapter.query)]
            : [],
        );
      } else if (
        name === 'report.search.start' &&
        ['web_search', 'academic_search', 'social_search'].includes(data.name)
      ) {
        for (const query of data.args?.queries ?? []) {
          if (nonempty(query)) dispatched.add(keyOf(query));
        }
      } else if (name === 'report.queries') {
        for (const query of data.queries ?? []) {
          if (!nonempty(query)) continue;
          const key = keyOf(query);
          counts.queries++;
          if (queries.has(key)) counts.duplicateQueries++;
          queries.add(key);
        }
      } else if (name === 'search.original') {
        reads.attempts++;
        if (data.cached || data.shared) reads.cached++;
        if (data.reduced) reads.reduced++;
        if (data.storageLimit) reads.notRetained++;
      } else if (name === 'search.reread') reads.reread++;
      else if (name === 'report.followup.unavailable') reads.unavailable++;
      else if (name === 'report.followup' && Array.isArray(data.selected)) {
        reads.added += data.selected.length;
        if (data.reason === 'source_context')
          counts.writerRestoredContext =
            (counts.writerRestoredContext ?? 0) + data.selected.length;
      } else if (
        name === 'report.context' &&
        ['draft', 'editor', 'correction'].includes(data.stage) &&
        Number.isSafeInteger(data.full) &&
        Number.isSafeInteger(data.used) &&
        data.used >= 0 &&
        data.used <= data.full
      ) {
        const row = (context[data.stage] ??= { calls: 0, full: 0, used: 0 });
        row.calls++;
        row.full += data.full;
        row.used += data.used;
      } else if (
        name === 'report.context.budget' &&
        Number.isSafeInteger(data.windowTokens)
      ) {
        capacity = { windowTokens: data.windowTokens };
        for (const field of [
          'maxOutput',
          'promptTokens',
          'outputReserve',
          'reviewReserve',
          'evidenceTokens',
          'totalEvidenceTokens',
        ]) {
          if (Number.isSafeInteger(data[field])) capacity[field] = data[field];
        }
      } else if (name === 'report.windows.split') {
        if (data.reason === 'input' || data.reason === 'output') {
          counts.windowSplits = (counts.windowSplits ?? 0) + 1;
          if (data.axis === 'needs') counts.needSplits = (counts.needSplits ?? 0) + 1;
        }
      } else if (name === 'report.windows' && isCount(data.carriedDecisive)) {
        counts.carriedDecisive = data.carriedDecisive;
        if (isCount(data.decisiveContext)) counts.decisiveContext = data.decisiveContext;
        else delete counts.decisiveContext;
      } else if (name === 'report.review.batch' && data.cached === false &&
          isCount(data.sourceContext?.passages) && isCount(data.sourceContext?.neighbors) &&
          isCount(data.sourceContext?.open) && data.sourceContext.open <= data.sourceContext.passages) {
        counts.linkedBatches = (counts.linkedBatches ?? 0) + 1;
        counts.linkedNeighbors = (counts.linkedNeighbors ?? 0) + data.sourceContext.neighbors;
        counts.openBoundaries = (counts.openBoundaries ?? 0) + data.sourceContext.open;
      } else if (name === 'report.observations' && isCount(data.mismatches)) {
        counts.observationMismatches = (counts.observationMismatches ?? 0) + data.mismatches;
      } else if (name === 'report.gaps' || name === 'report.writer.start') {
        const current = name === 'report.gaps' ? data : data.brief;
        if (name === 'report.writer.start') delete counts.incompleteWriterContext;
        if (Array.isArray(current?.taskEvidence)) {
          counts.requestedTasks = current.taskEvidence.length;
          counts.taskGaps = current.taskEvidence.filter((row) => nonempty(row?.gap)).length;
        }
        if (Array.isArray(current?.challengeEvidence)) {
          counts.requestedChallenges = current.challengeEvidence.length;
          counts.challengeGaps = current.challengeEvidence.filter((row) => nonempty(row?.gap)).length;
        }
      } else if (name === 'report.evidence.budget') {
        for (const field of ['originalCharacters', 'retainedCharacters', 'reservedCharacters'])
          if (isCount(data[field])) counts[field] = data[field];
        if (capacity && Number.isSafeInteger(data.estimatedTokens))
          capacity.selectedTokens = data.estimatedTokens;
        // Each round replaces the last selection, never add them together.
        if (Array.isArray(data.reduced)) budget = data.reduced.length;
        omittedWindows = isCount(data.omittedWindows)
          ? data.omittedWindows
          : undefined;
      } else if (name === 'report.evidence' && Array.isArray(data.selected)) {
        partial = data.selected.filter(
          (s) => s.metadata?.pdfPartial === true,
        ).length;
        const pdf = new Map();
        for (const { metadata: m } of data.selected) {
          if (!m?.pdfCoverage) continue;
          pdf.set(m.fileId ?? m.url ?? m.revision ?? pdf.size, m.pdfCoverage);
        }
        if (pdf.size) {
          // No file names, URLs or verbatim observations in progress output.
          counts.incompletePdfs = pdf.size;
          counts.partialPages = [...pdf.values()].filter((p) =>
            isCount(p.partialPage),
          ).length;
          counts.unscannedPages = [...pdf.values()].reduce((n, p) =>
            n + (isCount(p.totalPages) && isCount(p.scannedPages)
              ? Math.max(0, p.totalPages - p.scannedPages)
              : 0), 0);
        }
      } else if (name === 'report.revisit' && Array.isArray(data.missingContext)) {
        counts.missingContext = data.missingContext.length;
        counts.restoredContext = isCount(data.restored) ? data.restored : 0;
        if (isCount(data.remaining)) counts.windowsAfterRevisit = data.remaining;
      } else if (name === 'report.context.unresolved' && Array.isArray(data.missing)) {
        counts.unresolvedContext = data.missing.length;
      } else if (name === 'report.context.resolved') {
        counts.unresolvedContext = 0;
      } else if (
        name === 'report.writer.incomplete_context' &&
        isCount(data.affectedFacts) &&
        isCount(data.affectedPoints) &&
        typeof data.incompleteBase === 'boolean'
      ) {
        counts.incompleteWriterContext = {
          facts: data.affectedFacts,
          points: data.affectedPoints,
          forecast: data.incompleteBase,
        };
      } else if (
        name === 'report.calculations.incomplete_context' &&
        isCount(data.affectedInputs) &&
        isCount(data.affectedResults) &&
        isCount(data.retainedSteps)
      ) {
        counts.incompleteCalculationRounds =
          (counts.incompleteCalculationRounds ?? 0) + 1;
        counts.lastIncompleteCalculation = {
          inputs: data.affectedInputs,
          results: data.affectedResults,
          remaining: data.retainedSteps,
        };
      } else if (name === 'report.draft.end') {
        counts.draftResponses++;
        if (data.truncated === true) counts.lengthStops++;
        if (data.unfinished)
          counts.unfinishedCuts = (counts.unfinishedCuts ?? 0) + 1;
        if (isCount(data.attempt) && data.attempt > 0) {
          counts.continuations ??= 0;
          if (data.attempt > 1) counts.continuations++;
        }
        if (data.overlap > 0) counts.continuationOverlaps++;
      } else if (name === 'report.draft.invalid_join') {
        counts.invalidJoins = (counts.invalidJoins ?? 0) + 1;
      } else if (name === 'report.citations.positioned') {
        counts.citationsPositioned = (counts.citationsPositioned ?? 0) + 1;
      } else if (name === 'report.draft.context_exhausted') {
        counts.contextExhausted = (counts.contextExhausted ?? 0) + 1;
      } else if (
        name === 'report.draft.incomplete' ||
        name === 'report.draft.error'
      ) {
        counts.draftFailures = (counts.draftFailures ?? 0) + 1;
      } else if (name === 'report.writing.schedule' &&
        Array.isArray(data.blocks) && data.blocks.every(isCount)) {
        counts.plannedBlocks = data.blocks.reduce((total, n) => total + n, 0);
      } else if (name === 'report.publish' && isCount(data.characters) && isCount(data.blocks)) {
        counts.publishedCharacters = data.characters;
        counts.publishedBlocks = data.blocks;
        if (data.version === 1) {
          counts.consumedBlocks = 0;
          counts.consumedCharacters = 0;
          counts.publicationEnded = false;
        }
      } else if (name === 'report.publish.block' && counts.consumedBlocks !== undefined) {
        if (data.block === counts.consumedBlocks + 1 && data.start === counts.consumedCharacters &&
            isCount(data.end) && data.end > data.start && data.end <= counts.publishedCharacters) {
          counts.consumedBlocks++;
          counts.consumedCharacters = data.end;
        }
      } else if (name === 'report.publish.end' && counts.consumedBlocks !== undefined) {
        counts.publicationEnded = counts.consumedBlocks === counts.publishedBlocks &&
          counts.consumedCharacters === counts.publishedCharacters &&
          data.blocks === counts.consumedBlocks && data.characters === counts.consumedCharacters;
      } else if (name === 'report.group.end') counts.groupsSaved++;
      else if (name === 'report.audit' && data.rewrite) counts.rewrites++;
      else if (name === 'model.retry') counts.modelRetries++;
    },
    result() {
      const tracked = pending.size || Object.values(model).some(Boolean);
      return stage || tracked
        ? {
            stage: stage ?? '模型调用',
            ...counts,
            ...(tracked && { model: { ...model, unanswered: pending.size } }),
            ...(Object.keys(invalidOutputs).length && { invalidOutputs }),
            ...(Object.keys(outputLimits).length && { outputLimits }),
            ...(omittedWindows !== undefined && { omittedWindows }),
            ...(Object.values(reads).some(Boolean) && { reads }),
            ...(Object.keys(context).length && { context }),
            ...(capacity && { capacity }),
            compressed: budget,
            partialDocuments: partial,
            ...(dispatched.size && planned.length
              ? {
                  plannedChapters: planned.length,
                  dispatchedChapters: planned.filter((q) => dispatched.has(q))
                    .length,
                }
              : {}),
          }
        : undefined;
    },
  };
}

export function pipelineSummary(p) {
  if (!p) return [];
  const lines = [];
  const m = p.model;
  if (m) {
    lines.push(
      `模型正常停止 ${m.stop} 次，工具调用 ${m.toolCalls} 次，触及输出上限 ${m.length} 次，缺少终止原因 ${m.missing} 次，其他结果 ${m.other} 次，尚无结果 ${m.unanswered} 次。其中报错 ${m.errors} 次。`,
      `单次调用峰值（token）　输入 ${m.maxPromptTokens ?? '未记录'}，输出 ${m.maxCompletionTokens ?? '未记录'}，输入与输出合计 ${m.maxTotalTokens ?? '未记录'}。`,
    );
  }
  for (const [label, rows] of [
    ['结构化输出达到上限', p.outputLimits],
    ['结构化核验未通过', p.invalidOutputs],
  ]) {
    if (rows)
      lines.push(
        label +
          '　' +
          Object.entries(rows)
            .map(([key, n]) => `${checkStages.get(key) ?? '其他'} ${n} 次`)
            .join('，') +
          '。',
      );
  }
  if (p.omittedWindows !== undefined)
    lines.push(`末轮证据初选省略 ${p.omittedWindows} 个窗口。`);
  if (p.windowSplits)
    lines.push(`原文阅读因输入或输出上限另行拆批 ${p.windowSplits} 次。`);
  if (p.decisiveContext)
    lines.push(`最近一次选材为关键引文保留了 ${p.decisiveContext} 个上下文窗口，涵盖相连的原句、数据行或表头。`);
  if (p.carriedDecisive)
    lines.push(`最近一次选材另保留了此前关键证据及相关上下文所在的 ${p.carriedDecisive} 个窗口。`);
  if (p.linkedBatches)
    lines.push(`独立审稿有 ${p.linkedBatches} 批记录了原文接缝，共附带 ${p.linkedNeighbors} 条邻文，${p.openBoundaries} 处原文仍有未补齐的边界。按批累计，跨批可能重复，不含缓存复用。`);
  if (p.requestedTasks)
    lines.push(`最近一次取证复核逐项检查了 ${p.requestedTasks} 个用户问题，其中 ${p.taskGaps} 项仍有证据缺口。`);
  if (p.requestedChallenges)
    lines.push(`用户提出的 ${p.requestedChallenges} 项质疑中，${p.challengeGaps} 项仍有证据缺口。`);
  if (p.observationMismatches)
    lines.push(`独立复核累计发现 ${p.observationMismatches} 次引文与问题不匹配，包含重审时发现的情形。`);
  if (p.needSplits)
    lines.push(`原文阅读时按完整问题另分了 ${p.needSplits} 次批，以保留限定条件。`);
  if ([p.originalCharacters, p.retainedCharacters, p.reservedCharacters].every(isCount))
    lines.push(
      `末轮初选按 UTF-16 单元计，解析原文 ${p.originalCharacters}，本轮入选 ${p.retainedCharacters}，供后续补查 ${p.reservedCharacters}。`,
    );
  if (isCount(p.plannedBlocks))
    lines.push(`本轮计划写作 ${p.plannedBlocks} 块，正文通过终审后另按 Markdown 边界分块发送。`);
  if (isCount(p.publishedBlocks))
    lines.push(`送出前按原序拼回核对了 ${p.publishedBlocks} 块，共 ${p.publishedCharacters} 个 UTF-16 单元。`);
  if (isCount(p.consumedBlocks))
    lines.push(`服务端接收程序已按序处理 ${p.consumedBlocks} 块，共 ${p.consumedCharacters} 个 UTF-16 单元。${p.publicationEnded ? '发送循环已结束。' : '尚未记录完整的发送结束事件。'}`);
  if (p.incompletePdfs)
    lines.push(
      `入选的 PDF 中有 ${p.incompletePdfs} 份未完整解析，共 ${p.unscannedPages} 页未扫描，${p.partialPages} 页未读完。`,
    );
  if (p.missingContext)
    lines.push(
      `发现与引文有关的邻窗或表头缺口 ${p.missingContext} 处，按原文位置补回 ${p.restoredContext} 个窗口。`,
    );
  if (p.windowsAfterRevisit !== undefined)
    lines.push(`复查后仍有 ${p.windowsAfterRevisit} 个窗口未入选。`);
  if (p.unresolvedContext)
    lines.push(`末轮证据复核仍有 ${p.unresolvedContext} 处引用上下文未补齐。`);
  if (p.lastIncompleteCalculation) {
    const { inputs, results, remaining } = p.lastIncompleteCalculation;
    lines.push(
      `有 ${p.incompleteCalculationRounds} 轮计算提案缺少原文上下文。最近一次涉及 ${inputs} 项输入及 ${results} 个依赖步骤，保留 ${remaining} 个步骤送核。补读后会重新提案。`,
    );
  }
  if (p.writerRestoredContext)
    lines.push(`写作取证另按引文位置补回 ${p.writerRestoredContext} 个窗口。`);
  if (p.incompleteWriterContext) {
    const { facts, points, forecast } = p.incompleteWriterContext;
    lines.push(
      `写作复核仍有 ${facts} 处引文和 ${points} 个候选图表数据点缺少上下文。` +
        (forecast ? '预测基期上下文未补齐，未采用该数值预测。' : ''),
    );
  }
  if (p.unfinishedCuts || p.invalidJoins)
    lines.push(
      `检测到 ${p.unfinishedCuts ?? 0} 个可能中断结构的切点，合稿检查拒绝了 ${p.invalidJoins ?? 0} 次接续。`,
    );
  lines.push(
    `草稿响应 ${p.draftResponses} 次，触及长度上限 ${p.lengthStops} 次，续写响应 ${p.continuations === undefined ? '未记录' : p.continuations + ' 次'}，续写去重 ${p.continuationOverlaps} 次，记录到引文位置调整 ${p.citationsPositioned ?? 0} 次。改写 ${p.rewrites} 组，已保存 ${p.groupsSaved} 组，模型重试 ${p.modelRetries} 次。`,
  );
  if (p.contextExhausted)
    lines.push(`续写上下文耗尽 ${p.contextExhausted} 次。`);
  if (p.draftFailures) lines.push(`草稿生成失败 ${p.draftFailures} 次。`);
  return lines;
}

export async function incompleteProgress(dir) {
  const pipeline = pipelineCounters();
  const issues = [];
  for await (const { name, data } of events(dir, issues))
    pipeline.record(name, data);
  return issues.length ? undefined : pipeline.result();
}

async function decisions(dir, issues) {
  const last = new Map();
  const pipeline = pipelineCounters();
  const completed = [];
  const searches = [];
  let restarts = 0;
  const webQueries = [];
  const resumes = [];
  const reusedGroups = [];
  const publication = [];
  let start, finish;
  let count = 0;
  let ordered = true;
  for await (const { name, data, seq } of events(dir, issues)) {
    pipeline.record(name, data);
    if (++count !== seq || finish) ordered = false;
    if (name === 'run.start' && count === 1) start = data;
    else if (name === 'run.start' || name === 'run.failed') ordered = false;
    else if (name === 'run.completed') finish = data;
    else if (name === 'report.publish' || name === 'report.publish.block' || name === 'report.publish.end')
      publication.push({ name, data, afterWriter: last.has('report.writer.end') && !finish });
    else if (name === 'report.resume') resumes.push(data);
    else if (name === 'report.invalidate') {
      restarts++;
      completed.length = 0;
      for (const stage of [
        'report.editor',
        'report.computations',
        'report.section_evidence',
        'report.review',
        'report.inference',
        'report.final_review',
      ])
        last.delete(stage);
    } else if (name === 'report.group.resume') reusedGroups.push(data.group);
    else if (name === 'report.group.end') {
      completed.push(data.group);
      if (data.unresolved?.length) issues.push('分组仍有未解决项');
    } else if (name === 'report.search.start' && data.name === 'web_search') {
      webQueries.push(...(data.args?.queries ?? []));
    } else if (name === 'report.search.end') {
      searches.push(searchSummary(data));
    } else if (name === 'report.rewrite' && data.accepted === false) {
      issues.push('第 ' + data.group + ' 组修订未通过');
      issues.push(...(data.issuesAfter ?? []));
    } else if (
      [
        'report.plan',
        'report.research.end',
        'report.writer.start',
        'report.computations',
        'report.section_evidence',
        'report.review',
        'report.editor',
        'report.inference',
        'report.groups',
        'report.final_review',
        'report.writer.end',
      ].includes(name)
    ) {
      last.set(name, data);
    }
  }
  return {
    last: (key) => last.get('report.' + key),
    pipeline: pipeline.result(),
    restarts,
    completed,
    searches,
    webQueries,
    resumes,
    reusedGroups,
    publication,
    start,
    finish,
    count,
    ordered,
  };
}

// Replay the offsets actually consumed, independent of the current Markdown
// splitter. A different partition in a future release must not invalidate
// previously delivered text. Older traces only counted prepared blocks.
export function reviewPublication(answer, writer, events) {
  if (writer?.publicationVersion === undefined &&
      events.every((e) => e.name === 'report.publish' && e.data.version === undefined))
    return { status: 'unavailable' };
  const failed = (problem) => ({ status: 'failed', problem });
  if (writer?.publicationVersion !== 1 || writer.characters !== answer.length ||
      writer.manuscript !== reportDigest(answer, [], ''))
    return failed('写作终稿与保存的全文不一致。');
  const start = events[0]?.data;
  if (events[0]?.name !== 'report.publish' || start.version !== 1 ||
      !isCount(start.blocks) || !start.blocks || start.characters !== answer.length ||
      events.some((e) => !e.afterWriter))
    return failed('缺少与终稿对应的分块发送计划，或发送顺序错误。');
  let at = 0;
  for (let i = 1; i <= start.blocks; i++) {
    const row = events[i];
    if (row?.name !== 'report.publish.block' || row.data.block !== i ||
        row.data.start !== at || !isCount(row.data.end) ||
        row.data.end <= at || row.data.end > answer.length)
      return failed('发送到第 ' + i + ' 块时记录缺失、重复或位置不连续。');
    const text = answer.slice(at, row.data.end);
    if (!text.isWellFormed() || reportDigest(text, [], '') !== row.data.digest)
      return failed('发送的第 ' + i + ' 块与保存的正文不一致。');
    at = row.data.end;
  }
  const end = events.at(-1);
  if (events.length !== start.blocks + 2 || end.name !== 'report.publish.end' ||
      end.data.blocks !== start.blocks || end.data.characters !== at || at !== answer.length)
    return failed('发送记录没有完整覆盖终稿末尾，或缺少结束事件。');
  return { status: 'verified', blocks: start.blocks, characters: at };
}

async function regularTrace(path) {
  if (!(await lstat(path)).isDirectory()) return false;
  for (const name of [
    'run.json',
    'request.json',
    'prompt.md',
    'events.jsonl',
    'sources.json',
  ]) {
    if (!(await lstat(join(path, name))).isFile()) return false;
  }
  return true;
}

function completedRetry(run, current) {
  return (
    current.ordered &&
    current.count === run.events &&
    current.start?.route === 'chat' &&
    current.finish?.sources === run.sources &&
    current.finish?.characters === run.characters &&
    current.resumes.length === 1 &&
    !current.last('plan') &&
    !current.last('research.end') &&
    !current.searches.length &&
    !current.webQueries.length &&
    run.route === 'chat' &&
    run.status === 'completed' &&
    nonempty(run.id)
  );
}

// A retry can follow several disconnected sessions. Follow exactly one link
// to the original failed chat and import only its retrieval decisions.
async function originalEvidence(dir, run, current, prompt, sources) {
  if (!completedRetry(run, current)) return;
  const [resume] = current.resumes;
  const {
    evidenceTraceId: id,
    evidenceSessionId,
    previousSession,
    groups,
  } = resume;
  const writer = current.last('writer.start');
  const { sessionId } = current.start;
  if (
    run.id === id ||
    !nonempty(sessionId) ||
    !nonempty(previousSession) ||
    !nonempty(evidenceSessionId) ||
    sessionId === previousSession ||
    sessionId === evidenceSessionId ||
    typeof id !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ||
    groups !== current.reusedGroups.length ||
    groups > current.completed.length ||
    current.reusedGroups.some((group, i) => group !== i + 1) ||
    resume.sources !== sources.length ||
    writer?.sourceCount !== sources.length ||
    !(
      same(writer?.brief, resume.report) ||
      (writer?.reassessed &&
        same(writer?.brief?.sections, resume.report?.sections) &&
        same(writer?.brief?.design, resume.report?.design) &&
        same(writer?.brief?.intent, resume.report?.intent))
    )
  )
    return;

  const here = resolve(dir);
  const original = join(dirname(here), id);
  // Reject linked directories and files before reading any sibling payload.
  if (
    original === here ||
    !(await regularTrace(here)) ||
    !(await regularTrace(original))
  )
    return;
  const read = (name) => readFile(join(original, name), 'utf8');
  const prior = JSON.parse(await read('run.json'));
  const request = JSON.parse(await read('request.json'));
  if (
    prior.id !== id ||
    prior.route !== 'chat' ||
    prior.status !== 'failed' ||
    prior.writeErrors ||
    prior.characters !== 0 ||
    prior.sources !== sources.length ||
    !(Date.parse(prior.startedAt) <= Date.parse(run.startedAt)) ||
    !nonempty(request.message?.chatId) ||
    !nonempty(request.message?.messageId) ||
    !nonempty(request.chatModel?.key) ||
    !nonempty(request.chatModel?.providerId) ||
    request.deepResearch === false ||
    request.files?.length ||
    !Array.isArray(request.history ?? []) ||
    !Array.isArray(request.sources) ||
    !request.sources.length ||
    request.message.content !== prompt ||
    (await read('prompt.md')) !== prompt ||
    !same(
      request,
      JSON.parse(await readFile(join(here, 'request.json'), 'utf8')),
    ) ||
    !same(sources, JSON.parse(await read('sources.json')))
  )
    return;
  return interruptedResearch(original, prior, resume, request, sources);
}

const toolSource = new Map([
  ['web_search', 'web'],
  ['scrape_url', 'web'],
  ['academic_search', 'academic'],
  ['social_search', 'discussions'],
]);

async function interruptedResearch(original, prior, resume, request, sources) {
  const {
    evidenceTraceId: id,
    evidenceSessionId,
    previousSession,
    groups,
  } = resume;
  const issues = [];
  const searches = [];
  const webQueries = [];
  const pending = new Set();
  const found = new Set();
  let count = 0;
  let saved = 0;
  let plan, research;
  let selected = 0;
  let revision;
  let followupRound;
  let interrupted = false;
  let failed = false;
  for await (const { seq, name, data } of events(original, issues)) {
    if (
      seq !== ++count ||
      failed ||
      name === 'run.completed' ||
      name === 'report.resume' ||
      name === 'report.group.resume' ||
      name === 'report.writer.end' ||
      data?.reusedFrom !== undefined
    )
      return;
    if (seq === 1) {
      if (
        name !== 'run.start' ||
        data.route !== 'chat' ||
        data.sessionId !== evidenceSessionId
      )
        return;
    } else if (name === 'run.start') return;
    else if (name === 'report.replan') {
      if (!plan || selected || revision || !same(data.previous, plan.sections))
        return;
      revision = data.headings;
    } else if (name === 'report.plan') {
      if (
        !data.plan?.sections?.length ||
        (plan &&
          !(data.revised && revision && same(data.plan.sections, revision)))
      )
        return;
      plan = data.plan;
      revision = undefined;
    } else if (name === 'report.queries' && data.reason === 'writing_gap') {
      if (!research || interrupted || pending.size) return;
      followupRound = data.round;
    } else if (name === 'report.search.start') {
      const args =
        data.name === 'scrape_url' ? data.args?.urls : data.args?.queries;
      const key = data.round + ':' + data.name;
      if (
        !plan ||
        (selected &&
          (data.round !== followupRound || !research || interrupted)) ||
        !request.sources.includes(toolSource.get(data.name)) ||
        !Number.isSafeInteger(data.round) ||
        data.round < 1 ||
        pending.has(key) ||
        !Array.isArray(args) ||
        !args.length ||
        !args.every(nonempty)
      )
        return;
      pending.add(key);
      if (data.name === 'web_search') webQueries.push(...args);
    } else if (name === 'report.search.error') {
      if (
        !research ||
        data.round !== followupRound ||
        !pending.delete(data.round + ':' + data.name)
      )
        return;
    } else if (name === 'report.search.end') {
      if (
        !pending.delete(data.round + ':' + data.name) ||
        !Array.isArray(data.results)
      )
        return;
      searches.push(searchSummary(data));
      for (const result of data.results)
        if (result.evidenceType === 'excerpt' && nonempty(result.url))
          found.add(result.url);
    } else if (name === 'report.evidence' || name === 'report.followup') {
      const initial = name === 'report.evidence';
      if (
        !Array.isArray(data.selected) ||
        pending.size ||
        !searches.length ||
        (initial
          ? selected || !data.selected.length
          : !research || interrupted || data.added !== data.selected.length)
      )
        return;
      // Supplements are append-only. A replaced anchor or a silent index
      // change invalidates reuse of the interrupted manuscript.
      for (const row of data.selected) {
        const source = sources[selected];
        if (
          !source ||
          !nonempty(source.content) ||
          source.metadata?.evidenceType !== 'excerpt' ||
          !found.has(source.metadata.url) ||
          !same(row, { ...source, index: selected + 1 })
        )
          return;
        selected++;
      }
      followupRound = undefined;
    } else if (name === 'report.research.end') {
      if (
        !selected ||
        research ||
        data.sourceCount !== selected ||
        !same(data.report, resume.report) ||
        !same(data.report.sections, plan.sections)
      )
        return;
      research = data;
    } else if (name === 'report.invalidate') {
      if (
        !research ||
        interrupted ||
        data.sourceCount !== selected ||
        data.newRecords < 1
      )
        return;
      saved = 0;
    } else if (name === 'report.group.end') {
      if (!research || interrupted || data.group !== ++saved) return;
    } else if (name === 'report.interrupted') {
      if (
        selected !== sources.length ||
        pending.size ||
        !research ||
        interrupted ||
        data.evidenceTraceId !== id ||
        data.evidenceSessionId !== evidenceSessionId ||
        data.groups !== saved ||
        data.groups > groups ||
        (previousSession === evidenceSessionId && data.groups !== groups)
      )
        return;
      interrupted = true;
    } else if (name === 'run.failed') {
      if (
        !interrupted ||
        data.characters !== 0 ||
        data.sources !== sources.length ||
        !data.error ||
        !same(data.error, prior.error)
      )
        return;
      failed = true;
    }
  }
  if (!failed || count !== prior.events || issues.length) return;
  return {
    plan,
    research,
    searches,
    webQueries,
    resume: { evidenceTraceId: id, groups },
  };
}

// A located objection is not a verdict about its direction. Replay the
// actual final-pass relations independently of the causal review. Older
// traces can lack this stage altogether, even when their prose checks pass.
function replayLogic(answer, sources, protectedText, start, inference, editor) {
  const required = start?.logicReview === true;
  const saved = inference?.logic;
  if (!required && saved == null) return { status: 'unavailable', required };
  const problem = verifyLogic(answer, sources, protectedText, saved);
  if (problem) return { status: 'failed', required, problem };
  if (
    !Number.isSafeInteger(inference?.pass) ||
    inference.pass < 1 ||
    inference.pass !== editor?.pass
  )
    return {
      status: 'failed',
      required,
      problem: '命题复核与末轮审稿不匹配。',
    };
  return {
    status: 'verified',
    required,
    units: saved.relations.length,
    pairs: saved.judgments.length,
    isolated: saved.possibilities.length,
  };
}

export async function inspectResearch(dir, prompt, answer, sources) {
  const issues = [];
  const run = JSON.parse((await readOptional(dir, 'run.json')) ?? '{}');
  const current = await decisions(dir, issues);
  const { last, completed } = current;
  let original;
  if (
    current.resumes.length ||
    current.reusedGroups.length ||
    last('review')?.resumed
  ) {
    original = await originalEvidence(dir, run, current, prompt, sources).catch(
      () => undefined,
    );
    if (!original) issues.push('无法核实断线恢复对应的原始检索与取证记录');
  }
  const { searches, webQueries } = original ?? current;
  const plan = original?.plan ?? last('plan')?.plan;
  const research = original?.research ?? last('research.end');
  const brief = last('writer.start')?.brief;
  const sections = brief?.sections ?? [];
  const design = brief?.design;
  const review = last('review');
  const editor = last('editor');
  const final = last('final_review');
  const writer = last('writer.end');
  const publication = reviewPublication(answer, writer, current.publication);
  if (publication.problem) issues.push(publication.problem);
  const groups = last('groups')?.groups ?? [];

  if (run.status !== 'completed' || run.writeErrors)
    issues.push('运行未完成或写入失败');
  if (!nonempty(answer)) issues.push('未发布正文');
  if (!sources.length) issues.push('缺少最终编号来源');
  if (!sections.length || !research || !searches.length)
    issues.push('缺少研究提纲、实际检索或取证完成记录');
  const sequence = JSON.stringify(sections);
  if (
    sequence !== JSON.stringify(groups.flat()) ||
    (plan && sequence !== JSON.stringify(plan.sections))
  )
    issues.push('研究提纲、证据覆盖与分组写作的目录不一致');
  if (run.sources !== sources.length || run.characters !== answer.length)
    issues.push('来源数量或正文长度与运行记录不一致');
  if (
    !groups.length ||
    writer?.groupCount !== groups.length ||
    completed.length !== groups.length ||
    completed.some((g, i) => g !== i + 1)
  )
    issues.push('写作组未全部按序完成');
  if (!Array.isArray(final?.issues) || !Array.isArray(writer?.unresolved))
    issues.push('缺少全文终审或发布记录');
  issues.push(
    ...(review?.issues ?? []),
    ...(editor?.blockers ?? []),
    ...(final?.issues ?? []),
    ...(writer?.unresolved ?? []),
  );
  if (editor?.edits?.length) issues.push('审稿修改缺少确认轮');
  if (
    (await readOptional(dir, 'report.md')) !== reportMarkdown(answer, sources)
  )
    issues.push('缺少 report.md 或导出与正文及编号来源不一致');

  const intent = intentSchema.safeParse(brief?.intent);
  const scope = intent.data?.requestScope;
  const substantive = sections.flatMap((s, i) =>
    isFormatSection(s, scope) ? [] : [i + 1],
  );
  const checks = editor?.chapterChecks;
  const facts = review?.facts ?? [];
  const mandate = brief?.intent?.finance;
  const computed = last('computations');
  const book = brief?.analysis;
  const request = JSON.parse((await readOptional(dir, 'request.json')) ?? '{}');
  const previous = Array.isArray(request.history)
    ? request.history.flatMap((m) =>
        m?.role === 'user' && typeof m.content === 'string' && m.content.trim()
          ? [m.content]
          : [],
      )
    : [];
  if (intent.success && !reportLength(intent.data.writing).valid(answer))
    issues.push('终稿篇幅超出要求');
  const compact = intent.success && intent.data.writing.concise;
  const numericIssues = citationIssues(answer, sources);
  if (
    !intent.success ||
    intentIssue(intent.data, prompt, previous) ||
    !same(final?.previousUserTurns, intent.data.firstRelevantTurn
      ? previous.slice(intent.data.firstRelevantTurn - 1)
      : []) ||
    !book
  )
    numericIssues.push('缺少现行意图或计算底稿，无法核验。');
  let comparisons = null;
  let calculationReplay = 'unavailable';
  const bindingRequired = !!(last('writer.start')?.comparisonReview || final?.comparisonReview);
  let comparisonReview = {
    status: bindingRequired && book?.results?.length ? 'failed' : 'unavailable',
  };
  try {
    if (book) {
      const verified = replayAnalysis(
        book.plan,
        book.confirmation,
        sources,
        sections,
        scope,
      );
      const reproducible = same(verified, book) &&
        same(computed?.analysis, verified) &&
        writer?.comparisonCount === verified.results.length;
      calculationReplay = reproducible ? 'verified' : 'failed';
      if (!reproducible)
        numericIssues.push('计算底稿不能从最终原文复现');
      if (
        !intent.data?.allowCalculation &&
        (verified.results.length || final?.projection)
      )
        numericIssues.push('计算超出用户授权');
      if (
        final?.projection &&
        (!intent.data?.forecastRequested || !answer.includes(final.projection))
      )
        numericIssues.push('预测与定稿不符');
      if (final?.digest !== quantityDigest(answer, sources))
        numericIssues.push('终稿或证据版本不匹配');
      if (
        !Array.isArray(final?.previousUserTurns) ||
        final.previousUserTurns.some((t) => typeof t !== 'string' || !t.trim())
      )
        throw new Error('Invalid user turns');
      const problem = quantityIssue(
        final.quantityReview,
        [...final.previousUserTurns, prompt].join('\n'),
        answer,
        sources,
        verified,
        final?.projection,
      );
      if (problem) numericIssues.push(problem);
      else {
        const count = final.quantityReview.quantities.filter(
          (q) => q.origin === 'calculation',
        ).length;
        if (count)
          comparisonReview = { count, status: bindingRequired ? 'failed' : 'unavailable' };
        if (bindingRequired) {
          const mismatch = replayComparisons(
            answer, sources, verified, final.quantityReview, final.comparisonReview,
          );
          if (mismatch) numericIssues.push(mismatch);
        }
        // Never award a calculation on the strength of a step id in a
        // rejected review. Preserve a partial score when a peer is absent
        // or moved to another chapter of an otherwise valid manuscript.
        if (
          reproducible &&
          intent.data?.allowCalculation &&
          !numericIssues.length &&
          !final.quantityReview.problems.length &&
          !final.quantityReview.findings?.length
        ) {
          if (count && bindingRequired) comparisonReview = { count, status: 'verified' };
          const coverage = comparisonCoverage(verified, final.quantityReview, undefined, {
            text: answer, sections,
          });
          if (coverage.length)
            comparisons = {
              passed: coverage.filter((item) => item.reported).length,
              total: coverage.length,
            };
        }
        numericIssues.push(
          ...final.quantityReview.problems,
          ...comparisonIssues(verified, final.quantityReview, undefined, {
            text: answer,
            sections,
          }),
        );
      }
    }
  } catch {
    numericIssues.push('计算复核记录不完整');
  }
  issues.push(...numericIssues);
  let financial;
  if (mandate) {
    const checked = (checks ?? []).filter((c) => c.finance).length;
    financial = { mandate, checked };
    if (design && checked !== substantive.length)
      issues.push('缺少逐章金融原文核对记录');
  }
  const normalize = (s) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
  for (const fact of facts) {
    const source = sources[fact.sourceIndex - 1];
    if (
      source?.metadata?.evidenceType !== 'excerpt' ||
      !nonempty(source.content) ||
      !nonempty(fact.quote) ||
      !evidencePassages(source).some(
        (p) =>
          !p.needsReview &&
          (fact.page === undefined ||
            (p.page ?? source.metadata.page) === fact.page) &&
          normalize(p.text).includes(normalize(fact.quote)),
      )
    )
      issues.push('事实摘录无法在来源和页码中定位 · #' + fact.sourceIndex);
  }
  if (design) {
    if (
      !designSchema.safeParse(design).success ||
      design.chapters.length !== sections.length ||
      !nonempty(design.question) ||
      !nonempty(design.scope)
    )
      issues.push('研究设计与章节不完整');
    const questions = brief.questions;
    if (
      !Array.isArray(questions) ||
      questions.length !== substantive.length ||
      questions.some((q, i) => {
        const chapter = design.chapters?.[substantive[i] - 1];
        return (
          !q ||
          q.sectionIndex !== substantive[i] ||
          q.question !== chapter?.question ||
          q.alternative !== chapter?.alternative ||
          !nonempty(q.scope) ||
          !nonempty(q.impact) ||
          !Array.isArray(q.counter) ||
          q.counter.some((c) => !located(c, sources)) ||
          (q.support && !located(q.support, sources)) ||
          (q.contrast && !located(q.contrast, sources)) ||
          (q.comparisonLead && !located(q.comparisonLead, sources)) ||
          (q.status !== 'verified' &&
            (!['missing', 'partial', 'conflict', 'incomparable'].includes(
              q.status,
            ) ||
              !nonempty(q.missing)))
        );
      })
    )
      issues.push('关键问题缺少依据、判断影响或未解决的缺口');
    else if (
      resolvedQuestions(questions, sources, brief).length !==
      questions.filter((q) => q.status === 'verified').length
    )
      issues.push('关键问题未能从原件和独立对照复核');
    const linked = substantive.length > 1;
    const synthesis = (
      linked ? linkedSynthesisSchema : synthesisSchema
    ).safeParse(review?.synthesis);
    if (!synthesis.success) issues.push('缺少可核验的综合分析记录');
    else
      issues.push(
        ...synthesisIssues(
          synthesis.data,
          substantive,
          (index) =>
            new Set(
              facts
                .filter((f) => f.sectionIndex === index)
                .map((f) => f.sourceIndex),
            ),
        ),
      );
  }
  if ((design || checks) && checks?.length !== substantive.length)
    issues.push('逐章审稿记录不完整');
  if (sections.length)
    issues.push(
      ...outlineIssues(
        answer,
        sections,
        sections,
        scope,
        intent.data?.citeEachSection,
      ),
    );

  const lines = maskNonProse(answer).split('\n');
  const raw = answer.split('\n');
  const heads = lines.flatMap((line, i) =>
    /^ {0,3}##[ \t]/.test(line)
      ? [{ key: titleKey(raw[i]), line: i + 1 }]
      : [],
  );
  const positions = sections.map((s) =>
    heads.filter((h) => h.key === titleKey(s)),
  );
  const outline = sections.map((section, i) => {
    const id = i + 1;
    const line = positions[i][0]?.line;
    const end =
      positions.slice(i + 1).find((rows) => rows.length)?.[0].line ??
      lines.length + 1;
    const numbers = line
      ? lines.flatMap((s, j) =>
          j + 1 > line && j + 1 < end && !/^ {0,3}#{1,6}[ \t]/.test(s)
            ? [j + 1]
            : [],
        )
      : [];
    const body = numbers.map((n) => lines[n - 1]).join('\n');
    const cited = scanCitations(body)
      .flatMap((c) => c.ids)
      .filter((n) => sources[n - 1]);
    const check = checks?.[substantive.indexOf(id)];
    const digest = review?.synthesis?.chapters?.find(
      (c) => c.sectionIndex === id,
    );
    const gap = last('section_evidence')?.sections?.[i]?.gap ??
      brief.sectionEvidence?.[i]?.gap;
    const prose = (n) =>
      numbers.includes(n) &&
      !/^\s*[|>]/.test(lines[n - 1]) &&
      /\p{L}/u.test(replaceCitations(lines[n - 1], () => ''));
    const gapOnly = check?.treatment === 'evidence_gap';
    if (line && substantive.includes(id)) {
      if (mandate && check?.finance) {
        const parsed = financialCheck.safeParse(check.finance);
        if (
          !parsed.success ||
          !['supported', 'disclosed_gap'].includes(check.finance.verdict) ||
          (check.finance.verdict === 'disclosed_gap' && !gapOnly) ||
          checkFinancialLine(
            lines[check.line - 1] ?? '',
            check.finance,
            sources,
            mandate,
          )
        )
          issues.push('逐章金融复核与定稿引文或原文不符 · ' + section);
      }
      if (!cited.length && !gapOnly && !(gap && !design && prose(check?.line)))
        issues.push('章节缺少引文或可定位的证据缺口说明 · ' + section);
      if (
        check &&
        (!numbers.includes(check.line) ||
          !nonempty(check.finding) ||
          !nonempty(check.limitation) ||
          (!gapOnly &&
            cited.length &&
            !scanCitations(lines[check.line - 1]).length))
      )
        issues.push('审稿依据未定位到本章证据 · ' + section);
      if (
        design &&
        (!prose(check?.interpretationLine) ||
          !nonempty(check?.interpretation) ||
          !(gapOnly || check?.treatment === 'analysis'))
      )
        issues.push('缺少可定位的分析或缺口说明 · ' + section);
    }
    return {
      id,
      section,
      line,
      occurrences: positions[i].length,
      question: design?.chapters?.[i]?.question,
      comparison: design?.chapters?.[i]?.comparison,
      alternative: design?.chapters?.[i]?.alternative,
      chars: body.replace(/\s/g, '').length,
      references: cited.length,
      sourceIds: unique(cited),
      counterIds: unique(
        facts
          .filter((f) => f.sectionIndex === id && f.role === 'counter')
          .map((f) => f.sourceIndex),
      ),
      synthesisIds: digest?.sourceIndices,
      buildsOn: digest?.buildsOn,
      contribution: digest?.contribution,
      gap,
      check,
      interpretationText: prose(check?.interpretationLine)
        ? raw[check.interpretationLine - 1]
        : undefined,
    };
  });
  const protectedText = (editor?.protectedLines ?? [])
    .filter((n) => Number.isSafeInteger(n) && n > 0 && n <= raw.length)
    .map((n) => raw[n - 1]);
  const recorded = last('section_evidence')?.sections;
  const counters = sections.map((section, i) => {
    const pointers = recorded?.[i]?.counter ?? [];
    const question = brief.questions?.find?.((q) => q?.sectionIndex === i + 1);
    // Preserve the proposition when replaying synthesis. One observation
    // can matter to two different questions on the same physical page.
    const selectedFacts = facts
      .filter((f) => f.sectionIndex === i + 1 && f.role === 'counter')
      .map((f) => nonempty(f.counterTo)
        ? {
            ...f,
            challenge: {
              question: design?.chapters?.[i]?.question ?? section,
              scope: question?.scope ?? design?.scope ?? section,
              proposition: f.counterTo.trim(),
            },
          }
        : f);
    const selected = [
      ...(brief.sectionEvidence?.[i]?.counter ?? []),
      ...selectedFacts,
    ];
    const combined = [...pointers];
    for (const p of selected) addObjection(combined, p);
    if (combined.some((p) => !locatedCounter(p, sources)))
      issues.push('反证无法在原始来源定位 · ' + section);
    return combined;
  });
  const prose = design
    ? auditProse(
        answer,
        sections.map((section, i) => ({
          section,
          role: sectionRole(section, scope),
          gap: recorded?.[i]?.gap ?? brief.sectionEvidence?.[i]?.gap ?? '',
          supporting: recorded?.[i]?.supporting ?? [],
          counter: counters[i],
        })),
        compact,
        checks,
        editor?.integration,
        protectedText,
      )
    : undefined;
  const inference = last('inference');
  const logic = replayLogic(
    answer,
    sources,
    protectedText,
    last('writer.start'),
    inference,
    editor,
  );
  if (!design && logic.problem) issues.push(logic.problem);
  if (!design && scope?.challenges.length)
    issues.push('用户要求核对质疑，但报告缺少命题与正文的核验记录。');
  let grounding;
  let requested;
  if (scope?.tasks.length && !design) {
    requested = { total: scope.tasks.length, status: 'failed' };
    issues.push('用户逐项问题缺少分章和终稿核验记录。');
  }
  if (design) {
    const review = citationReview(answer, sources, protectedText);
    const validated = evidenceChecks.safeParse(editor?.evidenceChecks);
    const problems = review.verify(validated.success ? validated.data : []);
    if (
      !last('writer.start')?.citationReview ||
      !last('writer.start')?.inferenceReview
    )
      problems.push('缺少终稿核验记录');
    if (logic.problem) problems.push(logic.problem);
    if (scope?.tasks.length) {
      const before = problems.length;
      if (logic.status === 'unavailable')
        problems.push('用户逐项问题缺少末轮命题复核记录。');
      try {
        const tasks = assignedTasks(scope, sections, brief.taskSections, brief.taskChildren);
        if (!same(plan?.taskSections, brief.taskSections) ||
            !same(plan?.taskChildren, brief.taskChildren))
          problems.push('用户逐项问题的分章与规划记录不符。');
        if (taskRecordIssue(tasks, brief.taskEvidence, sources, brief.questions))
          problems.push('用户逐项问题缺少原文、具体缺口或相符的章节复核记录。');
        if (taskAnswerIssue(answer, sections, tasks, editor?.taskAnswers, protectedText, scope))
          problems.push('未能在指定章节逐项定位用户要求的答案和依据。');
      } catch {
        problems.push('用户逐项问题的分章不完整或指向排版章节。');
      }
      const valid = problems.length === before && !editor?.edits?.length &&
        !editor?.blockers?.length && logic.status === 'verified';
      requested = {
        total: scope.tasks.length,
        status: valid ? 'located' : 'failed',
        ...(valid && {
          answered: editor.taskAnswers.filter((a) => a.outcome === 'answered').length,
          limited: editor.taskAnswers.filter((a) => a.outcome === 'limited').length,
        }),
      };
    }
    if (scope?.challenges.length) {
      const required = last('writer.start')?.challengeEvidenceReview ||
        plan?.challengeSections || brief.challengeSections || brief.challengeEvidence;
      if (required) {
        try {
          const audit = challengeEvidencePlan(
            scope, sections, brief.challengeSections, brief.challengeChildren,
          );
          if (!same(plan?.challengeSections, brief.challengeSections) ||
              !same(plan?.challengeChildren, brief.challengeChildren) ||
              audit.recordIssue(brief.challengeEvidence, sources, brief.questions))
            problems.push('用户质疑的章节、观测或证据缺口与规划和原件不符。');
          if (audit.placementIssue(answer, editor?.challengeChecks, protectedText))
            problems.push('质疑的答案未在指定章节或小节内完整定位。');
        } catch {
          problems.push('用户质疑未逐项关联到有效的研究章节。');
        }
      }
      const issue = replayChallenges(
        answer,
        sources,
        protectedText,
        scope.challenges,
        inference?.logic,
        editor?.challengeChecks,
      );
      if (issue) problems.push(issue);
    }
    let counterReview;
    if (prose?.counterEvidence.length || editor?.counterReview) {
      const required = last('writer.start')?.counterReview || editor?.counterReview;
      const problem = required && replayCounters(answer, sources, prose, editor?.counterReview);
      if (problem) problems.push(problem);
      counterReview = {
        count: prose.counterEvidence.length,
        status: !required ? 'unavailable' : problem || prose.status !== 'verified' ? 'failed' : 'verified',
      };
    }
    if (facts.some((f) => f.role === 'counter' && !nonempty(f.counterTo)))
      problems.push('候选反证缺少所针对的命题。');
    if (last('writer.start')?.inferenceReview) {
      const issue = verifyInferences(
        answer,
        sources,
        protectedText,
        inference?.reviews,
        editor?.rebuttalEvidence,
      );
      if (issue) problems.push(issue);
      if (!inference || inference.pass !== editor?.pass)
        problems.push('推论复核与末轮审稿不匹配。');
    }
    const chapters = chapterLines(
      answer,
      sections.map((section) => ({ section, role: sectionRole(section, scope) })),
      protectedText,
    );
    const contrast = contrastSchema.safeParse(editor?.contrast);
    if (!validated.success) problems.push('缺少有效的引文原文复核记录');
    if (narrativeScope(chapters, compact).bridge && prose?.analyzed) {
      const issue = contrastIssue(
        answer,
        chapters,
        contrast.success ? contrast.data : null,
      );
      if (issue) problems.push(issue);
    }
    grounding = {
      status: problems.length || numericIssues.length ? 'failed' : 'verified',
      targets: review.targets,
      checks: validated.success ? validated.data : [],
      numericIssues,
      inference:
        last('writer.start')?.inferenceReview &&
        Array.isArray(inference?.reviews)
          ? {
              count: inference.reviews.length,
              rebuttals: editor?.rebuttalEvidence?.length ?? 0,
            }
          : undefined,
      contrast: contrast.success ? contrast.data : undefined,
      counterReview,
      problems,
    };
    issues.push(...problems);
  }
  if (prose) issues.push(...prose.issues);
  const locatorIssues = [];
  for (const { index, ids, pages } of scanCitations(answer)) {
    for (const id of ids) {
      const source = sources[id - 1];
      if (!source) continue; // Shown in the common out-of-range diagnostics.
      const problem =
        (mandate && invalidSource(source, mandate)) ||
        (!source.content?.trim() ||
        source.metadata?.evidenceType === 'snippet' ||
        !sourceReference(source)
          ? '缺原文或来源位置'
          : pages.some((p) => !sourceReference(source, p))
            ? '页码与摘录不符'
            : !pages.length &&
                (source.metadata.page ||
                  evidencePassages(source).some((p) => p.page))
              ? '缺少 PDF 页码'
              : '');
      if (problem)
        locatorIssues.push({
          id,
          line: answer.slice(0, index).split('\n').length,
          problem,
        });
    }
  }
  if (locatorIssues.length) issues.push('引文原文或页码无法核实');
  return {
    status: run.status,
    pipeline: current.pipeline,
    publication,
    calculationReplay,
    comparisonReview,
    requested,
    computations: computed,
    questions: brief?.questions,
    depth: await depthIndicators({
      sources,
      answer,
      prompt,
      brief,
      mandate,
      comparisons,
      prose,
      logic,
      counterReview: grounding?.counterReview,
      editor,
      protectedText,
      run,
      restarts: current.restarts,
    }),
    grounding,
    resume: original?.resume,
    prose,
    financial,
    method: design?.method,
    question: design?.question,
    scope: design?.scope,
    searches,
    stop: research?.stop,
    groups: groups.length,
    completed,
    editorialPass: editor?.pass,
    finalReview: final?.issues,
    verificationNotes: final?.notes,
    outline,
    locatorIssues,
    issues: unique(issues),
  };
}
