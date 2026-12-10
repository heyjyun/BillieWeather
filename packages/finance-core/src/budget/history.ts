// Budget history, comparisons and period forecasting data (Budget spec §13 history/archive, §16 monitoring
// and forecasting, §7 "recurring budgets must retain historical period records"). Pure; mirrored by
// app/services/finance/budget_history.rb. A period's history row is immutable once the period closes:
// new periods append rows, they never overwrite old ones.
import { mulDivRound } from "./methods/common";
import { elapsedDays, elapsedRatio, windowDays, type PeriodWindow } from "./periods";

export interface PeriodRecord {
  from: string;
  to: string | null;
  plannedMinor: number;
  carriedInMinor?: number;
  spentMinor: number;
  /** Closed periods are frozen; the open one is recomputed from live transactions. */
  closed?: boolean;
}

export interface HistoryRow extends PeriodRecord {
  availableMinor: number;
  varianceMinor: number; // available − spent (negative = over)
  utilization: number | null; // spent / available; null when nothing was available
  over: boolean;
}

export function historyRows(records: readonly PeriodRecord[]): HistoryRow[] {
  return [...records].sort((a, b) => a.from.localeCompare(b.from)).map((record) => {
    const availableMinor = Math.max(0, record.plannedMinor + (record.carriedInMinor ?? 0));
    const varianceMinor = availableMinor - record.spentMinor;
    return { ...record, availableMinor, varianceMinor, utilization: availableMinor > 0 ? record.spentMinor / availableMinor : null, over: varianceMinor < 0 };
  });
}

export interface HistoryComparison {
  periods: number;
  averageSpentMinor: number | null;
  /** Current spend minus the previous closed period's (null when there is no previous period). */
  changeFromPreviousMinor: number | null;
  changeFromPreviousPercent: number | null;
  /** Current spend minus the average of the closed periods. */
  changeFromAverageMinor: number | null;
  overCount: number;
  underCount: number;
  /** Spend direction over the closed periods: least-squares slope sign, "flat" within ±2% of the average. */
  trend: "rising" | "falling" | "flat" | "insufficient_data";
}

/** Compare the current period with the closed ones before it (oldest first input or any order). */
export function compareHistory(records: readonly PeriodRecord[], current?: PeriodRecord): HistoryComparison {
  const closed = historyRows(records.filter((record) => record.closed !== false && record !== current));
  const spent = closed.map((row) => row.spentMinor);
  // Exact, half away from zero (Rails: (spent.sum / spent.size).round(2)); Math.round would send -1.5 to -1 (PWA-003).
  const average = spent.length ? mulDivRound(spent.reduce((a, b) => a + b, 0), 1, spent.length) : null;
  const previous = closed.at(-1);
  const now = current?.spentMinor;
  const changeFromPreviousMinor = previous && now !== undefined ? now - previous.spentMinor : null;
  return {
    periods: closed.length,
    averageSpentMinor: average,
    changeFromPreviousMinor,
    changeFromPreviousPercent: changeFromPreviousMinor !== null && previous && previous.spentMinor !== 0 ? mulDivRound(changeFromPreviousMinor, 10_000, previous.spentMinor) / 100 : null,
    changeFromAverageMinor: average !== null && now !== undefined ? now - average : null,
    overCount: closed.filter((row) => row.over).length,
    underCount: closed.filter((row) => !row.over).length,
    trend: trendOf(spent),
  };
}

function trendOf(values: readonly number[]): HistoryComparison["trend"] {
  if (values.length < 3) return "insufficient_data";
  const n = values.length;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  values.forEach((y, x) => { num += (x - meanX) * (y - meanY); den += (x - meanX) ** 2; });
  const slope = num / den;
  if (meanY === 0 || Math.abs(slope * (n - 1)) <= Math.abs(meanY) * 0.02) return "flat";
  return slope > 0 ? "rising" : "falling";
}

export interface PeriodForecastInput {
  window: PeriodWindow;
  today: string;
  availableMinor: number;
  spentMinor: number;
  /** Known upcoming recurring expenses in the rest of this window (from Recurring & Bills), already in scope. */
  upcomingRecurringMinor?: number;
  /** Minimum elapsed days before a pace forecast is shown (default 3). */
  minimumDays?: number;
}

export interface PeriodForecast {
  elapsedDays: number;
  totalDays: number | null;
  /** Share of the available amount used so far. */
  utilization: number | null;
  /** Share of the period elapsed. */
  elapsedRatio: number | null;
  /** utilization / elapsedRatio: > 1 means spending faster than the period passes. */
  paceRatio: number | null;
  reliable: boolean;
  /** "too_early" | "open_ended" | "no_plan" when unreliable: shown instead of a fabricated number. */
  limitation: "too_early" | "open_ended" | "no_plan" | null;
  projectedSpentMinor: number | null;
  projectedVarianceMinor: number | null; // available − projected (negative = projected overspending)
  projectedOver: boolean;
  remainingMinor: number;
  /** What can still be spent per remaining day to stay within the plan. */
  dailyAllowanceMinor: number | null;
}

/**
 * End-of-period projection (§16): the discretionary pace so far extended over the rest of the window, plus
 * known upcoming recurring expenses. Unreliable early in a period and for open-ended windows; then
 * `projectedSpentMinor` is null and `limitation` says why.
 */
export function forecastPeriod(input: PeriodForecastInput): PeriodForecast {
  const total = windowDays(input.window);
  const elapsed = elapsedDays(input.window, input.today);
  const ratio = elapsedRatio(input.window, input.today);
  const upcoming = input.upcomingRecurringMinor ?? 0;
  const remainingMinor = input.availableMinor - input.spentMinor;
  const utilization = input.availableMinor > 0 ? input.spentMinor / input.availableMinor : null;
  let limitation: PeriodForecast["limitation"] = null;
  if (total === null) limitation = "open_ended";
  else if (input.availableMinor <= 0) limitation = "no_plan";
  else if (elapsed < Math.min(input.minimumDays ?? 3, total)) limitation = "too_early";
  const reliable = limitation === null;
  let projected: number | null = null;
  if (reliable && total !== null) {
    // spent * total / elapsed on integers, rounded once (PWA-003): a float quotient sent 101 * 30 / 12 = 252.5 to 252.
    projected = elapsed >= total ? input.spentMinor : mulDivRound(input.spentMinor, total, elapsed) + upcoming;
  }
  const daysLeft = total === null ? null : total - elapsed;
  return {
    elapsedDays: elapsed,
    totalDays: total,
    utilization,
    elapsedRatio: ratio,
    paceRatio: utilization !== null && ratio ? utilization / ratio : null,
    reliable,
    limitation,
    projectedSpentMinor: projected,
    projectedVarianceMinor: projected === null ? null : input.availableMinor - projected,
    projectedOver: projected !== null && projected > input.availableMinor,
    remainingMinor,
    dailyAllowanceMinor: daysLeft && daysLeft > 0 ? Math.floor(Math.max(0, remainingMinor - upcoming) / daysLeft) : null,
  };
}
