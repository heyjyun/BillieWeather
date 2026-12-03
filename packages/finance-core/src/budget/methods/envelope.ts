// 6.2 Envelope budgeting: the budget's funding is assigned into virtual envelopes. An envelope's
// available balance is its assignment plus any rollover; spending draws it down. Moving money between
// envelopes is a budget reallocation only: it never creates a transaction or touches an account.
import {
  basisPointsOf, categoryOverlapIssues, isMinor, isNonNegativeMinor, issue, labelIssues, sumMinor,
  type BudgetMethodLevel, type MethodIssue,
} from "./common";

export interface EnvelopeInput {
  label: string;
  /** The category whose subtree spends from this envelope; null for a manually tracked envelope. */
  category?: string | null;
  ancestors?: string[];
  allocatedMinor: number;
  /** Carried in from the previous period (negative when overspending was carried). */
  rolloverMinor: number;
  spentMinor: number;
}

export interface EnvelopeLineStatus {
  label: string;
  category: string | null;
  allocatedMinor: number;
  rolloverMinor: number;
  availableMinor: number;
  spentMinor: number;
  remainingMinor: number;
  overspent: boolean;
  usedBasisPoints: number | null;
  level: BudgetMethodLevel;
}

export interface EnvelopePlanInput {
  /** Money available to assign this period (the budget amount, or a percentage-funded total). */
  fundingMinor: number;
  envelopes: EnvelopeInput[];
  alertPercent: number;
}

export interface EnvelopePlanStatus {
  method: "envelope";
  fundingMinor: number;
  assignedMinor: number;
  unassignedMinor: number;
  rolloverMinor: number;
  availableMinor: number;
  spentMinor: number;
  remainingMinor: number;
  /** Sum of every envelope's shortfall, shown separately so an overspent envelope is never hidden by others. */
  overspentMinor: number;
  overspentLabels: string[];
  level: BudgetMethodLevel;
  envelopes: EnvelopeLineStatus[];
  issues: MethodIssue[];
}

export function validateEnvelopes(fundingMinor: number, envelopes: readonly EnvelopeInput[]): MethodIssue[] {
  const issues = labelIssues(envelopes.map((envelope) => envelope.label));
  for (const envelope of envelopes) {
    if (!isNonNegativeMinor(envelope.allocatedMinor)) issues.push(issue("invalid_amount", envelope.label));
    if (!isMinor(envelope.rolloverMinor)) issues.push(issue("invalid_rollover", envelope.label));
  }
  issues.push(...categoryOverlapIssues(envelopes.map((envelope) => ({ label: envelope.label, category: envelope.category ?? null, ancestors: envelope.ancestors }))));
  if (sumMinor(envelopes.map((envelope) => envelope.allocatedMinor)) > fundingMinor) issues.push(issue("over_assigned"));
  return issues;
}

function envelopeLine(envelope: EnvelopeInput, alertPercent: number): EnvelopeLineStatus {
  const availableMinor = envelope.allocatedMinor + envelope.rolloverMinor;
  const remainingMinor = availableMinor - envelope.spentMinor;
  const overspent = remainingMinor < 0;
  const approaching = availableMinor > 0 && BigInt(envelope.spentMinor) * 100n >= BigInt(availableMinor) * BigInt(alertPercent);
  return {
    label: envelope.label,
    category: envelope.category ?? null,
    allocatedMinor: envelope.allocatedMinor,
    rolloverMinor: envelope.rolloverMinor,
    availableMinor,
    spentMinor: envelope.spentMinor,
    remainingMinor,
    overspent,
    usedBasisPoints: basisPointsOf(envelope.spentMinor, availableMinor),
    level: overspent ? "overspent" : approaching ? "approaching_limit" : "on_track",
  };
}

export function envelopePlan(input: EnvelopePlanInput): EnvelopePlanStatus {
  const envelopes = input.envelopes.map((envelope) => envelopeLine(envelope, input.alertPercent));
  const assignedMinor = sumMinor(input.envelopes.map((envelope) => envelope.allocatedMinor));
  const overspent = envelopes.filter((envelope) => envelope.overspent);
  const issues = validateEnvelopes(input.fundingMinor, input.envelopes);
  if (assignedMinor < input.fundingMinor) issues.push(issue("unassigned_remaining", null, "warning"));
  for (const envelope of overspent) issues.push(issue("envelope_overspent", envelope.label, "warning"));
  return {
    method: "envelope",
    fundingMinor: input.fundingMinor,
    assignedMinor,
    unassignedMinor: input.fundingMinor - assignedMinor,
    rolloverMinor: sumMinor(envelopes.map((envelope) => envelope.rolloverMinor)),
    availableMinor: sumMinor(envelopes.map((envelope) => envelope.availableMinor)),
    spentMinor: sumMinor(envelopes.map((envelope) => envelope.spentMinor)),
    remainingMinor: sumMinor(envelopes.map((envelope) => envelope.remainingMinor)),
    overspentMinor: -sumMinor(overspent.map((envelope) => envelope.remainingMinor)),
    overspentLabels: overspent.map((envelope) => envelope.label),
    level: overspent.length > 0 ? "overspent" : envelopes.some((envelope) => envelope.level === "approaching_limit") ? "approaching_limit" : "on_track",
    envelopes,
    issues,
  };
}

export interface EnvelopeFundsMove { fromLabel: string; toLabel: string; amountMinor: number }
export type EnvelopeFundsMoveResult = { ok: true; envelopes: EnvelopeInput[] } | { ok: false; code: string };

/**
 * Reallocate between envelopes. Only money that is still in the source envelope can move: the amount
 * may not exceed the source's assignment, nor its unspent balance (spent money cannot be re-budgeted).
 */
export function moveEnvelopeFunds(envelopes: readonly EnvelopeInput[], move: EnvelopeFundsMove): EnvelopeFundsMoveResult {
  if (!isMinor(move.amountMinor) || move.amountMinor <= 0) return { ok: false, code: "invalid_amount" };
  if (move.fromLabel === move.toLabel) return { ok: false, code: "same_envelope" };
  const source = envelopes.find((envelope) => envelope.label === move.fromLabel);
  const target = envelopes.find((envelope) => envelope.label === move.toLabel);
  if (!source || !target) return { ok: false, code: "unknown_envelope" };
  const sourceRemaining = source.allocatedMinor + source.rolloverMinor - source.spentMinor;
  if (move.amountMinor > source.allocatedMinor || move.amountMinor > sourceRemaining) return { ok: false, code: "insufficient_envelope_balance" };
  return {
    ok: true,
    envelopes: envelopes.map((envelope) => envelope === source ? { ...envelope, allocatedMinor: envelope.allocatedMinor - move.amountMinor }
      : envelope === target ? { ...envelope, allocatedMinor: envelope.allocatedMinor + move.amountMinor } : envelope),
  };
}

/** How much `source` can move to clear `target`'s overspending (0 when nothing is overspent or available). */
export function coverOverspendAmount(source: EnvelopeInput, target: EnvelopeInput): number {
  const shortfall = Math.max(0, target.spentMinor - target.allocatedMinor - target.rolloverMinor);
  const movable = Math.max(0, Math.min(source.allocatedMinor, source.allocatedMinor + source.rolloverMinor - source.spentMinor));
  return Math.min(shortfall, movable);
}

/** The rollover an envelope carries into the next period: unused money, and overspending only when asked to. */
export function nextEnvelopeRollover(envelope: EnvelopeInput, carryOverspending: boolean): number {
  const remaining = envelope.allocatedMinor + envelope.rolloverMinor - envelope.spentMinor;
  return remaining >= 0 || carryOverspending ? remaining : 0;
}
