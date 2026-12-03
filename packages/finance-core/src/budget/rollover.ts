// Rollover between budget periods (Budget spec §7 "optional rollover of unused allocations" and "explicit
// handling of overspending carried into a new period", §6.2 envelope rollover, §18 deterministic rules).
// Pure integer minor-unit arithmetic; mirrored by app/services/finance/budget_rollover.rb.
//
// Rules:
// - Rollover is OFF unless the budget opts in (mode "none" by default). Nothing carries silently.
// - carry = planned + carried-in − spent for the closing period (net of refunds).
//   mode "surplus": only an unused remainder carries (positive carry); overspending is not carried.
//   mode "deficit": only overspending carries (negative carry reduces the next period).
//   mode "both":    either carries.
// - `surplusCapMinor` / `deficitCapMinor` bound the absolute carried amount (null = no cap).
// - `perLine` (envelope / category budgets) carries each line independently: one line's surplus never
//   hides another's overspending. The budget-level carry is then the sum of the line carries.
// - The result is a pure function of the closed period, keyed by (budget, period start): applying it twice
//   yields the same carry, and persistence stores it once per key (unique index), so it is idempotent.

import schema from "../../schema/financial-schema.json";

export type RolloverMode = "none" | "surplus" | "deficit" | "both";

export interface RolloverPolicy {
  mode: RolloverMode;
  surplusCapMinor?: number | null;
  deficitCapMinor?: number | null;
  perLine?: boolean;
}

export const NO_ROLLOVER: RolloverPolicy = { mode: "none" };

export interface ClosingLine {
  label: string;
  plannedMinor: number;
  carriedInMinor?: number;
  spentMinor: number;
}

export interface ClosingPeriod {
  plannedMinor: number;
  carriedInMinor?: number;
  spentMinor: number;
  lines?: ClosingLine[];
}

export interface RolloverResult {
  /** Signed carry into the next period (positive adds, negative reduces). */
  carryMinor: number;
  /** The uncapped remainder (planned + carried-in − spent), for display ("$40 left, $25 carried"). */
  remainderMinor: number;
  lines: Array<{ label: string; carryMinor: number; remainderMinor: number }>;
}

export type RolloverProblem = "mode_invalid" | "cap_invalid";

export function rolloverProblems(policy: RolloverPolicy): RolloverProblem[] {
  const problems: RolloverProblem[] = [];
  if (!(schema.budget_rollover_modes as string[]).includes(policy.mode)) problems.push("mode_invalid");
  for (const cap of [policy.surplusCapMinor, policy.deficitCapMinor]) {
    if (cap !== undefined && cap !== null && !(Number.isInteger(cap) && cap >= 0)) problems.push("cap_invalid");
  }
  return [...new Set(problems)];
}

function carryOf(remainder: number, policy: RolloverPolicy): number {
  if (remainder > 0 && (policy.mode === "surplus" || policy.mode === "both")) {
    return policy.surplusCapMinor === null || policy.surplusCapMinor === undefined ? remainder : Math.min(remainder, policy.surplusCapMinor);
  }
  if (remainder < 0 && (policy.mode === "deficit" || policy.mode === "both")) {
    return policy.deficitCapMinor === null || policy.deficitCapMinor === undefined ? remainder : Math.max(remainder, -policy.deficitCapMinor);
  }
  return 0;
}

/** The carry produced by closing `period` under `policy`. */
export function computeRollover(period: ClosingPeriod, policy: RolloverPolicy = NO_ROLLOVER): RolloverResult {
  const remainderMinor = period.plannedMinor + (period.carriedInMinor ?? 0) - period.spentMinor;
  if (policy.perLine && period.lines && period.lines.length > 0) {
    const lines = period.lines.map((line) => {
      const remainder = line.plannedMinor + (line.carriedInMinor ?? 0) - line.spentMinor;
      return { label: line.label, remainderMinor: remainder, carryMinor: carryOf(remainder, policy) };
    });
    return { carryMinor: lines.reduce((total, line) => total + line.carryMinor, 0), remainderMinor, lines };
  }
  return { carryMinor: carryOf(remainderMinor, policy), remainderMinor, lines: [] };
}

/** The amount available in the next period: its own plan plus the signed carry (never below zero). */
export const availableWithCarry = (plannedMinor: number, carryMinor: number): number => Math.max(0, plannedMinor + carryMinor);

/** Idempotency key for one rollover (budget id + closing period start). */
export const rolloverKey = (budgetId: string | number, closingFrom: string): string => `budget:${budgetId}:rollover:${closingFrom}`;

export interface PeriodLedgerRow {
  from: string;
  plannedMinor: number;
  spentMinor: number;
  lines?: ClosingLine[];
}

/**
 * Replay a chain of consecutive periods (oldest first): each period's carried-in amount is the previous
 * period's carry. Deterministic, so re-running it over the same history always gives the same chain.
 */
export function rolloverChain(rows: readonly PeriodLedgerRow[], policy: RolloverPolicy): Array<PeriodLedgerRow & { carriedInMinor: number; carryOutMinor: number; availableMinor: number }> {
  const sorted = [...rows].sort((a, b) => a.from.localeCompare(b.from));
  let carriedIn = 0;
  let carriedInLines = new Map<string, number>();
  return sorted.map((row) => {
    const lines = row.lines?.map((line) => ({ ...line, carriedInMinor: carriedInLines.get(line.label) ?? 0 }));
    const result = computeRollover({ plannedMinor: row.plannedMinor, carriedInMinor: carriedIn, spentMinor: row.spentMinor, lines }, policy);
    const out = { ...row, carriedInMinor: carriedIn, carryOutMinor: result.carryMinor, availableMinor: availableWithCarry(row.plannedMinor, carriedIn) };
    carriedIn = result.carryMinor;
    carriedInLines = new Map(result.lines.map((line) => [line.label, line.carryMinor]));
    return out;
  });
}
