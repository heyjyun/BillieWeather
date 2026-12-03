// Reports 2.0 — period resolution and time bucketing (pure, time-zone independent, no Date.now).
//
// Every date is an ISO calendar day (YYYY-MM-DD) handled in UTC arithmetic, so the result never depends on
// the machine's time zone. `today` is always an input (the workspace's local day). Ruby mirror:
// app/services/finance/reports/period.rb (keep the two in step; fixtures/parity/periods.json runs both).
//
// Presets
// - this_month      = first day of the current month .. today
// - last_month      = the whole previous calendar month
// - last_N_months   = N whole calendar months INCLUDING the current one: first day of the month N-1 months
//                     back .. today (the current month is partial)
// - year_to_date    = Jan 1 .. today
// - last_year       = the whole previous calendar year
// - all_time        = start null (all available history) .. today
// - custom          = exactly the given range
//
// Comparison
// - previous_period = the same-length window immediately before. When the period is made of whole calendar
//                     months (start on the 1st and end on a month end) it shifts by that many whole months, so
//                     "last month" compares with the month before it rather than a 30-day window; otherwise it
//                     is the same number of days ending the day before `start`.
// - previous_year   = both ends shifted back one year; Feb 29 clamps to Feb 28; a whole-month period keeps
//                     whole months (Feb 2025 → Feb 2024 ends on Feb 29).
// - all_time has no comparison (null), nor does "none".
import type { ComparisonKind, Granularity, ReportDefinition, ReportPeriod, ResolvedPeriod } from "./definition";

const DAY_MS = 86_400_000;

export function parseDay(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
}
export function formatDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
export function addDays(iso: string, days: number): string {
  return formatDay(parseDay(iso) + days * DAY_MS);
}
export function daysBetween(start: string, end: string): number {
  return Math.round((parseDay(end) - parseDay(start)) / DAY_MS);
}
export function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
function ymd(iso: string): [number, number, number] {
  const [y, m, d] = iso.split("-").map(Number);
  return [y, m, d];
}
function iso(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
/** First day of the month `offset` months from the month of `day` (offset may be negative). */
export function monthStart(day: string, offset = 0): string {
  const [y, m] = ymd(day);
  const total = y * 12 + (m - 1) + offset;
  return iso(Math.floor(total / 12), (total % 12 + 12) % 12 + 1, 1);
}
export function monthEnd(day: string, offset = 0): string {
  const start = monthStart(day, offset);
  const [y, m] = ymd(start);
  return iso(y, m, lastDayOfMonth(y, m));
}
function isMonthStart(day: string): boolean {
  return ymd(day)[2] === 1;
}
function isMonthEnd(day: string): boolean {
  const [y, m, d] = ymd(day);
  return d === lastDayOfMonth(y, m);
}
/** Shift by whole months, clamping the day to the target month's length (Jan 31 + 1 month → Feb 28/29). */
export function addMonths(day: string, months: number): string {
  const [, , d] = ymd(day);
  const start = monthStart(day, months);
  const [y, m] = ymd(start);
  return iso(y, m, Math.min(d, lastDayOfMonth(y, m)));
}

const LAST_N: Record<string, number> = { last_3_months: 3, last_6_months: 6, last_12_months: 12 };

export function resolvePeriod(period: ReportPeriod, today: string): ResolvedPeriod {
  const [y] = ymd(today);
  switch (period.preset) {
    case "this_month": return { start: monthStart(today), end: today, label: "this_month" };
    case "last_month": return { start: monthStart(today, -1), end: monthEnd(today, -1), label: "last_month" };
    case "last_3_months": case "last_6_months": case "last_12_months":
      return { start: monthStart(today, -(LAST_N[period.preset] - 1)), end: today, label: period.preset };
    case "year_to_date": return { start: iso(y, 1, 1), end: today, label: "year_to_date" };
    case "last_year": return { start: iso(y - 1, 1, 1), end: iso(y - 1, 12, 31), label: "last_year" };
    case "all_time": return { start: null, end: today, label: "all_time" };
    case "custom": return { start: period.start, end: period.end, label: "custom" };
  }
}

function wholeMonths(period: ResolvedPeriod): number | null {
  if (!period.start || !isMonthStart(period.start) || !isMonthEnd(period.end)) return null;
  const [sy, sm] = ymd(period.start);
  const [ey, em] = ymd(period.end);
  return (ey * 12 + em) - (sy * 12 + sm) + 1;
}

function shiftYear(day: string): string {
  const [y, m, d] = ymd(day);
  return iso(y - 1, m, Math.min(d, lastDayOfMonth(y - 1, m)));
}

export function comparisonPeriod(period: ResolvedPeriod, kind: ComparisonKind): ResolvedPeriod | null {
  if (kind === "none" || period.start === null) return null;
  if (kind === "previous_year") {
    const months = wholeMonths(period);
    const start = shiftYear(period.start);
    const end = months !== null ? monthEnd(start, months - 1) : shiftYear(period.end);
    return { start, end, label: "custom" };
  }
  const months = wholeMonths(period);
  if (months !== null) {
    const start = monthStart(period.start, -months);
    return { start, end: addDays(period.start, -1), label: "custom" };
  }
  const length = daysBetween(period.start, period.end) + 1;
  return { start: addDays(period.start, -length), end: addDays(period.start, -1), label: "custom" };
}

/** The window facts must cover: the definition's period unioned with its comparison period. */
export function factsWindow(definition: Pick<ReportDefinition, "period" | "comparison">, today: string): { start: string | null; end: string } {
  const period = resolvePeriod(definition.period, today);
  const comparison = comparisonPeriod(period, definition.comparison);
  if (!comparison) return { start: period.start, end: period.end };
  const start = period.start === null || comparison.start === null ? null : (comparison.start < period.start ? comparison.start : period.start);
  return { start, end: comparison.end > period.end ? comparison.end : period.end };
}

export function inPeriod(day: string, period: { start: string | null; end: string }): boolean {
  return (period.start === null || day >= period.start) && day <= period.end;
}

// ---------------------------------------------------------------------------------------------
// Buckets. Keys sort lexicographically in time order:
//   day "2026-12-03" · week "2026-11-30" (the ISO week's Monday) · month "2026-12" · quarter "2026-Q4" · year "2026"

/** ISO weekday 1 (Monday) .. 7 (Sunday). */
export function isoWeekday(day: string): number {
  const dow = new Date(parseDay(day)).getUTCDay();
  return dow === 0 ? 7 : dow;
}

export function bucketKey(day: string, granularity: Granularity): string {
  const [y, m] = ymd(day);
  switch (granularity) {
    case "day": return day;
    case "week": return addDays(day, 1 - isoWeekday(day));
    case "month": return day.slice(0, 7);
    case "quarter": return `${y}-Q${Math.floor((m - 1) / 3) + 1}`;
    case "year": return String(y);
  }
}

/** First and last day a bucket covers. */
export function bucketBounds(key: string, granularity: Granularity): { start: string; end: string } {
  switch (granularity) {
    case "day": return { start: key, end: key };
    case "week": return { start: key, end: addDays(key, 6) };
    case "month": return { start: `${key}-01`, end: monthEnd(`${key}-01`) };
    case "quarter": {
      const [y, q] = key.split("-Q").map(Number);
      const start = iso(y, (q - 1) * 3 + 1, 1);
      return { start, end: monthEnd(start, 2) };
    }
    case "year": return { start: `${key}-01-01`, end: `${key}-12-31` };
  }
}

/** Every bucket key from `start` to `end` inclusive, in order (bounded by `max`). */
export function bucketKeys(start: string, end: string, granularity: Granularity, max = 5000): string[] {
  const keys: string[] = [];
  let day = start;
  while (day <= end && keys.length < max) {
    const key = bucketKey(day, granularity);
    keys.push(key);
    day = addDays(bucketBounds(key, granularity).end, 1);
  }
  return keys;
}
