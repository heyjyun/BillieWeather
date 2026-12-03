// Budget lifecycle (Budget spec §12): Discover → Plan → Review → Activate → Monitor → Adjust → Complete →
// Review & Renew, over the six persistent states. A guarded state machine, deterministic and pure; mirrored
// by app/services/finance/budget_lifecycle.rb (same table, same guards, same error codes).
//
// State meaning:
// - draft:     saved but never activated. Not in active totals, never alerts.
// - scheduled: confirmed, starts in the future. Not in active totals, never alerts.
// - active:    confirmed and monitored: active totals, alerts, forecasts.
// - paused:    temporarily suspended. Transactions KEEP matching and its actuals and history stay current
//              (pausing never loses data), but it leaves active totals and sends no alerts or automation.
// - completed: its period or completion condition ended; kept for history, review and renewal.
// - archived:  retained for reference only; excluded from monitoring, totals and alerts. Never deleted.
// Automatic transitions (`dueTransition`) are deterministic application rules (start date reached, end date
// passed, goal reached), never AI decisions; every applied transition is recorded as a revision.
import schema from "../../schema/financial-schema.json";
import type { BudgetLifecycleStatus } from "../ledger/domain";
import type { PeriodConfig } from "./periods";

/** draft → scheduled/active/archived, scheduled → draft/active/completed/archived, active → paused/completed/archived,
 * paused → active/completed/archived, completed → archived, archived → completed (shared schema). */
export const LIFECYCLE_TRANSITIONS = schema.budget_lifecycle_transitions as Record<BudgetLifecycleStatus, BudgetLifecycleStatus[]>;

export type LifecycleError =
  | "status_invalid"
  | "transition_not_allowed"
  | "start_in_future"      // activate a budget whose start is still ahead: schedule it instead
  | "start_not_in_future"  // schedule a budget that already started: activate it instead
  | "start_date_required"  // scheduling needs a start date
  | "period_ended"         // (re)activate a non-recurring budget whose end already passed
  | "unarchive_requires_ended"; // archived → completed only restores a budget that is not still running

export interface LifecycleSubject {
  status: BudgetLifecycleStatus;
  period: PeriodConfig;
  /** Goal budgets: whether the target is reached (until_goal_reached completes on it). */
  goalReached?: boolean;
}

export interface TransitionCheck {
  ok: boolean;
  error?: LifecycleError;
}

const STATUSES = Object.keys(LIFECYCLE_TRANSITIONS) as BudgetLifecycleStatus[];

/** Whether `subject` may move to `to` on `today` (the user's local date). */
export function checkTransition(subject: LifecycleSubject, to: string, today: string): TransitionCheck {
  if (!STATUSES.includes(to as BudgetLifecycleStatus) || !STATUSES.includes(subject.status)) return { ok: false, error: "status_invalid" };
  const target = to as BudgetLifecycleStatus;
  if (!LIFECYCLE_TRANSITIONS[subject.status].includes(target)) return { ok: false, error: "transition_not_allowed" };
  const { startsOn, endsOn } = subject.period;
  if (target === "scheduled") {
    if (!startsOn) return { ok: false, error: "start_date_required" };
    if (startsOn <= today) return { ok: false, error: "start_not_in_future" };
  }
  if (target === "active") {
    if (startsOn && startsOn > today) return { ok: false, error: "start_in_future" };
    if (endsOn && endsOn < today) return { ok: false, error: "period_ended" };
  }
  if (target === "completed" && subject.status === "archived") {
    const running = !endsOn || endsOn >= today;
    if (running && !subject.goalReached) return { ok: false, error: "unarchive_requires_ended" };
  }
  return { ok: true };
}

/** The status a confirmed budget gets on activation: active now, or scheduled for a future start. */
export function activationStatus(period: PeriodConfig, today: string): "active" | "scheduled" {
  return period.startsOn && period.startsOn > today ? "scheduled" : "active";
}

export interface DueTransition {
  to: BudgetLifecycleStatus;
  reason: "start_reached" | "end_passed" | "goal_reached";
}

/**
 * The automatic transition due on `today`, if any. Recurring budgets with no end never complete: they roll
 * into their next period instead (see rollover.ts); with an end date they complete after it.
 */
export function dueTransition(subject: LifecycleSubject, today: string): DueTransition | null {
  const { startsOn, endsOn, kind } = subject.period;
  if (subject.status === "scheduled" && startsOn && startsOn <= today) {
    if (endsOn && endsOn < today) return { to: "completed", reason: "end_passed" };
    return { to: "active", reason: "start_reached" };
  }
  if (subject.status === "active" || subject.status === "paused") {
    if (kind === "until_goal_reached" && subject.goalReached) return { to: "completed", reason: "goal_reached" };
    if (endsOn && endsOn < today) return { to: "completed", reason: "end_passed" };
  }
  return null;
}

/** Included in active budget totals and consolidated active spending. */
export const countsInActiveTotals = (status: BudgetLifecycleStatus): boolean => status === "active";
/** Sends alerts and runs opted-in automation. */
export const alertsEnabled = (status: BudgetLifecycleStatus): boolean => status === "active";
/** Transactions continue to be matched (actuals and history kept current). */
export const tracksTransactions = (status: BudgetLifecycleStatus): boolean => status === "active" || status === "paused" || status === "completed";
/** Shown under My Budgets by default (archived ones sit behind the Archived filter). */
export const visibleByDefault = (status: BudgetLifecycleStatus): boolean => status !== "archived";
/** Plan fields (amounts, allocations, scope, period) may be edited; completed/archived plans are history. */
export const planEditable = (status: BudgetLifecycleStatus): boolean => status === "draft" || status === "scheduled" || status === "active" || status === "paused";

/** Every allowed target from `status` (for menus), in table order. */
export const allowedTransitions = (status: BudgetLifecycleStatus): BudgetLifecycleStatus[] => LIFECYCLE_TRANSITIONS[status] ?? [];
