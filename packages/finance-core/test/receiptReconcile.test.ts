// B6: ranked receipt -> transaction candidates with reasons, scope isolation, and the in-session decision log. Synthetic data.
import { EMPTY_RECONCILE_STATE, candidateInScope, rankReceiptCandidates, decideReconciliation, type ReconcileCandidate, type ReconcileScope, type ReconcileState } from "../src/receipt/reconcile";
import type { ReceiptForMatch } from "../src/receipt/match";

const receipt: ReceiptForMatch = { amountMinor: 450, direction: "purchase", currency: "USD", date: "2026-03-04", merchant: "Cafe Example", confident: true };
const tx = (id: number, over: Partial<ReconcileCandidate> = {}): ReconcileCandidate => ({
  id, amountMinor: -450, currency: "USD", date: "2026-03-05", description: "CAFE EXAMPLE 1234", kind: "expense", ownerId: "u1", accountId: "a1", ...over,
});
const scope: ReconcileScope = { userId: "u1", accountIds: ["a1", "a2"] };
const codes = (result: ReturnType<typeof rankReceiptCandidates>, index = 0) => result.candidates[index].reasons.map((reason) => reason.code);

describe("scope: same user and account set only", () => {
  it("never ranks another user's transaction, even a perfect match", () => {
    const result = rankReceiptCandidates("r1", receipt, [tx(1, { ownerId: "u2" }), tx(2, { ownerId: null }), tx(3, { ownerId: undefined })], scope);
    expect(result.candidates).toEqual([]);
    expect(result.outOfScope).toBe(3);
    expect(result.suggestedPick).toBeNull();
  });
  it("never ranks a transaction of an account outside the set, and fails closed on a missing account", () => {
    const result = rankReceiptCandidates("r1", receipt, [tx(1, { accountId: "other" }), tx(2, { accountId: null })], scope);
    expect(result.candidates).toEqual([]);
    expect(candidateInScope(tx(2, { accountId: null }), { ...scope, allowUnassigned: true })).toBe(true);
  });
  it("ranks the in-scope one and only that one among mixed candidates", () => {
    const result = rankReceiptCandidates("r1", receipt, [tx(1, { ownerId: "u2" }), tx(2, { accountId: "zz" }), tx(3)], scope);
    expect(result.candidates.map((c) => c.ids)).toEqual([[3]]);
    expect(result.outOfScope).toBe(2);
    expect(JSON.stringify(result)).not.toMatch(/"id":\s*[12]\b/);
  });
  it("a scope without a user does not filter by owner (single-user local storage) but still filters by account", () => {
    expect(rankReceiptCandidates("r1", receipt, [tx(1, { ownerId: undefined })], { accountIds: ["a1"] }).candidates).toHaveLength(1);
    expect(rankReceiptCandidates("r1", receipt, [tx(1, { accountId: "b" })], { accountIds: ["a1"] }).candidates).toHaveLength(0);
  });
});

describe("ranking and reasons", () => {
  it("lists amount, currency, date distance, merchant, account and direction reasons for a single clear match", () => {
    const result = rankReceiptCandidates("r1", receipt, [tx(1)], scope);
    expect(result.candidates[0]).toMatchObject({ rank: 1, level: "exact", ambiguous: false, state: "suggested" });
    expect(codes(result)).toEqual(expect.arrayContaining(["amount_equal", "currency_same", "posted_after", "merchant_same", "account_in_scope", "purchase_matches_debit"]));
    expect(result.candidates[0].reasons.find((r) => r.kind === "date")?.params).toEqual({ days: 1 });
    expect(result.suggestedPick).toEqual([1]);
    expect(result.autoActionAuthorized).toBe(false);
  });
  it("two equally plausible transactions are ambiguous and nothing is suggested for acceptance", () => {
    const result = rankReceiptCandidates("r1", receipt, [tx(1), tx(2)], scope);
    expect(result.candidates.every((c) => c.ambiguous)).toBe(true);
    expect(result.suggestedPick).toBeNull();
    expect(codes(result)).toContain("other_candidates_similar");
  });
  it("a refund is matched against credits, not debits", () => {
    const refund: ReceiptForMatch = { ...receipt, direction: "refund" };
    expect(rankReceiptCandidates("r1", refund, [tx(1)], scope).candidates).toEqual([]);
    const credit = rankReceiptCandidates("r1", refund, [tx(2, { amountMinor: 450, kind: "refund" })], scope);
    expect(codes(credit)).toContain("refund_matches_credit");
  });
  it("a different currency is shown as such and capped to ambiguous", () => {
    const result = rankReceiptCandidates("r1", receipt, [tx(1, { currency: "EUR" })], scope);
    expect(result.candidates[0].ambiguous).toBe(true);
    expect(codes(result)).toContain("currency_differs");
    expect(result.suggestedPick).toBeNull();
  });
  it("an existing confirmed link is listed as blocked, never offered, and flags a look-alike as a possible duplicate", () => {
    const result = rankReceiptCandidates("r2", receipt, [tx(1, { linkedReceiptRef: "r1" }), tx(2)], scope);
    expect(result.blocked).toEqual([{ id: 1, reason: "already_linked_to_another_receipt", linkedReceiptRef: "r1" }]);
    expect(result.candidates.map((c) => c.ids)).toEqual([[2]]);
    expect(result.candidates[0].duplicateOf).toEqual([1]);
    expect(codes(result)).toContain("lookalike_already_linked");
    expect(result.suggestedPick).toBeNull();
  });
  it("a transaction with no plausible receipt, wrong amount or far date is not a candidate", () => {
    expect(rankReceiptCandidates("r1", receipt, [tx(1, { amountMinor: -999 }), tx(2, { date: "2026-04-30" })], scope).candidates).toEqual([]);
  });
});

describe("decisions: confirm, reject, undo, reconsider (in session)", () => {
  const run = (...actions: Parameters<typeof decideReconciliation>[1][]): ReconcileState => actions.reduce(decideReconciliation, EMPTY_RECONCILE_STATE);
  it("nothing is confirmed by ranking: the state stays empty", () => {
    rankReceiptCandidates("r1", receipt, [tx(1)], scope);
    expect(EMPTY_RECONCILE_STATE.confirmed).toEqual({});
  });
  it("confirm marks the candidate, undo takes it back", () => {
    const confirmed = run({ type: "confirm", receiptRef: "r1", ids: [1] });
    expect(rankReceiptCandidates("r1", receipt, [tx(1)], scope, confirmed).candidates[0].state).toBe("confirmed");
    expect(run({ type: "confirm", receiptRef: "r1", ids: [1] }, { type: "undo" }).confirmed).toEqual({});
  });
  it("reject sinks the candidate below open ones and it is not suggested; undo and reconsider restore it", () => {
    const rejected = run({ type: "reject", receiptRef: "r1", ids: [1] });
    const result = rankReceiptCandidates("r1", receipt, [tx(1), tx(2, { description: "CAFE EXAMPLE" })], scope, rejected);
    expect(result.candidates.map((c) => [c.ids[0], c.state])).toEqual(expect.arrayContaining([[1, "rejected"]]));
    expect(result.candidates[result.candidates.length - 1].ids).toEqual([1]);
    expect(result.suggestedPick).toBeNull();
    expect(run({ type: "reject", receiptRef: "r1", ids: [1] }, { type: "undo" }).rejected["r1"]).toEqual([]);
    expect(run({ type: "reject", receiptRef: "r1", ids: [1] }, { type: "reconsider", receiptRef: "r1", ids: [1] }).rejected["r1"]).toEqual([]);
  });
  it("a rejected pair cannot be confirmed until reconsidered", () => {
    const rejected = run({ type: "reject", receiptRef: "r1", ids: [1] });
    expect(decideReconciliation(rejected, { type: "confirm", receiptRef: "r1", ids: [1] })).toBe(rejected);
    expect(decideReconciliation(decideReconciliation(rejected, { type: "reconsider", receiptRef: "r1", ids: [1] }), { type: "confirm", receiptRef: "r1", ids: [1] }).confirmed["r1"]).toBe("1");
  });
  it("reconsider withdraws a confirmation, and undoing that restores it", () => {
    const state = run({ type: "confirm", receiptRef: "r1", ids: [1] }, { type: "reconsider", receiptRef: "r1", ids: [1] });
    expect(state.confirmed).toEqual({});
    expect(decideReconciliation(state, { type: "undo" }).confirmed).toEqual({ r1: "1" });
  });
  it("one transaction cannot be confirmed for two receipts; a second confirm for the same receipt is refused", () => {
    const first = run({ type: "confirm", receiptRef: "r1", ids: [1] });
    expect(decideReconciliation(first, { type: "confirm", receiptRef: "r2", ids: [1] })).toBe(first);
    expect(decideReconciliation(first, { type: "confirm", receiptRef: "r1", ids: [2] })).toBe(first);
    const blocked = rankReceiptCandidates("r2", receipt, [tx(1)], scope, first);
    expect(blocked.candidates).toEqual([]);
    expect(blocked.blocked[0]).toMatchObject({ id: 1, reason: "already_linked_to_another_receipt", linkedReceiptRef: "r1" });
  });
  it("undo on an empty log is a no-op", () => { expect(decideReconciliation(EMPTY_RECONCILE_STATE, { type: "undo" })).toBe(EMPTY_RECONCILE_STATE); });
});
