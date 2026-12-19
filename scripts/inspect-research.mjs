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
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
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
async function decisions(dir, issues) {
  const last = new Map();
  const completed = [];
  const searches = [];
  const webQueries = [];
  try {
    const file = createReadStream(join(dir, 'events.jsonl'));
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
      const { name, data } = event;
      if (name === 'report.group.end') {
        completed.push(data.group);
        if (data.unresolved?.length) issues.push('分组仍有未解决项');
      } else if (name === 'report.search.start' && data.name === 'web_search') {
        webQueries.push(...(data.args?.queries ?? []));
      } else if (name === 'report.search.end') {
        searches.push({
          round: data.round,
          tool: data.name,
          results: data.results.length,
        });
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
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    issues.push('缺少 events.jsonl');
  }
  return {
    last: (key) => last.get('report.' + key),
    completed,
    searches,
    webQueries,
  };
}

export async function inspectResearch(dir, prompt, answer, sources) {
  const issues = [];
  const run = JSON.parse((await readOptional(dir, 'run.json')) ?? '{}');
  const { last, completed, searches, webQueries } = await decisions(
    dir,
    issues,
  );
  const plan = last('plan')?.plan;
  const research = last('research.end');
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
