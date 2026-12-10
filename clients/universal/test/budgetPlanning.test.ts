import { expect, it } from "vitest";
import { loadBudgetPlan, FORECAST_FIELDS, type ForecastInputs } from "../src/services/budgetPlanning";
import { editBudgetPlan, loadBudgetActuals } from "../src/services/budgetPlanningDevice";
import { newStore } from "./helpers";

it("persists a template method, atomically transfers whole cents and refuses stale or over-limit edits", async () => {
  const { store } = await newStore();
  await store.ledger.saveBudget({ period: "month", amountCents: 11000, planningMethod: "zero_based" });
  const id = (await store.ledger.budgets())[0].id;
  let saved = await loadBudgetPlan(store, id);
  expect(saved.plan.method).toEqual("zero_based");
  saved = await editBudgetPlan(store, id, saved, { operation: "allocate", allocation: { label: "Food", amountCents: 6099 } });
  saved = await editBudgetPlan(store, id, saved, { operation: "allocate", allocation: { label: "Travel", amountCents: 4001 } });
  const transfer = { operation: "transfer", from: "Food", to: "Travel", amountCents: 501 } as const;
  await editBudgetPlan(store, id, saved, transfer);
  await expect(editBudgetPlan(store, id, saved, transfer)).rejects.toThrow("conflict");
  const reloaded = await loadBudgetPlan(store, id);
  expect(reloaded.plan.allocations.map((line) => line.amountCents)).toEqual([5598, 4502]);
  await expect(editBudgetPlan(store, id, reloaded, { operation: "allocate", allocation: { label: "New", amountCents: 1000 } })).rejects.toThrow("over_limit");
  await expect(store.ledger.saveBudget({ id, period: "month", amountCents: 10000 })).rejects.toThrow();
  expect((await loadBudgetPlan(store, id)).plan.revisions).toHaveLength(3);
});

it("keeps legacy budgets usable, rejects invalid goals and restores plan children on device undo", async () => {
  const { store } = await newStore();
  await store.ledger.saveBudget({ period: "year", amountCents: 100000 });
  const id = (await store.ledger.budgets())[0].id;
  const legacy = await loadBudgetPlan(store, id);
  expect(legacy.document).toBeNull();
  const goal = { amountCents: 25000, date: "2027-04-22", frequency: "weekly" as const };
  await expect(editBudgetPlan(store, id, legacy, { operation: "goal", goal: { ...goal, date: "2027-02-30" } })).rejects.toThrow("invalid");
  const withGoal = await editBudgetPlan(store, id, legacy, { operation: "goal", goal });
  const paused = await editBudgetPlan(store, id, withGoal, { operation: "transition", status: "paused", reason: "Seasonal pause" });
  expect(paused.plan.revisions).toHaveLength(2);
  await expect(editBudgetPlan(store, id, paused, { operation: "transition", status: "draft", reason: "" })).rejects.toThrow("invalid");
  await store.record("budget", (scoped) => scoped.ledger.deleteBudget(id));
  const history = await store.history.state();
  await store.history.step("undo", history.undo!.id);
  expect((await loadBudgetPlan(store, id)).plan).toEqual(paused.plan);
});


it("retains percentage shares, forecast inputs and a manually supplied contribution", async () => {
  const { store } = await newStore();
  await store.ledger.saveBudget({ period: "year", amountCents: 11000, planningMethod: "hybrid" });
  const id = (await store.ledger.budgets())[0].id;
  let current = await loadBudgetPlan(store, id);
  current = await editBudgetPlan(store, id, current, { operation: "percentage", label: "Food", basisPoints: 1225 });
  await expect(editBudgetPlan(store, id, current, { operation: "percentage", label: "Rent", basisPoints: 9000 })).rejects.toThrow("over_percent");
  const inputs = Object.fromEntries(FORECAST_FIELDS.map((key) => [key, key === "expected_revenue" ? 25000 : 0])) as ForecastInputs;
  current = await editBudgetPlan(store, id, current, { operation: "forecast", inputs });
  current = await editBudgetPlan(store, id, current, { operation: "goal", goal: { amountCents: 10000, date: "2026-03-01", frequency: "weekly" } });
  current = await editBudgetPlan(store, id, current, { operation: "contributed", amountCents: 2400 });
  const { goalStatus } = await import("../../../packages/finance-core/src/budget/engine");
  const goal = goalStatus({ targetMinor: current.plan.goal!.amountCents, currentMinor: current.plan.contributedCents!, asOf: "2026-02-01", targetDate: "2026-03-01", frequency: "weekly" });
  expect(goal.requiredContributionMinor).toBe(1900);
  expect((await loadBudgetPlan(store, id)).plan.forecast).toEqual(inputs);
});

// --- method-specific local plans (spec §6), same rules as Finance::BudgetMethods ------------------------
import { budgetMethodStatus, planWithEdit, initialBudgetPlan, type PlanEdit, type StoredPlan } from "../src/services/budgetPlanning";
import { localToday } from "@billie/finance-core";

async function methodBook(method: Parameters<typeof initialBudgetPlan>[0], amountCents: number) {
  const { store } = await newStore();
  await store.ledger.setBookCurrency("USD");
  const account = await store.ledger.createAccount({ name: "ZXQ Checking", type: "checking", openingBalanceCents: 100000 });
  const entry = (kind: "expense" | "income", category: string, cents: number) =>
    store.ledger.createEntry({ kind, amountCents: cents, occurredOn: localToday(), accountId: account.id, category, description: `ZXQ ${category}` });
  await store.ledger.saveBudget({ period: "month", amountCents, planningMethod: method });
  const id = (await store.ledger.budgets())[0].id;
  let current: StoredPlan = await loadBudgetPlan(store, id);
  const edit = async (change: PlanEdit) => (current = await editBudgetPlan(store, id, current, change));
  const status = async () => budgetMethodStatus(current.plan, current.limit, await loadBudgetActuals(store, id));
  return { store, id, entry, edit, status, get current() { return current; } };
}

it("category plans link lines to subtrees and refuse parent/child overlap", async () => {
  const book = await methodBook("category", 50000);
  await book.edit({ operation: "allocate", allocation: { label: "Food & dining", amountCents: 30000 } });
  await expect(book.edit({ operation: "allocate", allocation: { label: "Groceries", amountCents: 1000 } })).rejects.toThrow("overlapping_categories");
  await expect(book.edit({ operation: "allocate", allocation: { label: "Rent", amountCents: 25000, category: "Housing" } })).rejects.toThrow("over_allocated");
  await book.edit({ operation: "allocate", allocation: { label: "Home", amountCents: 20000, category: "Housing" } });
  await book.entry("expense", "Groceries", 4000);
  await book.entry("expense", "Shopping", 500);
  const status = await book.status() as ReturnType<typeof import("../../../packages/finance-core/src/budget/methods").categoryPlan>;
  expect(status.lines.map((line) => line.actualMinor)).toEqual([4000, 0]);
  expect(status.unplannedActualMinor).toBe(500);
});

it("envelopes move only unspent money and zero-based plans activate only when balanced", async () => {
  const envelopes = await methodBook("envelope", 10000);
  await envelopes.edit({ operation: "allocate", allocation: { label: "Food", amountCents: 6000, category: "Food & dining" } });
  await envelopes.edit({ operation: "allocate", allocation: { label: "Fun", amountCents: 4000, category: "Entertainment" } });
  await expect(envelopes.edit({ operation: "allocate", allocation: { label: "More", amountCents: 1 } })).rejects.toThrow("over_assigned");
  await envelopes.entry("expense", "Groceries", 5000);
  await expect(envelopes.edit({ operation: "transfer", from: "Food", to: "Fun", amountCents: 2000 })).rejects.toThrow("insufficient_envelope_balance");
  await envelopes.edit({ operation: "transfer", from: "Food", to: "Fun", amountCents: 1000 });
  await envelopes.edit({ operation: "rollover", label: "Fun", amountCents: -750 });
  const status = await envelopes.status() as ReturnType<typeof import("../../../packages/finance-core/src/budget/methods").envelopePlan>;
  expect(status.envelopes.map((line) => line.availableMinor)).toEqual([5000, 4250]);

  const zero = await methodBook("zero_based", 30000);
  expect(zero.current.plan.status).toBe("draft");
  await zero.edit({ operation: "allocate", allocation: { label: "Rent", amountCents: 20000 } });
  await expect(zero.edit({ operation: "transition", status: "active", reason: "" })).rejects.toThrow("not_balanced");
  await zero.edit({ operation: "allocate", allocation: { label: "Emergency", amountCents: 10000, kind: "savings" } });
  await zero.edit({ operation: "transition", status: "active", reason: "" });
  expect(zero.current.plan.status).toBe("active");
});

it("applies saved and legacy envelope carry only in the period in which it was set", async () => {
  const book = await methodBook("envelope", 10000);
  await book.store.ledger.setMonthStartDay(15);
  const allocation = await book.edit({ operation: "allocate", allocation: { label: "Food", amountCents: 5000 } });
  const edit = { operation: "rollover", label: "Food", amountCents: -750 } as const;
  const saved = await editBudgetPlan(book.store, book.id, allocation, edit, "2026-12-14");
  expect(saved.plan.envelopeRolloverPeriods).toEqual({ Food: "2026-11-15" });

  const rolloverPlan = async (on: string, plan = saved.plan) => {
    const actuals = await loadBudgetActuals(book.store, book.id, on);
    return budgetMethodStatus(plan, saved.limit, actuals) as ReturnType<typeof import("../../../packages/finance-core/src/budget/methods").envelopePlan>;
  };
  expect((await rolloverPlan("2026-12-14")).envelopes[0].availableMinor).toBe(4250);
  expect((await rolloverPlan("2026-12-15")).envelopes[0].availableMinor).toBe(5000);

  const legacy = { ...saved.plan, envelopeRolloverPeriods: undefined, revisions: [{ at: "2026-12-13T12:00:00.000Z", edit }] };
  expect((await rolloverPlan("2026-12-14", legacy)).envelopes[0].availableMinor).toBe(4250);
  expect((await rolloverPlan("2026-12-15", legacy)).envelopes[0].availableMinor).toBe(5000);
});

it("percentage presets split exactly, income basis is never invented, goals and hybrids follow their rules", async () => {
  const pct = await methodBook("percentage", 100001);
  await expect(pct.edit({ operation: "allocate", allocation: { label: "X", amountCents: 1 } })).rejects.toThrow("not_for_method");
  await pct.edit({ operation: "preset", labels: { needs: "Necesidades" } });
  let status = await pct.status() as ReturnType<typeof import("../../../packages/finance-core/src/budget/methods").percentagePlanExact>;
  expect(status.lines.map((line) => [line.label, line.plannedMinor])).toEqual([["Necesidades", 50001], ["Wants", 30000], ["Savings", 20000]]);
  await pct.edit({ operation: "funding_basis", basis: "income" });
  status = await pct.status() as typeof status;
  expect(status.basisMinor).toBeNull();
  await pct.entry("income", "Salary", 200000);
  status = await pct.status() as typeof status;
  expect(status.basisMinor).toBe(200000);

  const goal = await methodBook("goal", 100);
  await expect(goal.edit({ operation: "contribution", on: "2026-11-15", amountCents: 100 })).rejects.toThrow("missing_goal");
  await goal.edit({ operation: "goal", goal: { amountCents: 120000, date: "2027-05-15", frequency: "monthly" } });
  await goal.edit({ operation: "contribution", on: "2026-11-01", amountCents: 15000 });
  await goal.edit({ operation: "planned_contribution", amountCents: 15000 });
  const fixed = { ...(await loadBudgetActuals(goal.store, goal.id)), asOf: "2026-11-15" };
  const goalStatus = budgetMethodStatus(goal.current.plan, goal.current.limit, fixed) as ReturnType<typeof import("../../../packages/finance-core/src/budget/methods").goalPlan>;
  expect([goalStatus.currentMinor, goalStatus.periodsRemaining, goalStatus.requiredContributionMinor, goalStatus.estimatedCompletionDate]).toEqual([15000, 6, 17500, "2027-06-15"]);

  const hybrid = initialBudgetPlan("hybrid");
  const ctx = { limit: 90000 };
  expect(() => planWithEdit(hybrid, { operation: "components", components: ["category", "envelope"] }, ctx)).toThrow("multiple_allocation_bases");
  const travel = planWithEdit(hybrid, { operation: "components", components: ["category", "simple"] }, ctx);
  expect(() => planWithEdit(travel, { operation: "limit", amountCents: 100000, window: "day" }, ctx)).toThrow("limit_exceeds_budget");
  expect(planWithEdit(travel, { operation: "limit", amountCents: 3000, window: "day" }, ctx).limit).toEqual({ amountCents: 3000, window: "day" });
});

it("revenue & expense named lines get their own actual, independent of the aggregate totals", async () => {
  const book = await methodBook("revenue_expense", 100000);
  await expect(book.edit({ operation: "forecast_line", label: "Salary", amountCents: 400000, kind: "bogus" as unknown as "revenue" })).rejects.toThrow("invalid");
  const inputs = Object.fromEntries(FORECAST_FIELDS.map((key) => [key, key === "expected_revenue" ? 500000 : key === "fixed_operating_expenses" ? 150000 : 0])) as ForecastInputs;
  await book.edit({ operation: "forecast", inputs });
  await book.edit({ operation: "forecast_line", label: "Salary", amountCents: 400000, kind: "revenue", category: "Salary" });
  await book.edit({ operation: "forecast_line", label: "Rent", amountCents: 150000, kind: "expense", category: "Housing" });
  await book.edit({ operation: "forecast_line", label: "Side hustle", amountCents: 50000, kind: "revenue" });
  await book.entry("income", "Salary", 420000);
  await book.entry("expense", "Housing", 145000);
  const status = await book.status() as ReturnType<typeof import("../../../packages/finance-core/src/budget/methods").revenueExpensePlan>;
  const lines = Object.fromEntries(status.lines.map((line) => [line.label, line]));
  expect([lines.Salary.plannedMinor, lines.Salary.actualMinor, lines.Salary.varianceMinor]).toEqual([400000, 420000, 20000]);
  expect([lines.Rent.plannedMinor, lines.Rent.actualMinor, lines.Rent.varianceMinor]).toEqual([150000, 145000, -5000]);
  expect(lines["Side hustle"].actualMinor).toBeNull();
  expect(status.issues).toContainEqual({ code: "missing_category", label: "Side hustle", severity: "warning" });
  await book.edit({ operation: "remove", label: "Side hustle" });
  expect(((await book.status()) as typeof status).lines).toHaveLength(2);
});
