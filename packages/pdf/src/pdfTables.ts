import type {
  PDFPageProxy,
  TextContent,
  TextItem,
} from 'pdfjs-dist/types/src/display/api';

// Adapted from pi-agent's document-engine/writing/index.ts (pdfTextRegions)
// and desktop/src/main/writing/pdf-financial-table.ts (column / continuation
// checks). This projection supplements native text, without guessing missing cells.
type Viewport = ReturnType<PDFPageProxy['getViewport']>;
type Box = {
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
};
type Lane = Pick<Box, 'left' | 'right'>;
export type TableContext = {
  page: number;
  headerPage: number;
  columns: Lane[];
  headings: string[];
  unit: string;
  bottom: number;
};

const x = (cell: Lane) => (cell.left + cell.right) / 2;
const y = (box: Box) => (box.top + box.bottom) / 2;
const height = (box: Box) => box.bottom - box.top;
const normalize = (text: string) => text.normalize('NFKC').replace(/\s+/gu, '');
const numeric =
  /^(?:[+−-]?[$€£¥]?\d+(?:,\d{3})*(?:\.\d+)?[%‰]?|\([$€£¥]?\d+(?:,\d{3})*(?:\.\d+)?[%‰]?\))$/u;
const year = /^(?:19|20)\d\d$/;
const isNumber = (box: Box) =>
  box.text.length < 80 &&
  !/\d\s+\d/u.test(box.text) &&
  numeric.test(normalize(box.text));
const isUnit = (text: string) =>
  /^(?:单位|币种|金额单位)\s*[:：]|^\(?(?:amounts?\s+)?in (?:millions?|thousands?|billions?|USD|EUR|CNY)\b/i.test(
    text,
  );

function project(
  item: TextItem,
  content: TextContent,
  viewport: Viewport,
): Box | undefined {
  const text = item.str.trim();
  const style = content.styles?.[item.fontName];
  if (!text || style?.vertical || item.dir === 'rtl') return;
  const [a, b, c, d, tx, ty] = item.transform;
  const [left, baseline] = viewport.convertToViewportPoint(tx, ty);
  const [vx, vy] = viewport.convertToViewportPoint(tx + a, ty + b);
  // Only horizontal runs in the rotated/cropped viewport form a supported grid.
  if (vx <= left || Math.abs(vy - baseline) > (vx - left) * 0.05) return;
  const scale = Math.hypot(viewport.transform[0], viewport.transform[1]);
  const h = Math.hypot(c, d) * scale;
  const top =
    (baseline - h * (Number.isFinite(style?.ascent) ? style.ascent : 0.8)) /
    viewport.height;
  const bottom =
    (baseline - h * (Number.isFinite(style?.descent) ? style.descent : -0.2)) /
    viewport.height;
  const right = (left + item.width * scale) / viewport.width;
  if (!(
    bottom > top &&
    top >= 0 &&
    bottom <= 1 &&
    left >= 0 &&
    right <= 1 &&
    item.width > 0
  ))
    return;
  return { text, left: left / viewport.width, right, top, bottom };
}

function linesOf(content: TextContent, viewport: Viewport) {
  const boxes: Box[] = [];
  for (const item of content.items) {
    if (!('str' in item)) continue;
    const box = project(item, content, viewport);
    if (box) boxes.push(box);
  }
  const lines: Box[][] = [];
  for (const box of boxes.sort((a, b) => y(a) - y(b))) {
    const line = lines.at(-1);
    const first = line?.[0];
    if (
      line &&
      first &&
      Math.min(first.bottom, box.bottom) - Math.max(first.top, box.top) >=
        Math.min(height(first), height(box)) / 2
    )
      line.push(box);
    else lines.push([box]);
  }
  return lines.map((line) => {
    const joined: Box[] = [];
    for (const box of line.sort((a, b) => a.left - b.left)) {
      const prev = joined.at(-1);
      const gap = prev && box.left - prev.right;
      // PDF.js may split one printed cell into font runs, including the sign.
      if (
        prev &&
        gap !== undefined &&
        gap >= -0.001 &&
        gap <= Math.min(height(prev), height(box)) * 0.22
      ) {
        prev.text += box.text;
        prev.right = box.right;
      } else joined.push(box);
    }
    return joined;
  });
}

function dataRow(line: Box[]) {
  // Currency signs in accounting statements are often separate boxes aligned
  // to the left edge of each amount column. Preserve the numeric box's axis.
  const cells = line.flatMap((cell, i) => {
    if (/^[$€£¥]$/u.test(cell.text) && line[i + 1] && isNumber(line[i + 1]))
      return [];
    const prev = line[i - 1];
    if (isNumber(cell) && prev && /^[$€£¥]$/u.test(prev.text))
      return [{ ...cell, text: prev.text + cell.text }];
    return [cell];
  });
  const numbers = cells.filter(isNumber);
  if (numbers.length < 2 || numbers.length > 20) return;
  const largest = Math.max(...numbers.map(height));
  // Small superscript note numbers beside the row label aren't amounts.
  const values = numbers.filter(
    (v) => height(v) >= largest * 0.75 || !/^\(\d+\)$/u.test(normalize(v.text)),
  );
  if (
    values.length < 2 ||
    values.length > 16 ||
    values.every((v) => year.test(normalize(v.text)))
  )
    return;
  const label = cells
    .slice(0, cells.indexOf(values[0]))
    .map((v) => v.text)
    .join(' ')
    .trim();
  if (!/\p{L}/u.test(label) || label.length > 100 || /[。！？；]/u.test(label))
    return;
  // Detached currency marks or parentheses must never turn a negative into a
  // positive amount. An intervening word can also indicate ordinary prose.
  if (
    /[+−(（-]$/u.test(label) ||
    cells.slice(cells.indexOf(values[0])).some((box) => !values.includes(box))
  )
    return;
  if (values.some((cell, i) => i && cell.left <= values[i - 1].right)) return;
  return { label, values };
}

function gapAt(columns: Lane[], i: number) {
  return Math.min(
    i ? x(columns[i]) - x(columns[i - 1]) : Infinity,
    i + 1 < columns.length ? x(columns[i + 1]) - x(columns[i]) : Infinity,
  );
}

function sameColumns(columns: Lane[], values: Box[]) {
  return (
    columns.length === values.length &&
    columns.every(
      (column, i) =>
        Math.min(
          Math.abs(x(column) - x(values[i])),
          Math.abs(column.right - values[i].right),
        ) <= Math.min(0.02, gapAt(columns, i) / 5),
    )
  );
}

function lineText(line: Box[]) {
  return line.map((box) => box.text).join(' ');
}

// Match each header to a physical column. Never zip sparse headers to values
// by array index. A spanning period belongs to all covered date columns.
function localHeadings(lines: Box[][], values: Box[]) {
  // A new caption or denomination starts a new grid. Never let previous
  // sections or the running report title become part of a financial heading.
  const boundary = lines.findLastIndex((line) => {
    const text = lineText(line);
    return (
      isUnit(text) ||
      /(?:年度报告|半年度报告|季度报告|annual report)|^(?:[一二三四五六七八九十]+、|[（(][一二三四五六七八九十]+[）)])/iu.test(
        text,
      )
    );
  });
  lines = lines.slice(boundary + 1);
  const split = lines.findLastIndex((line, index) => {
    const next = lines[index + 1]?.[0] ?? values[0];
    return (
      line.length > 40 ||
      next.top - line[0].bottom > Math.max(0.035, height(next) * 2.5)
    );
  });
  lines = lines.slice(split + 1);
  const parts = values.map(() => [] as string[]);
  // A narrow year printed halfway between two columns can govern both
  // only when a complementary pair of subheadings proves that grouping.
  const sharedYears = new Map<Box, number>();
  const boxes = lines.flat();
  for (const line of lines) {
    const adjusted = line.filter((box) =>
      /^(?:调整|重述)[前后]$/u.test(normalize(box.text)),
    );
    if (adjusted.length % 2) return;
    for (let j = 0; j < adjusted.length; j += 2) {
      const a = adjusted[j],
        b = adjusted[j + 1];
      const i = values.findIndex(
        (v, k) => Math.abs(x(v) - x(a)) < gapAt(values, k) * 0.25,
      );
      if (
        i < 0 ||
        !values[i + 1] ||
        Math.abs(x(values[i + 1]) - x(b)) > gapAt(values, i + 1) * 0.25 ||
        normalize(a.text).slice(0, -1) !== normalize(b.text).slice(0, -1) ||
        normalize(a.text) === normalize(b.text)
      )
        return;
      const middle = (x(a) + x(b)) / 2;
      const candidates = boxes.filter(
        (box) =>
          /^(?:19|20)\d{2}(?:年(?:度|末)?)?$/u.test(normalize(box.text)) &&
          box.bottom <= a.top &&
          a.top - box.bottom < 0.055 &&
          Math.abs(x(box) - middle) < (x(b) - x(a)) * 0.12,
      );
      if (candidates.length !== 1 || sharedYears.has(candidates[0])) return;
      sharedYears.set(candidates[0], i);
    }
  }
  for (const line of lines) {
    if (line.length > 40 || isUnit(lineText(line))) continue;
    const fragments = values.map(() => [] as string[]);
    for (const box of line) {
      const pair = sharedYears.get(box);
      if (pair !== undefined) {
        fragments[pair].push(box.text);
        fragments[pair + 1].push(box.text);
        continue;
      }
      if (
        box.text.length > 70 ||
        (isNumber(box) && !year.test(normalize(box.text)))
      )
        continue;
      const covered = values.flatMap((v, i) => {
        const gap = gapAt(values, i);
        const padding = box.right - box.left > gap ? gap / 3 : 0;
        return box.left - padding <= x(v) && box.right + padding >= x(v)
          ? [i]
          : [];
      });
      if (covered.length > 1) {
        if (
          covered.length < values.length &&
          /\d|期间|季度|年度|月|期|ended|year|months?/iu.test(box.text)
        )
          for (const i of covered) fragments[i].push(box.text);
        continue;
      }
      const lane = values.findIndex(
        (v, i) => Math.abs(x(v) - x(box)) < gapAt(values, i) / 2,
      );
      if (lane >= 0 && box.right - box.left <= gapAt(values, lane))
        fragments[lane].push(box.text);
    }
    if (
      fragments.filter((items) => items.length).length < 2 &&
      !fragments.some((items) => /[%‰（）()]/.test(items.join('')))
    )
      continue;
    fragments.forEach((items, i) => {
      if (items.length) parts[i].push(items.join(' '));
    });
  }
  const headings = parts.map((items) =>
    items.join(' ').replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, ''),
  );
  if (
    headings.some(
      (s) =>
        !/[\p{L}\d]/u.test(s) ||
        s.length > 100 ||
        (s.match(/(?:19|20)\d{2}/gu)?.length ?? 0) > 1,
    ) ||
    new Set(headings.map(normalize)).size !== headings.length
  )
    return;
  return headings;
}

export function financialTableRows(
  content: TextContent,
  viewport: Viewport,
  page: number,
  previous?: TableContext,
): { rows: string[]; continuation?: TableContext } {
  const rows: string[] = [];
  if (content.items.length > 12000 || !viewport.width || !viewport.height)
    return { rows };
  let active: TableContext | undefined;
  let preamble: Box[][] = [];
  let firstRow = true;
  let size = 0;
  for (const line of linesOf(content, viewport)) {
    const text = lineText(line);
    if (line[0].top > 0.9 && /^(?:第\s*)?\d+(?:\s*\/\s*\d+)?\s*页?$/.test(text))
      continue;
    // A wrapped percentage-point change at the far right of Chinese filings
    // may straddle two baselines. Leave that value in the native layer.
    if (
      active &&
      line[0].left > active.columns[active.columns.length - 1].right &&
      /^(?:(?:增加|减少)\d+(?:\.\d+)?个百?|百?分点)$/u.test(normalize(text))
    )
      continue;
    const data = dataRow(line);
    if (!data) {
      preamble.push(line);
      if (preamble.length > 8) {
        preamble.shift();
        firstRow = false;
      }
      active = undefined;
      continue;
    }
    const { label, values } = data;
    const top = values[0].top;
    const bottom = values[0].bottom;
    const near = preamble.filter((l) => top - l[0].bottom <= 0.18);
    const unit =
      preamble
        .filter((l) => top - l[0].bottom <= 0.26)
        .map(lineText)
        .reverse()
        .find((s) => s.length <= 150 && isUnit(s)) ?? '';
    const headings = localHeadings(near, values);
    const canContinue =
      firstRow &&
      previous &&
      previous.page + 1 === page &&
      previous.bottom >= 0.7 &&
      !!previous.unit &&
      top <= 0.31 &&
      sameColumns(previous.columns, values) &&
      preamble.every((l) => {
        const title = normalize(lineText(l));
        return (
          title === normalize(previous.unit) ||
          /^(?:续表|\(续\)|续|continued)$/iu.test(title)
        );
      });

    if (headings) {
      active = {
        page,
        headerPage: page,
        columns: values,
        headings,
        unit,
        bottom,
      };
    } else if (canContinue && previous) {
      active = { ...previous, page, bottom };
    } else if (
      active &&
      sameColumns(active.columns, values) &&
      top - active.bottom <= Math.max(0.065, height(values[0]) * 4)
    ) {
      active.bottom = bottom;
    } else active = undefined;
    preamble = [];
    firstRow = false;
    if (!active) continue;
    const { headerPage, headings: names } = active;
    const row = [
      headerPage === page ? '表格' : '续表 [PDF 第 ' + headerPage + ' 页] 表头',
      active.unit,
      label,
      ...values.map((v, i) => names[i] + '：' + v.text),
    ]
      .filter(Boolean)
      .join(' | ');
    size += row.length;
    if (size > 14000 || rows.length >= 100) return { rows };
    rows.push(row);
  }
  return {
    rows,
    continuation: active && active.bottom >= 0.7 ? active : undefined,
  };
}
