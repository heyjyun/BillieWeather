// Device-only Budget plan operations that need local-ledger actuals (envelope transfers, the plan
// dashboard's spend-to-date). Kept out of budgetPlanning.ts: loadBudgetActuals needs fxLedger (the FX
// cache and network code), which the Web Budgets bundle must never reach even in its parse graph, not
// just its shipped bytes (test/budgetWebBundle.test.ts) -- budgetPlanning.ts is imported by both the
// Web bundle (for PLANNING_METHODS and the plan types) and this device-only module.
import { currencyExponent, localToday, periodBounds, toStorageCents, totals, type BudgetPeriod } from "@billie/finance-core";
import { envelopeMethod, planWithEdit, type BudgetActuals, type PlanContext, type PlanEdit, type StoredPlan } from "./budgetPlanning";
import type { FinanceStore } from "./store";

function addDays(iso: string, days: number) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
const dayCount = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

export async function loadBudgetActuals(store: FinanceStore, id: number, on = localToday()): Promise<BudgetActuals> {
  const [row] = await store.sql.select<{ period: string; category: string | null; project_name: string | null }>(
    "SELECT b.period, b.category, p.name AS project_name FROM budgets b LEFT JOIN projects p ON p.id = b.project_id WHERE b.id = ?", [id]);
  if (!row || (row.period !== "month" && row.period !== "year")) throw new Error("invalid");
  const [monthStart, currency, tree, entries] = await Promise.all([
    store.ledger.monthStartDay(), store.ledger.bookCurrency(), store.ledger.categoryIndex(), store.ledger.ledgerEntries(),
  ]);
  const code = currency ?? "USD";
  const { from, to } = periodBounds(on, row.period as BudgetPeriod, monthStart);
  const scope = row.category === null ? null : tree.has(row.category) ? tree.subtreeSet(row.category) : new Set([row.category.toLowerCase()]);
  const scoped = entries.filter((entry) => (row.project_name === null || entry.project === row.project_name) && entry.occurredOn >= from && entry.occurredOn <= to);
  const { valueEntries } = await import("./fxLedger");
  const { valued, missing } = await valueEntries(store.sql, scoped, code);
  const exponent = currencyExponent(code);
  const cents = (minor: number) => toStorageCents(minor, exponent) ?? 0;
  const spending = valued.filter((entry) => scope === null || scope.has(entry.category.toLowerCase()));
  const sums = totals(spending);
  const byCategory = new Map<string, number>();
  for (const [name, minor] of Object.entries(sums.expenseByCategory)) byCategory.set(name.toLowerCase(), (byCategory.get(name.toLowerCase()) ?? 0) + cents(minor));
  const incomeTotals = totals(valued);
  const byIncomeCategory = new Map<string, number>();
  for (const [name, minor] of Object.entries(incomeTotals.incomeByCategory)) byIncomeCategory.set(name.toLowerCase(), (byIncomeCategory.get(name.toLowerCase()) ?? 0) + cents(minor));
  const weekday = new Date(`${on}T00:00:00Z`).getUTCDay() || 7;
  const windowSpent = (start: string) => cents(totals(spending, { from: start < from ? from : start, to: on }).expenseMinor);
  return {
    from, to, asOf: on, currency: code,
    progress: { elapsedDays: on < from ? 0 : dayCount(from, on > to ? to : on), totalDays: dayCount(from, to) },
    byCategory,
    byIncomeCategory,
    spentCents: cents(sums.expenseMinor),
    incomeCents: cents(incomeTotals.incomeMinor),
    daySpentCents: windowSpent(on),
    weekSpentCents: windowSpent(addDays(on, 1 - weekday)),
    missing: missing.size,
    tree,
  };
}

/** A retry against the same revision cannot post a second transfer. The budget limit and prior
 * document are checked by the write itself, on the same transaction used for device undo/redo. */
export async function editBudgetPlan(store: FinanceStore, id: number, current: StoredPlan, edit: PlanEdit, on = localToday()) {
  const needsActuals = edit.operation === "rollover" || (edit.operation === "transfer" && envelopeMethod(current.plan));
  const actuals = needsActuals ? await loadBudgetActuals(store, id, on) : undefined;
  const ctx: PlanContext = { limit: current.limit, tree: actuals?.tree ?? await store.ledger.categoryIndex(), actuals };
  const next = planWithEdit(current.plan, edit, ctx);
  const document = JSON.stringify(next);
  if (document === JSON.stringify(current.plan)) return current;
  const result = await store.record("budget", ({ sql }) => current.document === null
    ? sql.execute("INSERT INTO budget_plans (budget_id, document) SELECT id, ? FROM budgets WHERE id = ? AND amount_cents = ? ON CONFLICT(budget_id) DO NOTHING",
      [document, id, current.limit])
    : sql.execute("UPDATE budget_plans SET document = ? WHERE budget_id = ? AND document = ? AND EXISTS (SELECT 1 FROM budgets WHERE id = ? AND amount_cents = ?)",
      [document, id, current.document, id, current.limit]));
  if (result.rowsAffected !== 1) throw new Error("conflict");
  return { ...current, plan: next, document };
}
