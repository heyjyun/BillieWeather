// Budget periods and recurrence (Budget spec §7). Pure, deterministic date math on ISO calendar days
// (YYYY-MM-DD): no Date objects in local time, no wall-clock reads, so the same inputs give the same
// window on every platform. Mirrored case-for-case by app/services/finance/budget_periods.rb and checked
// against the shared fixture packages/finance-core/fixtures/budget-periods.json from both sides.
//
// Window rules (each period kind is independent of the budgeting method and of the scope):
// - daily:     the single day `on`.
// - weekly:    7 days starting on `weekStartDay` (0 = Sunday … 6 = Saturday; default 1 = Monday).
// - biweekly:  14 days counted from `anchorDate` (default: `startsOn`, else the Monday 2024-01-01 shifted to
//              `weekStartDay`), in both directions, so windows never drift.
// - month:     starts on `monthStartDay` (1–28, the book's custom month start); identical to the existing
//              `periodBounds(on, "month", monthStartDay)` so legacy budgets keep their exact windows.
// - quarter:   three months starting on day 1 of `fiscalYearStartMonth` (default 1 = January) + 3k.
// - year:      twelve months starting on day 1 of `fiscalYearStartMonth`; with the default January start it
//              is the calendar year, identical to the existing `periodBounds(on, "year")`.
// - custom_range:       one fixed window [startsOn, endsOn] (both required).
// - one_time:           one fixed window [startsOn, endsOn]; `endsOn` may be omitted (open until completed).
// - until_goal_reached: one open window from `startsOn`; it ends when the goal is reached (lifecycle.ts).
// Recurring kinds (daily … year) produce one window per period; the non-recurring kinds produce one window.
// Dates are calendar dates in the user's time zone: convert an instant with `localDateIn` first.
import schema from "../../schema/financial-schema.json";

export type BudgetPeriodKind =
  | "daily" | "weekly" | "biweekly" | "month" | "quarter" | "year"
  | "custom_range" | "one_time" | "until_goal_reached";

export const BUDGET_PERIOD_KINDS = schema.budget_period_kinds as BudgetPeriodKind[];
export const RECURRING_PERIOD_KINDS: BudgetPeriodKind[] = ["daily", "weekly", "biweekly", "month", "quarter", "year"];

export interface PeriodConfig {
  kind: BudgetPeriodKind;
  /** 1–28; month windows only (the book's month start). */
  monthStartDay?: number;
  /** 0 = Sunday … 6 = Saturday; weekly/biweekly. Default 1 (Monday). */
  weekStartDay?: number;
  /** 1–12; quarter/year windows. Default 1 (January). */
  fiscalYearStartMonth?: number;
  /** Biweekly anchor (any day that starts a window). */
  anchorDate?: string;
  /** First day the budget applies. Required for custom_range, one_time and until_goal_reached. */
  startsOn?: string;
  /** Last day (inclusive). Required for custom_range; optional for one_time and recurring budgets. */
  endsOn?: string;
}

export interface PeriodWindow {
  from: string;
  /** Inclusive last day; null = open-ended (one_time without an end, until_goal_reached). */
  to: string | null;
}

export type PeriodProblem =
  | "kind_invalid" | "starts_on_required" | "ends_on_required" | "date_invalid" | "ends_before_starts"
  | "month_start_day_invalid" | "week_start_day_invalid" | "fiscal_start_invalid";

const pad = (n: number) => String(n).padStart(2, "0");
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar date in YYYY-MM-DD form (rejects 2026-02-30). */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = ISO.exec(value);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Days since 1970-01-01 for an ISO date. */
export function toDayNumber(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

export function fromDayNumber(day: number): string {
  const date = new Date(day * 86_400_000);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export const addDays = (iso: string, days: number): string => fromDayNumber(toDayNumber(iso) + days);
/** 0 = Sunday … 6 = Saturday. */
export const dayOfWeek = (iso: string): number => ((toDayNumber(iso) + 4) % 7 + 7) % 7;
const floorDiv = (a: number, b: number) => Math.floor(a / b);

function addMonths(year: number, month: number, delta: number): [number, number] {
  const total = year * 12 + (month - 1) + delta;
  return [floorDiv(total, 12), (total % 12 + 12) % 12 + 1];
}

const clampInt = (value: number | undefined, min: number, max: number, fallback: number) =>
  value === undefined || !Number.isFinite(value) ? fallback : Math.min(Math.max(min, Math.trunc(value)), max);

export const isRecurringPeriod = (kind: BudgetPeriodKind): boolean => RECURRING_PERIOD_KINDS.includes(kind);

/** Structural problems with a period configuration (empty = valid). Server-side validation mirrors this. */
export function periodProblems(config: PeriodConfig): PeriodProblem[] {
  const problems: PeriodProblem[] = [];
  if (!BUDGET_PERIOD_KINDS.includes(config.kind)) return ["kind_invalid"];
  for (const key of ["startsOn", "endsOn", "anchorDate"] as const) {
    if (config[key] !== undefined && config[key] !== null && !isIsoDate(config[key])) problems.push("date_invalid");
  }
  if (["custom_range", "one_time", "until_goal_reached"].includes(config.kind) && !config.startsOn) problems.push("starts_on_required");
  if (config.kind === "custom_range" && !config.endsOn) problems.push("ends_on_required");
  if (config.startsOn && config.endsOn && isIsoDate(config.startsOn) && isIsoDate(config.endsOn) && config.endsOn < config.startsOn) problems.push("ends_before_starts");
  if (config.monthStartDay !== undefined && !(Number.isInteger(config.monthStartDay) && config.monthStartDay >= 1 && config.monthStartDay <= 28)) problems.push("month_start_day_invalid");
  if (config.weekStartDay !== undefined && !(Number.isInteger(config.weekStartDay) && config.weekStartDay >= 0 && config.weekStartDay <= 6)) problems.push("week_start_day_invalid");
  if (config.fiscalYearStartMonth !== undefined && !(Number.isInteger(config.fiscalYearStartMonth) && config.fiscalYearStartMonth >= 1 && config.fiscalYearStartMonth <= 12)) problems.push("fiscal_start_invalid");
  return [...new Set(problems)];
}

function biweeklyAnchor(config: PeriodConfig): string {
  if (config.anchorDate) return config.anchorDate;
  if (config.startsOn) return config.startsOn;
  const weekStart = clampInt(config.weekStartDay, 0, 6, 1);
  return addDays("2024-01-01", (weekStart - 1 + 7) % 7); // 2024-01-01 is a Monday
}

/** The recurring window containing `on`, ignoring startsOn/endsOn clipping. */
function rawWindow(on: string, config: PeriodConfig): PeriodWindow {
  const [y, m, d] = on.split("-").map(Number);
  switch (config.kind) {
    case "daily":
      return { from: on, to: on };
    case "weekly": {
      const weekStart = clampInt(config.weekStartDay, 0, 6, 1);
      const from = addDays(on, -((dayOfWeek(on) - weekStart + 7) % 7));
      return { from, to: addDays(from, 6) };
    }
    case "biweekly": {
      const anchor = toDayNumber(biweeklyAnchor(config));
      const start = anchor + floorDiv(toDayNumber(on) - anchor, 14) * 14;
      return { from: fromDayNumber(start), to: fromDayNumber(start + 13) };
    }
    case "month": {
      const start = clampInt(config.monthStartDay, 1, 28, 1);
      const [fy, fm] = d < start ? addMonths(y, m, -1) : [y, m];
      const [ny, nm] = addMonths(fy, fm, 1);
      return { from: `${fy}-${pad(fm)}-${pad(start)}`, to: addDays(`${ny}-${pad(nm)}-${pad(start)}`, -1) };
    }
    case "quarter":
    case "year": {
      const fiscal = clampInt(config.fiscalYearStartMonth, 1, 12, 1);
      const length = config.kind === "quarter" ? 3 : 12;
      const offset = ((m - fiscal) % 12 + 12) % 12;
      const [fy, fm] = addMonths(y, m, -(offset % length));
      const [ny, nm] = addMonths(fy, fm, length);
      return { from: `${fy}-${pad(fm)}-01`, to: addDays(`${ny}-${pad(nm)}-01`, -1) };
    }
    default:
      return { from: config.startsOn ?? on, to: config.endsOn ?? null };
  }
}

/**
 * The budget window containing `on`. Recurring windows are clipped to the budget's own startsOn/endsOn,
 * so the first and last periods of a bounded recurring budget can be partial. Returns null when `on` is
 * outside the budget's life (before startsOn or after endsOn).
 */
export function periodWindow(on: string, config: PeriodConfig): PeriodWindow | null {
  if (config.startsOn && on < config.startsOn) return null;
  if (config.endsOn && on > config.endsOn) return null;
  const window = rawWindow(on, config);
  return clip(window, config);
}

function clip(window: PeriodWindow, config: PeriodConfig): PeriodWindow {
  if (!isRecurringPeriod(config.kind)) return window;
  const from = config.startsOn && config.startsOn > window.from ? config.startsOn : window.from;
  const to = config.endsOn && window.to && config.endsOn < window.to ? config.endsOn : window.to;
  return { from, to };
}

/** The window after `window` (recurring kinds only; null at the end of a bounded budget or for one-off kinds). */
export function nextWindow(window: PeriodWindow, config: PeriodConfig): PeriodWindow | null {
  if (!isRecurringPeriod(config.kind) || window.to === null) return null;
  return periodWindow(addDays(window.to, 1), config);
}

/** The window before `window` (recurring kinds only; null before the budget starts or for one-off kinds). */
export function previousWindow(window: PeriodWindow, config: PeriodConfig): PeriodWindow | null {
  if (!isRecurringPeriod(config.kind)) return null;
  return periodWindow(addDays(window.from, -1), config);
}

/** Every window overlapping [from, to], oldest first, at most `limit` (history and catch-up generation). */
export function windowsBetween(from: string, to: string, config: PeriodConfig, limit = 400): PeriodWindow[] {
  const windows: PeriodWindow[] = [];
  if (to < from) return windows;
  if (!isRecurringPeriod(config.kind)) {
    const only = periodWindow(config.startsOn ?? from, config);
    if (only && only.from <= to && (only.to === null || only.to >= from)) windows.push(only);
    return windows;
  }
  let cursor = config.startsOn && config.startsOn > from ? config.startsOn : from;
  while (cursor <= to && windows.length < limit) {
    const window = periodWindow(cursor, config);
    if (!window || window.to === null) break;
    windows.push(window);
    cursor = addDays(window.to, 1);
  }
  return windows;
}

/** Inclusive day count of a window; null when open-ended. */
export function windowDays(window: PeriodWindow): number | null {
  return window.to === null ? null : toDayNumber(window.to) - toDayNumber(window.from) + 1;
}

/** Days elapsed in the window as of `on`, inclusive of `on` (0 before it starts, the full length after it ends). */
export function elapsedDays(window: PeriodWindow, on: string): number {
  if (on < window.from) return 0;
  const days = toDayNumber(on) - toDayNumber(window.from) + 1;
  const total = windowDays(window);
  return total === null ? days : Math.min(days, total);
}

/** Fraction of the window elapsed (0..1); null for open-ended windows, where pace has no denominator. */
export function elapsedRatio(window: PeriodWindow, on: string): number | null {
  const total = windowDays(window);
  return total === null ? null : elapsedDays(window, on) / total;
}

/** Stable key of one period instance (history rows, rollover and notification idempotency). */
export const windowKey = (window: PeriodWindow): string => `${window.from}..${window.to ?? "open"}`;

/**
 * The calendar date of an instant in an IANA time zone ("America/Chicago"). Budget periods are local
 * calendar periods: 2026-12-01T03:00Z is still November 30 in Chicago. Unknown zones fall back to UTC.
 */
export function localDateIn(instant: string | number | Date, timeZone = "UTC"): string {
  const date = instant instanceof Date ? instant : new Date(instant);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  } catch {
    parts = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  }
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Map the legacy persisted period ("month" | "year") to a period config. */
export function periodConfigFromLegacy(period: "month" | "year", monthStartDay = 1): PeriodConfig {
  return period === "year" ? { kind: "year" } : { kind: "month", monthStartDay };
}
