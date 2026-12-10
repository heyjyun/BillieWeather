import { entryAmounts } from "../src/services/transactionAmounts";
import { describe, expect, it } from "vitest";
import { postAsEntered } from "../src/services/localSettlements";
import { decimalToStorageCents } from "../src/services/fxLedger";
import { webLifecycle } from "../src/services/webSync";
import type { WebData } from "../src/services/store";
import { newStore } from "./helpers";

// Local ledger semantics of docs/architecture/multi-currency-ledger.md §4 (migration 0017).
async function book() {
  const made = await newStore();
  const { store } = made;
  await store.ledger.setBookCurrency("CNY");
  const card = await store.ledger.createAccount({ name: "ZXQ Card", type: "credit_card", currency: "CNY" });
  const entry = async (amountCents: number, description: string) =>
    (await store.ledger.createEntry({ kind: "expense", amountCents, occurredOn: "2026-11-02", accountId: card.id, category: "Shopping", description }))[0];
  const balance = async () => (await store.ledger.account(card.id)).balanceCents;
  const set = (id: number, fields: Record<string, string | number | null>) =>
    store.sql.execute(`UPDATE transactions SET ${Object.keys(fields).map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, [...Object.values(fields), id]);
  const spent = async () => (await store.ledger.report("month", {}, null, "CNY")).expenseMinor;
  return { ...made, card, entry, balance, set, spent };
}

describe("multi-currency local ledger", () => {
  it("posts a confirmed foreign entry once and preserves its original currency", async () => {
    const b = await book();
    try {
      const id = await b.entry(10000, "ZXQ wallet");
      await b.set(id, { currency: "USD", original_amount: "-100.00", original_currency: "USD", bank_posting_status: "pending", settlement_status: "unsettled" });
      expect(await postAsEntered(b.store.sql, id)).toBe(true);
      expect(await postAsEntered(b.store.sql, id)).toBe(false);
      const [row] = await b.store.sql.select<{ original_amount: string; settlement_status: string }>("SELECT original_amount, settlement_status FROM transactions WHERE id=?", [id]);
      expect(row).toEqual({ original_amount: "-100.00", settlement_status: "not_required" });
      const audit = await b.store.sql.select("SELECT id FROM audit_events WHERE summary='Posted as entered' AND subject_id=?", [String(id)]);
      expect(audit).toHaveLength(1);
      const ledgers = await b.store.sql.select("SELECT id FROM account_currency_ledgers WHERE account_id=? AND currency_code='USD'", [b.card.id]);
      expect(ledgers).toHaveLength(1);
    } finally { b.db.close(); }
  });

  it("keeps a pending foreign entry out of the native balance but in spending as its estimate", async () => {
    const b = await book();
    try {
      const id = await b.entry(10000, "ZXQ USD SHOP");
      await b.set(id, { currency: "USD", original_amount: "-100.00", original_currency: "USD", bank_posting_status: "pending", settlement_status: "unsettled" });
      expect(await b.balance()).toBe(0);
      expect((await b.store.ledger.netWorth()).liabilitiesMinor).toBe(0);
      expect(await b.store.ledger.adjustBalance(b.card.id, 0, "2026-11-03")).toBeNull();
      const report = await b.store.ledger.report("month", {}, null, "USD");
      expect(report).toMatchObject({ expenseMinor: 10000, missing: 0 });
    } finally { b.db.close(); }
  });

  it("moves the balance by the settled amount once the bank settles the entry", async () => {
    const b = await book();
    try {
      const id = await b.entry(10000, "ZXQ USD SHOP");
      await b.set(id, { currency: "USD", original_amount: "-100.00", original_currency: "USD", bank_posting_status: "posted", settlement_status: "settled",
        settled_amount: "-725.00", settled_currency: "CNY", settled_on: "2026-11-04" });
      expect(await b.balance()).toBe(-72500);
      expect((await b.store.ledger.netWorth()).liabilitiesMinor).toBe(72500);
      expect(await b.spent()).toBe(72500);
      expect((await b.store.ledger.valuedNetWorth("CNY", "2026-11-05")).totals?.liabilities).toBe("725.00");
    } finally { b.db.close(); }
  });

  it("hides a statement row that became another entry's settlement evidence", async () => {
    const b = await book();
    try {
      const original = await b.entry(10000, "ZXQ USD SHOP");
      const bankRow = await b.entry(72500, "ZXQ BANK ROW");
      await b.set(original, { currency: "USD", bank_posting_status: "posted", settlement_status: "settled", settled_amount: "-725.00", settled_currency: "CNY" });
      await b.set(bankRow, { settled_into_id: original });
      expect((await b.store.transactions()).map((t) => t.id)).toEqual([original]);
      expect(await b.balance()).toBe(-72500);
      expect((await b.store.ledger.account(b.card.id)).entryCount).toBe(1);
      expect(await b.spent()).toBe(72500);
    } finally { b.db.close(); }
  });

  it("excludes cancelled rows from totals and balances", async () => {
    const b = await book();
    try {
      await b.entry(5000, "ZXQ KEPT");
      const cancelled = await b.entry(3000, "ZXQ CANCELLED");
      expect(await b.balance()).toBe(-8000);
      expect(await b.spent()).toBe(8000);
      await b.set(cancelled, { bank_posting_status: "cancelled" });
      expect(await b.balance()).toBe(-5000);
      expect(await b.spent()).toBe(5000);
    } finally { b.db.close(); }
  });

  it("converts decimal strings to the cents scale exactly, half-even", () => {
    expect(decimalToStorageCents("-725.00")).toBe(-72500);
    expect(decimalToStorageCents("1.005")).toBe(100);
    expect(decimalToStorageCents("1.015")).toBe(102);
    expect(decimalToStorageCents("-0.001")).toBe(0);
    expect(() => decimalToStorageCents("1e3")).toThrow("invalid_decimal");
  });

  it("copies the website lifecycle into the 0017 columns as exact strings, and drops values it does not know", async () => {
    const { db, store } = await newStore();
    try {
      const row = (remoteId: number, amountCents: number, lifecycle: WebData["transactions"][number]["lifecycle"]) =>
        ({ remoteId, remoteStatementId: 501, bookedOn: "2026-11-02", description: `ZXQ WEB ${remoteId}`, amountCents, category: "Shopping" as const, taxReview: false, excluded: false, lifecycle, sourceCurrency:"USD" });
      const settled = webLifecycle({ bank_posting_status: "posted", settlement_status: "settled", reconciliation_status: "reconciled", original_amount: "-100.0",
        original_currency: "EUR", settled_amount: "-108.5", settled_currency: "USD", settled_on: "2026-11-04",settlement_allocations:[{settled_amount:"-108.50",settled_currency:"USD",original_amount:"-100.00",
          settlement_date:"2026-11-04",rate:"1.085",rate_from:"EUR",rate_source:"derived"}] })!;
      const odd = webLifecycle({ bank_posting_status: "pending", settlement_status: "unsettled", settled_amount: "1e3", settled_currency: "USD", original_amount: 12.5 });
      expect(webLifecycle({ amount: "-1.00" })).toBeUndefined();
      expect(odd).toMatchObject({ bankPostingStatus: "pending", settlementStatus: "unsettled", settledAmount: null, settledCurrency: null, originalAmount: null });
      // PWA-201: a status this build does not know is refused (null), never guessed as "posted".
      expect(webLifecycle({ bank_posting_status: "voided", settlement_status: "unsettled" })).toBeNull();
      expect(webLifecycle({ bank_posting_status: "posted", settlement_status: "written_off" })).toBeNull();
      expect(webLifecycle({ bank_posting_status: "posted", reconciliation_status: 7 })).toBeNull();
      // An absent field (an older server) keeps the documented default.
      expect(webLifecycle({ bank_posting_status: "pending" })).toMatchObject({ settlementStatus: "not_required", reconciliationStatus: "unreconciled" });
      const data: WebData = { currency: "USD", rules: [],
        statements: [{ remoteId: 501, filename: "web.csv", currency: "USD", sha256: "e".repeat(64), transactionCount: 2, closingBalanceCents: null, closingBalanceOn: null, importedAt: "2026-11-05T00:00:00Z" }],
        transactions: [row(9101, -10000, settled), row(9102, -2000, undefined)] };
      await store.applyWebData(data);
      const stored = await store.sql.select<Record<string, unknown>>("SELECT remote_id, original_amount, original_currency, bank_posting_status, settlement_status, reconciliation_status, settled_amount, settled_currency, settled_on FROM transactions ORDER BY remote_id");
      expect(stored).toEqual([
        { remote_id: 9101, original_amount: "-100.0", original_currency: "EUR", bank_posting_status: "posted", settlement_status: "settled", reconciliation_status: "reconciled", settled_amount: "-108.5", settled_currency: "USD", settled_on: "2026-11-04" },
        { remote_id: 9102, original_amount: null, original_currency: null, bank_posting_status: "posted", settlement_status: "not_required", reconciliation_status: "unreconciled", settled_amount: null, settled_currency: null, settled_on: null },
      ]);
      const [{id}]=await store.sql.select<{id:number}>("SELECT id FROM transactions WHERE remote_id=9101");
      const projection=(await entryAmounts(store.sql,id))!.resolution;
      expect(projection.confirmed?.amount).toBe("-108.50");
      expect(projection.effective_rate?.rate).toBe("1.085");
      // The settled row moves its account by the settled amount, not the recorded one.
      const [account] = (await store.ledger.accounts()).filter((a) => a.entryCount > 0);
      expect(account.balanceCents).toBe(-10850 - 2000);
      const evidence=webLifecycle({bank_posting_status:"posted",settlement_status:"not_required",settled_into_id:9101})!;
      await store.applyWebData({...data,transactions:[data.transactions[0],row(9102,-2000,evidence)]});
      expect((await store.transactions()).map(t=>t.description)).toEqual(["ZXQ WEB 9101"]);
      await store.applyWebData({...data,transactions:[row(9102,-2000,evidence)]});
      expect((await store.transactions()).map(t=>t.description)).toEqual(["ZXQ WEB 9102"]);
    } finally { db.close(); }
  });
});
