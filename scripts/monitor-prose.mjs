// Read only the original trace, never a cached review or a model endpoint.
import { readdir, readFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  inspectResearch,
  incompleteProgress,
  pipelineSummary,
} from './inspect-research.mjs';
import { counterSummary, logicSummary } from './research-depth.mjs';

const labels = {
  verified: '通过',
  failed: '未通过',
  unavailable: '材料不足',
  incomplete: '运行未完成',
};
const files = [
  'run.json',
  'prompt.md',
  'answer.md',
  'sources.json',
  'events.jsonl',
  'report.md',
];
const safeId = (id) =>
  typeof id === 'string' && /^[a-z0-9._-]{1,100}$/i.test(id);

// A trace root contains immediate children named after runs. Do not descend
// into arbitrary folders or open links standing in for archive files.
async function discover(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  if (entries.some((e) => files.includes(e.name))) return [dir];
  const children = entries.filter(
    (e) => e.isDirectory() && !e.name.startsWith('.'),
  );
  return children.length ? children.map((e) => join(dir, e.name)) : [dir];
}

async function inspect(dir, index) {
  const row = {
    id: safeId(basename(dir)) ? basename(dir) : 'run-' + index,
    startedAt: null,
    status: 'unavailable',
  };
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const has = (name) => entries.some((e) => e.name === name && e.isFile());
    if (!has('run.json')) return row;
    const read = (name) => readFile(join(dir, name), 'utf8');
    const run = JSON.parse(await read('run.json'));
    if (run.route === 'upload') return;
    if (safeId(run.id)) row.id = run.id;
    if (
      typeof run.startedAt === 'string' &&
      Number.isFinite(Date.parse(run.startedAt))
    )
      row.startedAt = new Date(run.startedAt).toISOString();
    if (!['running', 'failed', 'completed'].includes(run.status)) return row;
    row.runStatus = run.status;
    if (run.status !== 'completed') {
      if (has('events.jsonl'))
        row.pipeline = await incompleteProgress(dir).catch(() => undefined);
      return { ...row, status: 'incomplete' };
    }
    if (!files.every(has)) return row;
    const prompt = await read('prompt.md');
    const answer = await read('answer.md');
    const sources = JSON.parse(await read('sources.json'));
    if (
      !prompt.trim() ||
      !answer.trim() ||
      !Array.isArray(sources) ||
      !sources.length
    )
      return row;
    const { prose, issues, pipeline, grounding, depth, requested } = await inspectResearch(
      dir,
      prompt,
      answer,
      sources,
    );
    // Never print error messages, prompts, prose, section titles or source text.
    row.pipeline = pipeline;
    const { status, required, units, pairs, isolated } = depth.logic;
    row.logic = { status, required, units, pairs, isolated };
    if (status === 'failed') row.status = 'failed';
    row.counterCoverage = depth.counter;
    if (depth.counterReview) row.counterReview = depth.counterReview;
    if (row.counterReview?.status === 'failed') row.status = 'failed';
    if (requested) row.requested = requested;
    if (grounding)
      row.grounding = {
        status: grounding.status,
        targets: grounding.targets.length,
        numericIssues: grounding.numericIssues.length,
        problems: grounding.problems.length,
      };
    row.reviewIssues = issues.length;
    if (!prose) return row;
    row.proseIssues = prose.issues.length;
    row.warnings = prose.warnings.length;
    const { chapters, analyzed, gaps } = prose;
    if (
      !['verified', 'failed'].includes(prose.status) ||
      ![chapters, analyzed, gaps].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) ||
      !chapters
    )
      return row;
    const passed =
      prose.status === 'verified' &&
      !issues.length &&
      !prose.issues.length &&
      analyzed > 0 &&
      analyzed + gaps === chapters;
    return {
      ...row,
      status: passed ? 'verified' : 'failed',
      chapters,
      analyzed,
      gaps,
    };
  } catch {
    return row;
  }
}

export function summarize(runs) {
  runs.sort(
    (a, b) =>
      Number(!a.startedAt) - Number(!b.startedAt) ||
      (a.startedAt ?? '').localeCompare(b.startedAt ?? '') ||
      a.id.localeCompare(b.id),
  );
  const totals = {
    runs: runs.length,
    verified: 0,
    failed: 0,
    unavailable: 0,
    incomplete: 0,
    chapters: 0,
    analyzed: 0,
    gaps: 0,
    proseIssues: 0,
    warnings: 0,
  };
  let previous;
  for (const row of runs) {
    totals[row.status]++;
    totals.proseIssues += row.proseIssues ?? 0;
    totals.warnings += row.warnings ?? 0;
    if (!row.chapters) continue;
    for (const key of ['chapters', 'analyzed', 'gaps']) totals[key] += row[key];
    if (!row.startedAt) continue;
    if (previous)
      row.change = {
        from: previous.id,
        analyzed: row.analyzed - previous.analyzed,
        gaps: row.gaps - previous.gaps,
        proseIssues: row.proseIssues - previous.proseIssues,
      };
    previous = row;
  }
  return { ok: !!runs.length && totals.verified === runs.length, totals, runs };
}

function print({ runs, totals }) {
  console.log(
    '正文复核　按开始时间排列，变化仅与上一份有时间记录的已测报告比较。各篇章数和主题可能不同。',
  );
  for (const row of runs) {
    const {
      startedAt,
      id,
      status,
      chapters,
      analyzed,
      gaps,
      proseIssues,
      warnings,
      change,
      reviewIssues,
    } = row;
    const parts = [startedAt ?? '时间未知', id, labels[status]];
    const p = row.pipeline;
    if (row.logic) {
      const c = row.counterCoverage;
      parts.push(
        c ? `反证处置定位 ${c.passed}/${c.total}` : '反证处置定位未评分',
      );
      parts.push(logicSummary(row.logic));
      if (row.counterReview) parts.push(counterSummary(row.counterReview));
    }
    if (row.grounding)
      parts.push(
        '引文核对 ' +
          row.grounding.targets +
          ' 处，问题 ' +
          row.grounding.problems +
          '，正文待核项 ' +
          row.grounding.numericIssues,
      );
    if (p) {
      if (status === 'incomplete') parts.push(`最后记录阶段为${p.stage}`);
      if (p.plannedChapters)
        parts.push(
          `按原计划查询 ${p.dispatchedChapters}/${p.plannedChapters} 章`,
        );
      parts.push(
        `查询 ${p.queries} 条，重复 ${p.duplicateQueries} 条，压缩摘录 ${p.compressed ?? '未记录'}，未读全 PDF ${p.partialDocuments ?? '未记录'}`,
      );
      parts.push(...pipelineSummary(p));
    }
    if (chapters)
      parts.push(
        `分析 ${analyzed}/${chapters} 章，缺口 ${gaps} 章，正文问题 ${proseIssues}，提醒 ${warnings}`,
      );
    if (!chapters && (proseIssues || warnings))
      parts.push(`正文问题 ${proseIssues}，提醒 ${warnings}`);
    if (reviewIssues) parts.push(`验收问题 ${reviewIssues}`);
    if (change)
      parts.push(
        `较 ${change.from} 分析章变化 ${change.analyzed}，缺口章变化 ${change.gaps}，正文问题变化 ${change.proseIssues}`,
      );
    console.log(parts.join('　'));
  }
  const counts = Object.entries(labels)
    .map(([k, label]) => label + ' ' + totals[k])
    .join('，');
  console.log(
    `合计 ${totals.runs} 份，${counts}。已测 ${totals.chapters} 章，分析 ${totals.analyzed} 章，缺口 ${totals.gaps} 章。`,
  );
  if (!runs.length) console.log('未找到可核验的报告。');
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const roots = args.filter((arg) => arg !== '--json');
  const dirs = new Set();
  for (const root of roots.length ? roots : ['data/traces']) {
    for (const dir of await discover(resolve(root))) dirs.add(dir);
  }
  const runs = [];
  for (const dir of dirs) {
    const row = await inspect(dir, runs.length + 1);
    if (row) runs.push(row);
  }
  const result = summarize(runs);
  if (args.includes('--json')) console.log(JSON.stringify(result));
  else print(result);
  if (!result.ok) process.exitCode = 1;
}
