// Method-specific behaviour beyond the parity fixtures: invariants, validation and edit helpers.
import {
  addMonthsIso, coverOverspendAmount, FIFTY_THIRTY_TWENTY, goalPeriodsRemaining, hybridPlan, monthsCeil, moveEnvelopeFunds, mulDivRound,
  nextEnvelopeRollover, paceForecast, percentagePlanExact, splitByShares, validateCategoryLines, validateEnvelopes, validateGoal,
  validateHybridComponents, validatePercentageLines, validateRevenueExpense, validateSpendingLimit, validateZeroBasedLines, zeroBasedActivationIssues,
} from "../src/budget/methods";
import { percentagePlan } from "../src/budget/engine";

const codes = (issues: { code: string }[]) => issues.map((entry) => entry.code);

describe("exact arithmetic", () => {
  it("rounds half away from zero, symmetric for negatives, beyond 2^53", () => {
    expect(mulDivRound(5, 1, 2)).toBe(3);
    expect(mulDivRound(-5, 1, 2)).toBe(-3);
    expect(mulDivRound(999_999_999_999_999, 366, 365)).toBe(1_002_739_726_027_396);
  });
  it("never forecasts from fewer than three days", () => {
    expect(paceForecast(1000, 5000, { elapsedDays: 2, totalDays: 30 }).reliable).toBe(false);
    expect(paceForecast(1000, 5000, { elapsedDays: 1, totalDays: 1 }).forecastMinor).toBe(1000);
  });
});

describe("percentage (6.3)", () => {
  it("planned lines plus the unallocated remainder always equal the base", () => {
    for (let base = 0; base < 5000; base += 37) {
      for (const shares of [[3333, 3333, 3333], [5000, 3000, 2000], [1, 1, 9997], [1250, 1250, 2500, 125]]) {
        const plan = percentagePlanExact({ basisMinor: base, basisSource: "amount", lines: shares.map((basisPoints, index) => ({ label: `L${index}`, basisPoints })) });
        const planned = plan.lines.reduce((total, line) => total + line.plannedMinor!, 0);
        expect(planned + plan.unallocatedMinor!).toBe(base);
        expect(planned).toBe(plan.allocatedMinor);
      }
    }
  });
  it("offers the 50/30/20 preset and validates shares", () => {
    expect(FIFTY_THIRTY_TWENTY.map((line) => line.basisPoints)).toEqual([5000, 3000, 2000]);
    expect(codes(validatePercentageLines([{ label: "A", basisPoints: 0 }, { label: "a", basisPoints: 10 }, { label: "B", basisPoints: 12.5 }]))).toEqual(["duplicate_label", "invalid_share", "invalid_share"]);
  });
  it("keeps the legacy engine's percentagePlan consistent with the exact split", () => {
    const legacy = percentagePlan(1000, [{ label: "A", percent: 33.33 }, { label: "B", percent: 33.33 }, { label: "C", percent: 33.33 }]);
    expect(legacy.allocations.map((line) => line.plannedMinor)).toEqual(splitByShares(1000, [3333, 3333, 3333]).lines);
  });
});

describe("envelope (6.2)", () => {
  const envelopes = [{ label: "A", allocatedMinor: 10000, rolloverMinor: 0, spentMinor: 2000 }, { label: "B", allocatedMinor: 5000, rolloverMinor: -500, spentMinor: 7000 }];
  it("refuses invalid moves with a specific reason", () => {
    expect(moveEnvelopeFunds(envelopes, { fromLabel: "A", toLabel: "A", amountMinor: 1 })).toEqual({ ok: false, code: "same_envelope" });
    expect(moveEnvelopeFunds(envelopes, { fromLabel: "A", toLabel: "Z", amountMinor: 1 })).toEqual({ ok: false, code: "unknown_envelope" });
    expect(moveEnvelopeFunds(envelopes, { fromLabel: "A", toLabel: "B", amountMinor: 0 })).toEqual({ ok: false, code: "invalid_amount" });
  });
  it("covers overspending only from unspent money and rolls over by policy", () => {
    expect(coverOverspendAmount(envelopes[0], envelopes[1])).toBe(2500);
    expect(nextEnvelopeRollover(envelopes[1], false)).toBe(0);
    expect(nextEnvelopeRollover(envelopes[1], true)).toBe(-2500);
    expect(nextEnvelopeRollover(envelopes[0], false)).toBe(8000);
  });
  it("cannot assign more than the funding", () => {
    expect(codes(validateEnvelopes(14000, envelopes))).toEqual(["over_assigned"]);
  });
});

describe("validation per method", () => {
  it("simple, category, zero-based, goal and revenue & expense each have their own rules", () => {
    expect(codes(validateSpendingLimit({ limitMinor: 100, alertPercent: 101 }))).toEqual(["invalid_alert_percent"]);
    expect(codes(validateCategoryLines(1000, [{ label: "X", category: null, plannedMinor: -1, actualMinor: 0 }]))).toEqual(["missing_category", "invalid_amount"]);
    expect(codes(validateZeroBasedLines(100, [{ label: "X", kind: "fun" as never, plannedMinor: 10, actualMinor: null }]))).toEqual(["invalid_kind"]);
    expect(codes(zeroBasedActivationIssues(100, [{ label: "X", kind: "savings", plannedMinor: 99, actualMinor: null }]))).toEqual(["not_balanced"]);
    expect(codes(zeroBasedActivationIssues(100, [{ label: "X", kind: "savings", plannedMinor: 100, actualMinor: null }]))).toEqual([]);
    expect(codes(validateGoal({ targetMinor: 0, targetDate: "2027-02-30", frequency: "daily" as never, plannedContributionMinor: 0, baselineMinor: -1 })))
      .toEqual(["invalid_target", "invalid_date", "invalid_frequency", "invalid_contribution", "invalid_amount"]);
    expect(codes(validateRevenueExpense({ expected_revenue: 100, tax_reserve: -1 }))).toEqual(["invalid_amount"]);
  });
  it("hybrid rejects unknown or duplicate components", () => {
    expect(codes(validateHybridComponents(["goal", "goal", "magic"]))).toEqual(["duplicate_component", "unknown_component", "too_few_components"]);
    expect(codes(validateHybridComponents(["percentage", "revenue_expense"]))).toEqual([]);
  });
  it("hybrid percentage + revenue & expense applies shares to expected revenue", () => {
    const planned = { expected_revenue: 200000, cost_of_goods: 0, fixed_operating_expenses: 0, variable_operating_expenses: 0, tax_reserve: 0, capital_expenditures: 0, financing_obligations: 0, owner_distributions: 0, cash_reserve: 0 };
    const plan = hybridPlan({ components: ["percentage", "revenue_expense"], totalMinor: 1, alertPercent: 90, progress: { elapsedDays: 5, totalDays: 30 },
      percentage: { basisMinor: null, basisSource: "amount", lines: [{ label: "Tax", basisPoints: 2500 }] },
      revenueExpense: { planned, actualRevenueMinor: 50000, actualExpensesMinor: 0 } });
    expect(plan.percentage?.basisSource).toBe("expected_revenue");
    expect(plan.percentage?.lines[0].plannedMinor).toBe(50000);
  });
});

describe("goal calendar (6.5)", () => {
  it("counts real months, not 30-day blocks", () => {
    expect(monthsCeil("2027-01-31", "2027-02-28")).toBe(1);
    expect(goalPeriodsRemaining("2026-12-02", "2026-12-20", "monthly")).toBe(1);
    expect(goalPeriodsRemaining("2026-12-02", "2026-12-30", "biweekly")).toBe(2);
    expect(addMonthsIso("2028-01-31", 1)).toBe("2028-02-29");
  });
});
