// Only compare explicit scopes. A missing qualifier in an excerpt is unknown,
// not grounds to infer a different issuer or reporting period.
const period =
  /(?<!\d)(?:19|20)\d{2}(?!\d|[.,]\d|\s*(?:千|万|亿|百万|元|%|台|辆|件|吨|座|家|户|个|人|颗|片|套|块|架))/g;
const windows: [RegExp, string][] = [
  [/全年|全年度|(?<!半)年度报告|(?<!半)年报(?!告)|\bFY\b/i, '1-12'],
  [/上半年|前六个月|半年报|半年度|H1(?!\d)/i, '1-6'],
  [/下半年|后六个月|H2(?!\d)/i, '7-12'],
  [/前三季度|前三季|前九个月/, '1-9'],
  [/第一季度|一季度|Q1(?!\d)/i, '1-3'],
  [/第二季度|二季度|Q2(?!\d)/i, '4-6'],
  [/(?<!前)(?:第三季度|三季度)|Q3(?!\d)/i, '7-9'],
  [/第四季度|四季度|Q4(?!\d)/i, '10-12'],
];

function single(items: Iterable<string>) {
  const unique = new Set(items);
  if (unique.size === 1) return [...unique][0];
}

export function timeWindow(text: string) {
  const compact = text.replace(/\s/g, '');
  const ranges = windows
    .filter(([re]) => re.test(compact))
    .map(([, range]) => range);
  for (const [, end] of compact.matchAll(/前(1[0-2]|0?[1-9])个月/g))
    ranges.push('1-' + Number(end));
  for (const [, start, end] of compact.matchAll(
    /(?<!\d)(1[0-2]|0?[1-9])月?[-—–至~](1[0-2]|0?[1-9])月/g,
  ))
    ranges.push(Number(start) + '-' + Number(end));
  return single(ranges);
}

function issuer(text: string) {
  // Avoid resolving abbreviations and ordinary descriptions ("上市公司").
  const names = text.match(
    /(?:[甲乙丙丁戊己庚辛壬癸]|[A-Z]{1,6})公司|[\p{Script=Han}A-Za-z0-9]{2,30}?(?:股份有限公司|有限责任公司|有限公司)/gu,
  );
  if (!names) return;
  return single(
    names.map((name) =>
      name
        .replace(/^.*(?:19|20)\d{2}年(?:度|上半年|下半年)?/, '')
        .replace(
          /^(?:据|来源于?|根据|其中|来自|由|公司名称为?|研究显示|报告显示|年报显示)/,
          '',
        ),
    ),
  );
}

export type ClaimContext = {
  year?: string;
  window?: string;
  issuer?: string;
  metric?: string;
  segment?: string;
};

export function claimContext(text: string): ClaimContext {
  return {
    year: single(text.match(period) ?? []),
    window: timeWindow(text),
    issuer: issuer(text),
  };
}

// A local subject overrides a sentence with multiple subjects, but only
// within its own clause. No cross-sentence inheritance or guessed aliases.
export function localScope(scope: ClaimContext, prefix?: string) {
  if (!prefix) return scope;
  const clause = claimContext(prefix.split(/[,;、]/).at(-1)!);
  return {
    year: clause.year ?? scope.year,
    window: clause.window ?? scope.window,
    issuer: clause.issuer ?? scope.issuer,
  };
}

export function financialWindow(label: string, period?: string) {
  if (/^(?:19|20)\d{2}(?:年(?:度)?)?$/.test(period || label)) return '1-12';
  return timeWindow(period || label);
}

export function compatibleScope(claim: ClaimContext, source: ClaimContext) {
  return (
    (!claim.year || !source.year || claim.year === source.year) &&
    (!claim.window || !source.window || claim.window === source.window) &&
    (!claim.issuer || !source.issuer || claim.issuer === source.issuer)
  );
}

// An amount in a tender can be a bidder qualification, spending ceiling,
// award, contract, recognized revenue or cash. Keep those stages separate.
export function commercialMetric(prefix: string) {
  const label = prefix
    .replace(/\s/g, '')
    .replace(
      /(?:为|达|(?<!签)约|:|不低于|不少于|不小于|合计|达到|共计|至少|超过)+$/,
      '',
    );
  if (
    /(?:资格|投标|资质|业绩)(?:要求|条件|门槛)[^。;,、|]{0,60}$|门槛$|(?:过往|既往|历史|单份)合同(?:金额)?$/.test(
      label,
    )
  )
    return 'qualification';
  if (
    /(?:预算(?:金额)?|最高限价|控制价|限价|合同估算价|估算合同价)$/.test(label)
  )
    return 'ceiling';
  if (/(?:回款|收款|到账|收到款项|收回款项)(?:金额|额)?$/.test(label))
    return 'collection';
  if (/(?:中标|成交)(?:价格?|金额|额|总价|合同额)?$/.test(label))
    return 'award';
  if (/(?:签约|签订合同|合同)(?:价格?|金额|额|总价)?$/.test(label))
    return 'contract';
  if (/(?:确认收入|确认营收|已确认的收入)$/.test(label)) return 'sales';
}
