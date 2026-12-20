import type { Chunk } from '../../types';
import { maskNonProse, scanCitations } from '../../utils/citations.ts';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { claimContext } from './claimContext.ts';
import { financialCells, type FinancialCell } from './financialTables.ts';
import { sentences } from './reportProse.ts';
import { webScope, webParagraphParts } from './reportWebParagraphs.ts';

const reasons = {
  production:
    '原表分列生产量和销售量。销量增加也可能来自库存消化。请按同期产出、利用率和单位制造成本核验固定成本分摊，或将该机制保留为待检验的解释。',
  project:
    '引文比较的是集团经营现金与购建支出。付款时点和既有业务也会改变覆盖情况。判断新项目回报需匹配项目自身的增量收支和投资。',
  decomposition:
    '引文同时记录了销量与价格上涨。判断哪一因素贡献更大，需在同规格、同期间拆分价格、销量和产品组合的影响。',
  delivery:
    '原文明确指出子任务增长未带来更多完整工作项。请区分任务拆分粒度和最终交付量。',
  measurement:
    '引文明确说明研究没有分析企业整体生产率。请区分员工感受与企业层面的实测结果。',
  joint:
    '营收均值和员工调查无法确定哪些企业同时达标。请按同一企业和观察期间配对核实两项结果。',
  segment:
    '引文同一分部的两张表分别标为“金额”和“净利润”。可保留净利润方向，请核对原表标题或分部附注后再把金额变动解释为收入变动。',
};
type Kind = keyof typeof reasons;
type Finding = {
  line: number;
  claim: string;
  kind: Kind;
  reason: string;
  sourceIndices: number[];
};
type Passage = { id: number; part: number; body: string; text: string };

const compact = (s: string) =>
  s.normalize('NFKC').replace(/[\s*]/g, '').toLowerCase();

const segmentTrend =
  /(?:^|[,;:])([\p{Script=Han}]{2,24}分部)(\d{4}年)[较比](\d{4}年)(?:营业)?收入(上升|下降|增长|减少)[、,](?:分部)?净利润(上升|下降|增长|减少)/u;

// A missing, imprecise or provisional reference is handled elsewhere. Do
// not use an unrelated page or drop an inconvenient second citation.
function cited(line: string, sources: Chunk[]) {
  const refs = scanCitations(line);
  const evidence: Passage[] = [];
  for (const { ids, pages } of refs)
    for (const id of ids) {
      const src = sources[id - 1];
      const meta = src?.metadata;
      if (
        meta?.evidenceType !== 'excerpt' ||
        meta.unverified ||
        meta.pdfPartial ||
        meta.needsReview ||
        ['ocr', 'vision'].includes(meta.method)
      )
        return [];
      const parts = evidencePassages(src);
      if (!parts.length) return [];
      const pageOf = (i: number) => parts[i].page ?? meta.page;
      if (
        pages.length
          ? pages.some((p) => !parts.some((_, i) => pageOf(i) === p))
          : parts.some((_, i) => pageOf(i))
      )
        return [];
      const requested = webScope(
        line,
        refs.filter((ref) => ref.ids.includes(id)),
      );
      const seen = new Set<number>();
      for (const [part, p] of parts.entries()) {
        if (pages.length && !pages.includes(pageOf(part))) continue;
        if (requested) {
          for (const { paragraph, text } of webParagraphParts(p.content)) {
            if (!requested.includes(paragraph)) continue;
            if (p.needsReview) return [];
            seen.add(paragraph);
            evidence.push({ id, part, body: compact(text), text });
          }
          continue;
        }
        if (p.needsReview) return [];
        evidence.push({ id, part, body: compact(p.text), text: p.text });
      }
      if (requested && (!requested.length || requested.length !== seen.size))
        return [];
    }
  return evidence;
}

// Check the reference frame of the conclusion, not the mere presence
// of a causal connective. Leave proposed tests and attributed explanations
// to the semantic review.
function assertion(claim: string): Kind | undefined {
  const lead = claim.split(/[,;](?:但|不过|然而|同时)/, 1)[0];
  if (
    /若|如果|假如|假设|可能|或许|有望|推测|假说|相容|能否|是否|尚待|有待|尚需|仍需|待验证|[?“”「」"]/.test(
      lead,
    ) ||
    /仍需验证|有待验证|\?|的说法|的假[说设]|要证明/.test(claim)
  )
    return;
  // A disclaimer about a secondary transcription does not label its columns.
  if (
    segmentTrend.test(lead) &&
    !/无法|不能|并非|不代表|没有|未经证实|假定/.test(lead)
  )
    return 'segment';
  if (
    /不(?!足以覆盖)|并非|未(?!覆盖)|没有(?!覆盖)|无法|难以|缺乏证据|否认/.test(
      lead,
    ) ||
    /(?:公司|管理层|作者|研究者|报告|报道|原文)(?:将|称|认为|表示|指出|解释|披露|归因)/.test(
      lead,
    )
  )
    return;
  if (
    /(?:销售量|销量|出货量)(?:同比)?(?:增长|增加|提高|上升)(?:[\d.]+%)?,?(?:直接|已|已经|已使|因此|从而|有效|有助于|有利于|可以帮助|带来|导致|使)?摊薄了?(?:单位)?固定(?:制造|生产)?成本/.test(
      lead,
    )
  )
    return 'production';
  if (
    /(?:证明|证实|说明|表明|意味着|可见|由此|所以|因此)[^;]{0,18}(?:扩产项目|新增?产线|新项目|新增产能|该项目)[^,;]{0,15}(?:回报(?:率)?(?:已经|已|为|转|持续|明显)*(?:正|负|改善|下降|提高|兑现)|已(?:经)?(?:盈利|亏损|回本))/.test(
      lead,
    )
  )
    return 'project';
  if (
    /(?:供给|供应|提价|涨价|放量|产品升级)[^,;]{0,10}比[^,;]{0,12}(?:产品升级|产品组合|供给|供应|涨价|提价|放量)(?:偏紧|收紧)?更能解释(?:收入|营收|业绩)/.test(
      lead,
    ) ||
    /(?:营收|收入)(?:增长|增量|增加)[^,;]{0,5}(?:完全|全部|仅仅|仅|只)(?:来自|源于|依靠|由)(?:提价|涨价|放量|销量增长)/.test(
      lead,
    )
  )
    return 'decomposition';
  if (
    /子任务[^;]{0,22}(?:因此|证明|证实|说明|表明|带来|意味着|推动|导致)[^;]{0,10}(?:上层工作项|完整工作项|完整交付|总交付|总产出)[^,;]{0,8}(?:增长|增加|提升|上升|提高)/.test(
      lead,
    )
  )
    return 'delivery';
  if (
    /(?:研究|试验|实验|论文)[^,;]{0,10}(?:测量|分析|测算|实测|验证|证实|测得)了?(?:企业|公司)(?:整体|总体)生产率/.test(
      lead,
    )
  )
    return 'measurement';
  if (
    /(?:证明|证实|说明|表明|可见|因此)[^;]{0,14}(?:同一批|同一家|每家|所有参试)(?:企业|公司)[^;]{0,24}(?:双赢|同时达标|同时实现|两项均达标)/.test(
      lead,
    )
  )
    return 'joint';
}

// A pair of dated business-segment tables can support both directions
// while failing to identify the first metric. Require the two printed
// columns, distinct headers, same year pair, scale and exact row name.
function ambiguousSegment(context: string, parts: Passage[]) {
  const claim = context.match(segmentTrend);
  if (!claim || parts.some((p) => /收入|营收|营业额|revenue/.test(p.body)))
    return false;
  const [, segment, year, previous, amountChange, profitChange] = claim;
  if (year === previous) return false;
  const paired = new Map<string, string>();
  const columns = (s: string) =>
    compact(s)
      .replace(/^\||\|$/g, '')
      .split('|');
  for (const { text } of parts) {
    const [header, ...rows] = text.split('\n').map(columns);
    const match = header[1]?.match(
      /^(\d{4}年)(金额|净利润)(\((?:人民币)?(?:千|万|百万|亿)?元\))$/,
    );
    if (!match || !/^(?:业务板块|经营分部|业务分部|分部)$/.test(header[0]))
      continue;
    const [, period, metric, unit] = match;
    if (period !== year || header[2] !== previous + metric + unit) continue;
    for (const [name, current, prior] of rows) {
      if (
        name !== segment ||
        ![current, prior].every((v) => /^-?\d+(?:\.\d+)?$/.test(v)) ||
        Number(current) === Number(prior)
      )
        continue;
      const direction = metric === '金额' ? amountChange : profitChange;
      const rising = Number(current) > Number(prior);
      if (/上升|增长/.test(direction) !== rising) continue;
      if (paired.has(unit) && paired.get(unit) !== metric) return true;
      paired.set(unit, metric);
    }
  }
  return false;
}

// A numerical sales claim must bind to the actual product and a distinct
// production column in the very same cited row, not a second table.
function separateVolumes(
  context: string,
  part: number,
  cells: FinancialCell[],
) {
  const { year, issuer } = claimContext(context);
  const growth = context.match(
    /(?:销售量|销量|出货量)(?:同比)?(?:增长|增加|上升)(\d+(?:\.\d+)?)%/,
  );
  if (!growth || Number(growth[1]) <= 0) return false;
  return cells.some(
    (sale) =>
      sale.partIndex === part &&
      sale.metric === '销售量' &&
      sale.unit === '%' &&
      (!year || year === sale.year) &&
      (!issuer || issuer === sale.issuer) &&
      sale.segment &&
      context.slice(0, growth.index).endsWith(compact(sale.segment)) &&
      sale.value === growth[1] &&
      cells.some(
        (output) =>
          output.partIndex === part &&
          output.row === sale.row &&
          output.metric === '生产量' &&
          output.unit === '%' &&
          output.year === sale.year &&
          output.value !== sale.value,
      ),
  );
}

function conflict(
  kind: Kind,
  context: string,
  parts: Passage[],
  cells: (id: number) => FinancialCell[],
) {
  const has = (re: RegExp) => parts.some((p) => re.test(p.body));
  switch (kind) {
    case 'segment':
      return ambiguousSegment(context, parts);
    case 'production':
      return (
        !has(/单位制造成本|固定(?:制造|生产)?成本|固定制造费用/) &&
        parts.some(
          (p) =>
            /生产量.{0,12}销售量/.test(p.body) &&
            separateVolumes(context, p.part, cells(p.id)),
        )
      );
    case 'project':
      return (
        /集团|合并/.test(context) &&
        /经营现金|经营活动.*现金/.test(context) &&
        /购建|资本支出|资本开支/.test(context) &&
        has(
          /(?:集团|合并)[^。]{0,40}经营(?:活动)?[^。]{0,14}现金[^。]{0,100}(?:购建固定资产|资本支出|资本开支)/,
        ) &&
        !has(/(?:产线|项目|新增产能).{0,20}(?:现金流|回报|投资收益|盈利|亏损)/)
      );
    case 'decomposition':
      return (
        parts.some(
          (p) =>
            /量价齐升|量价齐涨|销量和价格均(?:增长|上升)/.test(p.body) &&
            (!/供给|供应/.test(context) ||
              /供不应求|供给紧张|供给偏紧|供应紧张/.test(p.body)),
        ) &&
        !has(
          /贡献(?:率|度|更|最大)|贡献了|更能解释|仅由|同规格|剔除.{0,10}(?:价格|结构|组合)/,
        )
      );
    case 'delivery':
      return has(
        /sub-?task.{0,130}(?:didnot|didn['’]t)(?:(?:translateinto|leadto|yield)(?:higher|increased)|increase)(?:storythroughput|completedstories)|子任务[^。]{0,45}(?:没有|未)(?:带来|转化为)更多(?:的)?(?:完整工作项|完整交付)/,
      );
    case 'measurement':
      return has(
        /(?:didnot|didn['’]t)(?:analy[sz]e|measure|evaluate)(?:company|firm)-wideproductivity|(?:研究|试验)(?:没有|未)(?:分析|衡量|测量)(?:企业|公司)整体生产率/,
      );
    case 'joint':
      return (
        /(?:营收|收入)/.test(context) &&
        /福祉|倦怠|身心健康/.test(context) &&
        !has(/逐家|按企业配对|同一家企业|firm-levelmatched|matchedcompanies/) &&
        parts.some(
          (a) =>
            /revenue.{0,45}onaverage|平均营收|营收平均/.test(a.body) &&
            parts.some(
              (b) =>
                b.id !== a.id &&
                /improvementsinburnout|well-beinggains|倦怠下降|福祉改善/.test(
                  b.body,
                ),
            ),
        )
      );
  }
}

export function causalFindings(text: string, sources: Chunk[]): Finding[] {
  const results: Finding[] = [];
  const tables = new Map<number, FinancialCell[]>();
  function cells(id: number) {
    if (!tables.has(id))
      tables.set(id, financialCells(sources[id - 1], 'audit'));
    return tables.get(id)!;
  }
  for (const [i, line] of maskNonProse(text).split('\n').entries()) {
    if (!line.includes('[') || /^\s*[#>|]/.test(line)) continue;
    const statements = sentences(line);
    for (const [j, claim] of statements.entries()) {
      const kind = assertion(compact(claim));
      if (!kind) continue;
      const refs = scanCitations(claim);
      const prior =
        !refs.length &&
        j &&
        (kind === 'production' || /^(?:这|因此|由此|所以|可见)/.test(claim))
          ? statements[j - 1]
          : '';
      const parts = cited(prior || claim, sources);
      const sourceIndices = [...new Set(parts.map((p) => p.id))];
      if (
        !parts.length ||
        (kind === 'segment' &&
          /收入|营收|营业额|revenue/i.test(
            sources[sourceIndices[0] - 1].metadata.title ?? '',
          )) ||
        (sourceIndices.length > 1 &&
          kind !== 'joint' &&
          kind !== 'decomposition')
      )
        continue;
      const wording = compact(claim).split('[')[0].replace(/。$/, '');
      if (wording.length >= 8 && parts.some((p) => p.body.includes(wording)))
        continue;
      if (!conflict(kind, compact(prior + claim), parts, cells)) continue;
      results.push({
        line: i + 1,
        claim,
        kind,
        reason: reasons[kind],
        sourceIndices,
      });
    }
  }
  return results;
}
