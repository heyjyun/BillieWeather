// 6.6 Simple Spending Limit: one cap for a period/scope with an alert threshold. No allocation lines.
import { basisPointsOf, divFloor, isMinor, issue, paceForecast, spendingLevel, type BudgetMethodLevel, type MethodIssue, type PaceForecast, type PeriodProgress } from "./common";

export interface SpendingLimitInput {
  limitMinor: number;
  actualMinor: number;
  alertPercent: number;
  progress: PeriodProgress;
  missingValuations?: number;
}

export interface SpendingLimitStatus {
  method: "simple";
  limitMinor: number;
  actualMinor: number;
  remainingMinor: number;
  usedBasisPoints: number | null;
  alertPercent: number;
  alertTriggered: boolean;
  level: BudgetMethodLevel;
  forecast: PaceForecast;
  daysLeft: number;
  /** What can still be spent per remaining day without passing the cap; null on the last day. */
  dailyAllowanceMinor: number | null;
  issues: MethodIssue[];
}

export function validateSpendingLimit(input: { limitMinor: number; alertPercent: number }): MethodIssue[] {
  const issues: MethodIssue[] = [];
  if (!isMinor(input.limitMinor) || input.limitMinor <= 0) issues.push(issue("invalid_limit"));
  if (!Number.isInteger(input.alertPercent) || input.alertPercent < 1 || input.alertPercent > 100) issues.push(issue("invalid_alert_percent"));
  return issues;
}

export function spendingLimitStatus(input: SpendingLimitInput): SpendingLimitStatus {
  const forecast = paceForecast(input.actualMinor, input.limitMinor, input.progress);
  const remainingMinor = input.limitMinor - input.actualMinor;
  const daysLeft = Math.max(0, input.progress.totalDays - Math.max(0, input.progress.elapsedDays));
  const level = spendingLevel(input.actualMinor, input.limitMinor, input.alertPercent, forecast, input.missingValuations ?? 0);
  return {
    method: "simple",
    limitMinor: input.limitMinor,
    actualMinor: input.actualMinor,
    remainingMinor,
    usedBasisPoints: basisPointsOf(input.actualMinor, input.limitMinor),
    alertPercent: input.alertPercent,
    alertTriggered: level === "approaching_limit" || level === "overspent",
    level,
    forecast,
    daysLeft,
    dailyAllowanceMinor: daysLeft > 0 ? divFloor(Math.max(0, remainingMinor), daysLeft) : null,
    issues: validateSpendingLimit(input),
  };
}
