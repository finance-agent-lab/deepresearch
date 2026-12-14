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

export type ServiceRevenueInput = {
  startYear: number;
  endYear: number;
  quantity: number;
  quantityUnit: string;
  quantityGrowthPct: number;
  coveragePct: number;
  coverageStepPp: number;
  coverageMultiplier?: number;
  price: number;
  priceUnit: string;
  priceGrowthPct: number;
  revenueUnit: string;
  /** Explicit original quantity × original annual price → reported revenue multiplier. */
  unitFactor: number;
};

type ServiceRow = {
  year: number;
  quantity: number;
  coveragePct: number;
  price: number;
  revenue: number;
};
export type ServiceStress =
  | { driver: 'coveragePct'; shiftPp: number }
  | { driver: 'price'; changePct: number };
const unitLabel = (s: string) =>
  typeof s === 'string' &&
  s === s.trim() &&
  s.length <= 64 &&
  /\p{L}/u.test(s) &&
  !/[\p{C}<>{}\[\]`]/u.test(s);
const percentage = (v: BigNumber) => v.gte(0) && v.lte(100);

function serviceModel(input: ServiceRevenueInput, stress?: ServiceStress) {
  if (!input) return null;
  const {
    startYear,
    endYear,
    quantity,
    quantityGrowthPct,
    price,
    priceGrowthPct,
    quantityUnit,
    priceUnit,
    revenueUnit,
    unitFactor,
    coveragePct,
    coverageStepPp,
    coverageMultiplier = 1,
  } = input;
  if (
    !Number.isInteger(startYear) ||
    !Number.isInteger(endYear) ||
    startYear < 1000 ||
    endYear > 9999
  )
    return null;
  const horizon = endYear - startYear;
  if (
    (horizon !== 0 && !validHorizon(horizon)) ||
    !validAmount(quantity) ||
    !validAmount(price) ||
    !validGrowthRate(quantityGrowthPct) ||
    !validGrowthRate(priceGrowthPct) ||
    ![quantityUnit, priceUnit, revenueUnit].every(unitLabel) ||
    !Number.isFinite(unitFactor) ||
    unitFactor < 1e-12 ||
    unitFactor > 1e12 ||
    !Number.isFinite(coveragePct) ||
    coveragePct < 0 ||
    coveragePct > 100 ||
    !Number.isFinite(coverageStepPp) ||
    Math.abs(coverageStepPp) > 100 ||
    !Number.isFinite(coverageMultiplier) ||
    coverageMultiplier < 0 ||
    coverageMultiplier > 10
  )
    return null;
  const quantityFactor = annualFactor(quantityGrowthPct);
  const priceFactor = annualFactor(priceGrowthPct);
  const step = decimal(coverageStepPp);
  const multiplier = decimal(coverageMultiplier);
  const units = decimal(unitFactor);
  const rows: ServiceRow[] = [];
  const stressed: number[] = [];
  const deltas: number[] = [];
  let volume = decimal(quantity);
  let unitPrice = decimal(price);
  let share = decimal(coveragePct);
  let first: BigNumber | undefined;
  let last: BigNumber | undefined;
  for (let year = startYear; year <= endYear; year++) {
    const paid = share.mul(multiplier);
    if (!percentage(share) || !percentage(paid)) return null;
    const revenue = volume.mul(paid).div(100).mul(unitPrice).mul(units);
    const q = display(volume),
      p = display(unitPrice),
      c = display(paid),
      v = display(revenue);
    if (q === null || p === null || c === null || v === null) return null;
    rows.push({ year, quantity: q, price: p, coveragePct: c, revenue: v });
    if (stress) {
      const newShare =
        stress.driver === 'coveragePct'
          ? paid.plus(decimal(stress.shiftPp))
          : paid;
      const newPrice =
        stress.driver === 'price'
          ? unitPrice.mul(annualFactor(stress.changePct))
          : unitPrice;
      if (!percentage(newShare) || display(newPrice) === null) return null;
      const changed = volume.mul(newShare).div(100).mul(newPrice).mul(units);
      const shown = display(changed),
        difference = display(changed.minus(revenue));
      if (shown === null || difference === null) return null;
      stressed.push(shown);
      deltas.push(difference);
    }
    first ??= revenue;
    last = revenue;
    volume = volume.mul(quantityFactor);
    unitPrice = unitPrice.mul(priceFactor);
    share = share.plus(step);
  }
  if (!first || !last) return null;
  const rate = compoundRate(first, last, horizon);
  if (rate === null && !first.isZero() && horizon > 0) return null;
  return {
    projection: {
      ...input,
      coverageMultiplier,
      rows,
      values: rows.map((r) => r.revenue),
      cagrPct: rate,
    },
    sensitivity: { values: stressed, deltas },
  };
}

/**
 * One service, one scenario. Quantities and prices retain their declared units.
 * For example, count × thousands per account → millions uses unitFactor 0.001.
 * The multiplier scales the whole coverage path, including its annual step.
 */
export function projectServiceRevenue(input: ServiceRevenueInput) {
  return serviceModel(input)?.projection ?? null;
}

/** Shift paid coverage after its multiplier, or reprice all years by one percentage. */
export function serviceSensitivity(
  input: ServiceRevenueInput,
  stress: ServiceStress,
) {
  if (stress?.driver === 'coveragePct') {
    if (
      !Number.isFinite(stress.shiftPp) ||
      Math.abs(stress.shiftPp) > 100 ||
      'changePct' in stress
    )
      return null;
  } else if (stress?.driver === 'price') {
    if (!validGrowthRate(stress.changePct) || 'shiftPp' in stress) return null;
  } else return null;
  return serviceModel(input, stress)?.sensitivity ?? null;
}
