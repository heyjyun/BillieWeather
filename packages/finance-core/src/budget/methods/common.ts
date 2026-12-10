// Shared, exact arithmetic for the eight budgeting methods (spec §6, §14, §16, §22). Every amount is an
// integer in storage minor units (cents, the same convention as `amount_cents`); every ratio is an
// integer in basis points (1/100 of a percent). Products that can exceed 2^53 go through BigInt, so
// results are exact and identical to the Ruby mirror (app/services/finance/budget_methods.rb), which
// uses Ruby's arbitrary-precision Integer. Rounding is always half away from zero, never banker's.

/** §14 visual distinctions, plus `funding_shortfall` for goals and revenue that fall behind plan (§16). */
export type BudgetMethodLevel =
  | "on_track" | "approaching_limit" | "overspent" | "forecast_overspend" | "insufficient_data" | "goal_achieved" | "funding_shortfall";

export interface MethodIssue {
  code: string;
  /** The line (category, envelope, share…) the issue is about, when it is about one. */
  label: string | null;
  /** `error` blocks saving or activation; `warning` is shown but allowed (e.g. an unallocated remainder). */
  severity: "error" | "warning";
}

export interface PeriodProgress {
  /** Days from the period start through the as-of day, inclusive. 0 before the period starts. */
  elapsedDays: number;
  totalDays: number;
}

export interface PaceForecast {
  /** false at the very start of a period: the UI shows "insufficient data", never a made-up number. */
  reliable: boolean;
  forecastMinor: number | null;
  forecastVarianceMinor: number | null;
}

export const MONEY_LIMIT_MINOR = 10 ** 15;
/** A forecast from fewer days than this (or the whole period, if shorter) is not shown as a number. */
export const MIN_FORECAST_DAYS = 3;

export const isMinor = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) < MONEY_LIMIT_MINOR;
export const isNonNegativeMinor = (value: unknown): value is number => isMinor(value) && value >= 0;

export const issue = (code: string, label: string | null = null, severity: MethodIssue["severity"] = "error"): MethodIssue => ({ code, label, severity });
export const hasErrors = (issues: readonly MethodIssue[]): boolean => issues.some((entry) => entry.severity === "error");

export const sumMinor = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** round(a * b / d), half away from zero, exact. */
export function mulDivRound(a: number, b: number | bigint, d: number | bigint): number {
  let numerator = BigInt(a) * BigInt(b);
  let denominator = BigInt(d);
  if (denominator === 0n) throw new RangeError("division by zero");
  if (denominator < 0n) { numerator = -numerator; denominator = -denominator; }
  const negative = numerator < 0n;
  const magnitude = negative ? -numerator : numerator;
  const quotient = (magnitude * 2n + denominator) / (2n * denominator);
  return Number(negative ? -quotient : quotient);
}

/** trunc(a * b / d) toward zero, exact. */
export function mulDivTrunc(a: number, b: number, d: number): number {
  if (d === 0) throw new RangeError("division by zero");
  return Number((BigInt(a) * BigInt(b)) / BigInt(d));
}

/** ceil(n / d) for n >= 0, d > 0. */
export function divCeil(n: number, d: number): number {
  return Number((BigInt(n) + BigInt(d) - 1n) / BigInt(d));
}

/** floor(n / d) for n >= 0, d > 0. */
export function divFloor(n: number, d: number): number {
  return Number(BigInt(n) / BigInt(d));
}

/** Share of `whole` that `part` is, in basis points (truncated); null when the whole is not positive. */
export function basisPointsOf(part: number, whole: number): number | null {
  return whole > 0 ? mulDivTrunc(part, 10_000, whole) : null;
}

/** Pace-based end-of-period estimate (§16 "expected end-of-period spending"). */
export function paceForecast(actualMinor: number, plannedMinor: number, progress: PeriodProgress): PaceForecast {
  const { elapsedDays, totalDays } = progress;
  if (!(totalDays > 0) || elapsedDays <= 0 || elapsedDays < Math.min(MIN_FORECAST_DAYS, totalDays)) {
    return { reliable: false, forecastMinor: null, forecastVarianceMinor: null };
  }
  const forecastMinor = elapsedDays >= totalDays ? actualMinor : mulDivRound(actualMinor, totalDays, elapsedDays);
  return { reliable: true, forecastMinor, forecastVarianceMinor: forecastMinor - plannedMinor };
}

/** The spending-side level shared by every method that compares spending with a plan. */
export function spendingLevel(actualMinor: number, plannedMinor: number, alertPercent: number, forecast: PaceForecast, missingValuations = 0): BudgetMethodLevel {
  if (plannedMinor <= 0) return actualMinor > 0 ? "overspent" : missingValuations > 0 ? "insufficient_data" : "on_track";
  if (actualMinor > plannedMinor) return "overspent";
  if (BigInt(actualMinor) * 100n >= BigInt(plannedMinor) * BigInt(alertPercent)) return "approaching_limit";
  if (forecast.reliable && forecast.forecastMinor !== null && forecast.forecastMinor > plannedMinor) return "forecast_overspend";
  if (missingValuations > 0) return "insufficient_data";
  return "on_track";
}

/** Label rules shared by every line-based method: trimmed, 1–100 characters, unique. */
export function labelIssues(labels: readonly string[]): MethodIssue[] {
  const issues: MethodIssue[] = [];
  const seen = new Set<string>();
  for (const label of labels) {
    if (typeof label !== "string" || !label.trim() || label !== label.trim() || label.length > 100) issues.push(issue("invalid_label", typeof label === "string" ? label : null));
    else if (seen.has(label.toLowerCase())) issues.push(issue("duplicate_label", label));
    seen.add(String(label).toLowerCase());
  }
  return issues;
}

/**
 * Parent/child categories must not duplicate spending (§8): two lines may not cover the same category,
 * and no line may cover a descendant of another line's category. `ancestors` is the line category's
 * path above it (root first), as the category tree reports it.
 */
export function categoryOverlapIssues(lines: readonly { label: string; category: string | null; ancestors?: readonly string[] }[]): MethodIssue[] {
  const issues: MethodIssue[] = [];
  const categories = new Map<string, string>();
  for (const line of lines) {
    if (!line.category) continue;
    const key = line.category.toLowerCase();
    if (categories.has(key)) issues.push(issue("duplicate_category", line.label));
    categories.set(key, line.label);
  }
  for (const line of lines) {
    if (!line.category) continue;
    if ((line.ancestors ?? []).some((ancestor) => categories.has(ancestor.toLowerCase()))) issues.push(issue("overlapping_categories", line.label));
  }
  return issues;
}

function parseIso(iso: string): { y: number; m: number; d: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? { y, m, d } : null;
}

export const isIsoDay = (value: unknown): value is string => typeof value === "string" && parseIso(value) !== null;

export function daysBetweenIso(fromIso: string, toIso: string): number {
  const from = parseIso(fromIso)!;
  const to = parseIso(toIso)!;
  return Math.round((Date.UTC(to.y, to.m - 1, to.d) - Date.UTC(from.y, from.m - 1, from.d)) / 86_400_000);
}

export function addDaysIso(iso: string, days: number): string {
  const { y, m, d } = parseIso(iso)!;
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Calendar months, clamped to the target month's last day (Jan 31 + 1 month = Feb 28/29). */
export function addMonthsIso(iso: string, months: number): string {
  const { y, m, d } = parseIso(iso)!;
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = index - year * 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(d, last))).toISOString().slice(0, 10);
}

/** Whole calendar months from `fromIso` to `toIso`, a partial month counting as one. */
export function monthsCeil(fromIso: string, toIso: string): number {
  const from = parseIso(fromIso)!;
  const to = parseIso(toIso)!;
  let months = (to.y - from.y) * 12 + (to.m - from.m);
  if (to.d > from.d) months += 1;
  return months;
}
