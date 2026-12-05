// 6.8 Custom / hybrid budgeting: compatible methods combined under explicit rules, each component
// computed once by its own method module (no duplicated calculation).
//
// Compatibility rules (unordered pairs; anything not listed is refused):
//   category + goal | category + simple            "monthly category budget with a savings target",
//                                                   "travel budget with daily spending limits"
//   envelope + percentage | envelope + goal | envelope + simple
//                                                   "envelope budget with percentage-based funding"
//   percentage + goal | percentage + revenue_expense "business budget with revenue forecasts and tax reserves"
//   revenue_expense + goal | goal + simple
// Category, envelope and zero-based are each a complete allocation of the same money, so at most one
// of them may appear; zero-based already assigns savings and debt itself and is never combined.
// Derived links: with envelope + percentage the shares fund the envelopes (an envelope's assignment
// is its share of the funding, never entered twice); with percentage + revenue & expense the shares
// apply to expected revenue; a goal's planned contribution is committed money, so the category or
// envelope plan plus the contribution may not exceed the budget amount.
import { categoryPlan, type CategoryLineInput, type CategoryPlanStatus } from "./category";
import { issue, type BudgetMethodLevel, type MethodIssue, type PeriodProgress } from "./common";
import { envelopePlan, type EnvelopeInput, type EnvelopePlanStatus } from "./envelope";
import { goalPlan, type GoalPlanInput, type GoalPlanStatus } from "./goal";
import { percentagePlanExact, type PercentageBasis, type PercentageLineInput, type PercentagePlanStatus } from "./percentage";
import { revenueExpensePlan, type RevenueExpenseLineInput, type RevenueExpenseLines, type RevenueExpenseStatus } from "./revenueExpense";
import { spendingLimitStatus, type SpendingLimitStatus } from "./simple";

export const HYBRID_COMPONENTS = ["category", "envelope", "percentage", "zero_based", "goal", "simple", "revenue_expense"] as const;
export type HybridComponent = (typeof HYBRID_COMPONENTS)[number];
export const LIMIT_WINDOWS = ["day", "week", "period"] as const;
export type LimitWindow = (typeof LIMIT_WINDOWS)[number];

const COMPATIBLE = new Set([
  "category+goal", "category+simple", "envelope+percentage", "envelope+goal", "envelope+simple",
  "goal+percentage", "percentage+revenue_expense", "goal+revenue_expense", "goal+simple",
]);
const pairKey = (a: string, b: string) => [a, b].sort().join("+");

export function validateHybridComponents(components: readonly string[]): MethodIssue[] {
  const issues: MethodIssue[] = [];
  const seen = new Set<string>();
  for (const component of components) {
    if (!HYBRID_COMPONENTS.includes(component as HybridComponent)) issues.push(issue("unknown_component", component));
    else if (seen.has(component)) issues.push(issue("duplicate_component", component));
    seen.add(component);
  }
  const unique = [...seen].filter((component) => HYBRID_COMPONENTS.includes(component as HybridComponent));
  if (unique.length < 2) issues.push(issue("too_few_components"));
  if (unique.filter((component) => ["category", "envelope", "zero_based"].includes(component)).length > 1) issues.push(issue("multiple_allocation_bases"));
  for (let i = 0; i < unique.length; i += 1) {
    for (let j = i + 1; j < unique.length; j += 1) {
      if (!COMPATIBLE.has(pairKey(unique[i], unique[j]))) issues.push(issue("incompatible_components", pairKey(unique[i], unique[j])));
    }
  }
  return issues;
}

export interface HybridPlanInput {
  components: HybridComponent[];
  totalMinor: number;
  alertPercent: number;
  progress: PeriodProgress;
  missingValuations?: number;
  category?: { lines: CategoryLineInput[]; unplannedActualMinor?: number };
  envelope?: { envelopes: EnvelopeInput[] };
  percentage?: { basisMinor: number | null; basisSource: PercentageBasis; lines: PercentageLineInput[]; unitMinor?: number };
  goal?: GoalPlanInput;
  limit?: { amountMinor: number; window: LimitWindow; actualMinor: number; progress: PeriodProgress };
  revenueExpense?: { planned: RevenueExpenseLines; actualRevenueMinor: number | null; actualExpensesMinor: number | null; lines?: RevenueExpenseLineInput[] };
}

export interface HybridPlanStatus {
  method: "hybrid";
  components: HybridComponent[];
  category: CategoryPlanStatus | null;
  envelope: EnvelopePlanStatus | null;
  percentage: PercentagePlanStatus | null;
  goal: GoalPlanStatus | null;
  limit: (SpendingLimitStatus & { window: LimitWindow }) | null;
  revenueExpense: RevenueExpenseStatus | null;
  /** Money the plan commits (allocations + planned goal contribution), checked against the budget amount. */
  committedMinor: number | null;
  level: BudgetMethodLevel;
  issues: MethodIssue[];
}

const SEVERITY: BudgetMethodLevel[] = ["overspent", "forecast_overspend", "funding_shortfall", "approaching_limit", "insufficient_data", "on_track", "goal_achieved"];
export function worstLevel(levels: readonly BudgetMethodLevel[]): BudgetMethodLevel {
  return levels.length === 0 ? "insufficient_data" : levels.reduce((worst, level) => SEVERITY.indexOf(level) < SEVERITY.indexOf(worst) ? level : worst);
}

export function hybridPlan(input: HybridPlanInput): HybridPlanStatus {
  const has = (component: HybridComponent) => input.components.includes(component);
  const issues = validateHybridComponents(input.components);
  const missing = input.missingValuations ?? 0;

  const revenueExpense = has("revenue_expense") && input.revenueExpense
    ? revenueExpensePlan({ ...input.revenueExpense, progress: input.progress, missingValuations: missing }) : null;

  let percentage: PercentagePlanStatus | null = null;
  if (has("percentage") && input.percentage) {
    const basis = has("revenue_expense") && revenueExpense
      ? { basisMinor: revenueExpense.planned.revenueMinor, basisSource: "expected_revenue" as const }
      : has("envelope") ? { basisMinor: input.totalMinor, basisSource: "amount" as const }
        : { basisMinor: input.percentage.basisMinor, basisSource: input.percentage.basisSource };
    percentage = percentagePlanExact({ ...input.percentage, ...basis });
  }

  let envelope: EnvelopePlanStatus | null = null;
  if (has("envelope") && input.envelope) {
    let envelopes = input.envelope.envelopes;
    if (percentage) {
      const byLabel = new Map(input.envelope.envelopes.map((entry) => [entry.label, entry]));
      for (const entry of input.envelope.envelopes) {
        if (!percentage.lines.some((line) => line.label === entry.label)) issues.push(issue("unfunded_envelope", entry.label));
      }
      envelopes = percentage.lines.map((line) => {
        const existing = byLabel.get(line.label);
        return { label: line.label, category: existing?.category ?? line.category, ancestors: existing?.ancestors, allocatedMinor: line.plannedMinor ?? 0, rolloverMinor: existing?.rolloverMinor ?? 0, spentMinor: existing?.spentMinor ?? 0 };
      });
    }
    envelope = envelopePlan({ fundingMinor: input.totalMinor, envelopes, alertPercent: input.alertPercent });
  }

  const category = has("category") && input.category
    ? categoryPlan({ totalMinor: input.totalMinor, lines: input.category.lines, unplannedActualMinor: input.category.unplannedActualMinor, alertPercent: input.alertPercent, progress: input.progress, missingValuations: missing })
    : null;
  const goal = has("goal") && input.goal ? goalPlan(input.goal) : null;

  let limit: HybridPlanStatus["limit"] = null;
  if (has("simple") && input.limit) {
    limit = { ...spendingLimitStatus({ limitMinor: input.limit.amountMinor, actualMinor: input.limit.actualMinor, alertPercent: input.alertPercent, progress: input.limit.progress, missingValuations: missing }), window: input.limit.window };
    if (input.limit.amountMinor > input.totalMinor) issues.push(issue("limit_exceeds_budget"));
  }

  let committedMinor: number | null = null;
  const allocated = category ? category.plannedMinor : envelope ? envelope.assignedMinor : null;
  if (allocated !== null) {
    committedMinor = allocated + (goal?.plannedContributionMinor ?? 0);
    if (goal && committedMinor > input.totalMinor) issues.push(issue("contradictory_allocation"));
  }

  const sections = [category, envelope, goal, limit, revenueExpense];
  for (const section of sections) if (section) issues.push(...section.issues);
  if (percentage) issues.push(...percentage.issues);
  return {
    method: "hybrid",
    components: [...input.components],
    category, envelope, percentage, goal, limit, revenueExpense,
    committedMinor,
    level: worstLevel(sections.filter((section) => section !== null).map((section) => section!.level)),
    issues,
  };
}
