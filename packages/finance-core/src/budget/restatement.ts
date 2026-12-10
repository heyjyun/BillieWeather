// Closed budget periods and late data (NIGHTLY_REVIEW F4, owner decision O4; docs/architecture/budget-engine.md §10).
// Pure and deterministic; the Ruby twin is Finance::BudgetRestatements.plan / Finance::BudgetClosePolicy, and both
// replay packages/finance-core/fixtures/budget-restatements.json.
//
// A closed period's recorded figures are never edited. When the ledger later disagrees with them (a card
// statement imported after the 1st, an entry corrected or re-categorized), the difference becomes a
// RESTATEMENT: a new versioned record holding the previous figures, the corrected figures and the reason.
// Two policies decide when a period closes and whether a restatement counts:
//   "restatement"            a period closes the day after it ends. A restatement is APPLIED: the period's
//                            effective figures and the carry into every later period follow it (each later
//                            period gets its own "carry_chain" restatement), while the original row stays.
//   "grace_period"           a period closes only `graceDays` after it ends, so late statements land before
//                            the close. After that it is frozen: a later difference is still recorded, with
//                            applied = false, and changes no figure.
// Neither policy rewrites a closed row, and neither closes earlier than the engine did before.
// Which one the product uses is owner decision O4, not yet taken. Until then nothing configured (or an unknown
// value) means the engine's earlier behaviour plus an audit trail: "grace_period" with 0 days, i.e. a period
// closes the day after it ends, its figures never change, and a later difference is only recorded.

import { addDays } from "./periods";
import { computeRollover, NO_ROLLOVER, type RolloverPolicy } from "./rollover";

export type ClosedPeriodPolicyMode = "restatement" | "grace_period";

export interface ClosePolicy {
  mode: ClosedPeriodPolicyMode;
  /** Days a finished period stays open before it is closed. */
  graceDays: number;
}

/** O4 undecided: frozen history, nothing applied (see above). Changing it is the owner's decision. */
export const DEFAULT_CLOSE_POLICY: ClosePolicy = { mode: "grace_period", graceDays: 0 };
export const DEFAULT_GRACE_DAYS = 30;
export const MAX_GRACE_DAYS = 120;

/** The policy for a configured mode and grace; anything unknown falls back to the default (never to a looser one). */
export function closePolicy(mode?: string | null, graceDays?: number | string | null): ClosePolicy {
  const configured = mode === "grace_period" || mode === "restatement";
  const known: ClosedPeriodPolicyMode = configured ? mode : DEFAULT_CLOSE_POLICY.mode;
  const parsed = graceDays === null || graceDays === undefined || graceDays === "" ? NaN : Number(graceDays);
  // A chosen grace period waits 30 days unless told otherwise; the unconfigured default closes as before.
  const fallback = configured && known === "grace_period" ? DEFAULT_GRACE_DAYS : DEFAULT_CLOSE_POLICY.graceDays;
  const days = Number.isInteger(parsed) && parsed >= 0 ? Math.min(parsed, MAX_GRACE_DAYS) : fallback;
  return { mode: known, graceDays: days };
}

/** Whether a window ending on `to` may be closed on `today` (the person's own calendar day). */
export function closable(to: string | null, today: string, policy: ClosePolicy = DEFAULT_CLOSE_POLICY): boolean {
  return to !== null && addDays(to, policy.graceDays) < today;
}

/** Whether a finished window is being held open by the grace period on `today`. */
export function inGrace(to: string | null, today: string, policy: ClosePolicy = DEFAULT_CLOSE_POLICY): boolean {
  return to !== null && to < today && !closable(to, today, policy);
}

export interface RestatablePeriod {
  from: string;
  to: string | null;
  plannedMinor: number;
  /** Effective figures: the original close, or the latest applied restatement. */
  carriedInMinor: number;
  spentMinor: number;
  carryOutMinor: number;
  /** What the ledger says now, measured with the period's own basis. null = no basis: the period is never restated. */
  measuredSpentMinor: number | null;
  rollover?: RolloverPolicy;
  /** The latest restatement on record, so a difference that is on record and does not count is recorded once. */
  lastRecorded?: { spentMinor: number; carriedInMinor: number; applied: boolean } | null;
}

export interface PlannedRestatement {
  from: string;
  /** "data": the ledger changed inside the window. "carry_chain": only the carried-in amount changed. */
  reason: "data" | "carry_chain";
  applied: boolean;
  previous: { spentMinor: number; carriedInMinor: number; carryOutMinor: number };
  spentMinor: number;
  carriedInMinor: number;
  carryOutMinor: number;
}

/**
 * The restatements a chronological run of closed periods needs. Under "restatement" a corrected carry-out flows
 * into the next contiguous period; under "grace_period" differences are recorded and nothing flows.
 */
export function planRestatements(periods: readonly RestatablePeriod[], policy: ClosePolicy = DEFAULT_CLOSE_POLICY): PlannedRestatement[] {
  const applied = policy.mode === "restatement";
  const out: PlannedRestatement[] = [];
  let previous: { to: string | null; carryOutMinor: number; restated: boolean } | null = null;
  for (const period of periods) {
    if (period.measuredSpentMinor === null) {
      previous = { to: period.to, carryOutMinor: period.carryOutMinor, restated: false };
      continue;
    }
    const contiguous = previous !== null && previous.to !== null && addDays(previous.to, 1) === period.from;
    const carriedIn = applied && contiguous && previous!.restated ? previous!.carryOutMinor : period.carriedInMinor;
    const spent = period.measuredSpentMinor;
    let carryOut = period.carryOutMinor;
    let restated = false;
    if (spent !== period.spentMinor || carriedIn !== period.carriedInMinor) {
      const corrected = computeRollover({ plannedMinor: period.plannedMinor, carriedInMinor: carriedIn, spentMinor: spent }, period.rollover ?? NO_ROLLOVER).carryMinor;
      const recorded = period.lastRecorded;
      if (!recorded || recorded.applied !== applied || recorded.spentMinor !== spent || recorded.carriedInMinor !== carriedIn) {
        out.push({
          from: period.from, reason: spent !== period.spentMinor ? "data" : "carry_chain", applied,
          previous: { spentMinor: period.spentMinor, carriedInMinor: period.carriedInMinor, carryOutMinor: period.carryOutMinor },
          spentMinor: spent, carriedInMinor: carriedIn, carryOutMinor: corrected,
        });
      }
      if (applied) { carryOut = corrected; restated = true; }
    }
    previous = { to: period.to, carryOutMinor: carryOut, restated };
  }
  return out;
}
