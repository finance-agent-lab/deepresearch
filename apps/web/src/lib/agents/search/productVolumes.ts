import { scanCitations } from '../../utils/citations.ts';

// A dimension can be separated from the rest of the product name by
// multiple soft wraps. Never consume a second dimension, a numeric fragment,
// a new section or another passage to complete a damaged row.
export function wrappedVolumeRow(
  lines: string[],
  start: number,
  quantityUnit: RegExp,
) {
  const compact = (s: string) =>
    s.normalize('NFKC').replace(/−/g, '-').replace(/\s/g, '');
  const size = /^\d+(?:mm|cm|nm|毫米|厘米|纳米|英寸)[\p{L}()]{1,40}$/iu;
  let segment = compact(lines[start]);
  if (!size.test(segment)) return;
  for (let end = start + 1; end < Math.min(lines.length, start + 4); end++) {
    const line = lines[end];
    if (!line || line.includes('|')) return;
    const fields = line.split(/\s+/).map(compact);
    if (fields.length >= 7 && quantityUnit.test(fields.at(-7)!)) {
      segment += fields.slice(0, -7).join('');
      if (!size.test(segment)) return;
      return { end, fields: [segment, ...fields.slice(-7)] };
    }
    if (!/^[\p{L}()]{1,16}$/u.test(compact(line))) return;
    segment += compact(line);
  }
}

const volume =
  /^(销量|销售量|产量|生产量|库存量)(同比(?:增减|增长)?)?(?:\(([^()]+)\))?$/;
const heading = /^(?=[^|]*(?:产品|型号))[^|[\]]*?(?:19|20)\d{2}年[^|[\]]*$/;

// Bind the date in a product table's corner to each row, and the
// denomination and comparison to the specific printed column.
export function volumeTableRows(headers: string[], cells: string[]) {
  if (!heading.test(headers[0])) return;
  const columns = headers
    .slice(1)
    .map((s) => s.replace(/[\s*]/g, '').match(volume));
  if (!columns.length || columns.some((c) => !c)) return;
  const prefix = headers[0] + ' | ' + cells[0] + ' | ';
  const data = cells.slice(1).map((cell, i) => {
    const [, metric, change, unit] = columns[i]!;
    // The PDF page locator remains after removing a citation token. Bind
    // the printed unit before that token, never over an explicit unit.
    if (unit && !change)
      cell = cell.replace(/^(\**[+-]?[\d,.]+)(?=\**\s*\[\d)/, '$1' + unit);
    return cell.startsWith(metric)
      ? cell
      : metric + (change ? '同比' : '') + cell;
  });
  // A lone citation at the end covers the entire row. Individual citations
  // stay with their cells when the report uses more than one.
  return data.slice(0, -1).some((c) => scanCitations(c).length)
    ? data.map((c) => prefix + c)
    : [prefix + data.join(' | ')];
}

export function volumeRowProduct(line: string) {
  const [title, product, metric] = line.split('|', 3);
  if (
    metric &&
    heading.test(title) &&
    /^\s*(?:销量|销售量|产量|生产量|库存量)/.test(metric)
  )
    return product.trim();
}
