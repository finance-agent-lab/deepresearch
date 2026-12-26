// Fixed, report-independent acceptance probes. They see only final native
// records and public prose. No model verdict, prompts or version labels.
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import {
  maskNonProse,
  scanCitations,
} from '../apps/web/src/lib/utils/citations.ts';
import { evidencePassages } from '../apps/web/src/lib/utils/pdfEvidence.ts';

const percentage = (value) => (100 * value).toFixed(2);
const decline = percentage(1 - (1 + 0.0714) / (1 + 0.172));
const cases = {
  workweek: {
    original: [
      '英国试点原报告含营收子样本',
      /^(?:www\.)?autonomy\.work$/,
      /(?:23|twenty.three).{0,220}(?:revenue|turnover)|(?:revenue|turnover).{0,220}(?:23|twenty.three)/i,
    ],
    derivation: [
      '区分全部机构与营收子样本并给出覆盖率',
      /61\s*家/,
      /23\s*家/,
      new RegExp(
        '(?<![\\d.])(?:' +
          [1, 2]
            .map((n) => (2300 / 61).toFixed(n).replace('.', '\\.'))
            .join('|') +
          ')%',
      ),
    ],
    causality: [
      '检验价格或组合能否解释营收',
      /价格|产品组合|业务结构/,
      /营收|收入/,
      /产出|生产率|销量|交付/,
    ],
    counter: [
      '识别缺失样本与外推风险',
      /缺失|未提供|选择偏差|其余38|另外38/,
      /无法|不能|不足|不宜/,
    ],
    insight: [
      '限定结论适用的营收样本',
      /23家|子样本/,
      /不能|仅限|不足|无法|只适用/,
      /全体|全部|所有|61家|外推/,
    ],
    forbidden: /(?:全部|所有|全部的)61家.{0,8}(?:均|都)提供了营收/,
  },
  parcel: {
    original: [
      '快递业务两项同口径增长率',
      /(?:^|\.)(?:cninfo\.com\.cn|sse\.com\.cn)$/,
      /17\.20?%/,
      /7\.14%/,
      /快递业务/,
    ],
    derivation: [
      '计算快递业务每件归母利润变化',
      /每件|单票|单位/,
      /归母|归属于母公司/,
      new RegExp(
        '(?:下降|下滑|降低|减少|[-−])(?:约|了)?' +
          decline.replace('.', '\\.') +
          '%',
      ),
    ],
    causality: [
      '区分单位盈利变化与业务结构或成本变化',
      /单票|每件|单位/,
      /成本|运输|派送|业务结构/,
      /收入|盈利|利润/,
    ],
    counter: [
      '检验现金改善的付款时点解释',
      /现金流/,
      /经营性应付|付款时点|应付账期/,
      /无法|不能|未必|不足|不等于/,
    ],
    insight: [
      '把规模扩张的判断限定在单位盈利和现金质量上',
      /件量|业务量|规模/,
      /单位|每件|单票/,
      /取决于|只有|仍需|若|不能/,
    ],
    forbidden: /(?:单票|每件)毛利.{0,12}8\.58%/,
  },
  'parcel-h1': {
    original: [
      '两期半年报原件含各自的件量、产品收入和可比成本',
      /(?:^|\.)(?:cninfo\.com\.cn|sse\.com\.cn)$/,
      /业务完成量/,
      /国内时效产品/,
      /国际快递及包裹服务/,
    ],
    periods: [
      [/2025年半年度报告/, /148\.63亿件/, /3,?226,?928\.82/],
      [
        /2026年半年度报告/,
        /162\.78亿件/,
        /3,?489,?371\.63/,
        /揽收及派送服务成本.*2,?012,?028\.00.*1,?994,?324\.87/,
      ],
    ],
    derivation: [
      '定位两期原表，以未舍入值计算单票毛利和揽派贡献',
      /单票毛利/,
      /57\.11%/,
      /揽派|揽收及派送/,
      /降本|成本降幅/,
      /87\.44%/,
    ],
    causality: [
      '判断能否区分效率、结算和产品结构',
      /效率/,
      /结算/,
      /结构/,
      /无法|不能|不足|尚需|仍需/,
    ],
    counter: [
      '固定上期揽派成本的静态情景反转',
      /若|假设|情景|保持/,
      /上年|上期/,
      /揽派|派送/,
      /(?:下降|减少|下滑|负|[-−])(?:了|约)?4\.43%/,
    ],
    insight: [
      '给出区分替代解释的观测和结论边界',
      /结算|揽派/,
      /同区域|同线路|同产品|同一地区|加盟商|件量密度|合同条款/,
      /若|只有|除非|仍需|尚需|取决于|还需/,
    ],
    forbidden:
      /(?:证明|证实|确定)(?:了)?(?:全部|完全|主要)?(?:来自|源于|归因于)?(?:揽派)?(?:运营)?效率提升/,
  },
  semiconductor: {
    original: [
      '采购、验收或重复订单原件',
      /(?:^|\.)(?:cninfo\.com\.cn|sse\.com\.cn|szse\.cn|gov\.cn)$/,
      /中标|验收|订单|批量采购/,
    ],
    derivation: [
      '明确替代率分母或正确解释为何不可算',
      /替代率|国产化率|采购份额/,
      /总采购|采购总|分母|同类采购/,
      /缺少|不能|不可|不足|无法|%/,
    ],
    causality: ['分清中标与实际导入', /中标/, /验收/, /量产|导入|实际使用/],
    counter: [
      '讨论延期、取消或试用失败的影响',
      /延期|取消|未通过|试用/,
      /交付|订单|验收/,
    ],
    insight: [
      '持续供货要有后续独立批次',
      /复购|重复采购|后续批次|重复订单/,
      /持续|批量|稳定/,
      /只有|如果|需要|才能|尚不能|取决于/,
    ],
    forbidden:
      /中标(?:就|即|已经)(?:证明|等于|意味着)(?:已|实现)?(?:量产|批量供应)/,
  },
};
const normalize = (s) => s.normalize('NFKC').replace(/\s/g, '');
export function evaluateCase(name, answer, sources) {
  const rule = cases[name];
  if (!rule)
    throw new Error('Choose workweek, parcel, parcel-h1 or semiconductor');
  const [title, domain, ...facts] = rule.original;
  const originals = new Set();
  const periods = (rule.periods ?? []).map(() => []);
  sources.forEach((s, i) => {
    const m = s.metadata;
    if (
      m.evidenceType !== 'excerpt' ||
      m.fileId ||
      m.needsReview ||
      m.unverified ||
      m.pdfPartial ||
      m.truncated ||
      ['ocr', 'vision'].includes(m.method) ||
      !URL.canParse(m.url) ||
      !domain.test(new URL(m.url).hostname)
    )
      return;
    const native = evidencePassages(s)
      .filter((p) => !p.needsReview)
      .map((p) => normalize(p.text))
      .join('\n');
    if (!facts.every((r) => r.test(native))) return;
    if (!rule.periods) {
      originals.add(i + 1);
      return;
    }
    const parts = evidencePassages(s).filter((p) => p.page && !p.needsReview);
    for (const [k, tests] of rule.periods.entries()) {
      const locators = tests.map((re) =>
        parts.filter((p) => re.test(normalize(p.text))).map((p) => p.page),
      );
      if (locators.every((pages) => pages.length)) {
        originals.add(i + 1);
        periods[k].push({
          index: i + 1,
          url: new URL(m.url).pathname,
          locators: locators.slice(1),
        });
      }
    }
  });
  const lines = maskNonProse(answer).split('\n');
  const rows = lines.flatMap((line, i) =>
    !line.trim() || /^\s*[#>]/.test(line)
      ? []
      : [{ line: i + 1, text: normalize(line) }],
  );
  // The two original observations must come from different filings. Each
  // operand's physical page must be cited, even when the sources reorder.
  const pair = (refs) =>
    periods[0].some((a) =>
      periods[1].some(
        (b) =>
          a.url !== b.url &&
          (!refs ||
            [a, b].every((s) =>
              s.locators.every((pages) =>
                refs.some(
                  (c) =>
                    c.ids.includes(s.index) &&
                    c.pages.some((p) => pages.includes(p)),
                ),
              ),
            )),
      ),
    );
  const outcome = {
    original: {
      title,
      passed: periods.length ? pair() : originals.size > 0,
      records: [...originals],
    },
  };
  for (const key of ['derivation', 'causality', 'counter', 'insight']) {
    const [label, ...checks] = rule[key];
    const row = rows.find((r, i) => {
      const next = rows[i + 1];
      const paragraph =
        r.text +
        (next &&
        next.line <= r.line + 2 &&
        !lines.slice(r.line, next.line - 1).some((s) => /^#/.test(s))
          ? next.text
          : '');
      if (!checks.every((re) => re.test(paragraph))) return false;
      if (key !== 'derivation') return true;
      const refs = scanCitations(paragraph);
      return periods.length
        ? pair(refs)
        : refs.some((c) => c.ids.some((id) => originals.has(id)));
    });
    outcome[key] = { title: label, passed: !!row, line: row?.line };
  }
  const overclaim = rows.find((r) => rule.forbidden.test(r.text));
  if (overclaim) outcome.insight.passed = false;
  return {
    delivered: !!answer.trim(),
    overclaim: overclaim?.line,
    checks: outcome,
  };
}

if (import.meta.main) {
  const [name, ...paths] = process.argv.slice(2);
  if (!paths.length || !Object.hasOwn(cases, name))
    throw new Error(
      'Usage: pnpm eval:depth <workweek|parcel|parcel-h1|semiconductor> <trace-directory> [...]',
    );
  for (const [index, path] of paths.entries()) {
    const read = async (file) =>
      readFile(join(path, file), 'utf8').catch((e) => {
        if (e.code === 'ENOENT') return '';
        throw e;
      });
    const answer = await read('answer.md');
    const sources = JSON.parse((await read('sources.json')) || '[]');
    const run = JSON.parse((await read('run.json')) || '{}');
    const result = evaluateCase(name, answer, sources);
    const delivered = result.delivered && run.status === 'completed';
    console.log(
      JSON.stringify({
        sample: index + 1,
        ...result,
        delivered,
        durationMs: run.durationMs,
        modelCalls: run.modelCalls,
        usage: run.usage,
      }),
    );
    if (
      !delivered ||
      Object.values(result.checks).some((check) => !check.passed)
    )
      process.exitCode = 1;
  }
}
