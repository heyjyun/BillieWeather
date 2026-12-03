import { dueNotifications, preferenceProblems, resolvePreferences, DEFAULT_AUTOMATION } from "../src/budget/notifications";

const base = { budgetId: 7, status: "active" as const, window: { from: "2026-12-01", to: "2026-12-31" }, today: "2026-12-15", availableMinor: 50000, spentMinor: 0 };

describe("budget notifications (§18)", () => {
  it("defaults are optional and sensible; automation is opt-in", () => {
    expect(resolvePreferences(null).approachingThresholds).toEqual([80]);
    expect(DEFAULT_AUTOMATION.autoRenew).toBe(false);
    expect(dueNotifications({ ...base, spentMinor: 10000 })).toEqual([]);
  });

  it("approaching, over and forecast-over, each once per period", () => {
    const first = dueNotifications({ ...base, spentMinor: 41000, projectedSpentMinor: 80000 });
    expect(first.map((n) => n.kind)).toEqual(["approaching_limit", "forecast_over"]);
    expect(first[0].dedupeKey).toBe("budget:7:2026-12-01..2026-12-31:approaching_limit:80");
    const sent = first.map((n) => n.dedupeKey);
    expect(dueNotifications({ ...base, spentMinor: 42000, projectedSpentMinor: 81000 }, null, sent)).toEqual([]);
    const over = dueNotifications({ ...base, spentMinor: 52000 }, null, sent);
    expect(over).toEqual([{ kind: "over_limit", dedupeKey: "budget:7:2026-12-01..2026-12-31:over_limit", amountMinor: 2000 }]);
    expect(dueNotifications({ ...base, spentMinor: 60000 }, null, [...sent, over[0].dedupeKey])).toEqual([]);
    // A new period is a new event.
    expect(dueNotifications({ ...base, window: { from: "2027-01-01", to: "2027-01-31" }, today: "2027-01-20", spentMinor: 45000 }, null, sent).map((n) => n.kind)).toEqual(["approaching_limit"]);
  });

  it("only the highest crossed threshold, never a lower one after a higher one", () => {
    const prefs = { approachingThresholds: [50, 80, 90] };
    expect(dueNotifications({ ...base, spentMinor: 46000 }, prefs).map((n) => n.threshold)).toEqual([90]);
    expect(dueNotifications({ ...base, spentMinor: 41000 }, prefs, ["budget:7:2026-12-01..2026-12-31:approaching_limit:90"])).toEqual([]);
  });

  it("never alerts for non-active budgets or when disabled", () => {
    for (const status of ["draft", "scheduled", "paused", "completed", "archived"] as const) {
      expect(dueNotifications({ ...base, status, spentMinor: 90000 })).toEqual([]);
    }
    expect(dueNotifications({ ...base, spentMinor: 90000 }, { enabled: false })).toEqual([]);
    expect(dueNotifications({ ...base, spentMinor: 90000 }, { kinds: { over_limit: false } as never })).toEqual([]);
  });

  it("deadlines, recurring expenses, savings milestones, funding shortfalls and period review", () => {
    const due = dueNotifications({ ...base, today: "2026-12-29", spentMinor: 100,
      upcomingRecurring: [{ id: "r1", date: "2026-12-31", amountMinor: 1500 }, { id: "r2", date: "2027-01-20", amountMinor: 900 }],
      goal: { targetMinor: 100000, currentMinor: 52000, targetDate: "2027-06-30" }, fundingShortfallMinor: 3000 }, { kinds: { recurring_upcoming: true } as never });
    expect(due.map((n) => n.dedupeKey)).toEqual([
      "budget:7:deadline:2026-12-31", "budget:7:recurring:r1:2026-12-31", "budget:7:milestone:50", "budget:7:2026-12-01..2026-12-31:funding_shortfall",
    ]);
    const review = dueNotifications({ ...base, window: { from: "2026-11-01", to: "2026-11-30" }, today: "2026-12-01", spentMinor: 100 });
    expect(review.map((n) => n.kind)).toEqual(["period_review"]);
  });

  it("validates preferences", () => {
    expect(preferenceProblems({ approachingThresholds: [80, 95] })).toEqual([]);
    expect(preferenceProblems({ approachingThresholds: [0] })).toEqual(["threshold_invalid"]);
    expect(preferenceProblems({ deadlineLeadDays: 90 })).toEqual(["lead_days_invalid"]);
    expect(preferenceProblems({ kinds: { spam: true } as never })).toEqual(["kind_invalid"]);
  });
});
