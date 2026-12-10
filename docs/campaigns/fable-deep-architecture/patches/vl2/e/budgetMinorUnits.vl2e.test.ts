// VL2-E adversarial checks for 75e74783 (PWA-003). Copy into packages/finance-core/test/ of an export to run.
import { percentagePlan, revenueExpenseSummary, varianceAnalysis } from "../src/budget/engine";
import { compareHistory, forecastPeriod } from "../src/budget/history";
import { mulDivRound } from "../src/budget/methods/common";

const window = { from: "2026-11-01", to: "2026-11-30" };
const zeroPlan = { costOfGoodsMinor: 0, fixedOperatingExpensesMinor: 0 };

describe("VL2-E budget minor-unit adversarial", () => {
  it("mulDivRound: half away from zero on both signs, sign of divisor, zero divisor", () => {
    expect(mulDivRound(1, 1, 2)).toBe(1);
    expect(mulDivRound(-1, 1, 2)).toBe(-1);
    expect(mulDivRound(1, 1, -2)).toBe(-1);
    expect(mulDivRound(-1, -1, -2)).toBe(-1);
    expect(mulDivRound(3, 1, 2)).toBe(2);
    expect(mulDivRound(-3, 1, 2)).toBe(-2);
    expect(mulDivRound(0, 5, 7)).toBe(0);
    expect(() => mulDivRound(1, 1, 0)).toThrow(RangeError);
    // huge: exact in BigInt; result 2^53+1 is not representable but rounding is to the nearest double
    expect(mulDivRound(Number.MAX_SAFE_INTEGER, 10_000, 10_000)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("forecast exact: 1 cent in 12 of 30 days -> 0.025 -> 3 (Rails at 75e74783 divides first and gives 2)", () => {
    expect(forecastPeriod({ window, today: "2026-11-12", availableMinor: 100000, spentMinor: 1 }).projectedSpentMinor).toBe(3);
    expect(forecastPeriod({ window, today: "2026-11-12", availableMinor: 100000, spentMinor: -1 }).projectedSpentMinor).toBe(-3);
  });

  it("variance / margin percent with zero or negative denominators", () => {
    expect(varianceAnalysis({ plannedMinor: 0, actualMinor: 5, periodElapsedRatio: 0.5 }).variancePercent).toBeNull();
    expect(varianceAnalysis({ plannedMinor: -160, actualMinor: -183, periodElapsedRatio: 0.5 }).variancePercent).toBe(14.38);
    expect(revenueExpenseSummary({ expectedRevenueMinor: 0, ...zeroPlan, variableOperatingExpensesMinor: 1 }).operatingMarginPercent).toBeNull();
    // 1/3 -> 33.33 ; 2/3 -> 66.67 ; -2/3 -> -66.67
    expect(varianceAnalysis({ plannedMinor: 3, actualMinor: 4, periodElapsedRatio: 1 }).variancePercent).toBe(33.33);
    expect(varianceAnalysis({ plannedMinor: 3, actualMinor: 1, periodElapsedRatio: 1 }).variancePercent).toBe(-66.67);
  });

  it("varianceAnalysis forecastEndOfPeriodMinor still uses Math.round (half toward +inf): -3 / 2 -> -1, Rails -> -2", () => {
    // Documented gap, not part of the commit's change.
    expect(varianceAnalysis({ plannedMinor: 100, actualMinor: -3, periodElapsedRatio: 2 }).forecastEndOfPeriodMinor).toBe(-1);
  });

  it("percentagePlan: exponent forms, negatives, empty, many decimals", () => {
    const tiny = percentagePlan(100000, [{ label: "A", percent: 1e-7 }, { label: "B", percent: 100 }]);
    expect(tiny.allocatedPercent).toBe(100.0000001);
    expect(tiny.isValid).toBe(false); // 1e-7 > 1e-9 tolerance
    const tol = percentagePlan(100000, [{ label: "A", percent: 1e-9 }, { label: "B", percent: 100 }]);
    expect(tol.isValid).toBe(true); // within Rails' 1e-9 tolerance
    const empty = percentagePlan(100000, []);
    expect(empty.allocatedPercent).toBe(0);
    expect(empty.unallocatedPercent).toBe(100);
    const half = percentagePlan(10000, [{ label: "A", percent: 0.005 }, { label: "B", percent: 0.015 }]);
    // (0.005*100).round = 1, (0.015*100).round = 2 (half away from zero)
    expect(half.allocations.map((a) => a.plannedMinor)).toEqual([1, 2]);
    expect(() => percentagePlan(100, [{ label: "A", percent: Number.NaN }])).toThrow(RangeError);
  });

  it("compareHistory average of a single and of many periods; non-integer minor input throws", () => {
    const rows = [1, 2, 2].map((spent, i) => ({ from: `2026-0${i + 1}-01`, to: `2026-0${i + 1}-28`, plannedMinor: 1000, spentMinor: spent }));
    expect(compareHistory(rows).averageSpentMinor).toBe(2); // 5/3 = 1.67 -> 2
    expect(() => compareHistory([{ ...rows[0], spentMinor: 1.5 }])).toThrow(RangeError);
  });
});
