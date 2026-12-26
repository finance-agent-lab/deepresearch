import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cagrPct,
  growthSensitivity,
  projectGrowth,
} from '../src/lib/agents/search/financialMath.ts';

const growth = Object.freeze({ growthPct: 10, priceGrowthPct: null });

test('CAGR uses elapsed intervals, handles contraction and distinguishes zero proceeds from a missing base', () => {
  assert.equal(cagrPct(100, 121, 2), 10);
  assert.equal(cagrPct(100, 51.2, 3), -20);
  assert.equal(cagrPct(1, 1, 59), 0);
  assert.equal(cagrPct(11, 0, 3), -100);
  for (const args of [
    [0, 1, 1],
    [0, 0, 1],
    [1, -2, 1],
    [1, 2, 0],
    [1, 2, -1],
    [1, 2, 60],
    [1, 2, 1.5],
    [NaN, 1, 1],
    [1, Infinity, 1],
    [1e-300, 100, 1],
  ]) {
    assert.equal(cagrPct(...args), null);
  }
});

test('annual volume and price are multiplied, with decimal precision before display', () => {
  assert.deepEqual(projectGrowth(4.5, 2, growth), {
    values: [4.5, 4.95, 5.445],
    cagrPct: 10,
  });
  const offset = { growthPct: 25, priceGrowthPct: -20 };
  assert.deepEqual(projectGrowth(1, 3, offset), {
    values: [1, 1, 1, 1],
    cagrPct: 0,
  });
  const small = projectGrowth(1, 4, {
    growthPct: 0.10000003,
    priceGrowthPct: -0.1,
  });
  assert.equal(small.cagrPct, -0.00009997003);
  assert.equal(small.values.at(-1), 0.999996001205);
  assert.equal(projectGrowth(1, 59, growth).values.length, 60);
});

test('growth rejects invalid assumptions and out-of-range amounts even when the other driver offsets them', () => {
  for (const amount of [
    0,
    -1,
    Infinity,
    NaN,
    Number.MAX_SAFE_INTEGER + 1,
    '10',
  ]) {
    assert.equal(projectGrowth(amount, 2, growth), null);
  }
  for (const value of [-100, -101, 1001, NaN, Infinity, undefined, '1']) {
    assert.equal(
      projectGrowth(1, 2, { growthPct: value, priceGrowthPct: -99 }),
      null,
    );
    assert.equal(
      projectGrowth(1, 2, { ...growth, priceGrowthPct: value }),
      null,
    );
  }
  for (const n of [0, 1.1, 60, Infinity])
    assert.equal(projectGrowth(1, n, growth), null);
  assert.equal(projectGrowth(1, 59, { ...growth, growthPct: 1000 }), null);
  assert.equal(
    projectGrowth(1, 59, { ...growth, growthPct: -99.999999 }),
    null,
  );
});

test('one-factor sensitivity stresses only one annual driver and omits invalid shocks', () => {
  const drivers = Object.freeze({ growthPct: 20, priceGrowthPct: -10 });
  assert.deepEqual(growthSensitivity(100, 2, drivers), [
    { driver: 'growthPct', shiftPp: -1, endValue: 114.7041 },
    { driver: 'growthPct', shiftPp: 1, endValue: 118.5921 },
    { driver: 'priceGrowthPct', shiftPp: -1, endValue: 114.0624 },
    { driver: 'priceGrowthPct', shiftPp: 1, endValue: 119.2464 },
  ]);
  assert.deepEqual(growthSensitivity(100, 1, { ...growth, growthPct: -99.7 }), [
    { driver: 'growthPct', shiftPp: 1, endValue: 1.3 },
  ]);
  assert.deepEqual(
    growthSensitivity(100, 1, growth, 0.5).map((s) => s.endValue),
    [109.5, 110.5],
  );
  for (const shift of [0, -1, Infinity, 101])
    assert.deepEqual(growthSensitivity(1, 2, growth, shift), []);
});
