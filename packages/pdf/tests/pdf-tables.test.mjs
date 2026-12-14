import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { financialTableRows } from '../src/pdfTables.ts';

const viewport = {
  width: 1000,
  height: 1000,
  transform: [1, 0, 0, -1, 0, 1000],
  convertToViewportPoint(x, y) {
    return [x, 1000 - y];
  },
};
function box(str, left, top, right = left + 0.09, bottom = top + 0.016) {
  const h = (bottom - top) * 1000;
  return {
    str,
    width: (right - left) * 1000,
    height: h,
    fontName: 'F',
    dir: 'ltr',
    transform: [h, 0, 0, h, left * 1000, (1 - top) * 1000 - h * 0.8],
  };
}
function read(items, page = 1, previous) {
  return financialTableRows(
    { items, styles: { F: { ascent: 0.8, descent: -0.2 } } },
    viewport,
    page,
    previous,
  );
}
const line = (top, label, a, b, shift = 0) => [
  box(label, 0.09, top, 0.29),
  box(a, 0.45 + shift, top),
  box(b, 0.71 + shift, top),
];
const start = read([
  box('单位：万元', 0.68, 0.65, 0.84),
  ...line(0.69, '项目', '2025年', '2024年'),
  ...line(0.73, '销售额', '1,233.40', '900.55'),
  ...line(0.77, '利润', '−3.00', '(2.30)'),
  box('1 / 4', 0.45, 0.96),
]);

test('headers, year, denomination, negative signs and decimal precision stay attached', () => {
  assert.deepEqual(start.rows, [
    '表格 | 单位：万元 | 销售额 | 2025年：1,233.40 | 2024年：900.55',
    '表格 | 单位：万元 | 利润 | 2025年：−3.00 | 2024年：(2.30)',
  ]);
});

test('a continuation needs adjacent pages, a boundary row, aligned columns and compatible units', () => {
  const current = [
    box('续表', 0.12, 0.04),
    ...line(0.1, '应收账款', '85.1', '59.2'),
  ];
  const previous = start.continuation;
  assert.ok(previous);
  assert.deepEqual(read(current, 2, previous).rows, [
    '续表 [PDF 第 1 页] 表头 | 单位：万元 | 应收账款 | 2025年：85.1 | 2024年：59.2',
  ]);
  for (const candidate of [
    read(current, 3, previous),
    read(current, 2, { ...previous, bottom: 0.6 }),
    read(line(0.41, '应收账款', '85.1', '59.2'), 2, previous),
    read(line(0.12, '应收账款', '85.1', '59.2', 0.09), 2, previous),
    read([box('单位：元', 0.6, 0.08), ...current], 2, previous),
    read([box('新的报表', 0.12, 0.05), ...current], 2, previous),
  ])
    assert.deepEqual(candidate.rows, []);
});

test('a local header replaces previous context, notes and ordinary prose interrupt a table', () => {
  const result = read(
    [
      box('单位：亿元', 0.68, 0.04),
      ...line(0.08, '项目', '2023', '2022'),
      ...line(0.12, '新口径', '123', '321'),
      box('目录与说明', 0.19, 0.16),
      ...line(0.21, '无关指标', '99', '98'),
    ],
    2,
    start.continuation,
  );
  assert.deepEqual(result.rows, [
    '表格 | 单位：亿元 | 新口径 | 2023：123 | 2022：321',
  ]);
  assert.deepEqual(
    read([
      box('收入1万元，同比增长30%。', 0.05, 0.15, 0.95),
      ...line(0.18, '无表头', '2', '3'),
    ]).rows,
    [],
  );
  assert.deepEqual(read(Array(12001).fill(box('字', 0.5, 0.5))).rows, []);
});

// Archived geometry from pi-agent/apps/desktop/src/main/writing/fixtures.
function fixture(name) {
  return JSON.parse(
    readFileSync(
      new URL('./fixtures/' + name + '.json', import.meta.url),
      'utf8',
    ),
  );
}
test('Chinese annual report preserves wrapped metrics and does not shift percentages into monetary columns', () => {
  const main = fixture('pdf-financial-table-p27');
  const continued = fixture('pdf-financial-table-p27-continuation');
  const text = main.quote + continued.text;
  const rows = read(
    [...main.cells, ...continued.cells].map(([i, j, ...bounds]) =>
      box(text.slice(i, j), ...bounds),
    ),
    27,
  ).rows;
  const product = rows.find((row) => row.includes('电网智能'));
  assert.ok(product, rows.join('\n'));
  assert.match(product, /单位：元 币种：人民币/);
  assert.match(product, /营业收入：33,422,155,368\.42/);
  assert.match(product, /毛利率\s*（\s*%\s*）：30\.12/);
  assert.match(product, /营业收入比上年增减\s*（\s*%\s*）：15\.73/);
  assert.ok(
    rows.some((row) => row.includes('数能融合') && row.includes('：-0.50')),
    rows.join('\n'),
  );
});
test('different month ranges with the same fiscal year retain their spanning headings', () => {
  const source = fixture('pdf-statement-periods');
  const rows = read(
    source.cells.map(([, l, t, r, b, str]) => box(str, l, t, r, b)),
  ).rows;
  const products = rows.find((row) => row.includes('Products'));
  assert.ok(products, rows.join('\n'));
  assert.match(products, /In millions, except/);
  assert.match(products, /Three Months Ended June 28, 2025：\$66,613/);
  assert.match(products, /Nine Months Ended June 28, 2025：\$233,287/);
});

test('ambiguous headings, missing lanes and detached negatives cannot establish a value', () => {
  const row = line(0.3, '营业利润', '811', '732');
  for (const head of [
    line(0.2, '项目', '2024', '2024'),
    [box('项目', 0.1, 0.2), box('2024年', 0.45, 0.2)],
  ])
    assert.deepEqual(read([...head, ...row]).rows, []);
  const head = line(0.2, '项目', '2024', '2023');
  assert.deepEqual(read([...head, box('−', 0.39, 0.3, 0.4), ...row]).rows, []);
  assert.deepEqual(
    read([...head, ...line(0.3, '营业利润', '8 11', '732')]).rows,
    [],
  );
});

test('right-aligned rows survive a change of numeric width and the page number remains local', () => {
  const data = [
    ...line(0.64, '项目', '2024', '2023'),
    ...line(0.69, '营业利润', '123,456', '45,678'),
    box('总利润', 0.09, 0.73),
    box('1', 0.52, 0.73, 0.54),
    box('2', 0.78, 0.73, 0.8),
  ];
  const statement = read(data, 3);
  assert.equal(statement.rows.length, 2);
  assert.match(statement.rows[1], /总利润 \| 2024：1 \| 2023：2/);
  // A bare carry-over with no verifiable denomination stays in the native text.
  assert.deepEqual(
    read(line(0.12, '营业收入', '35', '42'), 4, statement.continuation).rows,
    [],
  );
});

test('a prior grid cannot leak into paired adjusted financial-year columns', () => {
  const cells = [
    box('持续督导的期间', 0.4, 0.52, 0.52),
    box('2021', 0.55, 0.52, 0.59),
    box('年限制性股票激励计划有效期内', 0.6, 0.52, 0.85),
    box('单位：元', 0.69, 0.615, 0.76),
    box('币种：人民币', 0.78, 0.615, 0.89),
    box('2025年', 0.28, 0.65, 0.32),
    box('2024年', 0.46, 0.64, 0.5),
    box('同比', 0.64, 0.65, 0.68),
    box('2023年', 0.78, 0.64, 0.82),
    box('调整后', 0.4, 0.67, 0.44),
    box('调整前', 0.52, 0.67, 0.56),
    box('调整后', 0.72, 0.67, 0.76),
    box('调整前', 0.84, 0.67, 0.88),
    box('营业收入', 0.1, 0.7, 0.18),
    ...[0.3, 0.42, 0.54, 0.66, 0.74, 0.86].map((x, i) =>
      box(String(100 + i), x - 0.03, 0.7, x + 0.03),
    ),
  ];
  assert.deepEqual(read(cells).rows, [
    '表格 | 单位：元 币种：人民币 | 营业收入 | 2025年：100 | 2024年调整后：101 | 2024年调整前：102 | 同比：103 | 2023年调整后：104 | 2023年调整前：105',
  ]);
  for (const omitted of ['2023年', '调整前']) {
    assert.deepEqual(read(cells.filter((c) => c.str !== omitted)).rows, []);
  }
});

test('page titles do not contaminate multi-line quarter labels, even with no denomination', () => {
  const cols = [0.37, 0.52, 0.67, 0.82];
  const cells = [
    box('企业股份有限公司', 0.37, 0.052, 0.55),
    box('2025', 0.555, 0.052, 0.59),
    box('年年度报告', 0.6, 0.052, 0.66),
    ...cols.map((x, i) =>
      box('第' + '一二三四'[i] + '季度', x - 0.03, 0.19, x + 0.03),
    ),
    ...cols.map((x, i) =>
      box(
        '（' + (3 * i + 1) + '-' + (3 * i + 3) + '月份）',
        x - 0.05,
        0.21,
        x + 0.05,
      ),
    ),
    box('营业收入', 0.14, 0.235, 0.24),
    ...cols.map((x, i) => box(String(52 + i), x - 0.06, 0.235, x + 0.06)),
  ];
  assert.deepEqual(read(cells).rows, [
    '表格 | 营业收入 | 第一季度 （1-3月份）：52 | 第二季度 （4-6月份）：53 | 第三季度 （7-9月份）：54 | 第四季度 （10-12月份）：55',
  ]);
});
