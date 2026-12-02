// Cross-platform smart-match scoring core, ported from app/services/finance/recurring_matcher.rb
// (commit 4d033beb) — the deterministic part only: given a rule's template and a candidate pool of
// not-yet-linked transactions, score and rank them. This is the piece that has zero dependency on
// services/ledger.ts, so it can land before desktop Local Mode gets a write path for actually linking
// a transaction (setting/clearing recurring_rule_id/recurring_on on an existing row) — that write path,
// plus exposing recurringRuleId/description on ledgerEntries()'s DenominatedEntry, needs an edit to
// services/ledger.ts itself, claimed by another session as of this writing. See
// docs/architecture/recurring-bills-redesign.md for the exact remaining wiring.
//
// Deliberately NOT ported here (out of scope for this module, not an oversight): the Ruby matcher's
// BAIE learned-evidence boost (apply_learned_boost / learned_evidence_count) and rejected-transaction
// memory (rejected_transaction_ids), and the refund/reversal self-healing (resolved?). All three read
// Finance::AuditEvent / Finance::Knowledge history, which has no local-SQLite equivalent yet. Once
// desktop has its own local audit trail to read from, the same evidence/rejection logic should be
// ported here rather than reinvented.

export const MATCH_WINDOW_DAYS = 5;
const FIXED_TOLERANCE_PCT = 0.02;
const FIXED_TOLERANCE_FLOOR_CENTS = 100;
const ESTIMATED_RANGE_SLACK = 0.1;
export const CONFIDENCE_FLOOR = 0.7;
const COMBINATION_SIZE = 2;

export type MatchAmountKind = "fixed" | "variable" | "estimated" | "unknown";
export type MatchKind = "expense" | "income" | "transfer";

/** The subset of RecurringTemplate (services/ledger.ts) this module needs — kept local so this file
 * never imports from ledger.ts or localBackend.ts. `amountCents`/`estimatedMinCents`/`estimatedMaxCents`
 * are unsigned magnitudes, exactly like RecurringTemplate's own fields and Finance::RecurringRule's
 * Rails-side "amount"/"estimated_min"/"estimated_max" (decimalToCents(draft.amount), never sign-adjusted
 * for kind — see localBackend.ts's draftTemplate) — not the signed amountCents a real transaction has. */
export interface MatchTemplate {
  kind: MatchKind;
  accountId: number;
  amountCents?: number | null;
  amountKind?: MatchAmountKind | null;
  estimatedMinCents?: number | null;
  estimatedMaxCents?: number | null;
}

/** The subset of a ledger transaction this module needs to score a candidate. `amountCents` is signed,
 * exactly like a real transaction row (negative for an expense, positive for income/a credit leg). */
export interface MatchCandidateInput {
  id: number;
  accountId: number;
  kind: MatchKind;
  amountCents: number;
  occurredOn: string;
}

export interface Candidate {
  transaction: MatchCandidateInput;
  confidence: number;
  /** Other transaction ids that, summed with this one, matched the expected amount (see
   * combinationCandidates) — present only for a partial/combination candidate. */
  partialWith?: number[];
}

export type EvaluationOutcome = "linked" | "pending" | "none";
export interface Evaluation {
  outcome: EvaluationOutcome;
  linkTransaction?: MatchCandidateInput;
  candidates: Candidate[];
}

function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

export function dateScore(date: string, occurredOn: string): number {
  const dayGap = Math.abs(daysBetween(date, occurredOn));
  return 1 - dayGap / (MATCH_WINDOW_DAYS + 1);
}

/** Fixed amounts match within a tight tolerance (scored by closeness); variable/estimated amounts match
 * anywhere inside the template's estimated range (a little slack past the edges) at a flat, slightly
 * discounted score; unknown amounts never gate on amount at all. Mirrors amount_score/fixed_amount_score. */
export function amountScore(template: MatchTemplate, actualAbsCents: number): number | null {
  const kind = template.amountKind ?? "fixed";
  if (kind === "unknown") return 0.8;
  if (kind === "variable" || kind === "estimated") {
    const min = template.estimatedMinCents;
    const max = template.estimatedMaxCents;
    if (min == null || max == null || min > max) return fixedAmountScore(template, actualAbsCents);
    const slack = (max - min) * ESTIMATED_RANGE_SLACK;
    return actualAbsCents >= min - slack && actualAbsCents <= max + slack ? 0.75 : null;
  }
  return fixedAmountScore(template, actualAbsCents);
}

function fixedAmountScore(template: MatchTemplate, actualAbsCents: number): number | null {
  const expected = template.amountCents;
  if (expected == null) return null;
  const tolerance = Math.max(Math.abs(expected) * FIXED_TOLERANCE_PCT, FIXED_TOLERANCE_FLOOR_CENTS);
  const diff = Math.abs(actualAbsCents - Math.abs(expected));
  if (diff > tolerance) return null;
  return 1 - (diff / tolerance) * 0.3;
}

/** Mirrors Finance::RecurringMatcher#score: null when the amount is outside tolerance/range. */
export function scoreCandidate(template: MatchTemplate, date: string, transaction: MatchCandidateInput): Candidate | null {
  const score = amountScore(template, Math.abs(transaction.amountCents));
  if (score == null) return null;
  const confidence = round2(score * 0.6 + dateScore(date, transaction.occurredOn) * 0.4);
  return { transaction, confidence };
}

/** Installment schedules and multiple payments against one obligation: when no single transaction
 * matches, look for exactly two unlinked transactions (already in the candidate pool) whose summed
 * absolute amount does. Scored at 0.9x what a single match at that amount/date would score, and always
 * left for evaluate() to keep pending — never auto-linked (see evaluate's partialWith guard). */
export function combinationCandidates(template: MatchTemplate, date: string, pool: MatchCandidateInput[], singles: Candidate[]): Candidate[] {
  if (singles.length > 0 || pool.length < COMBINATION_SIZE) return [];
  const candidates: Candidate[] = [];
  for (let i = 0; i < pool.length; i += 1) {
    for (let j = i + 1; j < pool.length; j += 1) {
      const group = [pool[i], pool[j]];
      const sum = group.reduce((total, t) => total + Math.abs(t.amountCents), 0);
      const score = amountScore(template, sum);
      if (score == null) continue;
      const latest = group[0].occurredOn >= group[1].occurredOn ? group[0] : group[1];
      const others = group.filter((t) => t.id !== latest.id);
      const confidence = round2(round2(score * 0.6 + dateScore(date, latest.occurredOn) * 0.4) * 0.9);
      candidates.push({ transaction: latest, confidence, partialWith: others.map((t) => t.id) });
    }
  }
  return candidates;
}

/** Mirrors Finance::RecurringMatcher#candidates_for, given an already-fetched pool (same account, kind,
 * unlinked, within MATCH_WINDOW_DAYS of `date` — the caller's job, since fetching it is backend-specific). */
export function candidatesFor(template: MatchTemplate, date: string, pool: MatchCandidateInput[]): Candidate[] {
  if (template.kind !== "expense" && template.kind !== "income" && template.kind !== "transfer") return [];
  const scoped = pool.filter((t) => t.accountId === template.accountId && t.kind === template.kind);
  const singles = scoped.flatMap((t) => {
    const candidate = scoreCandidate(template, date, t);
    return candidate ? [candidate] : [];
  });
  return [...singles, ...combinationCandidates(template, date, scoped, singles)];
}

/** Mirrors Finance::RecurringMatcher#evaluate: "linked" only for a single, confident, non-partial
 * candidate; a partial/combination match or an ambiguous (multi-candidate) occurrence always stays
 * "pending" so a human resolves it; no candidates at all is "none" (post normally). */
export function evaluate(template: MatchTemplate, date: string, pool: MatchCandidateInput[]): Evaluation {
  const candidates = candidatesFor(template, date, pool);
  if (candidates.length === 0) return { outcome: "none", candidates: [] };
  const sorted = [...candidates].sort((a, b) => b.confidence - a.confidence);
  const [best, second] = sorted;
  if (second === undefined && best.confidence >= CONFIDENCE_FLOOR && (best.partialWith?.length ?? 0) === 0) {
    return { outcome: "linked", linkTransaction: best.transaction, candidates: sorted };
  }
  return { outcome: "pending", candidates: sorted };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
