import { claimContext, timeWindow } from './claimContext.ts';
import { replaceCitations, scanCitations } from '../../utils/citations.ts';
import type { evidencePassages } from '../../utils/pdfEvidence.ts';

const month = '(?:1[0-2]|0?[1-9])';
const dated = new RegExp(
  '(?<!\\d)(?:前(' +
    month +
    ')个?月|(?:(' +
    month +
    ')月?[-—–至~])?(' +
    month +
    ')月)(?!\\d+日)',
  'g',
);

// A growth rate following a volume normally inherits the most recent period
// in that sentence, not every other window that appears later in it.
export function statisticalWindow(prefix: string) {
  const last = [...prefix.replace(/\s/g, '').matchAll(dated)].at(-1);
  if (!last) return timeWindow(prefix);
  const [, first, start, end] = last;
  return first
    ? '1-' + Number(first)
    : Number(start ?? end) + '-' + Number(end);
}

export type CategoryRate = {
  product: string;
  measure: string;
  region?: string;
  year?: string;
  window: string;
};

// A monthly release may follow a dated total with “其中，…” and omit the
// repeated measure. Link only adjacent disclosures with matching physical
// units and an explicit subtype of the first product. Never infer a year
// from the page publication date or a separate report title.
export function categoryRatePair(total: string, detail?: string) {
  if (
    !detail?.trimStart().startsWith('其中') ||
    total.indexOf('%') !== total.lastIndexOf('%')
  )
    return;
  const parent = total
    .replace(/\s/g, '')
    .toLowerCase()
    .match(
      /(?:^|[,:])(?:((?:19|20)\d{2})年)?((?:1[-—–至~])?(?:1[0-2]|0?[1-9])月),?(国内市场|国内|我国|全国|全球)?([\p{L}\d·-]{2,24}?)(出货量|销量|产量|交付量)(?:达|为|达到)?(\d+(?:\.\d+)?)([千亿万]?[部台辆件架套吨颗片块]),同比(?:增长|下降|增加|减少)\d+(?:\.\d+)?%。$/u,
    );
  const child = detail
    .replace(/\s/g, '')
    .toLowerCase()
    .match(
      /^其中,?([\p{L}\d·-]{2,32}?)(出货量|销量|产量|交付量)?(?:达|为|达到)?(\d+(?:\.\d+)?)([千亿万]?[部台辆件架套吨颗片块]),同比(?:增长|下降|增加|减少)\d+(?:\.\d+)?%(?=。|,占|$)/u,
    );
  if (!parent || !child) return;
  const [, year, period, region, product, measure, amount, unit] = parent;
  const window = statisticalWindow(period);
  if (
    !window ||
    child[4] !== unit ||
    (child[2] && child[2] !== measure) ||
    child[1] === product ||
    !child[1].endsWith(product) ||
    !Number.isFinite(Number(amount)) ||
    Number(child[3]) > Number(amount)
  )
    return;
  const common = { year, window, region, measure };
  return {
    total: { ...common, product },
    detail: { ...common, product: child[1] },
  };
}

export function matchesCategoryRate(prefix: string, item: CategoryRate) {
  const clause = prefix
    .replace(/[\s*]/g, '')
    .toLowerCase()
    .replace(
      /(?:达|为|达到)?\d+(?:\.\d+)?[千亿万]?[部台辆件架套吨颗片块],(?=同比)/,
      '',
    )
    .split(/[,;|:]/)
    .at(-1)!
    .replace(/^(?:其中|但|而|同期)/, '')
    .replace(/^(?:(?:19|20)\d{2}年)?(?:1[-—–至~])?(?:1[0-2]|0?[1-9])月/, '')
    .match(
      /^(国内市场|国内|我国|全国|全球)?([\p{L}\d·-]{2,32}?)(?:累计|总)?(出货量?|销量|产量|交付量)?(?:同比)?(?:增长|下降|增加|减少)$/u,
    );
  if (!clause || clause[2] !== item.product) return false;
  const region = (value?: string) => (value === '国内市场' ? '国内' : value);
  if (clause[1] && item.region && region(clause[1]) !== region(item.region))
    return false;
  return (
    !clause[3] || item.measure === (clause[3] === '出货' ? '出货量' : clause[3])
  );
}

const decimal = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const split = (line: string) =>
  line.split('|').map((s) => s.replace(/\s/g, ''));
const period = new RegExp('^(?:' + month + '月?[-—–至~])?' + month + '月$');

type Part = ReturnType<typeof evidencePassages>[number];

type AnnualVolume = {
  year: string;
  subject: string;
  metric: string;
  amount: string;
  unit: string;
  rate: string;
};

// A year at the start of a statistical sentence can govern several
// semicolon-separated categories. Require the same explicit metric and
// physical unit on every clause; never carry across a stop or new period.
export function annualVolumeRows(part: Part) {
  const rows: AnnualVolume[] = [];
  if (part.page || part.needsReview || !part.content.startsWith('[网页 第 '))
    return rows;
  for (const sentence of part.text.normalize('NFKC').split(/[。!?\n]/)) {
    const dated = sentence
      .replace(/\s/g, '')
      .match(/^(?:从[\p{L}]{1,14}看,)?((?:19|20)\d{2})年(?:全年)?,?(.+)$/u);
    if (!dated || /年|月|季度|预测|预计|目标|计划/.test(dated[2])) continue;
    const clauses = dated[2].split(';');
    if (clauses.length < 2) continue;
    const group: AnnualVolume[] = [];
    for (const clause of clauses) {
      const m = clause.match(
        /^([\p{L}\d/-]{2,24}?)(业务量|出货量|产量|销量|交付量|运输量)(?:累计)?(?:完成|达到|达|为)?(\d+(?:\.\d+)?)([千亿万]?[台辆件套吨颗片块]),同比(增长|增加|下降|减少)(\d+(?:\.\d+)?)%$/u,
      );
      if (!m) break;
      const [, subject, metric, amount, unit, verb, rate] = m;
      if (
        group.length &&
        (group[0].metric !== metric || group[0].unit !== unit)
      )
        break;
      group.push({
        year: dated[1],
        subject,
        metric,
        amount,
        unit,
        rate: (/下降|减少/.test(verb) ? '-' : '') + rate,
      });
    }
    if (
      group.length === clauses.length &&
      new Set(group.map((r) => r.subject)).size === group.length
    )
      rows.push(...group);
  }
  return rows;
}

// In “X由 A 增至 B，2025年同比增长 C%”, the trailing year is the end
// year. Only disambiguate if both printed levels and the signed rate match
// the same named series. A published rate may use a comparable base.
export function annualVolumeChange(line: string, rows: AnnualVolume[]) {
  if (!rows.length) return;
  const match = replaceCitations(line, () => '')
    .replace(/[\s*]/g, '')
    .match(
      /^(?:按[^,;\d]{2,30}口径,)?([\p{L}\d/-]{2,30}?)(?:由|从)(?:((?:19|20)\d{2})年的?)?(\d+(?:\.\d+)?)([千亿万]?[台辆件套吨颗片块])(增至|升至|降至|减至)(?:((?:19|20)\d{2})年的?)?(\d+(?:\.\d+)?)\4,((?:19|20)\d{2})年同比(增长|增加|下降|减少)(\d+(?:\.\d+)?)%[。.]?$/u,
    );
  if (!match) return;
  const [
    ,
    name,
    start,
    prior,
    unit,
    direction,
    end,
    current,
    year,
    verb,
    rate,
  ] = match;
  if (
    !rows.some(
      (r) => r.unit === unit && (r.amount === prior || r.amount === current),
    )
  )
    return;
  const from = String(Number(year) - 1);
  const falling = /下降|减少/.test(verb);
  const valid =
    (!start || start === from) &&
    (!end || end === year) &&
    falling === /降至|减至/.test(direction) &&
    (falling
      ? Number(prior) > Number(current)
      : Number(current) > Number(prior)) &&
    rows.some(
      (r) =>
        r.year === year &&
        (name === r.subject || name === r.subject + r.metric) &&
        r.amount === current &&
        r.unit === unit &&
        r.rate === (falling ? '-' : '') + rate &&
        rows.some(
          (p) =>
            p.year === from &&
            p.subject === r.subject &&
            p.metric === r.metric &&
            p.amount === prior &&
            p.unit === unit,
        ),
    );
  return { valid, from, year };
}

// The annual review may round its prose to trillions while the table uses
// hundred millions. A rounded sentence can corroborate a printed amount;
// it cannot supply the extra digits. Reject a rounding tie.
function agreesWithAnnualTotal(value: string, rounded: string) {
  const [whole, decimals = ''] = value.split('.');
  const [integer, places = ''] = rounded.split('.');
  if (value.length > 28 || rounded.length > 28) return false;
  const scaled =
    BigInt(whole + decimals) * BigInt('1' + '0'.repeat(places.length));
  const step = BigInt('10000' + '0'.repeat(decimals.length));
  const difference = (scaled - BigInt(integer + places) * step) * BigInt(2);
  return difference > -step && difference < step;
}

// Only the cumulative revenue amount is new evidence. Require an intact
// two-level December table, plus explicit year and month disclosures of the
// same component on that release. Never join a header from another passage.
export function annualRevenueCell(part: Part, parts: Part[]) {
  if (part.page || part.needsReview || !part.content.startsWith('[网页 第 '))
    return;
  const lines = part.text
    .normalize('NFKC')
    .replace(/\s*\|\s*/g, '|')
    .split('\n');
  if (lines.length !== 5 || !/^同表 \[网页 第 \d+ 段\]$/.test(lines[3])) return;
  const industry = lines[0].match(
    /^全国([\p{L}]{2,20}?)(?:发展|运行)情况表$/u,
  )?.[1];
  const heading = split(lines[1]).join('|');
  const labels = split(lines[2]).join('|');
  const [row, unit, a, b, c, d, ...extra] = split(lines[4]);
  const segment = row.match(/^\d{1,2}、([\p{L}]{2,18})$/u)?.[1];
  if (
    !industry ||
    !segment ||
    unit !== '亿元' ||
    extra.length ||
    ![a, b, c, d].every((v) => /^\d+(?:\.\d+)?$/.test(v)) ||
    !/^(?:指标(?:名称)?|项目)\|单位\|12月份?\|(?:比(?:去年|上年)同期|同比)增长\(%\)$/.test(
      heading,
    ) ||
    !/^(?:累计\|当月\|累计\|当月|当月\|累计\|当月\|累计)$/.test(labels)
  )
    return;
  const [value, monthValue, rate, monthRate] = labels.startsWith('累计')
    ? [a, b, c, d]
    : [b, a, d, c];
  const years = new Set<string>();
  let monthly = false;
  for (const p of parts) {
    if (p.page || p.needsReview || !p.content.startsWith('[网页 第 ')) continue;
    for (const line of p.text.normalize('NFKC').split('\n')) {
      const m = line
        .replace(/\s/g, '')
        .match(
          /^((?:19|20)\d\d年|12月份?),([\p{L}]{2,20}?)(?:业务)?收入(?:\([^()]{1,40}\))?(?:累计)?完成[\d.]+万?亿元,同比增长[\d.]+%。其中,([\p{L}]{2,18})收入(累计)?完成(\d+(?:\.\d+)?)(万?亿元),同比增长(\d+(?:\.\d+)?)%。$/u,
        );
      if (!m || m[2] !== industry || m[3] !== segment) continue;
      if (
        m[1].endsWith('年') &&
        m[4] &&
        m[7] === rate &&
        (m[6] === unit ? m[5] === value : agreesWithAnnualTotal(value, m[5]))
      )
        years.add(m[1]);
      else if (
        m[1].startsWith('12月') &&
        !m[4] &&
        m[6] === unit &&
        m[5] === monthValue &&
        m[7] === monthRate
      )
        monthly = true;
    }
  }
  if (monthly && years.size === 1)
    return { segment, value, monthValue, unit, year: [...years][0] };
}

export function matchesAnnualRevenue(
  context: string,
  cell: NonNullable<ReturnType<typeof annualRevenueCell>>,
) {
  const lead = context
    .replace(/[*“”「」]/g, '')
    .split(';')
    .at(-1)!;
  const year = claimContext(lead).year;
  if (!year || year + '年' !== cell.year) return false;
  const local = lead
    .slice(lead.lastIndexOf(cell.year) + cell.year.length)
    .replace(/^,?(?:全国)?/, '');
  if (/当月|\d月|季度|半年|单月/.test(local)) return false;
  // A sentence can repeat the full component after the volume. Keep the
  // second label intact unless both components match the original row.
  const paired = local.match(
    /^([\p{L}]{2,18})量(?:累计)?(?:为|达|完成)?\d+(?:\.\d+)?[千亿万]?[台件辆][、,](\1收入.*)$/u,
  );
  const label = (paired?.[2] ?? local).match(
    /^([\p{L}]{2,18}?)(?:(?:件量|数量|量)(?:行的)?(?:全年)?(?:累计)?(?:值)?(?:为)?[\d.]+[千亿万]?[台件辆][、,](?:业务)?)?收入(?:行的)?(?:全年)?(?:累计)?(?:值|栏)?(?:列示|为|达|完成)?$/u,
  );
  return label?.[1] === cell.segment;
}

// The web extractor records the original line index, not an ordinal among
// the selected excerpts. Only accept a financial summary split immediately
// after a percentage-point row if there is no missing physical line, both
// running titles agree and both printed comparisons independently reconcile.
export function continuedAnnualRate(parts: Part[], i: number) {
  const before = parts[i - 1],
    after = parts[i];
  if (
    !before ||
    before.needsReview ||
    after.needsReview ||
    before.page ||
    after.page
  )
    return;
  const start = (p: Part) =>
    p.content.match(/^\[网页 第 ([1-9]\d{0,7}) 段\]/)?.[1];
  const preceding = before.text.normalize('NFKC').split('\n');
  if (
    !start(before) ||
    Number(start(before)) + preceding.length !== Number(start(after)) ||
    preceding.some((line) => line.length > 650 || /…|^同表 \[网页/.test(line))
  )
    return;
  const lines = after.text.normalize('NFKC').split('\n');
  const compact = (s: string) => s.replace(/\s/g, '');
  const head = preceding.slice(-10).map(compact);
  const unit = head.at(-3)?.match(/^单位:((?:千|万|百万)?元)币种:人民币$/)?.[1];
  if (!unit) return;
  const period = head
    .at(-2)
    ?.match(
      /^主要指标((?:19|20)\d{2})年((?:19|20)\d{2})年本期比上年同期增减\(%\)$/,
    );
  if (!period || Number(period[1]) !== Number(period[2]) + 1) return;
  const title = lines
    .slice(1, 5)
    .map(compact)
    .find((s) => s.endsWith(period[1] + '年年度报告摘要'));
  if (!title || !head.includes(title) || !claimContext(title).issuer) return;
  const previous = preceding
    .at(-1)
    ?.match(
      /^[\p{L}]{2,20}率\(%\)\s+(\d+\.\d\d)\s+(\d+\.\d\d)\s+([+-]?\d+\.\d\d)$/u,
    );
  const printed = lines[0].match(
    /^([\p{L}]{0,16}(?:净利润|收入|利润总额|现金流量净额))\s+([\d,]+\.\d\d)\s+([\d,]+\.\d\d)\s+([+-]?\d+\.\d\d)$/u,
  );
  if (!previous || !printed) return;
  const values = [...previous.slice(1), ...printed.slice(2)];
  if (!values.every((v) => v.length <= 28 && decimal.test(v))) return;
  const [a, b, delta, current, prior, rate] = values.map((v) =>
    BigInt(v.replace(/[,.]/g, '')),
  );
  const gap = ((current - prior) * BigInt(10000) - rate * prior) * BigInt(2);
  if (a - b !== delta || prior <= BigInt(0) || gap <= -prior || gap >= prior)
    return;
  return {
    year: period[1],
    issuer: claimContext(title).issuer,
    metric: printed[1],
    value: printed[4],
    amounts: [
      { year: period[1], value: printed[2] + unit },
      { year: period[2], value: printed[3] + unit },
    ],
  };
}

const tradeHeading =
  /^([\p{L}\d—–~-]{0,32}?)(?:贸易|(?:贸易|进出口)?(?:流向|方向))\|(?:进口|出口)(?:\((?:统计公报|公报)?表(\d+)\))?\|/u;

// In year-by-year comparisons each column names its own flow. A combined
// 进出口 column must never stand in for either direction.
export function annualTradeColumns(headers: string[]) {
  if (!/^(?:期间|年度|年份)$/.test(headers[0])) return;
  const columns = headers.map(
    (header) =>
      header.match(
        /^([\p{L}]{0,24}(?<!进)(?:进口|出口)(?:数量|金额))(?:\([^()]+\))?$/u,
      )?.[1] ?? '',
  );
  if (
    columns.some(Boolean) &&
    headers.every(
      (header, i) =>
        !i ||
        columns[i] ||
        /^(?:来源|(?:\p{L}*产量|进出口(?:数量|金额))(?:\([^()]+\))?)$/u.test(
          header,
        ),
    )
  )
    return columns;
}

const pairedTrade = /^((?:19|20)\d{2}年)(数量|金额)\(([\p{L}]{1,8})\)及同比$/u;

export function pairedTradeHeaders(headers: string[]) {
  return (
    headers.length > 1 &&
    headers[0].endsWith('贸易') &&
    headers.slice(1).every((header) => pairedTrade.test(header))
  );
}

// A report may put the direction in the first cell and each growth rate
// in a separate column. Bind only explicitly named measures. The header
// can supply a year and product, never the row's citations or any values.
export function tradeTableRow(
  headers: string[],
  cells: string[],
  unresolved?: (cell: string) => void,
) {
  const compact = (s: string) => s.replace(/[\s*]/g, '');
  const scope = compact(replaceCitations(headers[0], () => ''));
  if (!tradeHeading.test(scope + '|' + compact(cells[0]) + '|')) return;
  // A comparison can print the year in each header and put the change in
  // parentheses. Keep both claims with that cell's own source and year.
  if (pairedTradeHeaders(headers) && !/\d/.test(scope)) {
    return cells.slice(1).flatMap((cell, i) => {
      const [, year, measure, unit] = headers[i + 1].match(pairedTrade)!;
      const prefix = year + scope + ' | ' + cells[0] + ' | ' + measure;
      const pair = cell
        .replace(/\*\*/g, '')
        .trim()
        .match(
          /^([+-]?[\d,.]+)\s*(?:\(\s*(?:同比\s*)?([+-]?\d+(?:\.\d+)?%)\s*\))?(\s*(?:\[\d+\]\s*)*)$/,
        );
      // Bare numbers are normally ignored in prose. Never let a malformed
      // trade cell or an unknown denomination bypass the numeric check.
      const supported =
        measure === '金额'
          ? /^(?:万亿|亿|百万|万|千)?元$/
          : /^(?:(?:万亿|亿|百万|万|千)个|(?:万亿|亿|百万|万|千)?(?:块|台|吨|片|辆|件|套|颗|架))$/;
      if (!pair || !decimal.test(pair[1]) || !supported.test(unit)) {
        if (/\d/.test(replaceCitations(cell, () => '')))
          unresolved?.(headers[i + 1] + ' | ' + cell);
        return [prefix + cell];
      }
      const [, value, change, source] = pair;
      const rows = [prefix + value + unit + ' ' + source];
      if (change) rows.push(prefix + '同比' + change + ' ' + source);
      return rows;
    });
  }
  const bound = cells.map((cell, i) => {
    if (i === 0) return scope + ' | ' + cell;
    const measure = compact(headers[i]).match(
      /^(数量|(?:人民币)?金额)(同比(?:增长|增减|增速|增长率)?|比上年增长)?(?:\(([^()]+)\))?$/,
    );
    if (!measure || !/^\**[+-]?\d/.test(cell)) return cell;
    if (measure[1] === '人民币金额' && !measure[2]) return cell;
    // Rates use %, never a money unit or percentage points. Preserve the
    // explicit RMB qualifier so a USD observation cannot validate the rate.
    if (
      measure[2] &&
      ((measure[3] && measure[3] !== '%') ||
        !/^\**[+-]?[\d,.]+\s*\\?%/.test(cell))
    ) {
      unresolved?.(headers[i] + ' | ' + cell);
      return cell;
    }
    return measure[1] + (measure[2] ? '同比' : '') + cell;
  });
  // A single trailing citation covers the row. Once individual measures
  // carry citations, no measure may borrow its neighbor's source.
  if (!bound.slice(1, -1).some((cell) => scanCitations(cell).length))
    return [bound.join(' | ')];
  const shared = headers.at(-1) === '来源' ? bound.pop()! : '';
  return bound
    .slice(1)
    .map(
      (cell) =>
        bound[0] +
        ' | ' +
        cell +
        (scanCitations(cell).length ? '' : ' ' + shared),
    );
}

// When a row explicitly names a commodity or table number, a match on the
// same direction and numeric value elsewhere in the bulletin is insufficient.
export function matchesTradeTable(
  context: string,
  segment?: string,
  table?: string,
) {
  const plain = context.replace(/\*/g, '');
  // A prose attribution can identify the exact source table just as a
  // Markdown row does. Keep its commodity intact, including any suffix.
  const cited = plain.match(/公报表(\d+)(?!\d)/);
  if (cited) {
    if (cited[1] !== table) return false;
    const product = plain.match(
      /公报表\d+(?:显示|列示|表明|可见)?[,:]?(?:19|20)\d{2}年(?:全年)?(?:中国|我国|全国)?([\p{L}\d·-]{2,60}?)(?=进口|出口)/u,
    );
    if (product && product[1] !== segment) return false;
  }
  const row = plain.match(tradeHeading);
  if (!row) return true;
  if (row[2] && row[2] !== table) return false;
  const generic =
    /^(?:(?:19|20)\d{2}年|年度|全年|1月?[-—–至~]12月|我国|中国|全国|海关|主要商品)*$/;
  // A commodity name may itself prefix another product (e.g. integrated
  // circuits and the machinery used to manufacture them).
  return (
    generic.test(row[1]) ||
    (!!segment &&
      row[1].endsWith(segment) &&
      generic.test(row[1].slice(0, -segment.length)))
  );
}

// The annual bulletin prints the year and trade direction in the table
// title. A commodity row carries its own physical unit but the currency
// comes from the amount column. Never reuse a unit across these two pairs.
export function annualBulletinCells(part: Part) {
  if (part.page || part.needsReview || !part.content.startsWith('[网页 第 '))
    return [];
  const lines = part.text.normalize('NFKC').replace(/−/g, '-').split('\n');
  if (lines.length !== 4 || !/^同表 \[网页 第 \d+ 段\]$/.test(lines[2]))
    return [];
  const title = lines[0]
    .replace(/\s/g, '')
    .match(
      /^表(\d+)((?:19|20)\d\d)年(?:规模以上工业主要产品产量|主要商品(进口|出口)数量、金额)及其增长速度(?:\[\d+\])?$/,
    );
  if (!title) return [];
  const [, table, year, direction] = title;
  const labels = split(lines[1]);
  const [segment, unit, ...values] = split(lines[3]);
  const expected = direction
    ? [
        '商品名称',
        '单位',
        '数量',
        '比上年增长(%)',
        '金额(亿元)',
        '比上年增长(%)',
      ]
    : ['产品名称', '单位', '产量', '比上年增长(%)'];
  if (
    labels.length !== expected.length ||
    !labels.every((v, i) => v === expected[i]) ||
    !/^[\p{L}\d·-]{2,60}$/u.test(segment) ||
    !/^(?:万亿|亿|百万|万|千)?(?:块|个|台|吨|片|辆|件|套|颗|架)$/.test(unit) ||
    values.length !== labels.length - 2 ||
    !values.every((v) => decimal.test(v))
  )
    return [];
  return values.map((value, i) => ({
    table,
    year,
    window: '1-12',
    segment,
    value,
    change: i % 2 === 1,
    unit: i % 2 ? '%' : i < 2 ? unit : '亿元',
    metric: direction ? direction + (i < 2 ? '数量' : '金额') : 'output',
  }));
}

// Admit only complete, explicitly paired HTML table extracts. Adjacent
// paragraphs, PDF text, OCR, and numeric headers of unknown layout are not
// licenses to assign a unit or date to an otherwise unlabelled cell.
export function statisticalCells(
  part: ReturnType<typeof evidencePassages>[number],
) {
  if (part.page || part.needsReview || !part.content.startsWith('[网页 第 '))
    return [];
  const lines = part.text.normalize('NFKC').replace(/−/g, '-').split('\n');
  if (lines.length < 4 || !/^同表 \[网页 第 \d+ 段\]$/.test(lines.at(-2)!))
    return [];
  const [first, ...dates] = split(lines.at(-4)!);
  const labels = split(lines.at(-3)!);
  const [name, ...values] = split(lines.at(-1)!);
  const row = name.match(/^(?:其中:)?([^()]{2,60})\(([^()]+)\)$/);
  if (
    !row ||
    !/^(指标|项目|品种|名称)$/.test(first) ||
    !dates.length ||
    dates.length > 6 ||
    new Set(dates.map(statisticalWindow)).size !== dates.length ||
    !dates.every((d) => period.test(d)) ||
    labels.length !== 2 * dates.length ||
    values.length !== labels.length ||
    !values.every((v) => decimal.test(v)) ||
    !labels.every((v, i) =>
      i % 2 ? /^同比(?:增长|增减|变化)\(%\)$/.test(v) : v === '绝对量',
    )
  )
    return [];
  const { year } = claimContext(lines.slice(0, -4).join(' '));
  const [, segment, unit] = row;
  return values.map((value, i) => ({
    value,
    unit: i % 2 ? '%' : unit,
    segment,
    year,
    window: statisticalWindow(dates[Math.floor(i / 2)]),
    change: Boolean(i % 2),
  }));
}
