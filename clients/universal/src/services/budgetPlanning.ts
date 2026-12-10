// Local (SQLite) budget plans: one JSON document per budget in `budget_plans`, holding the method data
// that Rails keeps in finance_budget_allocations / finance_budget_goals / method_inputs. Every edit is
// validated by the budget's own method (packages/finance-core/src/budget/methods, the same rules as
// Finance::BudgetMethods on the server): an edit that introduces a method contradiction is refused, and
// activation requires a complete plan. `budgetMethodStatus` computes the method-specific dashboard
// (spec §14/§16) from local transactions valued in the book currency.
import type { BudgetMethod } from "../../../../packages/finance-core/src/ledger/domain";
import { currencyExponent, localToday, type CategoryTree } from "@billie/finance-core";
import {
  categoryPlan, envelopePlan, FIFTY_THIRTY_TWENTY, goalPlan, hybridPlan, moveEnvelopeFunds, percentagePlanExact, revenueExpensePlan,
  spendingLimitStatus, validateCategoryLines, validateEnvelopes, validateGoal, validateHybridComponents, validatePercentageLines,
  validateRevenueExpense, validateRevenueExpenseLines, zeroBasedActivationIssues, zeroBasedPlan, validateZeroBasedLines, GOAL_FREQUENCIES,
  HYBRID_COMPONENTS, LIMIT_WINDOWS, PERCENTAGE_GROUPS, REVENUE_EXPENSE_FIELDS, REVENUE_EXPENSE_LINE_KINDS, ZERO_BASED_KINDS,
  type GoalFrequency, type GoalPlanInput, type HybridComponent, type HybridPlanInput, type LimitWindow, type MethodIssue, type PercentageGroup,
  type PeriodProgress, type RevenueExpenseLineInput, type RevenueExpenseLineKind, type RevenueExpenseLines, type ZeroBasedKind,
} from "../../../../packages/finance-core/src/budget/methods";
import type { FinanceStore } from "./store";

export type PlanningMethod = BudgetMethod;
export const PLANNING_METHODS: PlanningMethod[] = ["simple", "category", "envelope", "percentage", "zero_based", "goal", "revenue_expense", "hybrid"];
export const TRANSITIONS = {
  draft: ["scheduled", "active", "archived"], scheduled: ["active", "archived"],
  active: ["paused", "completed", "archived"], paused: ["active", "archived"],
  completed: ["archived"], archived: [],
} as const;

type Status = keyof typeof TRANSITIONS;
export type PlanAllocation = { label: string; amountCents: number; category?: string | null; kind?: ZeroBasedKind | RevenueExpenseLineKind };
type Goal = { amountCents: number; date: string | null; frequency: GoalFrequency | null };
export const FORECAST_FIELDS = REVENUE_EXPENSE_FIELDS;
export type ForecastInputs = Record<(typeof FORECAST_FIELDS)[number], number>;
export type PlanEdit =
  | { operation: "allocate"; allocation: PlanAllocation }
  | { operation: "remove"; label: string }
  | { operation: "transfer"; from: string; to: string; amountCents: number }
  | { operation: "percentage"; label: string; basisPoints: number; group?: PercentageGroup; category?: string | null }
  | { operation: "preset"; labels?: Partial<Record<PercentageGroup, string>> }
  | { operation: "funding_basis"; basis: "amount" | "income" }
  | { operation: "forecast"; inputs: ForecastInputs }
  | { operation: "forecast_line"; label: string; amountCents: number; kind: RevenueExpenseLineKind; category?: string | null }
  | { operation: "contributed"; amountCents: number }
  | { operation: "contribution"; on: string; amountCents: number }
  | { operation: "planned_contribution"; amountCents: number | null }
  | { operation: "goal"; goal: Goal }
  | { operation: "components"; components: HybridComponent[] }
  | { operation: "limit"; amountCents: number; window: LimitWindow }
  | { operation: "rollover"; label: string; amountCents: number }
  | { operation: "method"; method: PlanningMethod }
  | { operation: "transition"; status: Status; reason: string };
export type BudgetPlan = {
  method: PlanningMethod;
  status: Status;
  allocations: PlanAllocation[];
  goal: Goal | null;
  percentages?: { label: string; basisPoints: number; group?: PercentageGroup; category?: string | null }[];
  fundingBasis?: "amount" | "income";
  forecast?: ForecastInputs;
  contributedCents?: number;
  contributions?: { on: string; amountCents: number }[];
  plannedContributionCents?: number | null;
  envelopeRollover?: Record<string, number>;
  envelopeRolloverPeriods?: Record<string, string>;
  components?: HybridComponent[];
  limit?: { amountCents: number; window: LimitWindow };
  revisions: { at: string; edit: PlanEdit }[];
};
export type StoredPlan = { plan: BudgetPlan; document: string | null; limit: number };

/** A zero-based plan starts as a draft: it can only be activated once every unit is assigned (same as Rails). */
export function initialBudgetPlan(method: PlanningMethod = "simple"): BudgetPlan {
  if (!PLANNING_METHODS.includes(method)) throw new Error("invalid");
  return { method, status: method === "zero_based" ? "draft" : "active", allocations: [], goal: null, revisions: [] };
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
const validLabel = (label: string) => !!label.trim() && label === label.trim() && label.length <= 100;

// ------------------------------------------------------------------------------- actuals (local data)

export interface BudgetActuals {
  from: string;
  to: string;
  asOf: string;
  progress: PeriodProgress;
  currency: string;
  /** Spending (positive cents) by lower-case category name, in the budget's scope and period. */
  byCategory: Map<string, number>;
  /** Income (positive cents) by lower-case category name, in the budget's scope and period. */
  byIncomeCategory: Map<string, number>;
  spentCents: number;
  incomeCents: number;
  daySpentCents: number;
  weekSpentCents: number;
  /** Entries without a usable exchange rate: left out, never valued 1:1. */
  missing: number;
  tree: CategoryTree;
}

export interface PlanContext { limit: number; tree?: CategoryTree; actuals?: BudgetActuals }

function subtreeSpent(actuals: BudgetActuals | undefined, category: string | null | undefined): number {
  if (!actuals || !category) return 0;
  const names = actuals.tree.has(category) ? actuals.tree.subtreeSet(category) : new Set([category.toLowerCase()]);
  let total = 0;
  for (const [name, value] of actuals.byCategory) if (names.has(name)) total += value;
  return total;
}

function subtreeIncome(actuals: BudgetActuals | undefined, category: string | null | undefined): number {
  if (!actuals || !category) return 0;
  const names = actuals.tree.has(category) ? actuals.tree.subtreeSet(category) : new Set([category.toLowerCase()]);
  let total = 0;
  for (const [name, value] of actuals.byIncomeCategory) if (names.has(name)) total += value;
  return total;
}

function unplannedSpent(actuals: BudgetActuals | undefined, categories: (string | null | undefined)[]): number {
  if (!actuals) return 0;
  const covered = new Set<string>();
  for (const category of categories) {
    if (!category) continue;
    for (const name of actuals.tree.has(category) ? actuals.tree.subtreeSet(category) : [category.toLowerCase()]) covered.add(name);
  }
  let total = 0;
  for (const [name, value] of actuals.byCategory) if (!covered.has(name)) total += value;
  return total;
}

// ----------------------------------------------------------------------------- method inputs

const ancestorsOf = (tree: CategoryTree | undefined, category: string | null | undefined) => (tree && category ? tree.ancestors(category) : []);

function categoryLines(plan: BudgetPlan, ctx: PlanContext) {
  const tree = ctx.tree ?? ctx.actuals?.tree;
  return plan.allocations.map((line) => ({ label: line.label, category: line.category ?? null, ancestors: ancestorsOf(tree, line.category),
    plannedMinor: line.amountCents, actualMinor: subtreeSpent(ctx.actuals, line.category) }));
}

function envelopeRolloverFor(plan: BudgetPlan, actuals?: BudgetActuals): Record<string, number> {
  const stored = plan.envelopeRollover ?? {};
  if (!actuals) return stored;
  const dates = new Map<string, string>();
  for (const { at, edit } of plan.revisions) {
    if (edit.operation === "rollover" && plan.envelopeRolloverPeriods?.[edit.label] === undefined) dates.set(edit.label, at);
  }
  return Object.fromEntries(Object.entries(stored).filter(([label]) => {
    const period = plan.envelopeRolloverPeriods?.[label];
    if (period !== undefined) return period === actuals.from;
    const date = new Date(dates.get(label) ?? "");
    if (!Number.isFinite(date.valueOf())) return false;
    const day = localToday(date);
    return day >= actuals.from && day <= actuals.to;
  }));
}

function envelopeLines(plan: BudgetPlan, ctx: PlanContext) {
  const tree = ctx.tree ?? ctx.actuals?.tree;
  const rollover = envelopeRolloverFor(plan, ctx.actuals);
  return plan.allocations.map((line) => ({ label: line.label, category: line.category ?? null, ancestors: ancestorsOf(tree, line.category),
    allocatedMinor: line.amountCents, rolloverMinor: rollover[line.label] ?? 0, spentMinor: subtreeSpent(ctx.actuals, line.category) }));
}

// zero_based is never combined with revenue_expense (COMPATIBLE in hybrid.ts), so a zero_based plan's
// allocations never carry a revenue/expense kind in practice.
function zeroBasedLines(plan: BudgetPlan, ctx: PlanContext) {
  return plan.allocations.map((line) => ({ label: line.label, kind: (line.kind as ZeroBasedKind | undefined) ?? "spending", plannedMinor: line.amountCents, category: line.category ?? null,
    actualMinor: ctx.actuals && line.category ? subtreeSpent(ctx.actuals, line.category) : null }));
}

function percentageLines(plan: BudgetPlan, ctx: PlanContext) {
  return (plan.percentages ?? []).map((line) => ({ label: line.label, basisPoints: line.basisPoints, group: line.group ?? "custom", category: line.category ?? null,
    actualMinor: ctx.actuals && line.category ? subtreeSpent(ctx.actuals, line.category) : null }));
}

function percentageBasis(plan: BudgetPlan, ctx: PlanContext): number | null {
  if ((plan.fundingBasis ?? "amount") === "amount") return ctx.limit;
  return ctx.actuals && ctx.actuals.incomeCents > 0 ? ctx.actuals.incomeCents : null;
}

function forecastLines(plan: BudgetPlan): RevenueExpenseLines {
  return Object.fromEntries(FORECAST_FIELDS.map((key) => [key, plan.forecast?.[key] ?? 0])) as RevenueExpenseLines;
}

/** Named revenue/expense lines (§6.7): a line's actual is its own category's subtree, on the revenue
 * or expense side depending on `kind` -- a line with no category is tracked manually (no actual). */
function forecastLineRows(plan: BudgetPlan, ctx: PlanContext): RevenueExpenseLineInput[] {
  return plan.allocations.map((line) => ({
    label: line.label, kind: (line.kind ?? "expense") as RevenueExpenseLineKind, category: line.category ?? null,
    plannedMinor: line.amountCents,
    actualMinor: !line.category ? null : line.kind === "revenue" ? subtreeIncome(ctx.actuals, line.category) : subtreeSpent(ctx.actuals, line.category),
  }));
}

function goalInput(plan: BudgetPlan, asOf: string): GoalPlanInput | null {
  if (!plan.goal) return null;
  return { targetMinor: plan.goal.amountCents, baselineMinor: plan.contributedCents ?? 0,
    contributions: (plan.contributions ?? []).map((entry) => ({ on: entry.on, amountMinor: entry.amountCents })), asOf,
    targetDate: plan.goal.date, frequency: plan.goal.frequency, plannedContributionMinor: plan.plannedContributionCents ?? null };
}

/** Components of a hybrid plan; legacy hybrid plans (no explicit components) infer them from their data. */
export function planComponents(plan: BudgetPlan): HybridComponent[] {
  if (plan.method !== "hybrid") return [];
  if (plan.components?.length) return plan.components;
  const found: HybridComponent[] = [];
  if (plan.allocations.length) found.push("envelope");
  if (plan.percentages?.length) found.push("percentage");
  if (plan.forecast) found.push("revenue_expense");
  if (plan.goal) found.push("goal");
  return found;
}

const unitMinor = (currency: string) => 10 ** (2 - Math.min(2, currencyExponent(currency)));

function hybridInput(plan: BudgetPlan, ctx: PlanContext, alertPercent: number): HybridPlanInput {
  const parts = planComponents(plan);
  const actuals = ctx.actuals;
  const progress = actuals?.progress ?? { elapsedDays: 0, totalDays: 1 };
  const input: HybridPlanInput = { components: parts, totalMinor: ctx.limit, alertPercent, progress, missingValuations: actuals?.missing ?? 0 };
  if (parts.includes("category")) {
    const lines = categoryLines(plan, ctx);
    input.category = { lines, unplannedActualMinor: unplannedSpent(actuals, lines.map((line) => line.category)) };
  }
  if (parts.includes("envelope")) input.envelope = { envelopes: envelopeLines(plan, ctx) };
  if (parts.includes("percentage")) input.percentage = { basisMinor: percentageBasis(plan, ctx), basisSource: plan.fundingBasis ?? "amount", lines: percentageLines(plan, ctx), unitMinor: unitMinor(actuals?.currency ?? "USD") };
  const goal = goalInput(plan, actuals?.asOf ?? localToday());
  if (parts.includes("goal") && goal) input.goal = goal;
  if (parts.includes("revenue_expense")) input.revenueExpense = { planned: forecastLines(plan), actualRevenueMinor: actuals ? actuals.incomeCents : null, actualExpensesMinor: actuals ? actuals.spentCents : null, lines: forecastLineRows(plan, ctx) };
  if (parts.includes("simple") && plan.limit) {
    const window = plan.limit.window;
    const weekday = new Date(`${actuals?.asOf ?? localToday()}T00:00:00Z`).getUTCDay() || 7;
    input.limit = { amountMinor: plan.limit.amountCents, window,
      actualMinor: !actuals ? 0 : window === "day" ? actuals.daySpentCents : window === "week" ? actuals.weekSpentCents : actuals.spentCents,
      progress: window === "day" ? { elapsedDays: 1, totalDays: 1 } : window === "week" ? { elapsedDays: weekday, totalDays: 7 } : progress };
  }
  return input;
}

/** Contradictions for the plan's method (blocking errors only). */
export function planIssues(plan: BudgetPlan, ctx: PlanContext): MethodIssue[] {
  let issues: MethodIssue[];
  switch (plan.method) {
    case "category": issues = validateCategoryLines(ctx.limit, categoryLines(plan, ctx)); break;
    case "envelope": issues = validateEnvelopes(ctx.limit, envelopeLines(plan, ctx)); break;
    case "percentage": issues = validatePercentageLines(percentageLines(plan, ctx)); break;
    case "zero_based": issues = validateZeroBasedLines(ctx.limit, zeroBasedLines(plan, ctx)); break;
    case "goal": issues = plan.goal ? validateGoal(goalInput(plan, localToday())!) : []; break;
    case "revenue_expense": issues = [...validateRevenueExpense(forecastLines(plan)), ...validateRevenueExpenseLines(forecastLineRows(plan, ctx))]; break;
    case "hybrid": issues = plan.components?.length ? hybridPlan(hybridInput(plan, ctx, 90)).issues : []; break;
    default: issues = [];
  }
  return issues.filter((entry) => entry.severity === "error");
}

/** What blocks scheduled/active: the plan must be complete for its method. */
export function activationIssues(plan: BudgetPlan, ctx: PlanContext): MethodIssue[] {
  const issues = [...planIssues(plan, ctx)];
  const add = (code: string) => issues.push({ code, label: null, severity: "error" });
  if (plan.method === "zero_based") issues.push(...zeroBasedActivationIssues(ctx.limit, zeroBasedLines(plan, ctx)).filter((entry) => entry.code === "not_balanced"));
  if (plan.method === "goal" && !plan.goal) add("missing_goal");
  if (plan.method === "percentage" && !(plan.percentages ?? []).length) add("missing_shares");
  if ((plan.method === "category" || plan.method === "envelope") && plan.allocations.length === 0) add("missing_lines");
  if (plan.method === "revenue_expense" && !plan.forecast) add("missing_forecast");
  if (plan.method === "hybrid") issues.push(...validateHybridComponents(planComponents(plan)));
  return issues;
}

const issueKey = (entry: MethodIssue) => `${entry.code}:${entry.label ?? ""}`;

const LINE_METHODS: PlanningMethod[] = ["simple", "category", "envelope", "zero_based", "hybrid"];
function lineMethod(plan: BudgetPlan) {
  if (plan.method !== "hybrid") return LINE_METHODS.includes(plan.method);
  if (!plan.components?.length) return true;
  return plan.components.some((part) => part === "category" || part === "envelope") && !(plan.components.includes("envelope") && plan.components.includes("percentage"));
}
const percentageMethod = (plan: BudgetPlan) => plan.method === "percentage" || (plan.method === "hybrid" && (!plan.components?.length || plan.components.includes("percentage")));
export const envelopeMethod = (plan: BudgetPlan) => plan.method === "envelope" || (plan.method === "hybrid" && !!plan.components?.includes("envelope"));

function applyEdit(before: BudgetPlan, edit: PlanEdit, ctx: PlanContext): BudgetPlan {
  const next = structuredClone(before);
  const limit = ctx.limit;
  switch (edit.operation) {
    case "allocate": {
      const { label, amountCents, category, kind } = edit.allocation;
      if (!validLabel(label) || !validCents(amountCents)) throw new Error("invalid");
      if (!lineMethod(next)) throw new Error("not_for_method");
      if (kind !== undefined && !ZERO_BASED_KINDS.includes(kind as ZeroBasedKind)) throw new Error("invalid_kind");
      if (category && ctx.tree && !ctx.tree.has(category)) throw new Error("unknown_category");
      let line = next.allocations.find((row) => row.label === label);
      if (!line) {
        line = { label, amountCents };
        const categoryMethod = next.method === "category" || !!next.components?.includes("category");
        if (!category && categoryMethod && ctx.tree?.has(label)) line.category = label;
        next.allocations.push(line);
      }
      line.amountCents = amountCents;
      if (category) line.category = category;
      if (kind) line.kind = kind;
      if (next.method === "zero_based" && !line.kind) line.kind = "spending";
      if (next.method === "zero_based" && next.allocations.reduce((total, row) => total + row.amountCents, 0) > limit) throw new Error("over_limit");
      break;
    }
    case "remove": {
      if (!next.allocations.some((row) => row.label === edit.label)) throw new Error("unknown_line");
      next.allocations = next.allocations.filter((row) => row.label !== edit.label);
      if (next.envelopeRollover) delete next.envelopeRollover[edit.label];
      if (next.envelopeRolloverPeriods) delete next.envelopeRolloverPeriods[edit.label];
      break;
    }
    case "transfer": {
      if (!lineMethod(next)) throw new Error("not_for_method");
      const source = next.allocations.find((row) => row.label === edit.from);
      const target = next.allocations.find((row) => row.label === edit.to);
      if (!source || !target || source === target || !validCents(edit.amountCents) || edit.amountCents === 0 ||
          source.amountCents < edit.amountCents || !validCents(target.amountCents + edit.amountCents)) throw new Error("invalid_transfer");
      if (envelopeMethod(next) && ctx.actuals) {
        // Envelope reallocation (§6.2): only unspent money moves; no transaction is created.
        const moved = moveEnvelopeFunds(envelopeLines(next, ctx), { fromLabel: edit.from, toLabel: edit.to, amountMinor: edit.amountCents });
        if (!moved.ok) throw new Error(moved.code);
      }
      source.amountCents -= edit.amountCents;
      target.amountCents += edit.amountCents;
      break;
    }
    case "percentage": {
      if (!validLabel(edit.label) || !Number.isInteger(edit.basisPoints) || edit.basisPoints < 0 || edit.basisPoints > 10000) throw new Error("invalid");
      if (edit.group !== undefined && !PERCENTAGE_GROUPS.includes(edit.group)) throw new Error("invalid");
      if (!percentageMethod(next)) throw new Error("not_for_method");
      if (edit.category && ctx.tree && !ctx.tree.has(edit.category)) throw new Error("unknown_category");
      const existing = (next.percentages ?? []).find((split) => split.label === edit.label);
      const splits = (next.percentages ?? []).filter((split) => split.label !== edit.label);
      if (edit.basisPoints > 0) {
        const line = { ...existing, label: edit.label, basisPoints: edit.basisPoints, ...(edit.group ? { group: edit.group } : {}), ...(edit.category ? { category: edit.category } : {}) };
        const index = (next.percentages ?? []).findIndex((split) => split.label === edit.label);
        if (index >= 0) splits.splice(index, 0, line); else splits.push(line);
      }
      if (splits.reduce((total, split) => total + split.basisPoints, 0) > 10000) throw new Error("over_percent");
      next.percentages = splits;
      break;
    }
    case "preset":
      if (!percentageMethod(next)) throw new Error("not_for_method");
      next.percentages = FIFTY_THIRTY_TWENTY.map((line) => ({ label: edit.labels?.[line.group]?.trim().slice(0, 100) || line.label, basisPoints: line.basisPoints, group: line.group }));
      break;
    case "funding_basis":
      if (!["amount", "income"].includes(edit.basis)) throw new Error("invalid");
      if (!percentageMethod(next)) throw new Error("not_for_method");
      next.fundingBasis = edit.basis;
      break;
    case "forecast":
      if (!FORECAST_FIELDS.every((key) => validCents(edit.inputs[key] ?? 0))) throw new Error("invalid");
      if (!(next.method === "revenue_expense" || (next.method === "hybrid" && (!next.components?.length || next.components.includes("revenue_expense"))))) throw new Error("not_for_method");
      next.forecast = Object.fromEntries(FORECAST_FIELDS.map((key) => [key, edit.inputs[key] ?? 0])) as ForecastInputs;
      break;
    case "forecast_line": {
      if (!validLabel(edit.label) || !validCents(edit.amountCents) || !REVENUE_EXPENSE_LINE_KINDS.includes(edit.kind)) throw new Error("invalid");
      if (!(next.method === "revenue_expense" || (next.method === "hybrid" && (!next.components?.length || next.components.includes("revenue_expense"))))) throw new Error("not_for_method");
      if (edit.category && ctx.tree && !ctx.tree.has(edit.category)) throw new Error("unknown_category");
      let line = next.allocations.find((row) => row.label === edit.label);
      if (!line) { line = { label: edit.label, amountCents: edit.amountCents }; next.allocations.push(line); }
      line.amountCents = edit.amountCents;
      line.kind = edit.kind;
      if (edit.category) line.category = edit.category;
      break;
    }
    case "contributed":
      if (!next.goal || !validCents(edit.amountCents)) throw new Error("invalid");
      next.contributedCents = edit.amountCents;
      break;
    case "contribution": {
      if (!next.goal) throw new Error("missing_goal");
      if (!validCents(edit.amountCents) || edit.amountCents === 0 || validateGoal({ ...goalInput(next, edit.on)!, contributions: [{ on: edit.on, amountMinor: edit.amountCents }] }).some((entry) => entry.code === "invalid_contribution")) throw new Error("invalid_contribution");
      next.contributions = [...(next.contributions ?? []), { on: edit.on, amountCents: edit.amountCents }].sort((a, b) => a.on.localeCompare(b.on));
      break;
    }
    case "planned_contribution":
      if (!next.goal) throw new Error("missing_goal");
      if (edit.amountCents !== null && (!validCents(edit.amountCents) || edit.amountCents === 0)) throw new Error("invalid_contribution");
      next.plannedContributionCents = edit.amountCents;
      break;
    case "goal": {
      const { amountCents, date, frequency } = edit.goal;
      if (!validCents(amountCents) || amountCents === 0 || (frequency !== null && !GOAL_FREQUENCIES.includes(frequency))) throw new Error("invalid");
      if (date !== null) {
        const parsed = new Date(date);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) throw new Error("invalid");
      }
      next.goal = { ...edit.goal };
      break;
    }
    case "components": {
      if (next.method !== "hybrid") throw new Error("not_for_method");
      const problems = validateHybridComponents(edit.components);
      if (problems.length) throw new Error(problems[0].code);
      next.components = [...edit.components];
      break;
    }
    case "limit":
      if (!validCents(edit.amountCents) || edit.amountCents === 0 || !LIMIT_WINDOWS.includes(edit.window)) throw new Error("invalid");
      if (next.method !== "hybrid" || !planComponents(next).includes("simple")) throw new Error("not_for_method");
      next.limit = { amountCents: edit.amountCents, window: edit.window };
      break;
    case "rollover": {
      if (!envelopeMethod(next)) throw new Error("not_for_method");
      if (!next.allocations.some((row) => row.label === edit.label)) throw new Error("unknown_line");
      if (!ctx.actuals || !Number.isSafeInteger(edit.amountCents) || Math.abs(edit.amountCents) >= 10 ** 15) throw new Error("invalid");
      const rollover = { ...envelopeRolloverFor(next, ctx.actuals), [edit.label]: edit.amountCents };
      if (edit.amountCents === 0) delete rollover[edit.label];
      const period = ctx.actuals.from;
      next.envelopeRollover = rollover;
      next.envelopeRolloverPeriods = Object.fromEntries(Object.keys(rollover).map((label) => [label, period]));
      break;
    }
    case "method":
      if (!PLANNING_METHODS.includes(edit.method)) throw new Error("invalid");
      next.method = edit.method;
      if (edit.method === "zero_based") next.allocations.forEach((row) => { row.kind ??= "spending"; });
      if ((next.status === "active" || next.status === "scheduled") && activationIssues(next, ctx).length) throw new Error(activationIssues(next, ctx)[0].code);
      break;
    case "transition":
      if (!(TRANSITIONS[next.status] as readonly Status[]).includes(edit.status) || edit.reason.length > 255) throw new Error("invalid");
      if (edit.status === "active" || edit.status === "scheduled") {
        const blocking = activationIssues(next, ctx);
        if (blocking.length) throw new Error(blocking[0].code);
      }
      next.status = edit.status;
      break;
  }
  // Refuse edits that introduce a contradiction for the method; problems a legacy plan already had do not block.
  const known = new Set(planIssues(before, ctx).map(issueKey));
  const introduced = planIssues(next, ctx).filter((entry) => !known.has(issueKey(entry)));
  if (introduced.length) throw new Error(introduced[0].code === "over_100_percent" ? "over_percent" : introduced[0].code);
  if (JSON.stringify(before) !== JSON.stringify(next)) next.revisions.push({ at: new Date().toISOString(), edit });
  return next;
}

/** Pure edit (exported for tests and previews): the next plan, or an Error whose message is the issue code. */
export function planWithEdit(plan: BudgetPlan, edit: PlanEdit, ctx: PlanContext): BudgetPlan {
  return applyEdit(plan, edit, ctx);
}

// --------------------------------------------------------------------------- dashboard (§14/§16)

export type BudgetMethodStatus =
  | ReturnType<typeof spendingLimitStatus> | ReturnType<typeof categoryPlan> | ReturnType<typeof envelopePlan> | ReturnType<typeof percentagePlanExact>
  | ReturnType<typeof zeroBasedPlan> | ReturnType<typeof goalPlan> | ReturnType<typeof revenueExpensePlan> | ReturnType<typeof hybridPlan>;

/** The method-specific status of a local plan: the same calculation Finance::Budget#method_status runs on the server. */
export function budgetMethodStatus(plan: BudgetPlan, limit: number, actuals: BudgetActuals, alertPercent = 90): BudgetMethodStatus | null {
  const ctx: PlanContext = { limit, actuals, tree: actuals.tree };
  const missing = actuals.missing;
  switch (plan.method) {
    case "category": {
      const lines = categoryLines(plan, ctx);
      return categoryPlan({ totalMinor: limit, lines, unplannedActualMinor: unplannedSpent(actuals, lines.map((line) => line.category)), alertPercent, progress: actuals.progress, missingValuations: missing });
    }
    case "envelope": return envelopePlan({ fundingMinor: limit, envelopes: envelopeLines(plan, ctx), alertPercent });
    case "percentage": return percentagePlanExact({ basisMinor: percentageBasis(plan, ctx), basisSource: plan.fundingBasis ?? "amount", lines: percentageLines(plan, ctx), unitMinor: unitMinor(actuals.currency) });
    case "zero_based": return zeroBasedPlan({ availableMinor: limit, lines: zeroBasedLines(plan, ctx), alertPercent, progress: actuals.progress });
    case "goal": { const input = goalInput(plan, actuals.asOf); return input ? goalPlan(input) : null; }
    case "revenue_expense": return revenueExpensePlan({ planned: forecastLines(plan), actualRevenueMinor: actuals.incomeCents, actualExpensesMinor: actuals.spentCents, lines: forecastLineRows(plan, ctx), progress: actuals.progress, missingValuations: missing });
    case "hybrid": return hybridPlan(hybridInput(plan, ctx, alertPercent));
    default: return spendingLimitStatus({ limitMinor: limit, actualMinor: actuals.spentCents, alertPercent, progress: actuals.progress, missingValuations: missing });
  }
}

export { HYBRID_COMPONENTS, LIMIT_WINDOWS, PERCENTAGE_GROUPS, ZERO_BASED_KINDS, GOAL_FREQUENCIES };
