import assert from 'node:assert/strict';
import test from 'node:test';
import { numericLabels, hasUnlabeledValue } from './vision-checks.mjs';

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
