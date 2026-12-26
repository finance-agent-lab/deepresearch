import test from 'node:test';
import assert from 'node:assert/strict';
import { scalarResult } from '../src/lib/agents/search/widgets/scalar.ts';

test('scalar calculation survives the same JSON boundary as the answer without binary rounding or display truncation', () => {
  for (const [expression, expected] of [
    ['0.1 + 0.2', '0.3'],
    ['9007199254740993 + 1', '9007199254740994'],
    ['1/100000', '0.00001'],
    ['2e-12', '2e-12'],
    ['sqrt(81)', '9'],
    ['sin(pi/2)', '1'],
    ['100 * (1 + 5%) ^ 2', '110.25'],
    ['round(mean(3, 4, 6), 3)', '4.333'],
    ['-2^2', '-4'],
  ])
    assert.equal(
      JSON.parse(JSON.stringify(scalarResult(expression))),
      expected,
      expression,
    );
});

test('invalid intermediate values, unsupported node types and oversized expressions cannot publish results', () => {
  for (const expression of [
    '1 / 0',
    '0/0',
    '1 / (1 / 0)',
    '5 mod 0',
    'sqrt(-1)^2',
    'Infinity',
    'NaN',
    'a=1',
    '2;3',
    '[1,2]',
    '1:10',
    '2 m',
    'random()',
    'true',
    '"1"',
    '5!',
    'round(3, 1000000)',
    '2^1000000',
    '1e10001',
    '1+'.repeat(80) + '1',
    '('.repeat(40) + '1' + ')'.repeat(40),
    '9'.repeat(513),
    '',
    null,
  ])
    assert.throws(
      () => scalarResult(expression),
      /Invalid scalar calculation/,
      String(expression),
    );
  assert.equal(scalarResult('1+1'), '2');
});
