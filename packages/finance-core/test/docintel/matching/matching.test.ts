import { describe, expect, it } from "vitest";
import { matchDocument, type LedgerTransaction } from "../../../src/docintel/matching";
import { assessmentFor, receiptDoc, statementDoc } from "./fixtures";

const tx = (id: string, date: string, amountMinor: number, description: string, extra: Partial<LedgerTransaction> = {}): LedgerTransaction =>
  ({ id, date, amountMinor, currency: "USD", description, ...extra });
const first = (outcome: ReturnType<typeof matchDocument>) => outcome.suggestions[0];

describe("receipt -> transaction (delegates to matchReceipt)", () => {
  const receipt = receiptDoc({ merchant: "Blue Harbor Coffee", total: 450, date: "2026-03-10" });
  it("one equal same-merchant transaction is exact", () => {
    const out = matchDocument(receipt, null, [tx("t1", "2026-03-11", -450, "BLUE HARBOR COFFEE #12"), tx("t2", "2026-03-11", -999, "OTHER SHOP")], { documentRef: "r1" });
    expect(first(out).kind).toBe("receipt_payment");
    expect(first(out).level).toBe("exact");
    expect(first(out).candidates[0].transactionIds).toEqual(["t1"]);
    expect(first(out).autoActionAuthorized).toBe(false);
    expect(out.autoActionAuthorized).toBe(false);
  });
  it("two equally fitting transactions are ambiguous, never exact", () => {
    const out = matchDocument(receipt, null, [tx("t1", "2026-03-10", -450, "BLUE HARBOR COFFEE"), tx("t2", "2026-03-11", -450, "BLUE HARBOR COFFEE")]);
    expect(first(out).level).toBe("ambiguous");
  });
  it("nothing in the ledger is none", () => {
    expect(first(matchDocument(receipt, null, [])).level).toBe("none");
  });
  it("a field that is not verified caps the level at probable", () => {
    const ledger = [tx("t1", "2026-03-11", -450, "BLUE HARBOR COFFEE")];
    expect(first(matchDocument(receipt, assessmentFor({}, "verified_candidate"), ledger)).level).toBe("exact");
    expect(first(matchDocument(receipt, assessmentFor({}, "review_required"), ledger)).level).toBe("probable");
    expect(first(matchDocument(receiptDoc({ merchant: "Blue Harbor Coffee", total: 450, date: "2026-03-10", status: "repaired" }), null, ledger)).level).toBe("probable");
  });
  it("a conflicting or insufficient amount yields no suggestion, with the reason", () => {
    const out = matchDocument(receipt, assessmentFor({}, { decision: "review_required", amount: "conflicting_evidence" }), [tx("t1", "2026-03-11", -450, "BLUE HARBOR COFFEE")], { documentRef: "r9" });
    expect(out.suggestions).toEqual([]);
    expect(out.skipped).toEqual([{ documentRef: "r9", reason: "amount_conflicting_evidence" }]);
    const insufficient = matchDocument(receipt, assessmentFor({}, { decision: "insufficient_evidence" }), []);
    expect(insufficient.skipped[0].reason).toBe("amount_insufficient_evidence");
  });
  it("unknown currency yields no match", () => {
    const out = matchDocument(receiptDoc({ merchant: "Blue Harbor Coffee", total: 450, date: "2026-03-10", currency: null }), null, [tx("t1", "2026-03-11", -450, "BLUE HARBOR COFFEE")]);
    expect(out.suggestions).toEqual([]);
    expect(out.skipped[0].reason).toBe("currency_unknown");
  });
  it("pending is at most probable, and a posted twin supersedes the pending entry", () => {
    const pending = tx("p1", "2026-03-10", -450, "BLUE HARBOR COFFEE", { pending: true });
    expect(first(matchDocument(receipt, null, [pending])).level).toBe("probable");
    const out = matchDocument(receipt, null, [pending, tx("q1", "2026-03-11", -450, "BLUE HARBOR COFFEE")]);
    expect(first(out).level).toBe("exact");
    expect(first(out).candidates.map((c) => c.transactionIds)).toEqual([["q1"]]);
    expect(first(out).reasons).toContain("pending_superseded_by_posted");
  });
});

describe("cross currency", () => {
  const receipt = receiptDoc({ merchant: "Blue Harbor Coffee", total: 4000, date: "2026-03-10", currency: "EUR" });
  it("the same amount in another currency is none with the stated reason", () => {
    const out = matchDocument(receipt, null, [tx("t1", "2026-03-11", -4000, "BLUE HARBOR COFFEE")]);
    expect(first(out).level).toBe("none");
    expect(first(out).reasons).toContain("currency_differs_no_printed_conversion");
  });
  it("a ledger transaction carrying the foreign amount matches, at most probable", () => {
    const out = matchDocument(receipt, null, [tx("t1", "2026-03-11", -4312, "BLUE HARBOR COFFEE", { foreignAmountMinor: 4000, foreignCurrency: "EUR" })]);
    expect(first(out).level).toBe("probable");
    expect(first(out).candidates[0].via_foreign_amount).toBe(true);
  });
  it("a document that prints both amounts matches, and no rate is computed", () => {
    const ledger = [tx("t1", "2026-03-11", -4312, "BLUE HARBOR COFFEE")];
    const out = matchDocument(receipt, null, ledger, { documentRef: "r1", printedConversions: [{ documentRef: "r1", amountMinor: 4000, currency: "EUR", settlementAmountMinor: 4312, settlementCurrency: "USD" }] });
    expect(first(out).level).toBe("probable");
    // A different settlement amount than printed does not match.
    const wrong = matchDocument(receipt, null, [tx("t1", "2026-03-11", -4400, "BLUE HARBOR COFFEE")], { documentRef: "r1", printedConversions: [{ documentRef: "r1", amountMinor: 4000, currency: "EUR", settlementAmountMinor: 4312, settlementCurrency: "USD" }] });
    expect(first(wrong).level).toBe("none");
  });
});

describe("invoice -> payments", () => {
  const invoice = (total = 30000) => receiptDoc({ docType: "invoice", merchant: "Northwind Utilities", total, date: "2026-04-01", dueDate: "2026-04-20" });
  it("one payment is exact", () => {
    const out = matchDocument(invoice(), null, [tx("a", "2026-04-05", -30000, "NORTHWIND UTILITIES")]);
    expect(first(out).kind).toBe("invoice_payment");
    expect(first(out).level).toBe("exact");
  });
  it("instalments that add up are probable, never exact", () => {
    const out = matchDocument(invoice(), null, [
      tx("a", "2026-04-05", -10000, "NORTHWIND UTILITIES"), tx("b", "2026-04-12", -10000, "NORTHWIND UTILITIES"), tx("c", "2026-04-19", -10000, "NORTHWIND UTILITIES"),
      tx("z", "2026-04-06", -12345, "UNRELATED"),
    ]);
    expect(first(out).level).toBe("probable");
    expect(first(out).candidates[0].transactionIds).toEqual(["a", "b", "c"]);
    expect(first(out).candidates[0].parts).toBe(3);
  });
  it("more than one fitting set is ambiguous", () => {
    const out = matchDocument(invoice(), null, [
      tx("a", "2026-04-05", -10000, "NORTHWIND UTILITIES"), tx("b", "2026-04-06", -20000, "NORTHWIND UTILITIES"), tx("c", "2026-04-09", -20000, "NORTHWIND UTILITIES"),
    ]);
    expect(first(out).level).toBe("ambiguous");
    expect(first(out).candidates.length).toBe(2);
  });
  it("respects the part cap and the candidate cap", () => {
    const five = [1, 2, 3, 4, 5].map((n) => tx(`p${n}`, "2026-04-05", -6000, "NORTHWIND UTILITIES"));
    expect(first(matchDocument(invoice(), null, five)).level).toBe("none"); // needs 5 parts
    const many = Array.from({ length: 14 }, (_, n) => tx(`m${String(n).padStart(2, "0")}`, "2026-04-05", -15000 + n, "NORTHWIND UTILITIES"));
    const out = matchDocument(invoice(30000 - 1 + 0), null, many);
    expect(first(out).level === "none" || first(out).reasons.includes("candidate_cap_reached")).toBe(true);
  });
  it("another currency is none", () => {
    const out = matchDocument(invoice(), null, [tx("a", "2026-04-05", -30000, "NORTHWIND UTILITIES", { currency: "EUR" })]);
    expect(first(out).level).toBe("none");
    expect(first(out).reasons).toContain("currency_differs_no_printed_conversion");
  });
});

describe("statement rows <-> ledger", () => {
  const row = (id: string, date: string, amount: number, description: string) => ({ id, date, amount, description });
  it("a row with one fitting entry is already_recorded", () => {
    const out = matchDocument(statementDoc([row("r1", "2026-05-02", -1250, "CORNER BAKERY")]), null, [tx("t1", "2026-05-03", -1250, "Corner Bakery")]);
    expect(first(out).kind).toBe("already_recorded");
    expect(first(out).level).toBe("exact");
  });
  it("a row with none is missing_in_ledger, level none, and never a creation", () => {
    const out = matchDocument(statementDoc([row("r1", "2026-05-02", -1250, "CORNER BAKERY")]), null, []);
    expect(first(out)).toMatchObject({ kind: "missing_in_ledger", level: "none", candidates: [], autoActionAuthorized: false });
  });
  it("identical rows are ambiguous unless descriptions separate them", () => {
    const ledger = [tx("t1", "2026-05-02", -500, "CORNER BAKERY"), tx("t2", "2026-05-02", -500, "CORNER BAKERY")];
    const same = matchDocument(statementDoc([row("r1", "2026-05-02", -500, "CORNER BAKERY"), row("r2", "2026-05-02", -500, "CORNER BAKERY")]), null, ledger);
    expect(same.suggestions.map((s) => s.level)).toEqual(["ambiguous", "ambiguous"]);
    const separated = matchDocument(
      statementDoc([row("r1", "2026-05-02", -500, "CORNER BAKERY"), row("r2", "2026-05-02", -500, "RIVER BOOKS")]), null,
      [tx("t1", "2026-05-02", -500, "Corner Bakery"), tx("t2", "2026-05-02", -500, "River Books")],
    );
    expect(separated.suggestions.map((s) => [s.documentRef, s.level, s.candidates[0].transactionIds[0]])).toEqual([["r1", "exact", "t1"], ["r2", "exact", "t2"]]);
  });
  it("counts that differ stay ambiguous", () => {
    const out = matchDocument(statementDoc([row("r1", "2026-05-02", -500, "CORNER BAKERY"), row("r2", "2026-05-02", -500, "CORNER BAKERY")]), null, [tx("t1", "2026-05-02", -500, "CORNER BAKERY")]);
    expect(out.suggestions.map((s) => [s.kind, s.level])).toEqual([["statement_row", "ambiguous"], ["statement_row", "ambiguous"]]);
  });
  it("a duplicated ledger entry is possible_duplicate and nothing is merged", () => {
    const out = matchDocument(statementDoc([row("r1", "2026-05-02", -500, "CORNER BAKERY")]), null, [tx("t1", "2026-05-02", -500, "CORNER BAKERY"), tx("t2", "2026-05-02", -500, "CORNER BAKERY")]);
    expect(first(out)).toMatchObject({ kind: "possible_duplicate", level: "ambiguous" });
    expect(first(out).candidates.map((c) => c.transactionIds[0])).toEqual(["t1", "t2"]);
  });
  it("adjacent days with the same amount are separated by date, at most probable", () => {
    const out = matchDocument(
      statementDoc([row("r1", "2026-05-02", -500, "CORNER BAKERY"), row("r2", "2026-05-03", -500, "CORNER BAKERY")]), null,
      [tx("t1", "2026-05-02", -500, "CORNER BAKERY"), tx("t2", "2026-05-03", -500, "CORNER BAKERY")],
    );
    expect(out.suggestions.map((s) => [s.level, s.candidates[0].transactionIds[0]])).toEqual([["probable", "t1"], ["probable", "t2"]]);
  });
  it("a different business with the same amount is not a match", () => {
    const out = matchDocument(statementDoc([row("r1", "2026-05-02", -500, "CORNER BAKERY")]), null, [tx("t1", "2026-05-02", -500, "Riverside Hardware")]);
    expect(first(out).kind).toBe("missing_in_ledger");
    expect(first(out).reasons).toContain("same_amount_different_description_in_ledger");
  });
  it("row currency: record currency, then the document currency, else no match", () => {
    const eur = statementDoc([{ id: "r1", date: "2026-05-02", amount: -500, description: "CORNER BAKERY", currency: "EUR" }], "USD");
    const out = matchDocument(eur, null, [tx("t1", "2026-05-02", -500, "CORNER BAKERY")]);
    expect(first(out).kind).toBe("missing_in_ledger");
    expect(first(out).reasons).toContain("currency_differs_no_printed_conversion");
    const none = matchDocument(statementDoc([row("r1", "2026-05-02", -500, "CORNER BAKERY")], null), null, [tx("t1", "2026-05-02", -500, "CORNER BAKERY")]);
    expect(none.suggestions).toEqual([]);
    expect(none.skipped).toEqual([{ documentRef: "r1", reason: "currency_unknown" }]);
  });
  it("H2: unverified rows are capped, conflicting or insufficient amounts are skipped", () => {
    const doc = statementDoc([row("r1", "2026-05-02", -500, "CORNER BAKERY"), row("r2", "2026-05-03", -700, "RIVER BOOKS"), row("r3", "2026-05-04", -900, "CAFE")]);
    const ledger = [tx("t1", "2026-05-02", -500, "CORNER BAKERY"), tx("t2", "2026-05-03", -700, "RIVER BOOKS"), tx("t3", "2026-05-04", -900, "CAFE")];
    const out = matchDocument(doc, assessmentFor({ r1: "verified_candidate", r2: "review_required", r3: { decision: "insufficient_evidence" } }), ledger);
    expect(out.suggestions.map((s) => [s.documentRef, s.level])).toEqual([["r1", "exact"], ["r2", "probable"]]);
    expect(out.skipped).toEqual([{ documentRef: "r3", reason: "amount_insufficient_evidence" }]);
  });
  it("pending ledger entries are at most probable", () => {
    const out = matchDocument(statementDoc([row("r1", "2026-05-02", -500, "CORNER BAKERY")]), null, [tx("t1", "2026-05-02", -500, "CORNER BAKERY", { pending: true })]);
    expect(first(out).level).toBe("probable");
  });
  it("a posted twin replaces the pending entry (no false duplicate)", () => {
    const out = matchDocument(statementDoc([row("r1", "2026-05-03", -500, "CORNER BAKERY")]), null, [tx("p", "2026-05-02", -500, "CORNER BAKERY", { pending: true }), tx("q", "2026-05-03", -500, "CORNER BAKERY")]);
    expect(first(out)).toMatchObject({ kind: "already_recorded", level: "exact" });
  });
  it("account scoping", () => {
    const out = matchDocument(statementDoc([row("r1", "2026-05-02", -500, "CORNER BAKERY")]), null, [tx("t1", "2026-05-02", -500, "CORNER BAKERY", { accountId: "other" })], { accountId: "mine" });
    expect(first(out).kind).toBe("missing_in_ledger");
  });
});

describe("refunds", () => {
  it("a credit that mirrors an earlier purchase is linked at most probable", () => {
    const out = matchDocument(statementDoc([{ id: "r1", date: "2026-05-20", amount: 2000, description: "RIVER BOOKS" }]), null, [
      tx("buy", "2026-05-02", -2000, "River Books"), tx("other", "2026-05-03", -2000, "Corner Bakery"), tx("rec", "2026-05-20", 2000, "River Books"),
    ]);
    const refund = out.suggestions.find((s) => s.kind === "refund");
    expect(refund).toMatchObject({ level: "probable", documentRef: "r1" });
    expect(refund?.candidates.map((c) => c.transactionIds)).toEqual([["buy"]]);
  });
  it("two equal purchases at the merchant make the refund ambiguous; an earlier-dated credit is not a refund", () => {
    const doc = statementDoc([{ id: "r1", date: "2026-05-20", amount: 2000, description: "RIVER BOOKS" }]);
    const ledger = [tx("a", "2026-05-02", -2000, "River Books"), tx("b", "2026-05-09", -2000, "River Books")];
    expect(matchDocument(doc, null, ledger).suggestions.find((s) => s.kind === "refund")?.level).toBe("ambiguous");
    const early = statementDoc([{ id: "r1", date: "2026-05-01", amount: 2000, description: "RIVER BOOKS" }]);
    expect(matchDocument(early, null, ledger).suggestions.find((s) => s.kind === "refund")).toBeUndefined();
  });
  it("a refund receipt links the original and its ledger credit", () => {
    const out = matchDocument(receiptDoc({ merchant: "River Books", total: -2000, date: "2026-05-20" }), null, [tx("buy", "2026-05-02", -2000, "River Books"), tx("rec", "2026-05-21", 2000, "River Books")]);
    expect(out.suggestions.map((s) => s.kind)).toEqual(["receipt_payment", "refund"]);
    expect(out.suggestions[0].candidates[0].transactionIds).toEqual(["rec"]);
    expect(out.suggestions[1].candidates[0].transactionIds).toEqual(["buy"]);
  });
});

describe("determinism and purity", () => {
  it("does not mutate its input and is order independent", () => {
    const doc = statementDoc([{ id: "r2", date: "2026-05-02", amount: -500, description: "CORNER BAKERY" }, { id: "r1", date: "2026-05-04", amount: -900, description: "CAFE" }]);
    const ledger = [tx("t2", "2026-05-02", -500, "CORNER BAKERY"), tx("t1", "2026-05-04", -900, "CAFE")];
    const copy = JSON.stringify(ledger);
    const a = matchDocument(doc, null, ledger);
    const b = matchDocument(doc, null, [...ledger].reverse());
    expect(JSON.stringify(ledger)).toBe(copy);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.suggestions.map((s) => s.documentRef)).toEqual(["r1", "r2"]);
  });
  it("every suggestion has autoActionAuthorized false", () => {
    const out = matchDocument(statementDoc([{ id: "r1", date: "2026-05-02", amount: -500, description: "A" }]), null, []);
    for (const suggestion of out.suggestions) expect(suggestion.autoActionAuthorized).toBe(false);
  });
});
