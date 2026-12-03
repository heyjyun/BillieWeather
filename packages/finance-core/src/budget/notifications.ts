// Budget notifications and opt-in automation (Budget spec §18). Pure evaluation: given a budget's current
// numbers, its preferences and the notifications already sent, return the NEW notifications due. Mirrored by
// app/services/finance/budget_notifications.rb, which stores each one under its dedupe key (unique index) so
// the same underlying event is never notified twice.
//
// - Preferences are optional with sensible defaults; "Warn at (%)" is not required to create a budget.
// - Only active budgets notify (drafts, scheduled, paused, completed and archived never alert).
// - Automation (auto-renew, rollover, scheduled start) is a user-authorized rule, stored separately from
//   AI recommendations, and never changes a confirmed plan's amounts by itself: renewal copies the plan the
//   user confirmed; rollover applies only the rule the user chose.
import schema from "../../schema/financial-schema.json";
import type { BudgetLifecycleStatus } from "../ledger/domain";
import { alertsEnabled } from "./lifecycle";
import { addDays, type PeriodWindow, windowKey } from "./periods";

export type BudgetNotificationKind =
  | "approaching_limit" | "over_limit" | "forecast_over" | "deadline_upcoming"
  | "recurring_upcoming" | "savings_milestone" | "funding_shortfall" | "period_review";

export const BUDGET_NOTIFICATION_KINDS = schema.budget_notification_kinds as BudgetNotificationKind[];

export interface NotificationPreferences {
  enabled: boolean;
  kinds: Record<BudgetNotificationKind, boolean>;
  /** Utilization percentages that trigger "approaching" (each once per period). */
  approachingThresholds: number[];
  /** Savings goal milestones in percent. */
  savingsMilestones: number[];
  /** Days before a deadline (period end or goal target date). */
  deadlineLeadDays: number;
  recurringLeadDays: number;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  enabled: true,
  kinds: { approaching_limit: true, over_limit: true, forecast_over: true, deadline_upcoming: true, recurring_upcoming: false, savings_milestone: true, funding_shortfall: true, period_review: true },
  approachingThresholds: [80],
  savingsMilestones: [25, 50, 75, 100],
  deadlineLeadDays: 3,
  recurringLeadDays: 3,
};

export interface AutomationRules {
  /** Create the next period of a recurring budget automatically (copying the confirmed plan). Default off. */
  autoRenew: boolean;
  /** Copy the previous period's allocations into the new period. */
  copyAllocations: boolean;
  /** Activate a scheduled budget on its start date. Default on: the user confirmed the start date. */
  activateOnStart: boolean;
}

export const DEFAULT_AUTOMATION: AutomationRules = { autoRenew: false, copyAllocations: true, activateOnStart: true };

export type PreferenceProblem = "threshold_invalid" | "lead_days_invalid" | "kind_invalid";

export function preferenceProblems(input: Partial<NotificationPreferences>): PreferenceProblem[] {
  const problems: PreferenceProblem[] = [];
  const percent = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 100;
  if (input.approachingThresholds && !(Array.isArray(input.approachingThresholds) && input.approachingThresholds.length <= 5 && input.approachingThresholds.every(percent))) problems.push("threshold_invalid");
  if (input.savingsMilestones && !(Array.isArray(input.savingsMilestones) && input.savingsMilestones.length <= 10 && input.savingsMilestones.every(percent))) problems.push("threshold_invalid");
  for (const lead of [input.deadlineLeadDays, input.recurringLeadDays]) {
    if (lead !== undefined && !(Number.isInteger(lead) && lead >= 0 && lead <= 60)) problems.push("lead_days_invalid");
  }
  if (input.kinds && Object.keys(input.kinds).some((kind) => !BUDGET_NOTIFICATION_KINDS.includes(kind as BudgetNotificationKind))) problems.push("kind_invalid");
  return [...new Set(problems)];
}

export function resolvePreferences(input?: Partial<NotificationPreferences> | null): NotificationPreferences {
  return { ...DEFAULT_NOTIFICATION_PREFERENCES, ...(input ?? {}), kinds: { ...DEFAULT_NOTIFICATION_PREFERENCES.kinds, ...(input?.kinds ?? {}) } };
}

export interface NotificationInput {
  budgetId: string | number;
  status: BudgetLifecycleStatus;
  window: PeriodWindow;
  today: string;
  availableMinor: number;
  spentMinor: number;
  /** From history.forecastPeriod; null when unreliable (never notify on an unreliable forecast). */
  projectedSpentMinor?: number | null;
  /** Upcoming recurring expenses in scope: [{ id, date, amountMinor }]. */
  upcomingRecurring?: Array<{ id: string | number; date: string; amountMinor: number }>;
  goal?: { targetMinor: number; currentMinor: number; targetDate?: string | null } | null;
  /** Planned allocations exceed the funding available for them (zero-based / envelope / percentage). */
  fundingShortfallMinor?: number;
}

export interface BudgetNotification {
  kind: BudgetNotificationKind;
  /** Unique per underlying event: storing it once makes evaluation idempotent. */
  dedupeKey: string;
  threshold?: number;
  amountMinor?: number;
  date?: string;
}

/** New notifications due now, excluding every dedupe key in `alreadySent`. */
export function dueNotifications(input: NotificationInput, preferences?: Partial<NotificationPreferences> | null, alreadySent: Iterable<string> = []): BudgetNotification[] {
  const prefs = resolvePreferences(preferences);
  if (!prefs.enabled || !alertsEnabled(input.status)) return [];
  const sent = new Set(alreadySent);
  const period = windowKey(input.window);
  const base = `budget:${input.budgetId}:${period}`;
  const due: BudgetNotification[] = [];
  const push = (notification: BudgetNotification) => {
    if (prefs.kinds[notification.kind] && !sent.has(notification.dedupeKey) && !due.some((d) => d.dedupeKey === notification.dedupeKey)) due.push(notification);
  };
  const utilization = input.availableMinor > 0 ? (input.spentMinor / input.availableMinor) * 100 : null;
  const over = input.availableMinor > 0 ? input.spentMinor > input.availableMinor : input.spentMinor > 0 && input.availableMinor === 0;
  if (over) {
    push({ kind: "over_limit", dedupeKey: `${base}:over_limit`, amountMinor: input.spentMinor - input.availableMinor });
  } else if (utilization !== null) {
    // Only the highest crossed threshold is sent, and never one at or below a threshold already sent this period.
    const crossed = [...prefs.approachingThresholds].sort((a, b) => a - b).filter((threshold) => threshold < 100 && utilization >= threshold);
    const highest = crossed.at(-1);
    if (highest !== undefined && !prefs.approachingThresholds.some((threshold) => threshold >= highest && sent.has(`${base}:approaching_limit:${threshold}`))) {
      push({ kind: "approaching_limit", dedupeKey: `${base}:approaching_limit:${highest}`, threshold: highest });
    }
    if (input.projectedSpentMinor !== null && input.projectedSpentMinor !== undefined && input.projectedSpentMinor > input.availableMinor) {
      push({ kind: "forecast_over", dedupeKey: `${base}:forecast_over`, amountMinor: input.projectedSpentMinor - input.availableMinor });
    }
  }
  const deadlines = [input.window.to, input.goal?.targetDate].filter((date): date is string => Boolean(date));
  for (const deadline of deadlines) {
    if (deadline >= input.today && addDays(deadline, -prefs.deadlineLeadDays) <= input.today) {
      push({ kind: "deadline_upcoming", dedupeKey: `budget:${input.budgetId}:deadline:${deadline}`, date: deadline });
    }
  }
  for (const item of input.upcomingRecurring ?? []) {
    if (item.date >= input.today && addDays(item.date, -prefs.recurringLeadDays) <= input.today) {
      push({ kind: "recurring_upcoming", dedupeKey: `budget:${input.budgetId}:recurring:${item.id}:${item.date}`, date: item.date, amountMinor: item.amountMinor });
    }
  }
  if (input.goal && input.goal.targetMinor > 0) {
    const progress = (input.goal.currentMinor / input.goal.targetMinor) * 100;
    const reached = prefs.savingsMilestones.filter((milestone) => progress >= milestone).sort((a, b) => a - b).at(-1);
    if (reached !== undefined) push({ kind: "savings_milestone", dedupeKey: `budget:${input.budgetId}:milestone:${reached}`, threshold: reached });
  }
  if ((input.fundingShortfallMinor ?? 0) > 0) {
    push({ kind: "funding_shortfall", dedupeKey: `${base}:funding_shortfall`, amountMinor: input.fundingShortfallMinor });
  }
  if (input.window.to !== null && input.today > input.window.to) {
    push({ kind: "period_review", dedupeKey: `${base}:period_review`, date: input.window.to });
  }
  return due;
}
