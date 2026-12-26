// Offline inspection of a saved research run. No provider, browser or DB imports.
// node scripts/inspect-report.mjs <run-directory> [--profile=ai-power]
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  inspectResearch,
  pipelineSummary,
  readOptional,
} from './inspect-research.mjs';
import { counterSummary, logicSummary } from './research-depth.mjs';
import { publicAnswerText } from '../apps/web/src/lib/utils/answerMarkdown.ts';
import {
  maskNonProse,
  markdownFences,
  scanCitations,
} from '../apps/web/src/lib/utils/citations.ts';
import { parseChart } from '../apps/web/src/components/MessageRenderer/EChart/parse.ts';

const [dir, profile, ...extra] = process.argv.slice(2);
if (!dir || (profile && profile !== '--profile=ai-power') || extra.length)
  throw new Error(
    'Usage: node scripts/inspect-report.mjs <run-directory> [--profile=ai-power]',
  );
const read = (file) => readFile(join(dir, file), 'utf8');
const prompt = await read('prompt.md');
const power = profile === '--profile=ai-power';
// A stopped research task may never reach publication. Still write actionable
// diagnostics, marking the missing outputs as failures rather than scoring a draft.
const answer = (await readOptional(dir, 'answer.md')) ?? '';
const sources = JSON.parse((await readOptional(dir, 'sources.json')) ?? '[]');
if (!Array.isArray(sources))
  throw new Error('Expected an array in sources.json');
const research = await inspectResearch(dir, prompt, answer, sources);
const unique = (values) => [...new Set(values)];
const list = (items) => (Array.isArray(items) && items.join('、')) || '—';
const size = (s) => s.replace(/\s/g, '').length;
const kind = (source) => {
  const m = source?.metadata;
  if (m?.fileId || m?.url?.startsWith('file_id://')) return '上传';
  if (m?.evidenceType === 'excerpt') return '摘录';
  if (m?.evidenceType === 'snippet') return '摘要';
  return '其他';
};
const filing = (source) =>
  kind(source) === '摘录' &&
  /年报|年度报告|季度报告|季报|半年报|招股|公告|annual report|10-[KQ]/i.test(
    source.metadata.title,
  );
const lookup = (id) => sources[id - 1];
const refs = (text) => scanCitations(text).flatMap(({ ids }) => ids);

const years = [2026, 2027, 2028, 2029, 2030];
const scenarios = ['悲观', '基准', '乐观'];
const charts = [];
let fence;
const hidden = publicAnswerText(answer);
const lines = maskNonProse(hidden).split(/\r?\n/);
for (const block of markdownFences(hidden)) {
  const line = hidden.slice(0, block.index).split('\n').length;
  if (!block.closed) {
    fence = { line };
    break;
  }
  if (block.language !== 'echart') continue;
  const code = block.body.trim();
  const { data, scenario, error } = parseChart(code, sources);
  let ids;
  try {
    ids = JSON.parse(code).sourceIndices;
  } catch {}
  const axes = data
    ? [data.xAxis, data.yAxis, data.secondaryAxis].filter((a) => a && !a.data)
    : [];
  const labels =
    data?.xAxis?.data?.map((y) => String(y).replace(/[E年]$/i, '')) ?? [];
  const rows = scenarios.map((name) =>
    data?.series.find(
      (s) => s.name === name && ['bar', 'line'].includes(s.type),
    ),
  );
  const annual = scenarios.filter((_, i) =>
    years.every((y) =>
      Number.isFinite(rows[i]?.data[labels.indexOf(String(y))]),
    ),
  );
  const reversed =
    annual.length === 3
      ? years.filter((y) => {
          const [low, base, high] = rows.map(
            (row) => row.data[labels.indexOf(String(y))],
          );
          return low > base || base > high;
        })
      : [];
  charts.push({
    line,
    error,
    basis: !data
      ? '未解析'
      : scenario
        ? '测算'
        : data.sourceIndices
          ? '带来源'
          : '无来源',
    ids: data?.sourceIndices ?? [],
    invalidIds: Array.isArray(ids)
      ? ids.filter((i) => Number.isInteger(i) && !lookup(i))
      : [],
    units: !power
      ? axes.map((a) => a.name || '待核')
      : axes.length
        ? axes.map(
            (a) =>
              a.name?.match(
                /%|％|个百分点|(?:万亿|亿|万|千)?(?:美元|元|千瓦时|千瓦|度|吨|台)|[MGTP]Wh?/i,
              )?.[0] || '待核',
          )
        : [],
    ...(power && { annual, reversed }),
  });
}

// Compare headings by number first. Strip reference links in the supplied outline,
// retaining substantive differences and optional parenthetical instructions.
function heading(raw, i) {
  const text = raw
    .normalize('NFKC')
    .trim()
    .replace(/^(?:#+|[-+>])\s*/, '')
    .replace(/[*_]/g, '')
    .replace(/\[\[.*$/, '')
    .trim();
  const m =
    /^(封面页|执行摘要|第[一二三四五六七八九十\d]+章|附录\s*[A-D]|附录|\d+\.\d+(?:\.\d+)?)(?=$|[\s:、.(]|[^\x00-\x7F])\s*[:、.]?\s*(.*)$/.exec(
      text,
    );
  if (!m || /^\d+\.\d+(?:\.\d+)?\s*(?:亿|万|元|吨|台|千瓦)/.test(text)) return;
  let id = m[1].replace(/\s/g, '');
  if (/^第[1-9]章$/.test(id))
    id = '第' + '〇一二三四五六七八九'[Number(id[1])] + '章';
  if (id === '第一章' && m[2].startsWith('执行摘要')) id = '执行摘要';
  const title = m[2].replace(/^执行摘要/, '').replace(/[\s‑‐–—-]/g, '');
  return {
    id,
    title,
    line: i + 1,
    depth: /^\d/.test(id)
      ? id.split('.').length
      : /^附录[A-D]/.test(id)
        ? 2
        : 1,
  };
}
const promptLines = (power ? prompt : '').split(/\r?\n/);
const start = promptLines.findIndex((s) => s.includes('强制完整目录'));
const end = promptLines.findIndex((s) => s.includes('写作强制规则'));
const expected = promptLines
  .map(heading)
  .filter((h, i) => h && i > start && (end < 0 || i < end));
const found = lines
  .map(heading)
  .filter((h) => h && expected.some((e) => e.id === h.id));
const ranges = new Map();
for (const [i, h] of found.entries()) {
  const end =
    found.slice(i + 1).find((next) => next.depth <= h.depth)?.line ??
    lines.length + 1;
  const body = lines.slice(h.line, end - 1).join('\n');
  const old = ranges.get(h.id);
  if (!old || body.length > old.body.length)
    ranges.set(h.id, { ...h, body, end });
}
let previous = 0;
const powerOutline = expected.map(({ id, title, line: promptLine }) => {
  const row = ranges.get(id);
  if (!row) return { id, promptLine, status: '未检出' };
  const { line, body } = row;
  const status =
    title === row.title
      ? '一致'
      : title.replace(/\(.*$/, '') === row.title.replace(/\(.*$/, '')
        ? '括注差异'
        : '标题差异';
  const outOfOrder = line < previous;
  previous = Math.max(previous, line);
  const ids = refs(body).filter(lookup);
  return {
    id,
    promptLine,
    line,
    status,
    outOfOrder,
    occurrences: found.filter((h) => h.id === id).length,
    chars: size(body),
    references: ids.length,
    excerptIds: unique(ids.filter((id) => kind(lookup(id)) === '摘录')),
  };
});
const text = lines.join('\n');
const occurrences = lines.flatMap((s, i) =>
  refs(s).map((id) => ({ id, line: i + 1 })),
);
const valid = occurrences.filter((r) => lookup(r.id));
const used = unique([
  ...valid.map((r) => r.id),
  ...charts.flatMap((c) => c.ids),
]);
const citations = {
  chars: size(text),
  references: valid.length,
  per1000Chars: size(text)
    ? +((valid.length * 1000) / size(text)).toFixed(2)
    : null,
  invalid: occurrences.filter((r) => !lookup(r.id)),
  sources: sources.map((s, i) => ({
    id: i + 1,
    kind: kind(s),
    ...(power && { filingHint: filing(s) }),
    used: used.includes(i + 1),
  })),
};
const scenariosBySection = (power ? ['1.3', '3.4', '附录B'] : []).map((id) => {
  const part = ranges.get(id);
  const body = part?.body || '';
  const annual = charts
    .filter((c) => c.line > part?.line && c.line < part?.end)
    .flatMap((c) => c.annual);
  return {
    id,
    mentions: scenarios.filter((s) => body.includes(s)),
    yearLabels: years.filter((y) => body.includes(String(y))),
    chartSeries: unique(annual),
    keywords: ['假设', '基期', '敏感', '局限'].filter((k) => body.includes(k)),
  };
});
const metrics = {
  产品: /产品|业务|方案/,
  订单: /订单|合同/,
  营收: /营收|营业收入/,
  分部: /分部|业务收入|收入占比/,
  毛利: /毛利/,
  回款: /回款|应收/,
  现金流: /现金流/,
  资本开支: /资本开支|资本性支出|capex/i,
  风险: /风险/,
  跟踪: /跟踪|观察|指标/,
};
const companies = powerOutline
  .filter((h) => /^6\.\d+$/.test(h.id))
  .map(({ id }) => {
    const body = ranges.get(id)?.body || '';
    const cited = unique(refs(body).filter(lookup));
    return {
      id,
      codes: unique(
        body.match(/(?<![\d.])\d{6}(?!\d)|\b\d{4,5}\.HK\b/gi) ?? [],
      ),
      metrics: Object.keys(metrics).filter((key) => metrics[key].test(body)),
      filingIds: cited.filter((i) => filing(lookup(i))),
      amountLines: body
        .split('\n')
        .filter(
          (s) => /\d\s*(?:%|％|(?:万|亿)?元)/.test(s) && refs(s).some(lookup),
        ).length,
    };
  });
const flags = {};
for (const [key, pattern] of Object.entries({
  ...(power && { 估值或目标价措辞: /DCF|目标价/i }),
  省略图表: /该图.*省略|Chart omitted/i,
  自动核对提示: /核对提示|Review needed/i,
  残留占位符: /VANE_(?:FORECAST|FIGURE_)|TODO|待补充/,
})) {
  flags[key] = lines.flatMap((s, i) => (pattern.test(s) ? [i + 1] : []));
}
const manual = power
  ? [
      '逐条回查原始政策、交易所披露和财报页码。核清发布日期、统计期、币种和单位，排除转载重复。',
      '检查三情景的基期来源、量价公式与敏感性，逐年核对摘要与分环节合计。证据不足时确认有无明确说明。',
      '逐家公司核实相关业务占比、订单到回款、现金流与客户集中度，区分试点和规模化收入。确认没有给出目标价或 DCF 估值。',
      '核查各应用场景的付费方和成熟度、三条投资主线与反证，确认附录 D 的管理层追问具有针对性。',
      '核查封面和附录 C 的模拟研究声明，避免冒充真实机构或分析师。',
    ]
  : [
      '对照各章实际分析段落和原始引文，核实比较是否同口径、推理能否排除其他解释，以及结论的适用边界。',
      '检索轮数、引文密度和字数仅供定位。检查重复转载、研究范围之外的资料，以及是否披露相互矛盾的证据。',
    ];
const { outline: chapters, issues, ...trace } = research;
if (hidden !== answer) issues.push('正文有未清理的内部标记');
if (!citations.references || citations.invalid.length)
  issues.push('缺少有效正文引文或存在越界编号');
if (
  fence ||
  charts.some((c) => c.error || c.invalidIds.length || c.basis === '无来源')
)
  issues.push('图表或代码围栏不完整，或图表来源无效');
if (flags.残留占位符.length) issues.push('正文有未解决的占位符');
if (
  power &&
  (!powerOutline.length ||
    powerOutline.some(
      (h) => h.status !== '一致' || h.outOfOrder || h.occurrences !== 1,
    ) ||
    charts.some((c) => c.reversed.length))
)
  issues.push('电力专项的指定目录或情景顺序不符');
const outline = power ? powerOutline : chapters;
const review = {
  profile: power ? 'ai-power' : 'general',
  issues,
  trace,
  outline,
  citations,
  charts,
  unclosedFence: fence?.line,
  ...(power && { scenariosBySection, companies, chapters }),
  flags,
  manual,
};
const grouped = ['摘录', '摘要', '上传', '其他'].map((k) => {
  const items = citations.sources.filter((s) => s.kind === k);
  return k + ' ' + items.filter((s) => s.used).length + '/' + items.length;
});
// Render generated headings and findings as inert single-line text.
const treatment = {
  analysis: '分析',
  evidence_gap: '证据缺口',
  descriptive_only: '仅描述',
};
const cell = (value) =>
  '`' +
  String(value || '—')
    .replace(/[`\r\n]/g, ' ')
    .replaceAll('|', '\\|') +
  '`';
const stopped = trace.status !== 'completed' && trace.pipeline;
const md = [
  '# 研报运行检查',
  '',
  '本检查只记录可定位的文本和数据特征，不能判定事实真实或研究质量。行号从 1 开始。',
  '',
  ...(stopped
    ? [
        '本次研究未完成，最后记录的阶段为' +
          stopped.stage +
          '。后续缺少的审核和发布记录可能由同一次中止引起。',
        '',
        ...pipelineSummary(stopped),
        '',
      ]
    : []),
  issues.length
    ? '发现 ' + issues.length + ' 项异常或缺失的核验记录。'
    : '未发现结构或记录异常，内容仍需核对。',
  ...issues.map((s) => '- ' + cell(s)),
  '',
  '## 研究深度分项复核',
  '',
  '原件身份来自逐题审查。同页引用只表明出处吻合，能否支持具体断言另行核对。复算分母为底稿中要求呈现的结果。缺少分母的项目不计分。',
  '',
  ...(trace.comparisonReview?.count || trace.comparisonReview?.status === 'failed' ? [
    trace.comparisonReview.status === 'verified'
      ? `正文中 ${trace.comparisonReview.count} 处推导数值的独立复核记录与终稿及底稿吻合。`
      : trace.comparisonReview.status === 'failed'
        ? '正文推导数值的独立复核记录未通过核验。'
        : '历史记录缺少对推导数值所属对象、期间和口径的独立复核。',
  ] : []),
  logicSummary(trace.depth.logic),
  counterSummary(trace.depth.counterReview),
  ...(trace.requested ? [
    trace.requested.status === 'located'
      ? `用户明确要求的 ${trace.requested.total} 项结果均已定位。按审稿记录，${trace.requested.answered} 项有直接答案，${trace.requested.limited} 项交代了判断边界与证据缺口。`
      : `用户明确要求的 ${trace.requested.total} 项结果未通过逐项复核。`,
  ] : []),
  '反证处置定位只检查观测、引文、理由和影响在正文中的位置。命题复核单独核对整稿中提取的关系，仍可能漏掉隐含判断。',
  '',
  '| 观察项 | 通过数 / 可检查数 |',
  '| --- | --- |',
  ...Object.entries({
    originals: '定位到原件的研究问题',
    completeOriginalContext: '原件引文的邻文和表头齐备',
    citedOriginals: '本章引用相同原件及物理页',
    comparisons: '程序可复算且已在指定章呈现',
    resolved: '原件与竞争解释检验齐备',
    causalTest: '成稿可定位区分两种解释的检验',
    counter: '反证处置已定位',
    synthesis: '跨章综合判断与前文依据已定位',
  }).map(([key, name]) => {
    const v = trace.depth[key];
    return (
      '| ' + name + ' | ' + (v ? v.passed + ' / ' + v.total : '未评分') + ' |'
    );
  }),
  '',
  ...(trace.calculationReplay === 'verified'
    ? trace.computations.analysis.results.map(
        (r) => '- 已复算 ' + cell(r.metric) + ' ' + cell(r.display) + cell(r.unit),
      )
    : trace.computations?.analysis?.results?.length
      ? ['- 底稿结果未能从最终原件复算。']
      : []),
  ...(trace.questions ?? []).map(
    (q) =>
      '- ' +
      cell(q.question) +
      ' · ' +
      cell(q.status) +
      ' · ' +
      cell(q.impact) +
      ' · ' +
      cell(q.missing),
  ),
  '',
  '## 研究与审核记录',
  '',
  ...(trace.resume
    ? [
        '断线恢复沿用原始运行 ' +
          cell(trace.resume.evidenceTraceId) +
          ' 的检索与取证记录，复用 ' +
          trace.resume.groups +
          ' 组草稿。本次运行单独核验正文、审稿与发布。',
      ]
    : []),
  trace.question
    ? '研究问题　' + cell(trace.question)
    : '未记录单独的研究设计，以下按实际提纲核对。',
  ...(trace.scope ? ['研究范围　' + cell(trace.scope)] : []),
  `${trace.resume ? '原始运行检索' : '执行检索'} ${trace.searches.length} 次，已写入 ${trace.completed.length}/${trace.groups} 组，独立审稿 ${trace.editorialPass ?? 0} 轮。终审记录${trace.finalReview ? '已保存' : '缺失'}。`,
  ...(!stopped ? pipelineSummary(trace.pipeline) : []),
  trace.publication.status === 'verified'
    ? `服务端分块回放通过。共 ${trace.publication.blocks} 块，逐段与保存的正文一致，覆盖到末字符。`
    : trace.publication.status === 'failed'
      ? '服务端分块回放未通过。' + trace.publication.problem
      : '服务端分块回放未核验。未记录逐块接收位置和内容摘要。',
  ...(trace.pipeline?.reads
    ? [
        `原件读取 ${trace.pipeline.reads.attempts} 次，共享或命中缓存 ${trace.pipeline.reads.cached} 次，原件有选段或缩减 ${trace.pipeline.reads.reduced} 次，因存储上限未保留 ${trace.pipeline.reads.notRetained} 次。写作阶段重读成功 ${trace.pipeline.reads.reread} 次，新增 ${trace.pipeline.reads.added} 条证据，补查网络失败 ${trace.pipeline.reads.unavailable} 次。`,
      ]
    : []),
  ...(trace.pipeline?.capacity
    ? [
        '本地预算采用的模型窗口 ' +
          trace.pipeline.capacity.windowTokens +
          ' token，预估输出上限 ' +
          (trace.pipeline.capacity.maxOutput ?? '未记录') +
          '，预留输出 ' +
          (trace.pipeline.capacity.outputReserve ?? '未记录') +
          '，初选证据估计 ' +
          (trace.pipeline.capacity.selectedTokens ?? '未知') +
          ' / ' +
          (trace.pipeline.capacity.evidenceTokens ?? '未记录') +
          '。补查可使用剩余证据空间，合计最多 ' +
          (trace.pipeline.capacity.totalEvidenceTokens ?? '未记录') +
          ' token。',
      ]
    : []),
  ...Object.entries(trace.pipeline?.context ?? {}).map(
    ([stage, row]) =>
      `${{ draft: '初稿', editor: '独立审稿', correction: '局部修订' }[stage]}共 ${row.calls} 次，编号证据使用 ${row.used} / ${row.full} 字符。仅计每轮选材，不含其他提示、重试或输出。`,
  ),
  ...trace.locatorIssues.map(
    (r) => '- 行 ' + r.line + '　#' + r.id + '　' + r.problem,
  ),
  '',
  ...(chapters.some((c) => c.contribution)
    ? [
        '## 写前规划与定稿对照',
        '',
        '规划中的判断须经原文复核。对照定稿，检查各章是否推进了研究问题，复用证据时是否产生了新的推论。',
        '',
        '| 章 | 承接章节 | 计划新增的分析 | 写前选材编号 | 定稿引文编号 |',
        '|---|---|---|---|---|',
        ...chapters
          .filter((c) => c.contribution)
          .map(
            (c) =>
              `| ${c.id} · ${cell(c.section)} | ${list(c.buildsOn)} | ${cell(c.contribution)} | ${list(c.synthesisIds)} | ${list(c.sourceIds)} |`,
          ),
        '',
      ]
    : []),
  ...(trace.financial
    ? [
        '## 金融研究复核',
        '',
        '信息截止日 ' +
          cell(trace.financial.mandate.cutoff) +
          '，已记录 ' +
          trace.financial.checked +
          ' 章原文核对。',
      ]
    : []),
  ...(trace.prose
    ? [
        '## 正文论证复核',
        '',
        '实质章节 ' +
          trace.prose.chapters +
          '，定位分析 ' +
          trace.prose.analyzed +
          ' 章，保留判断 ' +
          trace.prose.gaps +
          ' 章，结尾联系 ' +
          trace.prose.linkedChapters +
          ' 章。原句定位不能代替专业判断。',
        ...trace.prose.results
          .filter((r) => r.verified)
          .map(
            (r) =>
              '- ' +
              cell(r.section) +
              '　判断第 ' +
              r.judgmentLine +
              ' 行，理由第 ' +
              r.reasonLine +
              ' 行' +
              (r.challengeLine ? '，边界第 ' + r.challengeLine + ' 行' : ''),
          ),
        ...trace.prose.warnings.map((w) => '- 待复查　' + cell(w)),
        '',
      ]
    : []),
  ...(trace.grounding
    ? [
        '## 引文与原文对照',
        '',
        '共 ' +
          new Set(
            trace.grounding.targets.map((t) => t.sourceIndex + '/' + t.page),
          ).size +
          ' 个来源与物理页组合，' +
          trace.grounding.targets.filter((t) => t.focus).length +
          ' 项定位到具体判断，' +
          trace.grounding.targets.filter((t) => !t.focus).length +
          ' 项抽取代表性主张。文字匹配只确认位置，仍须逐句核对证据是否支持推论。',
        trace.grounding.inference
          ? '归因复核涉及 ' +
            trace.grounding.inference.count +
            ' 句，其中有依据的复议记录 ' +
            trace.grounding.inference.rebuttals +
            ' 项。离线重查记录与原文的对应关系，未重新调用模型。'
          : '缺少归因复核记录，无法完成验收。',
        ...(trace.grounding.numericIssues.length
          ? [
              '',
              '按当前规则重查，待核项目包括 ' +
                trace.grounding.numericIssues
                  .slice(0, 12)
                  .map((s) => cell(s))
                  .join('、') +
                '。请对照原始表头和正文口径。',
            ]
          : []),
        ...(trace.grounding.contrast
          ? [
              '',
              '竞争解释　' + cell(trace.grounding.contrast.alternative),
              '区分方法　' + cell(trace.grounding.contrast.test),
              '两种结果　' +
                cell(trace.grounding.contrast.firstOutcome) +
                ' / ' +
                cell(trace.grounding.contrast.secondOutcome),
            ]
          : []),
        ...(trace.grounding.checks.length
          ? [
              '',
              '| 来源 | 涉及行 | 选取行 | 主张原句摘录 | 来源原句摘录 |',
              '|---|---|---:|---|---|',
              ...trace.grounding.targets.map((target) => {
                const check = trace.grounding.checks.find(
                  (c) => c.id === target.id,
                );
                return (
                  '| #' +
                  target.sourceIndex +
                  (target.page ? ' 第 ' + target.page + ' 页' : '') +
                  ' | ' +
                  list(target.lines) +
                  ' | ' +
                  (check?.line ?? '—') +
                  ' | ' +
                  cell(check?.claim ?? '') +
                  ' | ' +
                  cell(check?.quote ?? '') +
                  ' |'
                );
              }),
            ]
          : []),
        '',
      ]
    : []),
  '## 目录与引文',
  '',
  `检出 ${outline.filter((h) => h.line).length} / ${outline.length} 个指定标题。字符数不含空白和代码块。`,
  '',
  `正文范围内编号 ${valid.length} 次，每千字符 ${citations.per1000Chars ?? '—'} 次。资料使用数 / 检索数含图表，${grouped.join('，')}。`,
  '',
  '正文越界编号与行号　' +
    list(citations.invalid.map((r) => '#' + r.id + ' @' + r.line)),
  '',
  ...(power
    ? [
        '| 编号 | 提示行 | 回答行 | 标题与顺序 | 字符 | 引用次数 | 摘录编号 |',
        '|---|---:|---:|---|---:|---:|---|',
        ...outline.map((h) => {
          const status =
            h.status +
            (h.outOfOrder ? ' · 逆序' : '') +
            (h.occurrences > 1 ? ' · 重复' : '');
          return `| ${h.id} | ${h.promptLine} | ${h.line ?? '—'} | ${status} | ${h.chars ?? '—'} | ${h.references ?? '—'} | ${list(h.excerptIds ?? [])} |`;
        }),
        '',
      ]
    : [
        '| 章节 | 起始行 | 字符 | 引文编号 | 取证时的反例编号 | 审稿判断 | 分析行 |',
        '|---|---:|---:|---|---|---|---:|',
        ...chapters.map(
          (c) =>
            `| ${cell(c.section)} | ${c.line ?? '—'} | ${c.chars} | ${list(c.sourceIds)} | ${list(c.counterIds)} | ${treatment[c.check?.treatment] ?? '未记录'} | ${c.check?.interpretationLine ?? '—'} |`,
        ),
        '',
        ...chapters.flatMap((c) => [
          '### ' + cell(c.section),
          ...(c.question ? ['- 分问题　' + cell(c.question)] : []),
          ...(c.comparison ? ['- 计划对照　' + cell(c.comparison)] : []),
          ...(c.alternative
            ? ['- 待检验的其他解释　' + cell(c.alternative)]
            : []),
          ...(c.gap ? ['- 检索时的局限　' + cell(c.gap)] : []),
          ...(c.interpretationText
            ? ['- 正文分析　' + cell(c.interpretationText)]
            : []),
          ...(c.check
            ? [
                '- 审稿记录　' +
                  cell(c.check.finding) +
                  '　' +
                  cell(c.check.limitation),
              ]
            : []),
          '',
        ]),
      ]),
  power ? '## 图表和三情景' : '## 图表',
  '',
  `检测到 ${charts.length} 个图表围栏，未闭合代码块行号 ${fence?.line ?? '—'}。数值匹配仍需确认指标定义，单位按轴标签提取。`,
  '',
  ...charts.map(
    (c) =>
      `- 行 ${c.line}　${cell(c.error || c.basis)}　${power ? '单位' : '数值轴'} ${cell(list(c.units))}　来源 ${list(c.ids)}　越界 ${list(c.invalidIds)}${power ? '　悲观至乐观值逆序年份 ' + list(c.reversed) : ''}`,
  ),
  '',
  ...scenariosBySection.map(
    (s) =>
      `- ${s.id}　正文情景 ${list(s.mentions)}　年份字样 ${list(s.yearLabels)}　含 2026–2030 逐年数值的图表序列 ${list(s.chartSeries)}　方法词 ${list(s.keywords)}`,
  ),
  '',
  ...(power
    ? [
        '## 公司章节',
        '',
        '候选证券代码和披露标题只作定位。关键词可能来自缺口说明，带引文金额或百分比按行计数。',
        '',
        ...companies.map(
          (c) =>
            `- ${c.id}　候选代码 ${list(c.codes)}　词项 ${list(c.metrics)}　带引文数值行 ${c.amountLines}　披露摘录编号 ${list(c.filingIds)}`,
        ),
        '',
      ]
    : []),
  '## 待人工复核',
  '',
  ...Object.entries(flags).map(([key, n]) => '- ' + key + '所在行　' + list(n)),
  ...manual.map((s) => '- ' + s),
  '',
];
for (const [file, body] of [
  ['review.md', md.join('\n')],
  ['review.json', JSON.stringify(review, null, 2) + '\n'],
])
  await writeFile(join(dir, file), body, { mode: 0o600 });
console.log('已生成 review.md 和 review.json');
if (issues.length) process.exitCode = 1;
