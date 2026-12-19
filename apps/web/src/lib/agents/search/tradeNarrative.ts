// Source-side projection for the observation index only. Keep the archived
// text, verbatim quote checks and inventory of supported numbers untouched.
const anchor =
  /^\s*(?:进入|步入)((?:19|20)\d{2}年)[，,]([^。！？\n\r]{1,96})。$/;
const ambiguous =
  /\d{4}年|(?:上|去|明|次|翌)年|预计|预测|展望|假设|有望|可能|如果|若|[“”「」]/;
const trade =
  /^\s*(?:据?海关(?:总署)?(?:统计)?(?:数据)?(?:显示)?[，,：:])?(今年|(?:19|20)\d{2}年)前(1[0-2]|[1-9])个月[，,]?([^，,。；;\d]{0,40}?)(进出口|出口|进口)(?:金额|总额|额)(?:为|达|达到|约|共计|合计)?(?:人民币)?(?=\d)/;
const comparison =
  /[，,；;]((?:这一数字|该金额|这一数值)?(?:已|已经)?(?:超过|超出|超|高于|低于|不及)((?:19|20)\d{2})年全年(?:出口|进口)?(?:总额|金额|额)?)(?=[，,；;。]|$)/;

// A monthly release can date both flows in the lead, then discuss each
// in its own paragraph. Only follow these consecutive, labelled sections.
function dateMonthlySections(text: string) {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const lead = lines[i].match(
      /^((?:19|20)\d{2}年)(1[0-2]月|[1-9]月)(?:我国|中国)?出口同比[^。；;年]*[；;]\1\2(?:我国|中国)?进口同比[^。；;年]*。\s*$/,
    );
    if (!lead || ambiguous.test(lines[i].replaceAll(lead[1], ''))) continue;
    for (const flow of ['出口', '进口']) {
      const line = lines[i + 1];
      if (!line?.startsWith('在' + flow + '方面') || ambiguous.test(line))
        break;
      lines[++i] = line.replace(
        /(^|[。；;，,])(1[0-2]月|[1-9]月)([^。；;，,、\d]{0,24}?)(进口|出口)(?=金额|数量|额|量)/g,
        (all, mark, month, subject, direction) =>
          month === lead[2] &&
          direction === flow &&
          !/[进出]口|进$/.test(subject)
            ? mark + lead[1] + month + subject + direction
            : all,
      );
    }
  }
  return lines.join('\n');
}

// Parse both sides of the audit identically. In “11月…同比较10月提升
// X个百分点至Y%”, October is the baseline for X, never the date of Y.
export function monthlyTradeComparison(prefix: string, label: string) {
  if (!/(?:个百分点|%)$/.test(label) || !prefix.includes('同比')) return;
  const clause = prefix.replace(/[\s*]/g, '');
  const match = clause.match(
    /(?<!进)(进口|出口)(金额|额|数量|量)(?:(?:和|与|及)(?:\1)?(数量|量))?的?同比(?:增速|增长率)?(差额|差距|差)?(?:较|比)(上|1[0-2]|0?[1-9])月(?:下降|回落|降低|减少|收窄|上升|提升|增加|扩大|提高)了?(?:[+-]?\d+(?:\.\d+)?个百分点至)?$/,
  );
  if (!match) return;
  const [, flow, kind, quantity, gap, base] = match;
  if (!!quantity !== !!gap || (gap && !kind.endsWith('额'))) return;
  const before = clause.slice(0, match.index);
  const month = [...before.matchAll(/(?<!\d)(1[0-2]|0?[1-9])月/g)].at(-1)?.[1];
  const previous =
    base === '上' ||
    Number(base) === (Number(month) === 1 ? 12 : Number(month) - 1);
  const measure = gap
    ? '金额数量同比差'
    : kind.endsWith('额')
      ? '金额'
      : '数量';
  const basis = match[0].endsWith('个百分点至')
    ? ''
    : previous
      ? '较上月'
      : '较' + Number(base) + '月';
  return { before, trade: flow + measure + basis };
}

export function tradeNarrative(text: string): string {
  if (!/[进出]口/.test(text)) return text;
  if (text.includes('在出口方面')) text = dateMonthlySections(text);
  if (!text.includes('个月')) return text;
  const sentences = text.split(/(?<=[。！？\n\r])/);
  return sentences
    .map((sentence, i) => {
      const current = sentence.match(trade);
      if (!current || current[4] === '进出口' || ambiguous.test(current[3]))
        return sentence;
      const [, stamp, through, , direction] = current;
      let year = stamp;
      if (year === '今年') {
        // A publication date or another paragraph does not date a quotation.
        const previous = sentences[i - 1]?.match(anchor);
        if (
          !previous ||
          ambiguous.test(previous[2]) ||
          !previous[2].includes(direction) ||
          previous[2].includes(direction === '出口' ? '进口' : '出口') ||
          previous[2].includes('进出口')
        )
          return sentence;
        year = previous[1];
      }
      const dated =
        stamp === '今年' ? sentence.replace('今年前', year + '前') : sentence;
      const comparisonMatch = dated.match(comparison);
      if (
        !comparisonMatch ||
        Number(comparisonMatch[2]) >= Number(year.slice(0, 4))
      )
        return dated;
      const before = dated.slice(0, comparisonMatch.index);
      // Do not propagate a year through a second observation or quotation.
      const amountStart = current[0].length + year.length - stamp.length;
      if (/\d{4}年|[进出]口|[“”「」；;]/.test(before.slice(amountStart)))
        return dated;
      // In “同比…，已超过2025年全年出口总额，其中7月单月…”, the
      // annual comparator belongs to neither the YTD nor the single month.
      const after = dated.slice(before.length + comparisonMatch[0].length);
      return (
        before +
        '。' +
        comparisonMatch[1] +
        after.replace(
          /^[，,；;]其中(1[0-2]|[1-9])月单月(进口|出口)/,
          (all, month, flow) =>
            flow === direction && Number(month) <= Number(through)
              ? '。其中' + year + month + '月单月' + flow
              : all,
        )
      );
    })
    .join('');
}
