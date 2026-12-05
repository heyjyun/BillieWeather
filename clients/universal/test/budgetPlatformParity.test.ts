// Device side of the Budget platform-parity fixture (spec §22, §23; docs/progress/BUDGET_PLATFORM_PARITY.md).
// The same file drives test/services/finance/budget_platform_parity_test.rb through Finance::BudgetActions, so
// the Tauri app's local SQLite book (Dev Mac, Stable Mac, Windows) and the website ledger (Local Dev, Cloud Dev
// and Production Web) must agree on periods, spending, status levels, validation and plan operations.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decimalToCents } from "@billie/finance-core";
import { loadBudgetPlan, FORECAST_FIELDS, type ForecastInputs, type PlanEdit, type PlanningMethod, type StoredPlan } from "../src/services/budgetPlanning";
import { editBudgetPlan } from "../src/services/budgetPlanningDevice";
import type { FinanceStore } from "../src/services/store";
import { FIXTURES, newStore } from "./helpers";

type Status = { from: string; to: string; spent: string; remaining: string; level: string };
type FixtureBudget = { key: string; period: "month" | "year"; scope: string; amount: string; alert: number; method: string; lifecycle?: string; status?: Status };
type Op = Record<string, unknown> & { op: string; expect: string };
const fixture = JSON.parse(readFileSync(join(FIXTURES, "budget-platform-parity.json"), "utf8")) as {
  currency: string; monthStartDay: number; asOf: string;
  entries: { key: string; kind: "expense" | "refund" | "income"; amount: string; on: string; category: string; project?: string; refundOf?: string }[];
  budgets: FixtureBudget[]; createRejections: (FixtureBudget & { why: string })[];
  plans: { budget: string; ops: Op[]; final: { method: string; status: string; amount: string; allocations: Record<string, string>; percentages: Record<string, string>;
    goal: { target: string; date: string | null; frequency: string | null } | null; contributed: string | null; planRevisions: number } }[];
};
const CODED = ["over_limit", "over_percent", "invalid_transfer", "not_for_method", "not_balanced"];
const cents = (value: string) => decimalToCents(value);
/** "12.25" percent → 1225 basis points (same two-decimal grammar as Finance::BudgetActions#planning_amount). */
const basisPoints = (percent: string) => decimalToCents(percent);

async function book() {
  const { store } = await newStore();
  const L = store.ledger;
  await L.setBookCurrency(fixture.currency);
  await L.setMonthStartDay(fixture.monthStartDay);
  const account = await L.createAccount({ name: "ZXQ Parity Checking", type: "checking", openingBalanceCents: 0 });
  const ids = new Map<string, number>();
  for (const entry of fixture.entries) {
    const [id] = await L.createEntry({ kind: entry.kind, amountCents: cents(entry.amount), occurredOn: entry.on, accountId: account.id,
      category: entry.category, project: entry.project ?? null, ...(entry.refundOf ? { refundOf: ids.get(entry.refundOf)! } : {}) });
    ids.set(entry.key, id);
  }
  return store;
}

async function scopeOf(store: FinanceStore, scope: string) {
  if (scope.startsWith("category:")) return { category: scope.slice(9), projectId: null };
  if (scope.startsWith("project:")) {
    const project = (await store.ledger.dimensions("project")).find((row) => row.name === scope.slice(8));
    return { category: null, projectId: project!.id };
  }
  return { category: null, projectId: null };
}

async function create(store: FinanceStore, budget: FixtureBudget) {
  await store.ledger.saveBudget({ period: budget.period, ...(await scopeOf(store, budget.scope)), amountCents: cents(budget.amount),
    alertPercent: budget.alert, planningMethod: budget.method as PlanningMethod });
}

const keyOf = (store: FinanceStore) => async (budget: FixtureBudget) => {
  const scope = await scopeOf(store, budget.scope);
  return (await store.ledger.budgets(fixture.asOf)).find((row) => row.period === budget.period && row.category === scope.category && row.projectId === scope.projectId)!;
};

function edit(op: Op): PlanEdit | null {
  switch (op.op) {
    case "allocate": return { operation: "allocate", allocation: { label: String(op.label), amountCents: cents(String(op.amount)) } };
    case "forecast_line": return { operation: "forecast_line", label: String(op.label), amountCents: cents(String(op.amount)), kind: op.kind as never, category: (op.category as string | undefined) ?? null };
    case "remove": return { operation: "remove", label: String(op.label) };
    case "transfer": return { operation: "transfer", from: String(op.from), to: String(op.to), amountCents: cents(String(op.amount)) };
    case "percentage": return { operation: "percentage", label: String(op.label), basisPoints: basisPoints(String(op.percent)) };
    case "goal": return { operation: "goal", goal: { amountCents: cents(String(op.target)), date: op.date as string | null, frequency: op.frequency as "weekly" | "monthly" | null } };
    case "contributed": return { operation: "contributed", amountCents: cents(String(op.amount)) };
    case "transition": return { operation: "transition", status: op.status as never, reason: String(op.reason) };
    case "forecast": {
      const inputs = op.inputs as Record<string, string>;
      return { operation: "forecast", inputs: Object.fromEntries(FORECAST_FIELDS.map((key) => [key, cents(inputs[key])])) as ForecastInputs };
    }
    case "components": return { operation: "components", components: op.components as never };
    default: return null;
  }
}

describe("Budget platform parity: device SQLite book", () => {
  it("computes the same periods, spending net of refunds, remaining amounts and levels as the website", async () => {
    const store = await book();
    for (const budget of fixture.budgets) await create(store, budget);
    const find = keyOf(store);
    for (const budget of fixture.budgets) {
      const row = await find(budget);
      expect({ key: budget.key, from: row.from, to: row.to, spent: row.status.spentMinor, remaining: row.status.remainingMinor, level: row.status.level }).toEqual({
        key: budget.key, from: budget.status!.from, to: budget.status!.to, spent: cents(budget.status!.spent), remaining: cents(budget.status!.remaining), level: budget.status!.level,
      });
      expect(row.missingValuations).toBe(0);
      const { plan } = await loadBudgetPlan(store, row.id);
      expect([budget.key, plan.method, plan.status]).toEqual([budget.key, budget.method, budget.lifecycle]);
    }
  });

  it("rejects the same invalid budgets as Finance::BudgetActions#create and writes nothing", async () => {
    const store = await book();
    for (const budget of fixture.budgets) await create(store, budget);
    const before = (await store.ledger.budgets(fixture.asOf)).length;
    for (const rejection of fixture.createRejections) {
      await expect(create(store, rejection), rejection.why).rejects.toThrow();
    }
    expect((await store.ledger.budgets(fixture.asOf)).length).toBe(before);
  });

  it.each(fixture.plans.map((plan) => [plan.budget, plan] as const))("applies the same %s plan operations, refusals and revision history as the website", async (_key, sequence) => {
    const store = await book();
    for (const budget of fixture.budgets) await create(store, budget);
    const planBudget = fixture.budgets.find((budget) => budget.key === sequence.budget)!;
    const row = await keyOf(store)(planBudget);
    let current: StoredPlan = await loadBudgetPlan(store, row.id);
    const outcomes: string[] = [];
    for (const op of sequence.ops) {
      try {
        if (op.op === "update") {
          await store.ledger.saveBudget({ id: row.id, period: planBudget.period, category: row.category, projectId: row.projectId, amountCents: cents(String(op.amount)), alertPercent: row.alertPercent });
        } else {
          await editBudgetPlan(store, row.id, current, edit(op)!);
        }
        outcomes.push("ok");
      } catch (error) {
        const code = String((error as Error).message);
        outcomes.push(CODED.includes(op.expect) ? code : "rejected");
      }
      current = await loadBudgetPlan(store, row.id);
    }
    expect(outcomes).toEqual(sequence.ops.map((op) => op.expect));

    const final = sequence.final;
    const plan = current.plan;
    expect({
      method: plan.method, status: plan.status, amount: current.limit,
      allocations: Object.fromEntries(plan.allocations.map((line) => [line.label, line.amountCents])),
      percentages: Object.fromEntries((plan.percentages ?? []).map((split) => [split.label, split.basisPoints])),
      goal: plan.goal ? { amountCents: plan.goal.amountCents, date: plan.goal.date, frequency: plan.goal.frequency } : null,
      contributed: plan.contributedCents ?? null, revisions: plan.revisions.length,
    }).toEqual({
      method: final.method, status: final.status, amount: cents(final.amount),
      allocations: Object.fromEntries(Object.entries(final.allocations).map(([label, value]) => [label, cents(value)])),
      percentages: Object.fromEntries(Object.entries(final.percentages).map(([label, value]) => [label, basisPoints(value)])),
      goal: final.goal && { amountCents: cents(final.goal.target), date: final.goal.date, frequency: final.goal.frequency },
      contributed: final.contributed === null ? null : cents(final.contributed), revisions: final.planRevisions,
    });
  });
});
