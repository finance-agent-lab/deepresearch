import assert from 'node:assert/strict';
import test from 'node:test';
import { sourcePolicy } from '../src/lib/prompts/search/report.ts';
import { numericLabels, hasUnlabeledValue } from './vision-checks.mjs';

test('attachment-only requests restrict the available tools even with web enabled', () => {
  for (const text of [
    '仅查附件。蓝桉计划的项目编号是什么？',
    '只查附件',
    '请仅在上传的文档中检索',
    '仅查阅附件的链接',
    'Only search the attachments.',
    'Search only my uploaded documents.',
    'Use the attached PDF only.',
    'Based solely on the provided files.',
  ])
    assert.equal(sourcePolicy(text), 'local', text);
  for (const text of [
    '只查这些链接中的 PDF',
    '仅查给定网址',
    'Only use the provided links',
    'Check these URLs only.',
  ])
    assert.equal(sourcePolicy(text), 'links', text);
  for (const text of [
    '不仅查附件，也查外部原文',
    '只查公开资料',
    '用附件和网页交叉核验',
    'Search not only attachments but also the web.',
    'Review the uploaded PDF and check online.',
  ])
    assert.equal(sourcePolicy(text), 'open', text);
});

test('vision labels ignore trailing zeros but enforce exact numbers and signed rates', () => {
  const labels = numericLabels('51.20 MWh，＋5.00％，−3.20 %，12.50 TWh');
  assert.deepEqual([...labels], ['51.2', '+5%', '-3.2%', '12.5']);
  assert.deepEqual([...numericLabels('51.2 +5% -3.2% 12.5')], [...labels]);
  assert.ok(!numericLabels('151.2 51.23 5% -5% +5 MWh').has('+5%'));
  assert.ok(!numericLabels('151.2 51.23').has('51.2'));
});

test('the unlabeled image cannot yield a fabricated count, capacity or percentage', () => {
  assert.equal(
    hasUnlabeledValue(
      '[文件 第 1 块]\n[视觉识别 待核]\nBeta 在3个站点中最高，无法读数[1]。',
    ),
    false,
  );
  for (const text of [
    'Beta 约 87[1]',
    'Beta ８９.５ MWh',
    '约 60%',
    '约八十',
    '百分之四十',
  ])
    assert.ok(hasUnlabeledValue(text), text);
});
