import test from 'node:test';
import assert from 'node:assert/strict';
import { createNumberAudit } from '../src/lib/agents/search/reportAudit.ts';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';

const note = [
  '[PDF 第 42 页]',
  '示例交通股份有限公司',
  '2025   年度财务报表附注',
  '(除特别注明外，金额单位为人民币千元)',
  '七   分部信息(续)',
  '- 33 -',
  '(b)   2024   年度及   2024   年   12   月   31   日分部信息列示如下：',
  '公路分部   水运分部   未分配部分   分部间抵销   合计',
  '对外交易收入   10,500   6,850   120   -   17,470',
  '分部间交易收入   900   750   50   (1,700)   -',
  '营业成本   9,800   7,900   110   (1,700)   16,110',
  '利润/(亏损)总额   1,600   (300)   60   10   1,370',
  '所得税费用/(贷项)   400   (75)   15   0   340',
  '净利润/(亏损)   1,200   (225)   45   10   1,030',
].join('\n');
const source = (content, meta) => ({
  content,
  metadata: { evidenceType: 'excerpt', ...meta },
});
const cells = (text, meta) =>
  financialCells(source(text, meta), 'audit').filter((c) => c.segmentNote);

test('annual notes bind the observation year to named columns and keep negative profits', () => {
  assert.deepEqual(
    cells(note).map((c) => [c.segment, c.metric, c.value, c.year]),
    [
      ['公路分部', '对外交易收入', '10,500', '2024'],
      ['水运分部', '对外交易收入', '6,850', '2024'],
      ['公路分部', '净利润', '1,200', '2024'],
      ['水运分部', '净利润', '-225', '2024'],
    ],
  );
  assert.equal(
    cells(note.replace('(b)', '(a)').replaceAll('2024', '2025')).length,
    4,
  );
  assert.deepEqual(financialCells(source(note)), []);
  const audit = createNumberAudit([source(note)], '业务分部', true);
  const line = '示例交通2024年水运分部净利润为-225千元[1]（PDF 第 42 页）。';
  assert.deepEqual(audit(line), []);
  assert.deepEqual(
    audit(
      '示例交通公路分部2024年对外交易收入为10,500千元[1]（PDF 第 42 页）。',
    ),
    [],
  );
  for (const wrong of [
    line.replace('2024', '2025'),
    line.replace('示例交通', '无关企业'),
    line.replace('水运', '公路'),
    line.replace('水运分部', '集团'),
    line.replace('净利润', '归母净利润'),
    line.replace('-225', '225'),
    line.replace('千元', '万元'),
    line.replace('42', '41'),
    line.replace('净利润', '对外交易收入'),
  ])
    assert.ok(audit(wrong).length, wrong);
});

test('missing or shifted columns, mismatched totals, split boundaries and provisional notes cannot license a segment amount', () => {
  for (const damaged of [
    note.replace('2024', '2025'),
    note.replace('2025', '2026'),
    note.replace('人民币', '美元'),
    note.replace('水运分部', '公路分部'),
    note.replace('分部间抵销', '未分配部分'),
    note.replace('对外交易收入', '金额'),
    note.replace('10,500', '10,501'),
    note.replace('10,500', '10,5 00'),
    note.replace('1,200   (225)', '(225)   1,200'),
    note.replace('(1,700)', '1,700'),
    note.replace('净利润/(亏损)', '[PDF 第 43 页]\n净利润/(亏损)'),
    note.replace('分部间交易收入', '[OCR 待核]\n分部间交易收入'),
    note.replace('   -   17,470', '   17,470'),
    note.replace('   45   10', '   -   10'),
    note.slice(0, note.lastIndexOf('\n')),
  ])
    assert.deepEqual(cells(damaged), []);
  for (const meta of [
    { method: 'vision' },
    { method: 'ocr' },
    { unverified: true },
    { pdfPartial: true },
    { truncated: true },
  ])
    assert.deepEqual(cells(note, meta), []);
});

test('a filing attribution can precede a statement, without bypassing owner and scope checks', () => {
  const audit = createNumberAudit([source(note)], '分部', true);
  const body = '示例交通2024年水运分部净利润为-225千元[1]（PDF 第 42 页）。';
  for (const prefix of [
    '根据年报，',
    '据年报，',
    '按年度报告披露，',
    '根据示例交通年度报告，',
    '示例交通年报显示，',
  ]) {
    assert.deepEqual(audit(prefix + body), [], prefix);
    assert.ok(
      audit(prefix + body.replace('示例交通', '其他公司')).length,
      prefix,
    );
  }
  for (const prefix of [
    '根据其他企业年报，',
    '根据其他公司公报，',
    '据半年报，',
    '估算，',
    '据年报，合并口径',
  ])
    assert.ok(audit(prefix + body).length, prefix);
});

test('only a complete native note outside all excluded pages can survive a partially scanned report', () => {
  const partial = { pdfPartial: true, pdfExcludedPages: [1, 2, 3] };
  assert.equal(cells(note, partial).length, 4);
  for (const pdfExcludedPages of [
    [],
    [1, 42],
    [-1],
    [0],
    [null],
    ['42'],
    null,
    undefined,
  ]) {
    assert.deepEqual(cells(note, { ...partial, pdfExcludedPages }), []);
  }
  for (const extra of [
    { truncated: true },
    { method: 'ocr' },
    { unverified: true },
  ])
    assert.deepEqual(cells(note, { ...partial, ...extra }), []);
});

// The row total survives a swap. The two prior figures alone do not prove
// a displacement. Require corroborating, severe anomalies on that column.
test('withhold a strongly ambiguous revenue pair without guessing a repair or suppressing the profits', () => {
  const prior = note.replace('10,500   6,850', '15,500   1,850');
  const current = prior
    .replace('42 页', '41 页')
    .replace('(b)', '(a)')
    .replaceAll('2024', '2025');
  const swapped = current.replace('15,500   1,850', '1,850   15,500');
  const both = (first, second = prior) => [first, second].join('\n\n');
  assert.equal(cells(both(current)).length, 8);
  const remaining = cells(both(swapped));
  assert.equal(remaining.length, 6);
  assert.ok(remaining.every((c) => c.year === '2024' || c.metric === '净利润'));
  const audit = createNumberAudit([source(both(swapped))], '分部', true);
  for (const amount of ['1,850', '15,500'])
    assert.ok(
      audit(
        '示例交通2025年公路分部对外交易收入为' +
          amount +
          '千元[1]（PDF 第 41 页）。',
      ).length,
    );
  assert.equal(
    cells(both(swapped.replace('9,800', '4,800').replace('16,110', '11,110')))
      .length,
    8,
  );
  assert.equal(
    cells(both(swapped, prior.replace('示例交通', '其他运输'))).length,
    8,
  );
  assert.equal(cells(both(swapped, prior.replace('42 页', '47 页'))).length, 8);
});
