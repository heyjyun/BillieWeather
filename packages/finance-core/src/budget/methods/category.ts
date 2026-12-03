// 6.1 Category-based budgeting: planned amounts per category (or subcategory). A line's actual spending
// is its category's whole subtree; lines may not overlap (no parent + child), so the line actuals add up
// without double counting. Spending in the budget scope that no line covers is reported as unplanned.
import {
  basisPointsOf, categoryOverlapIssues, isNonNegativeMinor, issue, labelIssues, paceForecast, spendingLevel, sumMinor,
  type BudgetMethodLevel, type MethodIssue, type PaceForecast, type PeriodProgress,
} from "./common";

export interface CategoryLineInput {
  label: string;
  category: string | null;
  /** The category's ancestors, root first (for the parent/child overlap rule). */
  ancestors?: string[];
  plannedMinor: number;
  actualMinor: number;
}

export interface CategoryLineStatus {
  label: string;
  category: string | null;
  plannedMinor: number;
  actualMinor: number;
  remainingMinor: number;
  varianceMinor: number;
  usedBasisPoints: number | null;
  level: BudgetMethodLevel;
  forecast: PaceForecast;
}

export interface CategoryPlanInput {
  /** The budget's overall amount: the allocations may not exceed it. */
  totalMinor: number;
  lines: CategoryLineInput[];
  alertPercent: number;
  progress: PeriodProgress;
  /** In-scope spending not covered by any line. */
  unplannedActualMinor?: number;
  missingValuations?: number;
}

export interface CategoryPlanStatus {
  method: "category";
  totalMinor: number;
  plannedMinor: number;
  unallocatedMinor: number;
  actualMinor: number;
  unplannedActualMinor: number;
  remainingMinor: number;
  level: BudgetMethodLevel;
  forecast: PaceForecast;
  lines: CategoryLineStatus[];
  issues: MethodIssue[];
}

export function validateCategoryLines(totalMinor: number, lines: readonly CategoryLineInput[]): MethodIssue[] {
  const issues = labelIssues(lines.map((line) => line.label));
  for (const line of lines) {
    // A line without a category is tracked manually (no actual spending is matched): shown, not blocking.
    if (!line.category) issues.push(issue("missing_category", line.label, "warning"));
    if (!isNonNegativeMinor(line.plannedMinor)) issues.push(issue("invalid_amount", line.label));
  }
  issues.push(...categoryOverlapIssues(lines));
  if (sumMinor(lines.map((line) => line.plannedMinor)) > totalMinor) issues.push(issue("over_allocated"));
  return issues;
}

export function categoryPlan(input: CategoryPlanInput): CategoryPlanStatus {
  const lines = input.lines.map((line): CategoryLineStatus => {
    const forecast = paceForecast(line.actualMinor, line.plannedMinor, input.progress);
    return {
      label: line.label,
      category: line.category,
      plannedMinor: line.plannedMinor,
      actualMinor: line.actualMinor,
      remainingMinor: line.plannedMinor - line.actualMinor,
      varianceMinor: line.actualMinor - line.plannedMinor,
      usedBasisPoints: basisPointsOf(line.actualMinor, line.plannedMinor),
      level: spendingLevel(line.actualMinor, line.plannedMinor, input.alertPercent, forecast, input.missingValuations ?? 0),
      forecast,
    };
  });
  const plannedMinor = sumMinor(input.lines.map((line) => line.plannedMinor));
  const unplannedActualMinor = input.unplannedActualMinor ?? 0;
  const actualMinor = sumMinor(input.lines.map((line) => line.actualMinor)) + unplannedActualMinor;
  const forecast = paceForecast(actualMinor, input.totalMinor, input.progress);
  const issues = validateCategoryLines(input.totalMinor, input.lines);
  if (plannedMinor < input.totalMinor) issues.push(issue("unallocated_remaining", null, "warning"));
  if (unplannedActualMinor > 0) issues.push(issue("unplanned_spending", null, "warning"));
  return {
    method: "category",
    totalMinor: input.totalMinor,
    plannedMinor,
    unallocatedMinor: input.totalMinor - plannedMinor,
    actualMinor,
    unplannedActualMinor,
    remainingMinor: input.totalMinor - actualMinor,
    level: spendingLevel(actualMinor, input.totalMinor, input.alertPercent, forecast, input.missingValuations ?? 0),
    forecast,
    lines,
    issues,
  };
}
