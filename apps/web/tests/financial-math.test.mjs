import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cagrPct,
  growthSensitivity,
  projectGrowth,
  projectServiceRevenue,
  serviceSensitivity,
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

const service = Object.freeze({
  startYear: 2022,
  endYear: 2024,
  quantity: 800,
  quantityUnit: '台',
  quantityGrowthPct: 10,
  coveragePct: 40,
  coverageStepPp: 5,
  coverageMultiplier: 1.2,
  price: 2.5,
  priceUnit: '千元/台/年',
  priceGrowthPct: -5,
  unitFactor: 0.001,
  revenueUnit: '百万元',
});
const project = (changes) => projectServiceRevenue({ ...service, ...changes });

test('service revenue keeps original units and applies the coverage multiplier to the whole trajectory', () => {
  const result = projectServiceRevenue(service);
  assert.deepEqual(result.rows, [
    { year: 2022, quantity: 800, coveragePct: 48, price: 2.5, revenue: 0.96 },
    {
      year: 2023,
      quantity: 880,
      coveragePct: 54,
      price: 2.375,
      revenue: 1.1286,
    },
    {
      year: 2024,
      quantity: 968,
      coveragePct: 60,
      price: 2.25625,
      revenue: 1.31043,
    },
  ]);
  assert.deepEqual(result.values, [0.96, 1.1286, 1.31043]);
  assert.equal(result.cagrPct, 16.8345518244);
  for (const key of Object.keys(service))
    assert.equal(result[key], service[key]);
  const unscaled = project({
    coverageMultiplier: undefined,
    price: 2500,
    priceUnit: '元/台/年',
    unitFactor: 1e-6,
  });
  assert.equal(unscaled.coverageMultiplier, 1);
  assert.equal(unscaled.values[0], 0.8);
  assert.deepEqual(
    project({ price: 2500, priceUnit: '元/台/年', unitFactor: 1e-6 }).values,
    result.values,
  );
});

test('zero coverage is legitimate, missing growth intervals and a zero base do not imply zero CAGR', () => {
  assert.deepEqual(project({ coverageMultiplier: 0 }).values, [0, 0, 0]);
  assert.equal(project({ coveragePct: 0 }).cagrPct, null);
  assert.equal(project({ endYear: service.startYear }).cagrPct, null);
  assert.equal(project({ coverageStepPp: -20 }).cagrPct, -100);
  assert.equal(
    project({
      coveragePct: 99.8,
      coverageStepPp: 0.1,
      coverageMultiplier: 1,
    }).rows.at(-1).coveragePct,
    100,
  );
});

test('rejects infeasible years, units, rates and intermediate results without clamping to the bounds', () => {
  for (const change of [
    { startYear: 2022.1 },
    { startYear: 0 },
    { endYear: 2021 },
    { endYear: 2082 },
    { endYear: Infinity },
    { quantity: 0 },
    { quantity: -1 },
    { quantity: NaN },
    { quantityGrowthPct: Infinity },
    { quantityGrowthPct: -100 },
    { quantity: 1e15, quantityGrowthPct: 300, unitFactor: 1e-10 },
    { price: -1 },
    { price: Infinity },
    { priceGrowthPct: -100 },
    { priceGrowthPct: 1e15 },
    { coveragePct: -1 },
    { coveragePct: NaN },
    { coveragePct: 101 },
    { coverageStepPp: -21 },
    { coverageStepPp: 25 },
    { coverageStepPp: 50, coverageMultiplier: 0 },
    { coverageMultiplier: NaN },
    { coverageMultiplier: -1 },
    { coverageMultiplier: 2.01 },
    { priceUnit: '' },
    { quantityUnit: '  ' },
    { revenueUnit: '1' },
    { priceUnit: '元\n每年' },
    { quantityUnit: null },
    { unitFactor: undefined },
    { unitFactor: 0 },
    { unitFactor: Infinity },
    { unitFactor: 1e-15 },
    { quantity: 1e9, price: 1e8, unitFactor: 1 },
  ])
    assert.equal(project(change), null, JSON.stringify(change));
});

test('coverage stress is absolute after scaling while a price discount is relative and does not compound', () => {
  assert.deepEqual(
    serviceSensitivity(service, { driver: 'coveragePct', shiftPp: 1 }),
    {
      values: [0.98, 1.1495, 1.3322705],
      deltas: [0.02, 0.0209, 0.0218405],
    },
  );
  assert.deepEqual(
    serviceSensitivity(service, { driver: 'price', changePct: -10 }),
    {
      values: [0.864, 1.01574, 1.179387],
      deltas: [-0.096, -0.11286, -0.131043],
    },
  );
  for (const shock of [
    { driver: 'coveragePct', shiftPp: -49 },
    { driver: 'coveragePct', shiftPp: 41 },
    { driver: 'price', changePct: -101 },
    { driver: 'price', changePct: Infinity },
    { driver: 'coveragePct', shiftPp: 1, changePct: 10 },
    { driver: 'other' },
    null,
  ])
    assert.equal(serviceSensitivity(service, shock), null);
});
