import { expect, it } from "vitest";
import { editBudgetPlan, loadBudgetPlan, FORECAST_FIELDS, type ForecastInputs } from "../src/services/budgetPlanning";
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
