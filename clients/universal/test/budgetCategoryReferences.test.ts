// NIGHTLY_REVIEW F4 on the device: renaming, merging or removing a category keeps every local budget (its scope,
// plan lines and percentage shares) on the same spending, and never deletes a budget. Device twin of
// test/services/finance/budget_category_references_test.rb. Synthetic data only.
import { expect, it } from "vitest";
import { loadBudgetPlan } from "../src/services/budgetPlanning";
import { editBudgetPlan, loadBudgetActuals } from "../src/services/budgetPlanningDevice";
import { newStore } from "./helpers";

async function book() {
  const { store } = await newStore();
  await store.ledger.setBookCurrency("USD");
  const account = await store.ledger.createAccount({ name: "ZXQ Checking", type: "checking", openingBalanceCents: 1000000 });
  const spend = async (category: string, cents: number) =>
    (await store.ledger.createEntry({ kind: "expense", amountCents: cents, occurredOn: "2026-11-10", accountId: account.id, category, description: `ZXQ ${category}` }))[0];
  await store.addCategory("Fd06 Dining", null, "expense");
  await store.addCategory("Fd06 Coffee", "Fd06 Dining");
  await store.addCategory("Fd06 Travel", null, "expense");
  await spend("Fd06 Dining", 4000);
  await spend("Fd06 Coffee", 1500);
  await spend("Fd06 Travel", 20000);
  const budgetId = async (period: string, category: string | null) =>
    Number((await store.sql.select<{ id: number }>("SELECT id FROM budgets WHERE period = ? AND category IS ?", [period, category]))[0].id);
  return { store, spend, budgetId };
}

const lineActuals = async (store: Awaited<ReturnType<typeof book>>["store"], id: number) => {
  const { plan } = await loadBudgetPlan(store, id);
  const actuals = await loadBudgetActuals(store, id, "2026-11-15");
  return plan.allocations.map((line) => {
    if (!line.category) return [line.label, null];
    const names = actuals.tree.has(line.category) ? actuals.tree.subtreeSet(line.category) : new Set([line.category.toLowerCase()]);
    let total = 0;
    for (const [name, value] of actuals.byCategory) if (names.has(name)) total += value;
    return [line.label, total];
  });
};

it("rename: the budget, its plan lines and its percentage shares follow, and the line still counts the same entries", async () => {
  const { store, budgetId } = await book();
  await store.ledger.saveBudget({ period: "month", amountCents: 50000, planningMethod: "category" });
  await store.ledger.saveBudget({ period: "year", category: "Fd06 Dining", amountCents: 90000 });
  const id = await budgetId("month", null);
  let saved = await loadBudgetPlan(store, id);
  saved = await editBudgetPlan(store, id, saved, { operation: "allocate", allocation: { label: "Meals", amountCents: 10000, category: "Fd06 Dining" } });
  expect(await lineActuals(store, id)).toEqual([["Meals", 5500]]);

  await store.renameCategory("Fd06 Dining", "Fd06 Restaurants");

  const { plan } = await loadBudgetPlan(store, id);
  expect(plan.allocations).toEqual([{ label: "Meals", amountCents: 10000, category: "Fd06 Restaurants" }]);
  expect(plan.revisions).toHaveLength(1);
  expect(plan.revisions[0].edit).toMatchObject({ operation: "allocate", allocation: { category: "Fd06 Dining" } });
  expect(await lineActuals(store, id)).toEqual([["Meals", 5500]]);
  const yearly = (await store.ledger.budgets("2026-11-15")).find((budget) => budget.period === "year")!;
  expect(yearly.category).toBe("Fd06 Restaurants");
  expect(yearly.status.spentMinor).toBe(5500);
});

it("rename is undone as one step with the plan document", async () => {
  const { store, budgetId } = await book();
  await store.ledger.saveBudget({ period: "month", amountCents: 50000, planningMethod: "category" });
  const id = await budgetId("month", null);
  await editBudgetPlan(store, id, await loadBudgetPlan(store, id), { operation: "allocate", allocation: { label: "Meals", amountCents: 10000, category: "Fd06 Dining" } });
  await store.record("category", (scoped) => scoped.renameCategory("Fd06 Dining", "Fd06 Restaurants"));
  expect((await loadBudgetPlan(store, id)).plan.allocations[0].category).toBe("Fd06 Restaurants");
  const history = await store.history.state();
  await store.history.step("undo", history.undo!.id);
  expect((await loadBudgetPlan(store, id)).plan.allocations[0].category).toBe("Fd06 Dining");
  expect((await store.categoryTree()).has("Fd06 Dining")).toBe(true);
});

it("merge: lines follow the entries, and a line the destination would duplicate is unlinked, not deleted", async () => {
  const { store, budgetId } = await book();
  await store.ledger.saveBudget({ period: "month", amountCents: 50000, planningMethod: "category" });
  const id = await budgetId("month", null);
  let saved = await loadBudgetPlan(store, id);
  saved = await editBudgetPlan(store, id, saved, { operation: "allocate", allocation: { label: "Coffee", amountCents: 5000, category: "Fd06 Coffee" } });
  saved = await editBudgetPlan(store, id, saved, { operation: "allocate", allocation: { label: "Trips", amountCents: 30000, category: "Fd06 Travel" } });

  await store.mergeCategory("Fd06 Coffee", "Fd06 Travel");

  const { plan } = await loadBudgetPlan(store, id);
  expect(plan.allocations).toEqual([{ label: "Coffee", amountCents: 5000, category: null }, { label: "Trips", amountCents: 30000, category: "Fd06 Travel" }]);
  expect(await lineActuals(store, id)).toEqual([["Coffee", null], ["Trips", 21500]]);
});

it("remove never deletes a budget: it follows the entries, or is archived with its plan when the destination has one", async () => {
  const { store, budgetId } = await book();
  await store.ledger.saveBudget({ period: "month", category: "Fd06 Coffee", amountCents: 5000 });
  await store.ledger.saveBudget({ period: "year", category: "Fd06 Coffee", amountCents: 60000, planningMethod: "category" });
  await store.ledger.saveBudget({ period: "year", category: "Fd06 Dining", amountCents: 200000 });
  const blocked = await budgetId("year", "Fd06 Coffee");
  await editBudgetPlan(store, blocked, await loadBudgetPlan(store, blocked), { operation: "allocate", allocation: { label: "Beans", amountCents: 10000, category: "Fd06 Coffee" } });

  await store.deleteCategory("Fd06 Coffee");

  const rows = await store.sql.select<{ period: string; category: string; status: string }>("SELECT period, category, status FROM budgets ORDER BY period, category");
  expect(rows).toEqual([
    { period: "month", category: "Fd06 Dining", status: "active" },
    { period: "year", category: "Fd06 Coffee", status: "archived" },
    { period: "year", category: "Fd06 Dining", status: "active" },
  ]);
  const { plan } = await loadBudgetPlan(store, blocked);
  expect(plan.status).toBe("archived");
  expect(plan.allocations).toEqual([{ label: "Beans", amountCents: 10000, category: "Fd06 Dining" }]);
  expect(plan.revisions.at(-1)!.edit).toEqual({ operation: "transition", status: "archived", reason: "category_removed" });
});

it("removing a top-level category archives its scope and disconnects its allocation lines", async () => {
  const { store, budgetId, spend } = await book();
  await spend("Uncategorized", 7000);
  await store.ledger.saveBudget({ period: "month", category: "Fd06 Travel", amountCents: 40000, planningMethod: "category" });
  const id = await budgetId("month", "Fd06 Travel");
  await editBudgetPlan(store, id, await loadBudgetPlan(store, id),
    { operation: "allocate", allocation: { label: "Holiday", category: "Fd06 Travel", amountCents: 20000 } });

  await store.deleteCategory("Fd06 Travel");

  expect(await store.sql.select("SELECT category, status FROM budgets WHERE id = ?", [id])).toEqual([{ category: "Fd06 Travel", status: "archived" }]);
  const { plan } = await loadBudgetPlan(store, id);
  expect(plan.allocations).toEqual([{ label: "Holiday", category: null, amountCents: 20000 }]);
  expect(plan.revisions.at(-1)?.edit).toEqual({ operation: "transition", status: "archived", reason: "category_removed" });
});
