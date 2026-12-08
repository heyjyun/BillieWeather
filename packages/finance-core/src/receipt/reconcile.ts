// OCR product integration B6: receipt -> transaction reconciliation for a person to review.
//
// This wraps `matchReceipt` (match.ts, the matcher Rails replays) and adds what a review screen needs:
//   - a SCOPE: only candidates of the same user and the same account set are ever ranked (fail closed: a candidate that
//     does not prove it belongs to the scope is dropped, never ranked);
//   - structured, human-readable reasons per candidate: amount, currency, date distance, merchant identity, account,
//     direction, a duplicate flag and an existing confirmed link;
//   - an in-session decision log: confirm / reject / undo / reconsider, as a pure reducer. Nothing is persisted here and
//     nothing is ever confirmed by this module on its own: an ambiguous or tied result has `suggestedPick: null`.
//
// Persisting confirmed links and rejections needs a table (db/schema.rb / SQLite migration); that is NOT part of this module.
import { matchReceipt, type MatchCandidate, type MatchLevel, type MatchProposal, type ReceiptForMatch } from "./match";
import { merchantSimilarity } from "./merchant";

export type ReconcileEntityId = string | number;

export interface ReconcileCandidate extends MatchCandidate {
  /** Owner of the transaction. When the scope names a user this must equal it, else the candidate is dropped. */
  ownerId?: ReconcileEntityId | null;
  accountId?: ReconcileEntityId | null;
  /** The receipt a person already confirmed against this transaction (an existing confirmed link). */
  linkedReceiptRef?: string | null;
}

export interface ReconcileScope {
  /** The signed-in user. Omit only where storage is already single-user (the local SQLite ledger). */
  userId?: ReconcileEntityId | null;
  /** The accounts a match may come from. Omit to allow every account of the user. */
  accountIds?: ReadonlySet<ReconcileEntityId> | readonly ReconcileEntityId[] | null;
  /** Keep a transaction with no account when `accountIds` is given (the local manual-entry ledger has some). Default false. */
  allowUnassigned?: boolean;
}

/** One reason a candidate is listed, as a code plus parameters; the screen turns it into a sentence in the person's language. */
export interface ReconcileReason {
  kind: "amount" | "currency" | "date" | "merchant" | "account" | "direction" | "reference" | "duplicate" | "link" | "caution";
  code: string;
  params?: Record<string, string | number>;
}

export interface RankedCandidate {
  rank: number;
  ids: ReconcileEntityId[];
  level: Exclude<MatchLevel, "none">;
  score: number;
  reasons: ReconcileReason[];
  /** More than one plausible candidate carries the same standing: a person must choose. */
  ambiguous: boolean;
  /** Another listed transaction looks like the same purchase (same amount, merchant and near date). */
  duplicateOf: ReconcileEntityId[];
  state: "suggested" | "confirmed" | "rejected";
}

export interface BlockedCandidate { id: ReconcileEntityId; reason: "already_linked_to_this_receipt" | "already_linked_to_another_receipt"; linkedReceiptRef: string }

export interface RankedResult {
  receiptRef: string;
  candidates: RankedCandidate[];
  /** Transactions that match the receipt but already carry a confirmed link: shown, never offered. */
  blocked: BlockedCandidate[];
  /** Candidates dropped for being outside the scope (counted, never described). */
  outOfScope: number;
  /** Set only when exactly one non-ambiguous candidate stands out. Ambiguous results are always null: a person picks. */
  suggestedPick: ReconcileEntityId[] | null;
  autoActionAuthorized: false;
}

const idOf = (ids: readonly ReconcileEntityId[]) => ids.map(String).join("+");

/** Whether a transaction is inside the user and account scope. Fails closed. */
export function candidateInScope(candidate: ReconcileCandidate, scope: ReconcileScope): boolean {
  if (scope.userId !== undefined && scope.userId !== null) {
    if (candidate.ownerId === undefined || candidate.ownerId === null || String(candidate.ownerId) !== String(scope.userId)) return false;
  }
  if (scope.accountIds !== undefined && scope.accountIds !== null) {
    const allowed = new Set([...scope.accountIds].map(String));
    if (candidate.accountId === undefined || candidate.accountId === null) return scope.allowUnassigned === true;
    if (!allowed.has(String(candidate.accountId))) return false;
  }
  return true;
}

function dayGap(a: string, b: string): number {
  const day = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return Math.round(Date.UTC(y, m - 1, d) / 86_400_000); };
  return day(a) - day(b);
}

function reasonsFor(receipt: ReceiptForMatch, proposal: MatchProposal, txs: readonly ReconcileCandidate[]): ReconcileReason[] {
  const out: ReconcileReason[] = [];
  const has = (code: string) => (proposal.reasons as string[]).includes(code);
  const total = txs.reduce((all, tx) => all + Math.abs(tx.amountMinor), 0);
  if (has("amount_equal")) out.push({ kind: "amount", code: "amount_equal", params: { minor: receipt.amountMinor } });
  else if (has("split_payment")) out.push({ kind: "amount", code: "split_payment", params: { parts: txs.length, minor: total } });
  else if (has("amount_differs_tip")) out.push({ kind: "amount", code: "amount_differs_tip", params: { minor: total, differenceMinor: total - receipt.amountMinor } });
  const currency = txs[0]?.currency ?? null;
  if (has("currency_differs")) out.push({ kind: "currency", code: "currency_differs", params: { receipt: receipt.currency ?? "", ledger: currency ?? "" } });
  else if (receipt.currency && currency) out.push({ kind: "currency", code: "currency_same", params: { currency } });
  else out.push({ kind: "currency", code: "currency_unstated" });
  const gap = txs.length ? Math.max(...txs.map((tx) => dayGap(tx.date, receipt.date))) : proposal.dayOffset;
  out.push({ kind: "date", code: gap === 0 ? "same_day" : gap > 0 ? "posted_after" : "posted_before", params: { days: Math.abs(gap) } });
  const similarity = merchantSimilarity(receipt.merchant, txs[0]?.description ?? null);
  out.push({ kind: "merchant", code: has("merchant_same") ? "merchant_same" : has("merchant_similar") ? "merchant_similar" : has("merchant_weak") ? "merchant_weak" : "merchant_unknown", params: { percent: similarity === null ? 0 : Math.round(similarity * 100) } });
  if (has("card_last4_match")) out.push({ kind: "account", code: "card_last4_match", params: { last4: receipt.cardLast4 ?? "" } });
  else if (txs[0]?.accountId !== undefined && txs[0]?.accountId !== null) out.push({ kind: "account", code: "account_in_scope" });
  out.push({ kind: "direction", code: receipt.direction === "refund" ? "refund_matches_credit" : "purchase_matches_debit" });
  if (has("receipt_number_match")) out.push({ kind: "reference", code: "receipt_number_match" });
  if (has("low_confidence")) out.push({ kind: "caution", code: "receipt_fields_not_confirmed" });
  if (has("similar_candidates") || has("multiple_candidates")) out.push({ kind: "caution", code: "other_candidates_similar" });
  return out;
}

/**
 * Ranked candidates for one receipt. `decisions` carries the in-session rejections (a rejected pair is not offered again until
 * reconsidered) and confirmations (shown with state "confirmed").
 */
export function rankReceiptCandidates(
  receiptRef: string, receipt: ReceiptForMatch, candidates: readonly ReconcileCandidate[], scope: ReconcileScope, decisions: ReconcileState = EMPTY_RECONCILE_STATE,
): RankedResult {
  const scoped = candidates.filter((candidate) => candidateInScope(candidate, scope));
  const outOfScope = candidates.length - scoped.length;
  const rejected = new Set(decisions.rejected[receiptRef] ?? []);
  const confirmedKey = decisions.confirmed[receiptRef] ?? null;
  const linkedElsewhere = (candidate: ReconcileCandidate) => (candidate.linkedReceiptRef ?? null) !== null || Object.entries(decisions.confirmed).some(([ref, key]) => ref !== receiptRef && key.split("+").includes(String(candidate.id)));

  // An existing confirmed link is not re-offered. It is listed, and it flags a look-alike as a possible duplicate.
  const blocked: BlockedCandidate[] = [];
  const free: ReconcileCandidate[] = [];
  const linkedLookalike: ReconcileCandidate[] = [];
  for (const candidate of scoped) {
    const ref = candidate.linkedReceiptRef ?? Object.entries(decisions.confirmed).find(([, key]) => key.split("+").includes(String(candidate.id)))?.[0] ?? null;
    if (candidate.hasReceipt || linkedElsewhere(candidate)) {
      const own = ref === receiptRef;
      blocked.push({ id: candidate.id, reason: own ? "already_linked_to_this_receipt" : "already_linked_to_another_receipt", linkedReceiptRef: ref ?? "" });
      linkedLookalike.push(candidate);
    } else free.push(candidate);
  }
  const result = matchReceipt(receipt, free);
  const byId = new Map(scoped.map((candidate) => [String(candidate.id), candidate]));
  const ambiguousLevel = result.level === "ambiguous" || result.proposals.filter((p) => p.level !== "ambiguous").length > 1;

  const ranked: RankedCandidate[] = result.proposals.map((proposal, index) => {
    const txs = proposal.ids.map((id) => byId.get(String(id))!).filter(Boolean);
    const key = idOf(proposal.ids);
    const reasons = reasonsFor(receipt, proposal, txs);
    const duplicateOf = linkedLookalike.filter((other) => Math.abs(other.amountMinor) === Math.abs(txs[0]?.amountMinor ?? NaN) && Math.abs(dayGap(other.date, txs[0]?.date ?? other.date)) <= 3
      && (merchantSimilarity(other.description, txs[0]?.description ?? null) ?? 0) >= 0.8).map((other) => other.id);
    if (duplicateOf.length) reasons.push({ kind: "duplicate", code: "lookalike_already_linked", params: { count: duplicateOf.length } });
    const state: RankedCandidate["state"] = confirmedKey === key ? "confirmed" : rejected.has(key) ? "rejected" : "suggested";
    return { rank: index + 1, ids: [...proposal.ids], level: proposal.level, score: proposal.score, reasons, ambiguous: proposal.level === "ambiguous", duplicateOf, state };
  });
  // Rejected candidates stay listed (so they can be reconsidered) but sink below every open candidate.
  const open = ranked.filter((item) => item.state !== "rejected");
  const closed = ranked.filter((item) => item.state === "rejected");
  const ordered = [...open, ...closed].map((item, index) => ({ ...item, rank: index + 1 }));
  const live = ordered.filter((item) => item.state === "suggested");
  // Rejecting one of two tied candidates must not promote the other silently: ties are judged on the full result.
  const suggestedPick = !ambiguousLevel && live.length > 0 && !live[0].ambiguous && live[0].duplicateOf.length === 0 && rejected.size === 0 ? live[0].ids : null;
  return { receiptRef, candidates: ordered, blocked, outOfScope, suggestedPick, autoActionAuthorized: false };
}

// ------------------------------------------------------------------------------------------- decisions (in session)

export interface ReconcileState {
  /** receiptRef -> the transaction key ("1" or "1+2" for a split) a person confirmed. */
  confirmed: Record<string, string>;
  /** receiptRef -> transaction keys a person rejected. */
  rejected: Record<string, string[]>;
  /** Newest last; `undo` reverts the last entry. */
  history: ReconcileHistoryEntry[];
}

export type ReconcileHistoryEntry = Exclude<ReconcileAction, { type: "undo" }> & { /** For a reconsider: what it reopened. */ was?: "confirmed" | "rejected" };

export type ReconcileAction =
  | { type: "confirm"; receiptRef: string; ids: ReconcileEntityId[] }
  | { type: "reject"; receiptRef: string; ids: ReconcileEntityId[] }
  | { type: "reconsider"; receiptRef: string; ids: ReconcileEntityId[] }
  | { type: "undo" };

export const EMPTY_RECONCILE_STATE: ReconcileState = { confirmed: {}, rejected: {}, history: [] };

/**
 * Pure reducer. A confirm is refused (state unchanged) when the receipt already has a confirmed link, the pair was rejected and
 * not reconsidered, or one of the transactions is already confirmed against another receipt.
 */
export function decideReconciliation(state: ReconcileState, action: ReconcileAction): ReconcileState {
  if (action.type === "undo") {
    const last = state.history[state.history.length - 1];
    if (!last) return state;
    const before = { ...state, history: state.history.slice(0, -1) };
    if (last.type === "confirm") { const confirmed = { ...before.confirmed }; delete confirmed[last.receiptRef]; return { ...before, confirmed }; }
    if (last.type === "reject") return { ...before, rejected: { ...before.rejected, [last.receiptRef]: (before.rejected[last.receiptRef] ?? []).filter((key) => key !== idOf(last.ids)) } };
    // Undoing a reconsider puts back what it reopened.
    const key = idOf(last.ids);
    return last.was === "confirmed"
      ? { ...before, confirmed: { ...before.confirmed, [last.receiptRef]: key } }
      : { ...before, rejected: { ...before.rejected, [last.receiptRef]: [...(before.rejected[last.receiptRef] ?? []), key] } };
  }
  const key = idOf(action.ids);
  if (action.ids.length === 0) return state;
  if (action.type === "confirm") {
    if (state.confirmed[action.receiptRef]) return state;
    if ((state.rejected[action.receiptRef] ?? []).includes(key)) return state;
    const taken = new Set(Object.entries(state.confirmed).filter(([ref]) => ref !== action.receiptRef).flatMap(([, value]) => value.split("+")));
    if (action.ids.some((id) => taken.has(String(id)))) return state;
    return { ...state, confirmed: { ...state.confirmed, [action.receiptRef]: key }, history: [...state.history, action] };
  }
  if (action.type === "reject") {
    if (state.confirmed[action.receiptRef] === key) return state;
    if ((state.rejected[action.receiptRef] ?? []).includes(key)) return state;
    return { ...state, rejected: { ...state.rejected, [action.receiptRef]: [...(state.rejected[action.receiptRef] ?? []), key] }, history: [...state.history, action] };
  }
  // reconsider: reopen a decision (a rejection is lifted, a confirmation is withdrawn); the candidate is ranked afresh.
  const confirmedHere = state.confirmed[action.receiptRef] === key;
  const rejectedHere = (state.rejected[action.receiptRef] ?? []).includes(key);
  if (!confirmedHere && !rejectedHere) return state;
  const confirmed = { ...state.confirmed };
  if (confirmedHere) delete confirmed[action.receiptRef];
  return { confirmed, rejected: { ...state.rejected, [action.receiptRef]: (state.rejected[action.receiptRef] ?? []).filter((item) => item !== key) }, history: [...state.history, { ...action, was: confirmedHere ? "confirmed" : "rejected" }] };
}
