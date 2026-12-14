// Offline review of a saved AI × 电力 report. No provider, browser or DB imports.
// node scripts/inspect-report.mjs <run-directory>
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseChart } from '../apps/web/src/components/MessageRenderer/EChart/parse.ts';

const dir = process.argv[2];
if (!dir)
  throw new Error('Usage: node scripts/inspect-report.mjs <run-directory>');
const read = (file) => readFile(join(dir, file), 'utf8');
const prompt = await read('prompt.md');
const answer = await read('answer.md');
const sources = JSON.parse(await read('sources.json'));
if (!Array.isArray(sources))
  throw new Error('Expected an array in sources.json');
const unique = (values) => [...new Set(values)];
const list = (items) => items.join('、') || '—';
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
const refs = (text) =>
  [
    ...text.matchAll(/(?<![!\\])\[(\d+(?:[ \t]*[,，、][ \t]*\d+)*)\](?!\()/g),
  ].flatMap((m) => m[1].split(/[,，、]/).map(Number));

const years = [2026, 2027, 2028, 2029, 2030];
const scenarios = ['悲观', '基准', '乐观'];
const charts = [];
let fence;
const hidden = answer.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, (m) =>
  m.replace(/[^\n]/g, ''),
);
const lines = hidden.split(/\r?\n/).map((line, i) => {
  const token = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
  if (!fence && token) {
    fence = { marker: token[1], lang: token[2].trim(), line: i + 1, body: [] };
  } else if (fence) {
    if (token && token[1].startsWith(fence.marker) && !token[2].trim()) {
      let code = fence.body.join('\n').trim();
      if (!fence.lang && /^echarts?\s*\n/i.test(code)) {
        fence.lang = 'echart';
        code = code.slice(code.indexOf('\n') + 1);
      }
      if (/^echarts?$/i.test(fence.lang)) {
        const { data, scenario, error } = parseChart(code, sources);
        let ids;
        try {
          ids = JSON.parse(code).sourceIndices;
        } catch {}
        const axes = data
          ? [data.xAxis, data.yAxis, data.secondaryAxis].filter(
              (a) => a && !a.data,
            )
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
          line: fence.line,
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
          units: axes.length
            ? axes.map(
                (a) =>
                  a.name?.match(
                    /%|％|个百分点|(?:万亿|亿|万|千)?(?:美元|元|千瓦时|千瓦|度|吨|台)|[MGTP]Wh?/i,
                  )?.[0] || '待核',
              )
            : [],
          annual,
          reversed,
        });
      }
      fence = undefined;
    } else fence.body.push(line);
  } else return line.replace(/\x60+[^\x60]*\x60+|\\\(.*?\\\)|\\\[.*?\\\]/g, '');
  return '';
});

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
const promptLines = prompt.split(/\r?\n/);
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
const outline = expected.map(({ id, title, line: promptLine }) => {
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
    filingHint: filing(s),
    used: used.includes(i + 1),
  })),
};
const scenariosBySection = ['1.3', '3.4', '附录B'].map((id) => {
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
const companies = outline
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
  估值或目标价措辞: /DCF|目标价/i,
  省略图表: /该图.*省略|Chart omitted/i,
  自动核对提示: /核对提示|Review needed/i,
  残留占位符: /VANE_FORECAST|TODO|待补充/,
})) {
  flags[key] = lines.flatMap((s, i) => (pattern.test(s) ? [i + 1] : []));
}
const manual = [
  '逐条回查原始政策、交易所披露和财报页码。核清发布日期、统计期、币种和单位，排除转载重复。',
  '检查三情景的基期来源、量价公式与敏感性，逐年核对摘要与分环节合计。证据不足时确认有无明确说明。',
  '逐家公司核实相关业务占比、订单到回款、现金流与客户集中度，区分试点和规模化收入。确认没有给出目标价或 DCF 估值。',
  '核查各应用场景的付费方和成熟度、三条投资主线与反证，确认附录 D 的管理层追问具有针对性。',
  '核查封面和附录 C 的模拟研究声明，避免冒充真实机构或分析师。',
];
const review = {
  outline,
  citations,
  charts,
  unclosedFence: fence?.line,
  scenariosBySection,
  companies,
  flags,
  manual,
};
const grouped = ['摘录', '摘要', '上传', '其他'].map((k) => {
  const items = citations.sources.filter((s) => s.kind === k);
  return k + ' ' + items.filter((s) => s.used).length + '/' + items.length;
});
const md = [
  '# 研报运行检查',
  '',
  '本检查只记录可定位的文本和数据特征，不能判定事实真实或研究质量。行号从 1 开始。',
  '',
  '## 目录与引文',
  '',
  `检出 ${outline.filter((h) => h.line).length} / ${outline.length} 个指定标题。重复时取正文最长的一处。字符数含下级小节和标点，不含空白和代码块。`,
  '',
  `正文范围内编号 ${valid.length} 次，每千字符 ${citations.per1000Chars ?? '—'} 次。资料使用数 / 检索数含图表，${grouped.join('，')}。`,
  '',
  '正文越界编号与行号　' +
    list(citations.invalid.map((r) => '#' + r.id + ' @' + r.line)),
  '',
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
  '## 图表和三情景',
  '',
  `检测到 ${charts.length} 个图表围栏，未闭合代码块行号 ${fence?.line ?? '—'}。数值匹配仍需确认指标定义，单位按轴标签提取。`,
  '',
  ...charts.map(
    (c) =>
      `- 行 ${c.line}　${c.error || c.basis}　单位 ${list(c.units)}　来源 ${list(c.ids)}　越界 ${list(c.invalidIds)}　悲观至乐观值逆序年份 ${list(c.reversed)}`,
  ),
  '',
  ...scenariosBySection.map(
    (s) =>
      `- ${s.id}　正文情景 ${list(s.mentions)}　年份字样 ${list(s.yearLabels)}　含 2026–2030 逐年数值的图表序列 ${list(s.chartSeries)}　方法词 ${list(s.keywords)}`,
  ),
  '',
  '## 公司章节',
  '',
  '候选证券代码和披露标题只作定位。关键词可能来自缺口说明，带引文金额或百分比按行计数。',
  '',
  ...companies.map(
    (c) =>
      `- ${c.id}　候选代码 ${list(c.codes)}　词项 ${list(c.metrics)}　带引文数值行 ${c.amountLines}　披露摘录编号 ${list(c.filingIds)}`,
  ),
  '',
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
