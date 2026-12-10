// Keeps a device book's budgets pointing at the same spending when a category is renamed, merged or removed
// (NIGHTLY_REVIEW F4; docs/architecture/budget-engine.md §9). The device twin of
// app/services/finance/budget_category_references.rb, with the same rule: a reference follows the entries it
// counted, and no budget is deleted.
//
// - budgets.category moves to the destination. When the destination already has a budget for the same period
//   (index_budgets_on_scope) or the destination is Uncategorized, keep the plan and archive the budget.
// - budget_plans.document: allocation lines and percentage shares follow (rewritePlanCategory in finance-core).
//   A line that would duplicate another line or move into Uncategorized loses its category link. Recorded
//   revisions stay as history.
//
// The statements run inside the caller's transaction (FinanceStore.renameCategory / deleteCategory), so the
// category, its entries and every budget reference change together, and device undo restores them together.
import { UNCATEGORIZED } from "@billie/finance-core";
import { archiveBudgetScope, rewritePlanCategory } from "../../../../packages/finance-core/src/budget/categoryRewrite";
import { initialBudgetPlan, type BudgetPlan } from "./budgetPlanning";
import type { SqlStatement } from "./store";

type Reader = { select<T>(sql: string, params?: unknown[]): Promise<T[]> };
type BudgetRow = { id: number; period: string; category: string | null; project_id: number | null; status: string | null; document: string | null };

export type BudgetCategoryMove = "rename" | "merge" | "remove";

const same = (a: string | null, b: string) => a !== null && a.toLowerCase() === b.toLowerCase();

export async function budgetCategoryMoveStatements(db: Reader, from: string, to: string, stamp: string, move: BudgetCategoryMove = "rename"): Promise<SqlStatement[]> {
  if (from === to) return [];
  const rows = await db.select<BudgetRow>(
    "SELECT b.id, b.period, b.category, b.project_id, b.status, p.document FROM budgets b LEFT JOIN budget_plans p ON p.budget_id = b.id ORDER BY b.id",
  );
  const statements: SqlStatement[] = [];
  // Slots (period, category, project) taken at the destination, including budgets this run has already moved there.
  const slot = (row: Pick<BudgetRow, "period" | "project_id">) => `${row.period}|${row.project_id ?? 0}`;
  const taken = new Set(rows.filter((row) => same(row.category, to) && !same(row.category, from)).map(slot));
  for (const row of rows) {
    let plan: BudgetPlan | null = row.document ? (JSON.parse(row.document) as BudgetPlan) : null;
    let planChanged = false;
    if (same(row.category, from)) {
      if (taken.has(slot(row)) || archiveBudgetScope({ include: { categories: [from] } }, from, to, move === "rename")) {
        const current = plan ?? initialBudgetPlan();
        if (current.status !== "archived") {
          plan = { ...current, status: "archived", revisions: [...current.revisions, { at: stamp, edit: { operation: "transition", status: "archived", reason: `category_${move === "rename" ? "renamed" : move === "merge" ? "merged" : "removed"}` } }] };
          planChanged = true;
        }
        statements.push({ sql: "UPDATE budgets SET status = 'archived', updated_at = ? WHERE id = ?", params: [stamp, row.id] });
      } else {
        taken.add(slot(row));
        statements.push({ sql: "UPDATE budgets SET category = ?, updated_at = ? WHERE id = ?", params: [to, stamp, row.id] });
      }
    }
    if (plan) {
      const destination = move !== "rename" && same(to, UNCATEGORIZED) ? null : to;
      const rewritten = rewritePlanCategory(plan, from, destination);
      if (rewritten !== plan) { plan = rewritten; planChanged = true; }
    }
    if (!plan || !planChanged) continue;
    const document = JSON.stringify(plan);
    statements.push(row.document === null
      ? { sql: "INSERT INTO budget_plans (budget_id, document) VALUES (?, ?)", params: [row.id, document] }
      : { sql: "UPDATE budget_plans SET document = ? WHERE budget_id = ?", params: [document, row.id] });
  }
  return statements;
}
