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
