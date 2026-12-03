// 6.4 Zero-based budgeting: every unit of available funding is assigned a purpose. Savings, debt
// repayment and reserves are valid allocations, not money left over. A zero-based plan can be
// activated only once available − allocated = 0 (the "balanced" state); until then the unallocated
// amount is shown, and over-allocation is refused outright.
import {
  basisPointsOf, isNonNegativeMinor, issue, labelIssues, paceForecast, spendingLevel, sumMinor,
  type BudgetMethodLevel, type MethodIssue, type PeriodProgress,
} from "./common";

export const ZERO_BASED_KINDS = ["spending", "savings", "debt", "reserve"] as const;
export type ZeroBasedKind = (typeof ZERO_BASED_KINDS)[number];

export interface ZeroBasedLineInput {
  label: string;
  kind: ZeroBasedKind;
  plannedMinor: number;
  /** Spending for a spending line; money moved/paid for savings, debt and reserve lines. null = not tracked. */
  actualMinor: number | null;
  category?: string | null;
}

export interface ZeroBasedLineStatus {
  label: string;
  kind: ZeroBasedKind;
  plannedMinor: number;
  actualMinor: number | null;
  remainingMinor: number | null;
  usedBasisPoints: number | null;
  level: BudgetMethodLevel;
}

export interface ZeroBasedPlanInput {
  availableMinor: number;
  lines: ZeroBasedLineInput[];
  alertPercent: number;
  progress: PeriodProgress;
}

export interface ZeroBasedPlanStatus {
  method: "zero_based";
  availableMinor: number;
  allocatedMinor: number;
  unallocatedMinor: number;
  byKindMinor: Record<ZeroBasedKind, number>;
  balanced: boolean;
  readyToActivate: boolean;
  spendingActualMinor: number;
  lines: ZeroBasedLineStatus[];
  issues: MethodIssue[];
}

export function validateZeroBasedLines(availableMinor: number, lines: readonly ZeroBasedLineInput[]): MethodIssue[] {
  const issues = labelIssues(lines.map((line) => line.label));
  for (const line of lines) {
    if (!ZERO_BASED_KINDS.includes(line.kind)) issues.push(issue("invalid_kind", line.label));
    if (!isNonNegativeMinor(line.plannedMinor)) issues.push(issue("invalid_amount", line.label));
  }
  if (sumMinor(lines.map((line) => line.plannedMinor)) > availableMinor) issues.push(issue("over_allocated"));
  return issues;
}

/** Issues that block moving a zero-based plan to active: every unit must be assigned. */
export function zeroBasedActivationIssues(availableMinor: number, lines: readonly ZeroBasedLineInput[]): MethodIssue[] {
  const issues = validateZeroBasedLines(availableMinor, lines);
  if (lines.length === 0 || sumMinor(lines.map((line) => line.plannedMinor)) !== availableMinor) issues.push(issue("not_balanced"));
  return issues;
}

export function zeroBasedPlan(input: ZeroBasedPlanInput): ZeroBasedPlanStatus {
  const ended = input.progress.totalDays > 0 && input.progress.elapsedDays >= input.progress.totalDays;
  const lines = input.lines.map((line): ZeroBasedLineStatus => {
    const actual = line.actualMinor;
    let level: BudgetMethodLevel;
    if (actual === null) level = "insufficient_data";
    else if (line.kind === "spending") level = spendingLevel(actual, line.plannedMinor, input.alertPercent, paceForecast(actual, line.plannedMinor, input.progress));
    else level = actual >= line.plannedMinor ? "goal_achieved" : ended ? "funding_shortfall" : "on_track";
    return {
      label: line.label,
      kind: line.kind,
      plannedMinor: line.plannedMinor,
      actualMinor: actual,
      remainingMinor: actual === null ? null : line.plannedMinor - actual,
      usedBasisPoints: actual === null ? null : basisPointsOf(actual, line.plannedMinor),
      level,
    };
  });
  const allocatedMinor = sumMinor(input.lines.map((line) => line.plannedMinor));
  const byKindMinor: Record<ZeroBasedKind, number> = { spending: 0, savings: 0, debt: 0, reserve: 0 };
  for (const line of input.lines) if (ZERO_BASED_KINDS.includes(line.kind)) byKindMinor[line.kind] += line.plannedMinor;
  const issues = validateZeroBasedLines(input.availableMinor, input.lines);
  const balanced = input.lines.length > 0 && allocatedMinor === input.availableMinor;
  if (!balanced && allocatedMinor < input.availableMinor) issues.push(issue("unallocated_remaining", null, "warning"));
  return {
    method: "zero_based",
    availableMinor: input.availableMinor,
    allocatedMinor,
    unallocatedMinor: input.availableMinor - allocatedMinor,
    byKindMinor,
    balanced,
    readyToActivate: balanced && !issues.some((entry) => entry.severity === "error"),
    spendingActualMinor: sumMinor(input.lines.filter((line) => line.kind === "spending").map((line) => line.actualMinor ?? 0)),
    lines,
    issues,
  };
}
