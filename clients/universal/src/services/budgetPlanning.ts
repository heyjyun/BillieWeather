import type { BudgetMethod } from "../../../../packages/finance-core/src/ledger/domain";
import type { FinanceStore } from "./store";

export type PlanningMethod = BudgetMethod;
export const PLANNING_METHODS: PlanningMethod[] = ["simple", "category", "envelope", "percentage", "zero_based", "goal", "revenue_expense", "hybrid"];
export const TRANSITIONS = {
  draft: ["scheduled", "active", "archived"], scheduled: ["active", "archived"],
  active: ["paused", "completed", "archived"], paused: ["active", "archived"],
  completed: ["archived"], archived: [],
} as const;

type Status = keyof typeof TRANSITIONS;
type Allocation = { label: string; amountCents: number };
type Goal = { amountCents: number; date: string | null; frequency: "weekly" | "monthly" | null };
export const FORECAST_FIELDS = ["expected_revenue", "cost_of_goods", "fixed_operating_expenses", "variable_operating_expenses",
  "tax_reserve", "capital_expenditures", "financing_obligations", "owner_distributions"] as const;
export type ForecastInputs = Record<(typeof FORECAST_FIELDS)[number], number>;
export type PlanEdit =
  | { operation: "allocate"; allocation: Allocation }
  | { operation: "transfer"; from: string; to: string; amountCents: number }
  | { operation: "percentage"; label: string; basisPoints: number }
  | { operation: "forecast"; inputs: ForecastInputs }
  | { operation: "contributed"; amountCents: number }
  | { operation: "goal"; goal: Goal }
  | { operation: "transition"; status: Status; reason: string };
export type BudgetPlan = {
  method: PlanningMethod;
  status: Status;
  allocations: Allocation[];
  goal: Goal | null;
  percentages?: { label: string; basisPoints: number }[];
  forecast?: ForecastInputs;
  contributedCents?: number;
  revisions: { at: string; edit: PlanEdit }[];
};
export type StoredPlan = { plan: BudgetPlan; document: string | null; limit: number };

export function initialBudgetPlan(method: PlanningMethod = "simple"): BudgetPlan {
  if (!PLANNING_METHODS.includes(method)) throw new Error("invalid");
  return { method, status: "active", allocations: [], goal: null, revisions: [] };
}

export async function loadBudgetPlan(store: FinanceStore, id: number): Promise<StoredPlan> {
  const [row] = await store.sql.select<{ amount_cents: number; document: string | null }>(
    "SELECT b.amount_cents, p.document FROM budgets b LEFT JOIN budget_plans p ON p.budget_id = b.id WHERE b.id = ?", [id],
  );
  if (!row) throw new Error("invalid");
  return { plan: row.document ? JSON.parse(row.document) : initialBudgetPlan(), document: row.document, limit: row.amount_cents };
}

function validCents(value: number) {
  return Number.isSafeInteger(value) && value >= 0 && value < 10 ** 15;
}

function applyEdit(before: BudgetPlan, edit: PlanEdit, limit: number): BudgetPlan {
  const next = structuredClone(before);
  switch (edit.operation) {
    case "allocate": {
      const { label, amountCents } = edit.allocation;
      if (!label.trim() || label !== label.trim() || label.length > 100 || !validCents(amountCents)) throw new Error("invalid");
      const line = next.allocations.find((row) => row.label === label);
      if (line) line.amountCents = amountCents;
      else next.allocations.push({ label, amountCents });
      if (next.method === "zero_based" && next.allocations.reduce((total, row) => total + row.amountCents, 0) > limit) throw new Error("over_limit");
      break;
    }
    case "transfer": {
      const source = next.allocations.find((row) => row.label === edit.from);
      const target = next.allocations.find((row) => row.label === edit.to);
      if (!source || !target || source === target || !validCents(edit.amountCents) || edit.amountCents === 0 ||
          source.amountCents < edit.amountCents || !validCents(target.amountCents + edit.amountCents)) throw new Error("invalid_transfer");
      source.amountCents -= edit.amountCents;
      target.amountCents += edit.amountCents;
      break;
    }
    case "percentage": {
      if (!edit.label.trim() || edit.label !== edit.label.trim() || edit.label.length > 100 || !Number.isInteger(edit.basisPoints) || edit.basisPoints < 0 || edit.basisPoints > 10000) throw new Error("invalid");
      const splits = (next.percentages ?? []).filter((split) => split.label !== edit.label);
      if (edit.basisPoints > 0) splits.push({ label: edit.label, basisPoints: edit.basisPoints });
      if (splits.reduce((total, split) => total + split.basisPoints, 0) > 10000) throw new Error("over_percent");
      next.percentages = splits;
      break;
    }
    case "forecast":
      if (!FORECAST_FIELDS.every((key) => validCents(edit.inputs[key]))) throw new Error("invalid");
      next.forecast = { ...edit.inputs };
      break;
    case "contributed":
      if (!next.goal || !validCents(edit.amountCents)) throw new Error("invalid");
      next.contributedCents = edit.amountCents;
      break;
    case "goal": {
      const { amountCents, date, frequency } = edit.goal;
      if (!validCents(amountCents) || amountCents === 0 || (frequency !== null && !["weekly", "monthly"].includes(frequency))) throw new Error("invalid");
      if (date !== null) {
        const parsed = new Date(date);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) throw new Error("invalid");
      }
      next.goal = { ...edit.goal };
      break;
    }
    case "transition":
      if (!(TRANSITIONS[next.status] as readonly Status[]).includes(edit.status) || edit.reason.length > 255) throw new Error("invalid");
      next.status = edit.status;
      break;
  }
  if (JSON.stringify(before) !== JSON.stringify(next)) next.revisions.push({ at: new Date().toISOString(), edit });
  return next;
}

/** A retry against the same revision cannot post a second transfer. The budget limit and prior
 * document are checked by the write itself, on the same transaction used for device undo/redo. */
export async function editBudgetPlan(store: FinanceStore, id: number, current: StoredPlan, edit: PlanEdit) {
  const next = applyEdit(current.plan, edit, current.limit);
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
