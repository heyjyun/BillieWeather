import { percentagePlan, revenueExpenseSummary, varianceAnalysis } from "../src/budget/engine";
import { compareHistory, forecastPeriod } from "../src/budget/history";

// PWA-003: the budget engine works in integer minor units, but a few results were still computed with
// binary floating point (x / y * n, Math.round(x * 100) / 100, Math.round(percent * 100)) and rounded
// half toward +Infinity. Each case below is a value where that gave a different cent / basis point than the
// exact decimal answer, which is what Rails' BigDecimal engine (app/services/finance/budget_*.rb) returns:
// round half away from zero (BigDecimal ROUND_HALF_UP) on the exact quotient.

const zeroPlan = { costOfGoodsMinor: 0, fixedOperatingExpensesMinor: 0 };

describe("budget engine minor-unit exactness (PWA-003)", () => {
  it("projects end-of-period spending from the exact pace, not a float quotient", () => {
    // $1.01 spent in 12 of 30 days: 1.01 * 30 / 12 = 2.525 -> $2.53 (Rails: (1.01 / 12 * 30).round(2) = 2.53).
    // Float: 101 / 12 * 30 = 252.49999999999997 -> 252.
    const window = { from: "2026-11-01", to: "2026-11-30" };
    expect(forecastPeriod({ window, today: "2026-11-12", availableMinor: 100000, spentMinor: 101 }).projectedSpentMinor).toBe(253);
    // $0.49 -> 1.225 -> $1.23 exactly (float gave 122).
    expect(forecastPeriod({ window, today: "2026-11-12", availableMinor: 100000, spentMinor: 49 }).projectedSpentMinor).toBe(123);
    // $4.01 -> 10.025 -> $10.03, plus a known upcoming bill.
    expect(forecastPeriod({ window, today: "2026-11-12", availableMinor: 100000, spentMinor: 401, upcomingRecurringMinor: 500 }).projectedSpentMinor).toBe(1503);
  });

  it("averages closed periods with half-away-from-zero rounding (net-refund periods)", () => {
    // Net spending of -$0.01 and -$0.02: average -0.015 -> -$0.02 (Rails), not Math.round(-1.5) = -1.
    const rows = [
      { from: "2026-09-01", to: "2026-09-30", plannedMinor: 1000, spentMinor: -1 },
      { from: "2026-10-01", to: "2026-10-31", plannedMinor: 1000, spentMinor: -2 },
    ];
    const comparison = compareHistory(rows, { from: "2026-11-01", to: "2026-11-30", plannedMinor: 1000, spentMinor: 0 });
    expect(comparison.averageSpentMinor).toBe(-2);
    expect(comparison.changeFromAverageMinor).toBe(2);
  });

  it("rounds the change from the previous period on the exact ratio", () => {
    // Previous $1.60, now $1.83: +23 / 160 = 14.375% -> 14.38 (float: 14.37).
    const previous = { from: "2026-10-01", to: "2026-10-31", plannedMinor: 1000, spentMinor: 160 };
    expect(compareHistory([previous], { from: "2026-11-01", to: "2026-11-30", plannedMinor: 1000, spentMinor: 183 }).changeFromPreviousPercent).toBe(14.38);
    // Previous $0.32, now $0.01: -31 / 32 = -96.875% -> -96.88 (float: -96.87).
    const small = { ...previous, spentMinor: 32 };
    expect(compareHistory([small], { from: "2026-11-01", to: "2026-11-30", plannedMinor: 1000, spentMinor: 1 }).changeFromPreviousPercent).toBe(-96.88);
  });

  it("rounds variance and operating margin percentages on the exact ratio", () => {
    // 23 / 160 = 14.375% -> 14.38; -31 / 32 = -96.875% -> -96.88.
    expect(varianceAnalysis({ plannedMinor: 160, actualMinor: 183, periodElapsedRatio: 0.5 }).variancePercent).toBe(14.38);
    expect(varianceAnalysis({ plannedMinor: 32, actualMinor: 1, periodElapsedRatio: 0.5 }).variancePercent).toBe(-96.88);
    expect(revenueExpenseSummary({ expectedRevenueMinor: 160, ...zeroPlan, variableOperatingExpensesMinor: 137 }).operatingMarginPercent).toBe(14.38);
    expect(revenueExpenseSummary({ expectedRevenueMinor: 32, ...zeroPlan, variableOperatingExpensesMinor: 63 }).operatingMarginPercent).toBe(-96.88);
  });

  it("turns decimal percentages into basis points exactly", () => {
    // 1.005% of $10,000: 100.5 bp -> 101 bp -> $101.00 (Rails: (1.005 * 100).round = 101). Float: 1.005 * 100 = 100.49999999999999 -> $100.00.
    const plan = percentagePlan(1_000_000, [{ label: "Giving", percent: 1.005 }]);
    expect(plan.allocations[0].plannedMinor).toBe(10100);
    expect(plan.unallocatedMinor).toBe(1_000_000 - 10100);
  });

  it("sums percentages exactly, so 100.005% is over-allocated", () => {
    // Rails: 50.005 + 50 = 100.005 > 100 -> invalid. Float round2(100.005) = 100 -> wrongly valid.
    const over = percentagePlan(100000, [{ label: "Needs", percent: 50.005 }, { label: "Wants", percent: 50 }]);
    expect(over.allocatedPercent).toBe(100.005);
    expect(over.isValid).toBe(false);
    expect(over.unallocatedPercent).toBe(0);
    // 0.1 + 0.2 + 99.7 is exactly 100 (float sum is 100.00000000000001 before rounding).
    const exact = percentagePlan(100000, [{ label: "A", percent: 0.1 }, { label: "B", percent: 0.2 }, { label: "C", percent: 99.7 }]);
    expect(exact.allocatedPercent).toBe(100);
    expect(exact.isValid).toBe(true);
    expect(exact.allocations.map((a) => a.plannedMinor)).toEqual([100, 200, 99700]);
    expect(exact.unallocatedMinor).toBe(0);
  });
});

it("rounds a half-cent pace forecast away from zero for spending and refunds", () => {
  for (const actual of [-1, 1]) {
    const result = varianceAnalysis({ plannedMinor: 10, actualMinor: actual, periodElapsedRatio: 0.4 });
    expect(result.forecastEndOfPeriodMinor).toBe(actual * 3);
    expect(result.forecastVarianceMinor).toBe(actual * 3 - 10);
  }
});
