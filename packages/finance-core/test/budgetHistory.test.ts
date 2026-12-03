import { compareHistory, forecastPeriod, historyRows } from "../src/budget/history";

describe("budget history (§13) and comparisons (§16)", () => {
  const records = [
    { from: "2026-09-01", to: "2026-09-30", plannedMinor: 50000, spentMinor: 40000, closed: true },
    { from: "2026-10-01", to: "2026-10-31", plannedMinor: 50000, carriedInMinor: 10000, spentMinor: 45000, closed: true },
    { from: "2026-11-01", to: "2026-11-30", plannedMinor: 50000, spentMinor: 55000, closed: true },
  ];

  it("rows keep their own plan, carry and variance", () => {
    expect(historyRows(records).map((r) => [r.availableMinor, r.varianceMinor, r.over])).toEqual([[50000, 10000, false], [60000, 15000, false], [50000, -5000, true]]);
    expect(historyRows([{ from: "2026-12-01", to: null, plannedMinor: 0, spentMinor: 10 }])[0].utilization).toBeNull();
  });

  it("compares the current period with previous and average", () => {
    const current = { from: "2026-12-01", to: "2026-12-31", plannedMinor: 50000, spentMinor: 30000, closed: false };
    const comparison = compareHistory([...records, current], current);
    expect(comparison).toMatchObject({ periods: 3, averageSpentMinor: 46667, changeFromPreviousMinor: -25000, changeFromAverageMinor: -16667, overCount: 1, underCount: 2, trend: "rising" });
    expect(comparison.changeFromPreviousPercent).toBe(-45.45);
    expect(compareHistory(records.slice(0, 2)).trend).toBe("insufficient_data");
    expect(compareHistory([]).averageSpentMinor).toBeNull();
  });

  it("forecasts end-of-period spending from pace plus known recurring expenses", () => {
    // 75% spent at the halfway point of a 30-day period (the spec's example).
    const f = forecastPeriod({ window: { from: "2026-11-01", to: "2026-11-30" }, today: "2026-11-15", availableMinor: 40000, spentMinor: 30000 });
    expect(f).toMatchObject({ elapsedDays: 15, totalDays: 30, utilization: 0.75, reliable: true, projectedSpentMinor: 60000, projectedVarianceMinor: -20000, projectedOver: true, remainingMinor: 10000 });
    expect(f.paceRatio).toBeCloseTo(1.5);
    expect(f.dailyAllowanceMinor).toBe(666);
    const withBills = forecastPeriod({ window: { from: "2026-11-01", to: "2026-11-30" }, today: "2026-11-15", availableMinor: 100000, spentMinor: 30000, upcomingRecurringMinor: 5000 });
    expect(withBills.projectedSpentMinor).toBe(65000);
  });

  it("reports the limitation instead of a fabricated forecast", () => {
    expect(forecastPeriod({ window: { from: "2026-12-01", to: "2026-12-31" }, today: "2026-12-02", availableMinor: 40000, spentMinor: 9000 })).toMatchObject({ reliable: false, limitation: "too_early", projectedSpentMinor: null });
    expect(forecastPeriod({ window: { from: "2026-12-01", to: null }, today: "2026-12-20", availableMinor: 40000, spentMinor: 9000 })).toMatchObject({ reliable: false, limitation: "open_ended", projectedSpentMinor: null });
    expect(forecastPeriod({ window: { from: "2026-12-01", to: "2026-12-31" }, today: "2026-12-20", availableMinor: 0, spentMinor: 9000 })).toMatchObject({ limitation: "no_plan" });
    expect(forecastPeriod({ window: { from: "2026-12-01", to: "2026-12-31" }, today: "2027-01-05", availableMinor: 40000, spentMinor: 41000 })).toMatchObject({ projectedSpentMinor: 41000, projectedOver: true, dailyAllowanceMinor: null });
  });
});
