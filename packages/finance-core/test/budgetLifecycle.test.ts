import type { BudgetLifecycleStatus } from "../src/ledger/domain";
import { BUDGET_STATUSES } from "../src/ledger/domain";
import {
  LIFECYCLE_TRANSITIONS, activationStatus, alertsEnabled, allowedTransitions, checkTransition, countsInActiveTotals, dueTransition, planEditable, tracksTransactions,
  type LifecycleSubject,
} from "../src/budget/lifecycle";

const today = "2026-12-03";
const monthly = (status: BudgetLifecycleStatus): LifecycleSubject => ({ status, period: { kind: "month" } });

describe("budget lifecycle state machine (§12)", () => {
  it("covers exactly the six persistent states", () => {
    expect(Object.keys(LIFECYCLE_TRANSITIONS).sort()).toEqual([...BUDGET_STATUSES].sort());
  });

  it("allows every listed transition and forbids every other pair", () => {
    for (const from of BUDGET_STATUSES) {
      for (const to of BUDGET_STATUSES) {
        const subject: LifecycleSubject = { status: from, period: { kind: "month", ...(to === "scheduled" ? { startsOn: "2027-01-01" } : {}) }, goalReached: from === "archived" };
        const result = checkTransition(subject, to, today);
        if (LIFECYCLE_TRANSITIONS[from].includes(to)) expect(result, `${from}→${to}`).toEqual({ ok: true });
        else expect(result, `${from}→${to}`).toEqual({ ok: false, error: "transition_not_allowed" });
      }
    }
  });

  it("forbids reviving an archived or completed budget straight into active monitoring", () => {
    expect(checkTransition(monthly("archived"), "active", today).error).toBe("transition_not_allowed");
    expect(checkTransition(monthly("completed"), "active", today).error).toBe("transition_not_allowed");
    expect(checkTransition(monthly("draft"), "paused", today).error).toBe("transition_not_allowed");
    expect(checkTransition(monthly("active"), "draft", today).error).toBe("transition_not_allowed");
  });

  it("guards dates: schedule needs a future start, activation needs a started and unended period", () => {
    expect(checkTransition(monthly("draft"), "scheduled", today).error).toBe("start_date_required");
    expect(checkTransition({ status: "draft", period: { kind: "month", startsOn: today } }, "scheduled", today).error).toBe("start_not_in_future");
    expect(checkTransition({ status: "draft", period: { kind: "month", startsOn: "2026-12-04" } }, "active", today).error).toBe("start_in_future");
    expect(checkTransition({ status: "draft", period: { kind: "custom_range", startsOn: "2026-11-01", endsOn: "2026-11-30" } }, "active", today).error).toBe("period_ended");
    expect(checkTransition({ status: "paused", period: { kind: "custom_range", startsOn: "2026-11-01", endsOn: "2026-12-31" } }, "active", today)).toEqual({ ok: true });
    expect(checkTransition(monthly("active"), "bogus", today).error).toBe("status_invalid");
  });

  it("unarchiving restores to completed only when the budget is not still running", () => {
    expect(checkTransition({ status: "archived", period: { kind: "month" } }, "completed", today).error).toBe("unarchive_requires_ended");
    expect(checkTransition({ status: "archived", period: { kind: "custom_range", startsOn: "2026-01-01", endsOn: "2026-02-01" } }, "completed", today)).toEqual({ ok: true });
  });

  it("activation picks active or scheduled from the start date", () => {
    expect(activationStatus({ kind: "month" }, today)).toBe("active");
    expect(activationStatus({ kind: "custom_range", startsOn: "2026-12-20", endsOn: "2027-01-04" }, today)).toBe("scheduled");
  });

  it("automatic transitions are deterministic rules", () => {
    expect(dueTransition({ status: "scheduled", period: { kind: "custom_range", startsOn: "2026-12-03", endsOn: "2026-12-10" } }, today)).toEqual({ to: "active", reason: "start_reached" });
    expect(dueTransition({ status: "scheduled", period: { kind: "custom_range", startsOn: "2026-11-01", endsOn: "2026-11-10" } }, today)).toEqual({ to: "completed", reason: "end_passed" });
    expect(dueTransition({ status: "active", period: { kind: "custom_range", startsOn: "2026-11-01", endsOn: "2026-12-02" } }, today)).toEqual({ to: "completed", reason: "end_passed" });
    expect(dueTransition({ status: "active", period: { kind: "custom_range", startsOn: "2026-11-01", endsOn: "2026-12-03" } }, today)).toBeNull();
    expect(dueTransition({ status: "active", period: { kind: "until_goal_reached", startsOn: "2026-01-01" }, goalReached: true }, today)).toEqual({ to: "completed", reason: "goal_reached" });
    expect(dueTransition(monthly("active"), today)).toBeNull(); // recurring budgets roll over, they don't complete
    expect(dueTransition(monthly("draft"), today)).toBeNull(); // drafts never move by themselves
    expect(dueTransition(monthly("archived"), today)).toBeNull();
  });

  it("state effects: totals, alerts, matching, editing", () => {
    expect(BUDGET_STATUSES.filter(countsInActiveTotals)).toEqual(["active"]);
    expect(BUDGET_STATUSES.filter(alertsEnabled)).toEqual(["active"]);
    expect(BUDGET_STATUSES.filter(tracksTransactions)).toEqual(["active", "paused", "completed"]);
    expect(BUDGET_STATUSES.filter(planEditable)).toEqual(["draft", "scheduled", "active", "paused"]);
    expect(allowedTransitions("paused")).toEqual(["active", "completed", "archived"]);
  });
});
