import { bignumber, type BigNumber } from 'mathjs';

// Annual rates are percentages (5 = 5%). A change in a share is expressed in
// percentage points. Do not round drivers or feed displayed values back in.
const decimal = (n: number) => bignumber(String(n));
const annualFactor = (pct: number) => decimal(pct).div(100).plus(1);
const maxPeriods = 59;

export function validHorizon(n: number) {
  return Number.isInteger(n) && n >= 1 && n <= maxPeriods;
}

export function validAmount(n: number) {
  return Number.isFinite(n) && n > 0 && n <= Number.MAX_SAFE_INTEGER;
}

// Bound the inputs as well as the outputs. A tiny base must not mask an
// unbounded assumption, even for a one-year projection.
export function validGrowthRate(n: number) {
  return Number.isFinite(n) && n > -100 && n <= 1000;
}

function display(value: BigNumber) {
  if (!value.isFinite() || value.abs().gt(Number.MAX_SAFE_INTEGER)) return null;
  const shown = value.toSignificantDigits(12).toNumber();
  if (Math.abs(shown) > Number.MAX_SAFE_INTEGER || (!shown && !value.isZero()))
    return null;
  return shown;
}

function compoundRate(start: BigNumber, end: BigNumber, periods: number) {
  if (!validHorizon(periods) || start.lte(0) || end.lt(0)) return null;
  return display(end.div(start).pow(decimal(1).div(periods)).minus(1).mul(100));
}

/** Use elapsed years, not the number of annual observations. */
export function cagrPct(start: number, end: number, periods: number) {
  if (!validAmount(start) || !(end === 0 || validAmount(end))) return null;
  return compoundRate(decimal(start), decimal(end), periods);
}

export type GrowthDrivers = {
  growthPct: number;
  priceGrowthPct: number | null;
};

/** A null price driver means that growthPct already describes total revenue. */
export function projectGrowth(
  baseValue: number,
  horizon: number,
  drivers: GrowthDrivers,
) {
  if (
    !validAmount(baseValue) ||
    !validHorizon(horizon) ||
    !validGrowthRate(drivers?.growthPct) ||
    (drivers.priceGrowthPct !== null &&
      !validGrowthRate(drivers.priceGrowthPct))
  )
    return null;
  const factor = annualFactor(drivers.growthPct).mul(
    annualFactor(drivers.priceGrowthPct ?? 0),
  );
  const rate = display(factor.minus(1).mul(100));
  if (rate === null) return null;
  const values: number[] = [];
  let current = decimal(baseValue);
  for (let year = 0; year <= horizon; year++) {
    const amount = display(current);
    if (amount === null || !validAmount(amount)) return null;
    values.push(amount);
    current = current.mul(factor);
  }
  return { values, cagrPct: rate };
}

/** Stress a single annual driver, omitting infeasible shifts rather than clipping. */
export function growthSensitivity(
  baseValue: number,
  horizon: number,
  drivers: GrowthDrivers,
  shiftPp = 1,
) {
  const results: {
    driver: keyof GrowthDrivers;
    shiftPp: number;
    endValue: number;
  }[] = [];
  if (
    !Number.isFinite(shiftPp) ||
    shiftPp <= 0 ||
    shiftPp > 100 ||
    !projectGrowth(baseValue, horizon, drivers)
  )
    return results;
  for (const key of ['growthPct', 'priceGrowthPct'] as const) {
    const base = drivers[key];
    if (base === null) continue;
    for (const change of [-shiftPp, shiftPp]) {
      const shifted = decimal(base).plus(decimal(change)).toNumber();
      const result = projectGrowth(baseValue, horizon, {
        ...drivers,
        [key]: shifted,
      });
      if (result)
        results.push({
          driver: key,
          shiftPp: change,
          endValue: result.values[horizon],
        });
    }
  }
  return results;
}
