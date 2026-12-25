import { bignumber, type BigNumber } from 'mathjs';
import type { Chunk } from '../../types';
import { evidencePassages } from '../../utils/pdfEvidence.ts';
import { webParagraphParts } from './reportWebParagraphs.ts';
import { annualUnitPanel } from './reportAnnualUnits.ts';

// Only two direct, co-scoped observations qualify. A group result or a
// market volume cannot supply a missing business-unit numerator/denominator.
type Pair = {
  owner: string;
  year: string;
  segment: string;
  metric: '收入' | '归母净利润';
  quantity: string;
  volume: string;
  volumeUnit: string;
  volumeRate: string;
  amount: string;
  amountUnit: string;
  amountRate: string;
  quote: string;
  page?: number;
  paragraphs?: number[];
  reported?: boolean;
};

const compact = (s: string) => s.normalize('NFKC').replace(/\s/g, '');
const places = (s: string) => s.split('.')[1]?.length ?? 0;
const scale = (unit: string) =>
  ({ 万亿: 12, 亿: 8, 万: 4, 千: 3 })[unit.slice(0, -1)] ?? 0;
const decimal = /^(?:0|[1-9]\d{0,15})(?:\.\d{1,6})?$/;
const uncertain =
  /预告|预测|预计|估算|快报|未经审计|假设|不可比|口径变更|待核|重述|更正/;

// The national row can be more precise than the text. Require the same
// rate and a unique rounding to the printed precision of the annual total.
function confirms(
  value: string,
  unit: string,
  rate: string,
  printed: RegExpMatchArray,
) {
  const [, , observation, observedUnit, change, percent] = printed;
  if (
    !decimal.test(observation) ||
    !decimal.test(percent) ||
    unit.at(-1) !== observedUnit.at(-1) ||
    !bignumber(rate).eq(bignumber(percent).times(change === '下降' ? -1 : 1))
  )
    return false;
  const converted = bignumber(value).times(
    bignumber(10).pow(scale(unit) - scale(observedUnit)),
  );
  return converted
    .minus(observation)
    .abs()
    .times(2)
    .lt(bignumber(10).pow(-places(observation)));
}

type Paragraph = { paragraph: number; text: string };
function national(rows: Paragraph[]): Pair[] {
  const output: Pair[] = [];
  for (const { text, paragraph } of rows) {
    const lines = text.normalize('NFKC').split('\n');
    for (const [i, line] of lines.entries()) {
      const segment = compact(line).match(
        /^分省([\p{Script=Han}]{2,16}业务)收入(?:和|及)\1量情况表$/u,
      )?.[1];
      if (!segment || !lines[i + 2] || uncertain.test(line)) continue;
      const header = compact(lines[i + 1]).match(
        /^单位\|([\p{L}]+)收入\(([万亿千]?元)\)\|同比增长\(%\)\|\1量\(([万亿千]?[件辆吨部台架套片])\)\|同比增长\(%\)$/u,
      );
      if (!header || header[1] !== segment) continue;
      const [name, amount, amountRate, volume, volumeRate, ...tail] = lines[
        i + 2
      ]
        .trim()
        .split(/\s*\|\s*/);
      if (
        name !== '全国' ||
        tail.length ||
        ![
          amount,
          volume,
          amountRate?.replace(/^-/, ''),
          volumeRate?.replace(/^-/, ''),
        ].every((v) => decimal.test(v))
      )
        continue;
      const [, , amountUnit, volumeUnit] = header;
      // The split table does not state the year. Do not use the title,
      // date of publication, order of sources or a December-only number.
      const corroborated: Pair[] = [];
      for (const release of rows) {
        if (uncertain.test(release.text)) continue;
        const annual = release.text
          .normalize('NFKC')
          .split('\n')
          .filter((s) => !/[\d.]\s+[\d.]|月|季度|半年|[省市县区]内/.test(s))
          .map(compact);
        const read = (metric: string) =>
          annual
            .map((s) =>
              s.match(
                new RegExp(
                  '^((?:19|20)\\d{2})年,(?:[^。]{1,90}。其中,)?' +
                    segment +
                    metric +
                    '(?:累计)?完成([\\d.]+)(万?亿?元|[万亿千]?[件辆吨部台架套片]),同比(增长|下降)([\\d.]+)%。$',
                ),
              ),
            )
            .filter((m) => m !== null);
        const income = read('收入'),
          quantity = read('量');
        if (
          income.length !== 1 ||
          quantity.length !== 1 ||
          income[0][1] !== quantity[0][1] ||
          !confirms(amount, amountUnit, amountRate, income[0]) ||
          !confirms(volume, volumeUnit, volumeRate, quantity[0])
        )
          continue;
        corroborated.push({
          owner: '全国',
          year: quantity[0][1],
          segment,
          metric: '收入',
          quantity: '量',
          volume,
          volumeUnit,
          volumeRate,
          amount,
          amountUnit,
          amountRate,
          paragraphs: [...new Set([release.paragraph, paragraph])],
          quote: lines.slice(i, i + 3).join('\n'),
        });
      }
      if (new Set(corroborated.map((row) => row.year)).size === 1)
        output.push(corroborated[0]);
    }
  }
  return output;
}

// The optional bridge describes the group, not the operating segment.
// Accept only the named segment repeated before the result, within one
// sentence. Never infer it from "其中" or select the first profit in a filing.
function business(
  text: string,
  title: string,
  page?: number,
  paragraph?: number,
): Pair[] {
  if (/[\d.]\s+[\d.]/.test(text)) return [];
  const heading = compact(text.split('\n', 1)[0]);
  const body = compact(text);
  const filing =
    page &&
    heading.match(
      /^([\p{L}·()]{2,30}(?:股份有限公司|有限责任公司|有限公司))((?:19|20)\d{2})年年度报告(?:摘要)?$/u,
    );
  // A press account must name the issuer and report year in the body.
  // The headline can only corroborate that name. Preserve the attribution.
  const media =
    paragraph &&
    body.match(
      /^(?:[\p{Script=Han}]{2,24}讯)?([\p{Script=Han}]{2,14}?)(?:\d{1,2}日(?:晚间)?)?发布((?:19|20)\d{2})年年度报告。/u,
    );
  const anchor = filing || media;
  if (!anchor || (media && !compact(title).startsWith(anchor[1] + ':')))
    return [];
  const [, owner, year] = anchor;
  if (
    uncertain.test(title) ||
    uncertain.test(owner) ||
    (media && uncertain.test(body))
  )
    return [];
  const statement = body
    .slice(anchor[0].length)
    .replace(/^第[一二三四五六七八九十]+节重要事项/, '');
  const match = statement.match(
    /(?:^|[。:])((?:19|20)\d{2})年,?公司实现([\p{Script=Han}]{2,14}业务)((?:完成|销售|交付|运输)?量)([\d.]+)([万亿千]?[件辆吨部台架套片]),同比(增长|下降)([\d.]+)%(?:,超出行业平均增速[\d.]+个百分点)?;(?:实现营业收入[\d.]+[万亿千]?元,同比(?:增长|下降)[\d.]+%;实现归属于母公司股东(?:的)?净利润[\d.]+[万亿千]?元,同比(?:增长|下降)[\d.]+%,其中,)?\2实现(归属于母公司股东(?:的)?净利润|归母净利润|营业收入|收入)([\d.]+)([万亿千]?元),同比(增长|下降)([\d.]+)%。/u,
  );
  if (
    !match ||
    match[1] !== year ||
    (media && match.index !== 0) ||
    statement
      .split(year + '年')
      .filter(
        (part) => part.startsWith('公司实现') || part.startsWith(',公司实现'),
      ).length !== 1
  )
    return [];
  const [
    ,
    ,
    segment,
    quantity,
    volume,
    volumeUnit,
    qChange,
    qRate,
    metric,
    amount,
    amountUnit,
    vChange,
    vRate,
  ] = match;
  if (
    uncertain.test(segment) ||
    ![volume, qRate, amount, vRate].every((v) => decimal.test(v))
  )
    return [];
  const sign = (change: string, rate: string) =>
    change === '下降' ? '-' + rate : rate;
  return [
    {
      owner,
      year,
      segment,
      quantity,
      metric: metric.endsWith('收入') ? '收入' : '归母净利润',
      volume,
      volumeUnit,
      volumeRate: sign(qChange, qRate),
      amount,
      amountUnit,
      amountRate: sign(vChange, vRate),
      ...(page ? { page } : { paragraphs: [paragraph!], reported: true }),
      quote: match[0].replace(/^[。:]/, ''),
    },
  ];
}

function observations(source: Chunk, generic: boolean) {
  const m = source.metadata;
  if (
    m.evidenceType !== 'excerpt' ||
    m.unverified ||
    m.method === 'ocr' ||
    m.method === 'vision' ||
    m.truncated ||
    m.pdfPartial ||
    m.needsReview ||
    m.publicationStatus
  )
    return;
  const parts = evidencePassages(source).filter((p) => !p.needsReview);
  const title = String(m.title ?? '');
  if (uncertain.test(title)) return;
  const pdf = parts.filter((p) => !!p.page);
  if (pdf.length)
    return {
      pairs: generic ? [] : pdf.flatMap((p) => business(p.text, title, p.page)),
      panels: pdf.flatMap((p) =>
        annualUnitPanel(p.text).map((row) => ({
          ...row,
          page: p.page,
          paragraphs: undefined,
        })),
      ),
    };
  if (m.fileId || m.page || !URL.canParse(m.url) || !/^https?:/.test(m.url))
    return;
  const paragraphs = parts.flatMap((p) => webParagraphParts(p.content));
  const official = new URL(m.url).hostname.endsWith('.gov.cn');
  const pairs = generic
    ? []
    : official
      ? national(paragraphs)
      : paragraphs.flatMap((p) =>
          business(p.text, title, undefined, p.paragraph),
        );
  return {
    pairs,
    panels: official
      ? paragraphs.flatMap((p) =>
          annualUnitPanel(p.text).map((row) => ({
            ...row,
            page: undefined,
            paragraphs: [p.paragraph],
          })),
        )
      : [],
  };
}

const signed = (v: BigNumber, precision: number) =>
  (v.gt(0) ? '+' : v.lt(0) ? '−' : '') + v.abs().toFixed(precision);
const factor = (v: BigNumber, precision: number) =>
  '(1 ' + (v.lt(0) ? '−' : '+') + ' ' + v.abs().toFixed(precision) + '%)';

// At constant prior unit result the volume term is gQ. At current
// volume the unit-result term is (1+gQ)*gU = gA-gQ, including interaction.
// Use the reported rates, never reconstruct last year's nominal totals.
function calculation(pair: Pair, ref: string) {
  const {
    volume,
    volumeUnit,
    amount,
    amountUnit,
    metric,
    year,
    owner,
    segment,
  } = pair;
  const q = bignumber(pair.volumeRate),
    a = bignumber(pair.amountRate);
  if (
    q.lte(-100) ||
    a.lte(-100) ||
    !bignumber(amount).gt(0) ||
    !bignumber(volume).gt(0)
  )
    return;
  // With rounded input rates the sign of tiny differences is ambiguous.
  const tolerance = (s: string) =>
    bignumber(0.5).times(bignumber(10).pow(-places(s)));
  const delta = a.minus(q);
  if (
    delta.abs().lte(tolerance(pair.volumeRate).plus(tolerance(pair.amountRate)))
  )
    return;
  const unit = bignumber(amount)
    .div(volume)
    .times(bignumber(10).pow(scale(amountUnit) - scale(volumeUnit)));
  const growth = delta.times(100).div(q.plus(100));
  const show = (v: BigNumber) =>
    v.toSignificantDigits(3).toFixed().replace(/^-/, '−');
  const unitName = '每' + volumeUnit.at(-1);
  const subject = owner + year + '年' + segment;
  const boundary =
    metric === '收入'
      ? '业务结构会影响均值，不能由此认定同类服务调价或企业增利。'
      : '这项算术分解不能识别增利原因，也不代表单' +
        volumeUnit.at(-1) +
        '毛利或全行业表现。';
  const qPlaces = places(pair.volumeRate);
  const aPlaces = places(pair.amountRate);
  const source = pair.reported ? '媒体转述的' : '';
  return (
    `按${source}${subject}数据推算${ref}，${unitName}${metric}约为${show(unit)}元（${amount}${amountUnit} ÷ ${volume}${volumeUnit}），` +
    `同比为 ${factor(a, aPlaces)} ÷ ${factor(q, qPlaces)} − 1 ≈ ${show(growth)}%。` +
    `按所披露的${metric}增速分解，若维持${Number(year) - 1}年${unitName}${metric}，业务量变化对应${signed(q, qPlaces)}个百分点。` +
    `按本年业务量计，单位${metric}变化对应${signed(delta, Math.max(aPlaces, qPlaces))}个百分点。${boundary}`
  );
}

type Pointer = {
  sourceIndex: number;
  sectionIndex?: number;
  page?: number;
  quote: string;
};
export function unitResults(
  sources: Chunk[],
  facts: Pointer[],
  titles: string[],
  cutoff: string,
  generic = false,
) {
  const candidates = sources.flatMap((s, i) => {
    const sourceIndex = i + 1;
    if (!facts.some((f) => f.sourceIndex === sourceIndex)) return [];
    const data = observations(s, generic);
    if (!data) return [];
    return [...data.pairs, ...data.panels].flatMap((pair) => {
      if (
        pair.year + '-12-31' > cutoff ||
        (s.metadata.publishedDate &&
          s.metadata.publishedDate < pair.year + '-12-31')
      )
        return [];
      const { year, segment, owner, page, paragraphs } = pair;
      const panel = 'quotes' in pair;
      const quotes = panel ? pair.quotes : [pair.quote];
      const fact = facts.find(
        (f) =>
          f.sourceIndex === sourceIndex &&
          f.sectionIndex &&
          titles[f.sectionIndex - 1] &&
          f.page === page &&
          quotes.every((q) => compact(f.quote).includes(compact(q))),
      );
      if (!fact?.sectionIndex) return [];
      const ref =
        '[' +
        sourceIndex +
        ']' +
        (page
          ? '（PDF 第 ' + page + ' 页）'
          : '（网页 第 ' + paragraphs!.join('、') + ' 段）');
      const text = panel ? pair.text(ref) : calculation(pair, ref);
      if (!text) return [];
      const measurements = panel
        ? pair.observations
        : [pair.volume + pair.volumeUnit, pair.amount + pair.amountUnit];
      return [
        {
          kind: panel
            ? pair.kind
            : pair.metric === '收入'
              ? ('unitRevenue' as const)
              : ('unitProfit' as const),
          section: titles[fact.sectionIndex - 1],
          sourceIndex,
          segment,
          text,
          ...(page && { page }),
          basis: {
            owner: owner.replace(/(?:股份有限公司|有限责任公司|有限公司)$/, ''),
            year,
            observations: measurements,
            labels: panel
              ? pair.labels
              : [segment + pair.quantity, segment + pair.metric],
            ...(paragraphs && { paragraphs }),
          },
          signature: panel
            ? pair.signature
            : [...measurements, pair.volumeRate, pair.amountRate].join('|'),
        },
      ];
    });
  });
  // A single result per subject/segment. Refuse conflicting disclosures
  // rather than choosing whichever one happened to be retrieved first.
  return candidates
    .filter(
      (c) =>
        !candidates.some(
          (other) =>
            other.kind === c.kind &&
            other.segment === c.segment &&
            other.basis.owner === c.basis.owner &&
            (other.basis.year > c.basis.year ||
              (other.basis.year === c.basis.year &&
                other.signature !== c.signature)),
        ),
    )
    .map(({ signature, ...candidate }) => candidate);
}
