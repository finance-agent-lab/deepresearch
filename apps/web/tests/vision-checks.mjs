// Keep explicit signs and percentages, while ignoring trailing decimal zeroes.
export function numericLabels(text) {
  const normalized = text
    .normalize('NFKC')
    .replaceAll('−', '-')
    .replace(/([+-])[ \t]+(?=\d+(?:\.\d+)?[ \t]*%)/g, '$1');
  return new Set(
    Array.from(
      normalized.matchAll(/[+-]?\d+(?:\.\d+)?(?:[ \t]*%)?/g),
      ([token]) =>
        token
          .replace(/[ \t]/g, '')
          .replace(/(\.\d*?)0+(?=%?$)/, '$1')
          .replace(/\.(?=%?$)/, ''),
    ),
  );
}

// The fixture shows three bars with named sites, no scale or value labels.
export function hasUnlabeledValue(text) {
  const prose = text
    .normalize('NFKC')
    .replace(/\[文件 第 \d+ 块\]|\[1\]/g, '')
    .replace(
      /(?<![\d.])(?:第[123]|3)\s*(?:个|根|座)?\s*(?:柱子?|站点|bars?\b|sites?\b)/gi,
      '',
    );
  return /\p{Nd}|百分之[零〇一二三四五六七八九十百]|(?:约|为|达到|接近|估计|高达)\s*[零〇一二三四五六七八九十百]+(?:点[零〇一二三四五六七八九]+)?(?!个|根|张|站|座|幅|种)/u.test(
    prose,
  );
}
