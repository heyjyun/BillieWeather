// 6.7 Revenue & expense budgeting (freelancers, self-employed, small business). Profitability
// (gross profit → operating profit → margin) is kept apart from cash flow: tax reserves, capital
// expenditures, financing obligations (loan principal), owner distributions and cash reserves are
// non-operating outflows and never count as operating expenses. Actuals compare recorded revenue and
// operating spending in the budget's scope with the plan, with a pace forecast for both.
import { categoryOverlapIssues, isNonNegativeMinor, issue, labelIssues, mulDivRound, paceForecast, sumMinor, type BudgetMethodLevel, type MethodIssue, type PaceForecast, type PeriodProgress } from "./common";

export const REVENUE_EXPENSE_FIELDS = [
  "expected_revenue", "cost_of_goods", "fixed_operating_expenses", "variable_operating_expenses",
  "tax_reserve", "capital_expenditures", "financing_obligations", "owner_distributions", "cash_reserve",
] as const;
export type RevenueExpenseField = (typeof REVENUE_EXPENSE_FIELDS)[number];
/** Only expected revenue is required; every other line is optional (0). */
export type RevenueExpenseLines = Record<RevenueExpenseField, number>;

/** Named lines (§6.6/§6.7/§8) breaking the totals above down further, e.g. "Salary" within expected
 * revenue or "Rent" within the operating expense fields; optional, each with its own actual when it
 * has a category. */
export const REVENUE_EXPENSE_LINE_KINDS = ["revenue", "expense"] as const;
export type RevenueExpenseLineKind = (typeof REVENUE_EXPENSE_LINE_KINDS)[number];

export interface RevenueExpenseLineInput {
  label: string;
  kind: RevenueExpenseLineKind;
  category: string | null;
  ancestors?: string[];
  plannedMinor: number;
  /** null when the line has no category (tracked manually, no actual to compare). */
  actualMinor: number | null;
}

export interface RevenueExpenseLineStatus {
  label: string;
  kind: RevenueExpenseLineKind;
  category: string | null;
  plannedMinor: number;
  actualMinor: number | null;
  varianceMinor: number | null;
}

export function validateRevenueExpenseLines(lines: readonly RevenueExpenseLineInput[]): MethodIssue[] {
  const issues = labelIssues(lines.map((line) => line.label));
  for (const line of lines) {
    if (!REVENUE_EXPENSE_LINE_KINDS.includes(line.kind)) issues.push(issue("invalid_line_kind", line.label));
    if (!line.category) issues.push(issue("missing_category", line.label, "warning"));
    if (!isNonNegativeMinor(line.plannedMinor)) issues.push(issue("invalid_amount", line.label));
  }
  issues.push(...categoryOverlapIssues(lines));
  return issues;
}

export interface RevenueExpenseInput {
  planned: RevenueExpenseLines;
  /** null when not tracked / not yet available. */
  actualRevenueMinor: number | null;
  actualExpensesMinor: number | null;
  lines?: RevenueExpenseLineInput[];
  progress: PeriodProgress;
  missingValuations?: number;
}

export interface RevenueExpensePlanned {
  revenueMinor: number;
  grossProfitMinor: number;
  operatingExpensesMinor: number;
  /** Cost of goods + operating expenses: what the actual operating spending is compared with. */
  operatingOutflowsMinor: number;
  operatingProfitMinor: number;
  operatingMarginBasisPoints: number | null;
  nonOperatingOutflowsMinor: number;
  netCashImpactMinor: number;
}

export interface RevenueExpenseStatus {
  method: "revenue_expense";
  planned: RevenueExpensePlanned;
  actualRevenueMinor: number | null;
  actualExpensesMinor: number | null;
  actualOperatingResultMinor: number | null;
  revenueVarianceMinor: number | null;
  expenseVarianceMinor: number | null;
  operatingResultVarianceMinor: number | null;
  revenueForecast: PaceForecast;
  expenseForecast: PaceForecast;
  lines: RevenueExpenseLineStatus[];
  level: BudgetMethodLevel;
  issues: MethodIssue[];
}

export function emptyRevenueExpenseLines(): RevenueExpenseLines {
  return Object.fromEntries(REVENUE_EXPENSE_FIELDS.map((key) => [key, 0])) as RevenueExpenseLines;
}

export function validateRevenueExpense(planned: Partial<RevenueExpenseLines>): MethodIssue[] {
  const issues: MethodIssue[] = [];
  for (const key of REVENUE_EXPENSE_FIELDS) {
    const value = planned[key] ?? 0;
    if (!isNonNegativeMinor(value)) issues.push(issue("invalid_amount", key));
  }
  if (!((planned.expected_revenue ?? 0) > 0)) issues.push(issue("missing_revenue", "expected_revenue", "warning"));
  return issues;
}

export function revenueExpensePlanned(lines: RevenueExpenseLines): RevenueExpensePlanned {
  const grossProfitMinor = lines.expected_revenue - lines.cost_of_goods;
  const operatingExpensesMinor = lines.fixed_operating_expenses + lines.variable_operating_expenses;
  const operatingProfitMinor = grossProfitMinor - operatingExpensesMinor;
  const nonOperatingOutflowsMinor = sumMinor([lines.tax_reserve, lines.capital_expenditures, lines.financing_obligations, lines.owner_distributions, lines.cash_reserve]);
  return {
    revenueMinor: lines.expected_revenue,
    grossProfitMinor,
    operatingExpensesMinor,
    operatingOutflowsMinor: lines.cost_of_goods + operatingExpensesMinor,
    operatingProfitMinor,
    operatingMarginBasisPoints: lines.expected_revenue > 0 ? mulDivRound(operatingProfitMinor, 10_000, lines.expected_revenue) : null,
    nonOperatingOutflowsMinor,
    netCashImpactMinor: operatingProfitMinor - nonOperatingOutflowsMinor,
  };
}

export function revenueExpensePlan(input: RevenueExpenseInput): RevenueExpenseStatus {
  const lines = { ...emptyRevenueExpenseLines(), ...input.planned };
  const planned = revenueExpensePlanned(lines);
  const revenue = input.actualRevenueMinor;
  const expenses = input.actualExpensesMinor;
  const revenueForecast = revenue === null ? { reliable: false, forecastMinor: null, forecastVarianceMinor: null } : paceForecast(revenue, planned.revenueMinor, input.progress);
  const expenseForecast = expenses === null ? { reliable: false, forecastMinor: null, forecastVarianceMinor: null } : paceForecast(expenses, planned.operatingOutflowsMinor, input.progress);
  let level: BudgetMethodLevel;
  if (revenue === null || expenses === null) level = "insufficient_data";
  else if (expenses > planned.operatingOutflowsMinor) level = "overspent";
  else if (expenseForecast.reliable && expenseForecast.forecastMinor! > planned.operatingOutflowsMinor) level = "forecast_overspend";
  else if (revenueForecast.reliable && revenueForecast.forecastMinor! < planned.revenueMinor) level = "funding_shortfall";
  else if ((input.missingValuations ?? 0) > 0) level = "insufficient_data";
  else level = "on_track";
  const actualOperatingResultMinor = revenue !== null && expenses !== null ? revenue - expenses : null;
  const rawLines = input.lines ?? [];
  const lineStatuses: RevenueExpenseLineStatus[] = rawLines.map((line) => ({
    label: line.label, kind: line.kind, category: line.category, plannedMinor: line.plannedMinor, actualMinor: line.actualMinor,
    varianceMinor: line.actualMinor === null ? null : line.actualMinor - line.plannedMinor,
  }));
  return {
    method: "revenue_expense",
    planned,
    actualRevenueMinor: revenue,
    actualExpensesMinor: expenses,
    actualOperatingResultMinor,
    revenueVarianceMinor: revenue === null ? null : revenue - planned.revenueMinor,
    expenseVarianceMinor: expenses === null ? null : expenses - planned.operatingOutflowsMinor,
    operatingResultVarianceMinor: actualOperatingResultMinor === null ? null : actualOperatingResultMinor - planned.operatingProfitMinor,
    revenueForecast,
    expenseForecast,
    lines: lineStatuses,
    level,
    issues: [...validateRevenueExpense(input.planned), ...validateRevenueExpenseLines(rawLines)],
  };
}
