import { auditProse } from '../apps/web/src/lib/agents/search/reportProse.ts';
import {
  financialResearch,
  currentSeries,
} from '../apps/web/src/lib/agents/search/financialResearch.ts';
import {
  cashComparisons,
  cashReversals,
  missingComparison,
  sectorBases,
  baselineIssues,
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

async function decisions(dir, issues) {
  const last = new Map();
  const completed = [];
  const searches = [];
  const webQueries = [];
  const resumes = [];
  const reusedGroups = [];
  let start, finish;
  let count = 0;
  let ordered = true;
  for await (const { name, data, seq } of events(dir, issues)) {
    if (++count !== seq || finish) ordered = false;
    if (name === 'run.start' && count === 1) start = data;
    else if (name === 'run.start' || name === 'run.failed') ordered = false;
    else if (name === 'run.completed') finish = data;
    else if (name === 'report.resume') resumes.push(data);
    else if (name === 'report.group.resume') reusedGroups.push(data.group);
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
        'report.review',
        'report.editor',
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
    completed,
    searches,
    webQueries,
    resumes,
    reusedGroups,
    start,
    finish,
    count,
    ordered,
  };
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
    !same(writer?.brief, resume.report)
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
  let selected = false;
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
    else if (name === 'report.plan') {
      if (plan || !data.plan?.sections?.length) return;
      plan = data.plan;
    } else if (name === 'report.search.start') {
      const args =
        data.name === 'scrape_url' ? data.args?.urls : data.args?.queries;
      const key = data.round + ':' + data.name;
      if (
        !plan ||
        selected ||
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
    } else if (name === 'report.evidence') {
      if (
        selected ||
        !searches.length ||
        pending.size ||
        !same(
          data.selected,
          sources.map((s, i) => ({ ...s, index: i + 1 })),
        ) ||
        !sources.every(
          (s) =>
            nonempty(s.content) &&
            s.metadata?.evidenceType === 'excerpt' &&
            found.has(s.metadata.url),
        )
      )
        return;
      selected = true;
    } else if (name === 'report.research.end') {
      if (
        !selected ||
        research ||
        data.sourceCount !== sources.length ||
        !same(data.report, resume.report) ||
        !same(data.report.sections, plan.sections)
      )
        return;
      research = data;
    } else if (name === 'report.group.end') {
      if (!research || interrupted || data.group !== ++saved) return;
    } else if (name === 'report.interrupted') {
      if (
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
  const brief = research?.report ?? last('writer.start')?.brief ?? plan;
  const sections = brief?.sections ?? [];
  const design = brief?.design ?? plan?.design;
  const review = last('review');
  const editor = last('editor');
  const final = last('final_review');
  const writer = last('writer.end');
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

  const substantive = sections.flatMap((s, i) =>
    isFormatSection(s) ? [] : [i + 1],
  );
  const checks = editor?.chapterChecks;
  const facts = review?.facts ?? [];
  // Preserve the original run's as-of date on replay, including legacy traces.
  const mandate =
    brief?.finance ??
    financialResearch(prompt, design, run.startedAt?.slice(0, 10));
  let financial;
  if (mandate) {
    const bases = sectorBases(sources, facts, mandate);
    const comparisons = cashComparisons(sources, mandate);
    const target =
      webQueries.length &&
      plan &&
      currentSeries(mandate, [plan.industry, plan.market].filter(nonempty));
    const checked = (checks ?? []).filter((c) => c.finance).length;
    const missingReversals = cashReversals(comparisons, facts).filter(
      (s) => missingComparison(answer, s, sections) !== undefined,
    );
    financial = { mandate, bases, comparisons, checked, missingReversals };
    if (checked !== substantive.length) issues.push('缺少逐章金融原文核对记录');
    for (const issue of baselineIssues(answer, bases))
      issues.push(
        issue.replace(
          'Restore the verified benchmark on one cited line: ',
          '正文缺少已选定的同口径基准及引文 · ',
        ),
      );
    if (
      target &&
      bases.some(
        (b) =>
          !webQueries.some(
            (q) =>
              q.includes(target.slice(0, 4)) &&
              q.includes(b.segment) &&
              /产量|销量|数量|累计|同比|工业生产/.test(q),
          ) &&
          !bases.some(
            (a) => a.segment === b.segment && a.year === target.slice(0, 4),
          ),
      )
    )
      issues.push(
        '未发现面向近期统计序列的检索或对应原表 · ' + target.slice(0, 4) + '年',
      );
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
    const synthesis = synthesisSchema.safeParse(review?.synthesis);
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
    issues.push(...outlineIssues(answer, sections, sections, prompt));

  const lines = maskNonProse(answer).split('\n');
  const raw = answer.split('\n');
  const heads = lines.flatMap((line, i) =>
    /^ {0,3}#{1,6}[ \t]/.test(line)
      ? [{ key: titleKey(raw[i].replace(/[ \t]*#*[ \t]*$/, '')), line: i + 1 }]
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
    const gap = brief.sectionEvidence?.[i]?.gap;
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
      gap,
      check,
      interpretationText: prose(check?.interpretationLine)
        ? raw[check.interpretationLine - 1]
        : undefined,
    };
  });
  const prose = design
    ? auditProse(
        answer,
        sections.map((section, i) => ({
          section,
          gap: brief.sectionEvidence?.[i]?.gap ?? '',
          supporting: [],
          counter: facts.filter(
            (f) => f.sectionIndex === i + 1 && f.role === 'counter',
          ),
        })),
        prompt,
        checks,
        editor?.integration,
        (editor?.protectedLines ?? [])
          .filter((n) => Number.isSafeInteger(n) && n > 0 && n <= raw.length)
          .map((n) => raw[n - 1]),
      )
    : undefined;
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
                  /\[PDF 第 \d+ 页\]/.test(source.content))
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
