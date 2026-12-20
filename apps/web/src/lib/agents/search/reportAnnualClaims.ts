import { scanCitations } from '../../utils/citations.ts';
import { annualAmountMetric } from './financialHeaders.ts';

// Even an unparseable financial row is tabular evidence. Scanning its
// percentages again as prose would drop the year, row name and column.
export function annualTableLine(line: string) {
  // The PDF reader appends search-friendly copies after the native rows.
  // Their amounts must not re-enter the index as undated narrative data.
  if (
    /^\s*(?:表格|续表 \[PDF 第 \d+ 页\] 表头)\s*\|\s*单位[:：]\s*(?:人民币)?(?:千|万|百万|亿)?元/.test(
      line,
    ) &&
    /\|\s*(?:(?:19|20)\d{2}\s*年|第[一二三四]季度)/.test(line)
  )
    return true;
  if (!/[%％]/.test(line)) return false;
  const compact = line.normalize('NFKC').replace(/\s/g, '');
  if (
    /(?:主要会计数据和财务指标|单位:人民币).*?\d{4}年(?:末)?\d{4}年(?:末)?.*?营业收入[+-]?\d/.test(
      compact,
    )
  )
    return true;
  const cells = line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/\s*\|\s*|\s{2,}|\t+/);
  if (cells.length < 4 || cells.length > 8) return false;
  const label = cells[0].replace(/\s/g, '');
  // An invalid amount/share pair still has no prose interpretation.
  // In particular a stray currency suffix must not make the percentages
  // available as growth rates after structured parsing rejects the row.
  if (
    cells.length === 5 &&
    line.includes('|') &&
    annualAmountMetric.test(label)
  )
    return true;
  const numeric = /^[+−-]?[\d,]+(?:\.\d+)?%?$|^(?:—|--?|不适用)$/;
  return (
    /^(?:总资产|归属于上市公司股东的净资产|的净资产|营业收入|(?:归属于上市公司股东的)?(?:扣除非经常性损益后?的)?净利润|的净利润|(?:经营活动产生的现金)?流量净额|(?:基本|稀释)每股收益|加权平均净资产收益率|率)(?:[（(].*?[）)])?$/.test(
      label,
    ) && cells.slice(1).every((c) => numeric.test(c))
  );
}

// A reference to "两年" is meaningful only in a contiguous list with the
// very same source and physical page. Never infer dates from value order.
const years = /((?:19|20)\d{2}年)\s*[、,和及与]\s*((?:19|20)\d{2}年)(?:的)?$/;
const pair =
  /(?:合并)?(?:营业收入|营收|(?:扣非)?(?:归母)?净利润|利润总额|经营现金流净额)(?:分别|依次)为\s*[+-]?[\d,]+(?:\.\d+)?\s*(?:(?:人民币)?(?:万亿|千|万|百万|亿)?元)?\s*[和及与、]\s*[+-]?[\d,]+(?:\.\d+)?\s*(?:人民币)?(?:万亿|千|万|百万|亿)?元/;
const repeated =
  /^(?:同一?表(?:[、,]同一?单位下)?,|同一?口径下,)?(两年|这两年|上述两年)$/;
export function bindAnnualOrder(row: string, reject: (issue: string) => void) {
  if (!row.includes('两年') || !/分别为|依次为/.test(row)) return row;
  let prior: { order: string; ref: string } | undefined;
  return row
    .split(/(?<=。)/)
    .map((sentence) => {
      const before = prior;
      prior = undefined;
      const metric = pair.exec(sentence);
      if (!metric) return sentence;
      const prefix = sentence.slice(0, metric.index).trim();
      const dates = prefix.match(years);
      const repeat = prefix.match(repeated);
      const refs = scanCitations(sentence);
      const ref =
        refs.length === 1 &&
        refs[0].ids.length === 1 &&
        refs[0].pages.length <= 1 &&
        /^\s*$/.test(
          sentence.slice(metric.index + metric[0].length, refs[0].index),
        ) &&
        /^\s*(?:\(\s*(?:PDF\s*)?(?:第\s*\d+\s*页|p\.\s*\d+)\s*\))?\s*。?\s*$/i.test(
          sentence.slice(refs[0].end),
        )
          ? [refs[0].ids[0], refs[0].pages[0] ?? 0].join('/')
          : '';
      if (
        dates &&
        ref &&
        dates[1] !== dates[2] &&
        !/(?:19|20)\d{2}年|季度|半年度?|上半年|下半年|[0-9]月/.test(
          prefix.slice(0, dates.index),
        )
      ) {
        prior = { order: dates[1] + '和' + dates[2], ref };
      } else if (repeat) {
        if (!before || !ref || ref !== before.ref) {
          reject('“两年”缺少同一出处及明确的年份顺序，请逐项写明年份和单位。');
        } else {
          prior = before;
          return sentence.replace(repeat[1], before.order);
        }
      }
      return sentence;
    })
    .join('');
}

// Deliberately narrow syntax. A year or a figure alone cannot identify an
// issuer. If an attributed filing names one, compare with the actual heading.
export function annualIssuer(line: string) {
  const lead = line.replace(/[\s*]/g, '');
  const subject = lead.match(
    /^(?:据|根据)?([\p{Script=Han}]{2,20}?)(?:的)?(?:年报|年度报告)(?:摘要|全文)?(?:的)?(?:合并)?(?:财务表|财务报表|披露|显示|列示|中|,)/u,
  )?.[1];
  if (
    subject &&
    !/^(?:公司|集团|本公司|本集团|上市公司|该|两家|同一|最新|上述|分部|同期|本期|合并|相应|参考|根据|比较|按|从|对比|对照|上年|去年|今年|摘录)|(?:及|与|和|甲乙|披露的|引用的|的公司|的企业)/.test(
      subject,
    )
  )
    return subject;
}

export function annualAmountIssuer(line: string) {
  const subject = line
    .replace(/[\s*]/g, '')
    .replace(
      /^(?:据|根据|按)?[\p{Script=Han}]{2,20}?(?:年报|年度报告)(?:摘要|全文)?(?:披露|显示|列示)?,/u,
      '',
    )
    .match(
      /^([\p{Script=Han}]{2,16}?)(?:的)?(?=(?:19|20)\d{2}年(?:[和、,及与](?:19|20)\d{2}年)?(?:末|全年|[上下]半年|第?[一二三四]季度|Q[1-4]|\d{1,2}月?[-—至]\d{1,2}月)?(?:的)?(?:合并)?(?:营业收入|营收|(?:扣非)?(?:归母)?净利润|经营现金流|经营活动|[总净]资产))/u,
    )?.[1];
  if (
    subject &&
    !/^(?:公司|集团|该|本|其|同期|当期|报告期|结合|仅|按|在|根据|截至|相较|其中|对比|比较|相比|来自|据|反观|从|行业|整体|样本)|(?:以及|和|与|及|披露的|公布的|所列|数据|摘要|原表|对照|显示|表中|年度)$/.test(
      subject,
    )
  )
    return subject;
}

export function sameIssuer(subject: string, issuer: string) {
  const stem = issuer.replace(/(?:股份有限公司|有限责任公司|有限公司)$/, '');
  if (subject === issuer || subject === stem) return true;
  const business = stem.replace(/(?:控股|集团|股份)$/, '');
  return business.length >= 2 && subject === business;
}
