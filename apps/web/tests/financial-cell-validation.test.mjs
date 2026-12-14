import assert from 'node:assert/strict';
import { test } from 'node:test';
import { financialCells } from '../src/lib/agents/search/financialTables.ts';

const cells = (...lines) =>
  financialCells({
    metadata: { evidenceType: 'excerpt' },
    content: ['[PDF 第 9 页]', '样本公司2025 年年度报告', ...lines].join('\n'),
  });

test('a row-level yuan label cannot override a foreign currency declared above it', () => {
  for (const declaration of [
    '单位：元   币种：美元',
    '单位：元\n币种：美元',
    '币种：港币\n单位：元',
    '单位：欧元',
    '单位：股',
  ]) {
    assert.deepEqual(
      cells(declaration, '2025年   2024年', '营业收入（元）   120   80'),
      [],
    );
  }
  for (const declaration of [
    '单位：元，币种：人民币',
    '单位：元\n币种：人民币',
    '单位：人民币元',
  ]) {
    const rows = cells(declaration, '2025年   2024年', '营业收入   120   80');
    assert.deepEqual(
      rows.map((c) => c.unit),
      ['元', '元'],
    );
  }
});

test('signed changes are attributed to the current year even if it is not the leftmost column', () => {
  const annual = cells(
    '单位：万元',
    '2023 年度   2024 年度   2025 年度   同比增长（%）',
    '营业收入   310   400   300   −25.00',
  );
  assert.deepEqual(
    annual.map((c) => [c.value, c.unit, c.year]),
    [
      ['310', '万元', '2023'],
      ['400', '万元', '2024'],
      ['300', '万元', '2025'],
      ['-25.00', '%', '2025'],
    ],
  );
  const reversed = cells(
    '单位：元',
    '科目   上年同期数   本期数   变动比例（%）',
    '营业收入   180   225   25.00',
  );
  assert.deepEqual(
    reversed.map((c) => c.year),
    ['2024', '2025', '2025'],
  );
});

test('relative headings must form an actual pair and duplicate fiscal years are ambiguous', () => {
  const rows = cells(
    '单位：元',
    '项目   本期发生额   上期发生额',
    '销售费用   250   225',
  );
  assert.deepEqual(
    rows.map((c) => [c.label, c.year]),
    [
      ['本期发生额', '2025'],
      ['上期发生额', '2024'],
    ],
  );
  for (const header of [
    '年度   2025年   2025年度',
    '项目   本期数   上期发生额',
    '2025年末   2024年',
  ]) {
    assert.deepEqual(cells('单位：元', header, '销售费用   250   225'), []);
  }
});

test('a separate quarterly panel cannot inherit a currency scale from a preceding annual table', () => {
  const rows = cells(
    '单位：万元',
    '2025 年   2024 年',
    '营业收入   214   103',
    '第一季度',
    '（1-3 月份）',
    '第二季度',
    '（4-6 月份）',
    '第三季度',
    '（7-9 月份）',
    '第四季度',
    '（10-12 月份）',
    '营业收入   101   197   89   112',
  );
  assert.deepEqual(
    rows.map((c) => c.label),
    ['2025年', '2024年'],
  );
});
