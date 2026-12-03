// 6.5 Goal-based budgeting: a target amount, optional target date, a contribution schedule and the
// progress made. Current progress = the saved starting amount + dated contributions up to the as-of day
// (later dated contributions are scheduled, not yet progress). Periods are calendar-correct (months are
// real months, not 30 days). Without a target date there is no "required" contribution; without a
// planned contribution there is no estimated completion date — neither is ever guessed.
import {
  addDaysIso, addMonthsIso, daysBetweenIso, divCeil, isIsoDay, isMinor, issue, monthsCeil, mulDivTrunc, sumMinor,
  type BudgetMethodLevel, type MethodIssue,
} from "./common";

export const GOAL_FREQUENCIES = ["weekly", "biweekly", "monthly"] as const;
export type GoalFrequency = (typeof GOAL_FREQUENCIES)[number];

export interface GoalContribution { on: string; amountMinor: number }

export interface GoalPlanInput {
  targetMinor: number;
  /** Already saved before contributions were tracked here. */
  baselineMinor: number;
  contributions: GoalContribution[];
  asOf: string;
  targetDate: string | null;
  frequency: GoalFrequency | null;
  plannedContributionMinor: number | null;
}

export interface GoalPlanStatus {
  method: "goal";
  targetMinor: number;
  currentMinor: number;
  remainingMinor: number;
  progressBasisPoints: number;
  achieved: boolean;
  targetDate: string | null;
  overdue: boolean;
  frequency: GoalFrequency;
  periodsRemaining: number | null;
  requiredContributionMinor: number | null;
  plannedContributionMinor: number | null;
  scheduledMinor: number;
  estimatedCompletionDate: string | null;
  onTrack: boolean | null;
  level: BudgetMethodLevel;
  issues: MethodIssue[];
}

export function validateGoal(input: Pick<GoalPlanInput, "targetMinor" | "targetDate" | "frequency" | "plannedContributionMinor" | "baselineMinor"> & { contributions?: GoalContribution[] }): MethodIssue[] {
  const issues: MethodIssue[] = [];
  if (!isMinor(input.targetMinor) || input.targetMinor <= 0) issues.push(issue("invalid_target"));
  if (input.targetDate !== null && !isIsoDay(input.targetDate)) issues.push(issue("invalid_date"));
  if (input.frequency !== null && !GOAL_FREQUENCIES.includes(input.frequency)) issues.push(issue("invalid_frequency"));
  if (input.plannedContributionMinor !== null && (!isMinor(input.plannedContributionMinor) || input.plannedContributionMinor <= 0)) issues.push(issue("invalid_contribution"));
  if (!isMinor(input.baselineMinor) || input.baselineMinor < 0) issues.push(issue("invalid_amount"));
  for (const contribution of input.contributions ?? []) {
    if (!isIsoDay(contribution.on) || !isMinor(contribution.amountMinor) || contribution.amountMinor === 0) issues.push(issue("invalid_contribution"));
  }
  return issues;
}

/** Contribution periods from `asOf` until `targetDate`; a partial period counts as one. 0 once the date has passed. */
export function goalPeriodsRemaining(asOf: string, targetDate: string, frequency: GoalFrequency): number {
  const days = daysBetweenIso(asOf, targetDate);
  if (days <= 0) return 0;
  if (frequency === "monthly") return Math.max(1, monthsCeil(asOf, targetDate));
  return divCeil(days, frequency === "weekly" ? 7 : 14);
}

export function addGoalPeriods(asOf: string, frequency: GoalFrequency, periods: number): string {
  return frequency === "monthly" ? addMonthsIso(asOf, periods) : addDaysIso(asOf, periods * (frequency === "weekly" ? 7 : 14));
}

export function goalPlan(input: GoalPlanInput): GoalPlanStatus {
  const frequency = input.frequency ?? "monthly";
  const past = input.contributions.filter((entry) => entry.on <= input.asOf);
  const scheduledMinor = sumMinor(input.contributions.filter((entry) => entry.on > input.asOf).map((entry) => entry.amountMinor));
  const currentMinor = input.baselineMinor + sumMinor(past.map((entry) => entry.amountMinor));
  const remainingMinor = Math.max(0, input.targetMinor - currentMinor);
  const achieved = input.targetMinor > 0 && currentMinor >= input.targetMinor;
  const progressBasisPoints = input.targetMinor > 0 ? Math.max(0, Math.min(10_000, mulDivTrunc(currentMinor, 10_000, input.targetMinor))) : 0;
  const overdue = !achieved && input.targetDate !== null && input.targetDate < input.asOf;
  let periodsRemaining: number | null = null;
  let requiredContributionMinor: number | null = null;
  if (input.targetDate !== null && !achieved) {
    periodsRemaining = goalPeriodsRemaining(input.asOf, input.targetDate, frequency);
    requiredContributionMinor = periodsRemaining > 0 ? divCeil(remainingMinor, periodsRemaining) : remainingMinor;
  }
  const planned = input.plannedContributionMinor;
  const estimatedCompletionDate = achieved ? input.asOf
    : planned !== null && planned > 0 ? addGoalPeriods(input.asOf, frequency, divCeil(remainingMinor, planned)) : null;
  const onTrack = achieved ? true : requiredContributionMinor === null || planned === null ? null : !overdue && planned >= requiredContributionMinor;
  const level: BudgetMethodLevel = achieved ? "goal_achieved" : overdue || onTrack === false ? "funding_shortfall" : "on_track";
  return {
    method: "goal",
    targetMinor: input.targetMinor,
    currentMinor,
    remainingMinor,
    progressBasisPoints,
    achieved,
    targetDate: input.targetDate,
    overdue,
    frequency,
    periodsRemaining,
    requiredContributionMinor,
    plannedContributionMinor: planned,
    scheduledMinor,
    estimatedCompletionDate,
    onTrack,
    level,
    issues: validateGoal(input),
  };
}
