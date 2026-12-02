// @vitest-environment jsdom
// Transaction amounts on this device (docs/architecture/multi-currency-ledger.md §7): original amount, bank settlement,
// Pending / Posted / Partially settled, "≈" converted display amount and the settlement rate with its source.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { FxSnapshot } from "@billie/finance-core";
import { AmountDetails, TransactionAmounts } from "../src/components/TransactionAmounts";
import { FxCache, fxSnapshotId } from "../src/services/fxCache";
import { entryAmounts, entryStatus, unpostedEntries } from "../src/services/transactionAmounts";
import { newStore } from "./helpers";

afterEach(cleanup);
const today = "2026-11-30";

async function book() {
  const made = await newStore();
  const { store } = made;
  await store.ledger.setBookCurrency("CNY");
  const card = await store.ledger.createAccount({ name: "CMB Credit", type: "credit_card", currency: "CNY" });
  const [id] = await store.ledger.createEntry({ kind: "expense", amountCents: 10_000, occurredOn: "2026-11-20", accountId: card.id, category: "Shopping", description: "AMAZON" });
  const set = (fields: Record<string, string | number | null>) =>
    store.sql.execute(`UPDATE transactions SET ${Object.keys(fields).map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, [...Object.values(fields), id]);
  const sheet: FxSnapshot = { id: "", base: "USD", provider: "Fixture", effective_on: "2026-11-29", rates: { USD: "1", CNY: "7.2" }, observed_on: {},
    fetched_at: "2026-11-29T22:00:00Z", published_at: null, rate_type: "daily_reference" };
  sheet.id = await fxSnapshotId(sheet);
  await new FxCache(store.sql).save(sheet, sheet.fetched_at);
  return { ...made, card, id, set, sheet };
}

async function settle(b: Awaited<ReturnType<typeof book>>, amount: string, original: string | null, final: boolean) {
  const now = new Date().toISOString();
  await b.store.sql.execute(`INSERT INTO settlements(uuid,account_id,settled_amount,settled_currency,settlement_date,effective_fx_rate,rate_from_currency,rate_source,fingerprint,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [`s-${amount}`, b.card.id, amount, "CNY", "2026-11-23", final ? "7.25" : null, final ? "USD" : null, final ? "derived" : "none", amount.replace(/\D/g, "").padEnd(64, "0"), now, now]);
  const [s] = await b.store.sql.select<{ id: number }>("SELECT id FROM settlements WHERE uuid=?", [`s-${amount}`]);
  await b.store.sql.execute("INSERT INTO settlement_allocations(settlement_id,transaction_id,settled_amount,original_amount,created_at,updated_at) VALUES (?,?,?,?,?,?)", [s.id, b.id, amount, original, now, now]);
}

describe("transaction amount details", () => {
  it("names one status chip per lifecycle", () => {
    expect(entryStatus("pending", "unsettled")).toBe("pending");
    expect(entryStatus("pending", "not_required")).toBe("pending");
    expect(entryStatus("posted", "partially_settled")).toBe("partially_settled");
    expect(entryStatus("posted", "settled")).toBe("posted");
    expect(entryStatus("cancelled", "unsettled")).toBe("cancelled");
  });

  it("a pending foreign purchase: original amount, Pending, ≈ converted estimate, no settlement; listed as pending", async () => {
    const b = await book();
    try {
      await b.set({ currency: "USD", original_amount: "-100.00", original_currency: "USD", bank_posting_status: "pending", settlement_status: "unsettled" });
      render(<TransactionAmounts db={b.store.sql} id={b.id} locale="en" fallbackCurrency="CNY" today={today} />);
      await waitFor(() => expect(screen.getByTestId("original-amount")).toBeTruthy());
      expect(screen.getByTestId("original-amount").textContent).toBe("-$100.00 USD");
      expect(document.querySelector("[data-entry-status]")!.textContent).toBe("Pending");
      expect(screen.queryByTestId("bank-settlement")).toBeNull();
      expect(screen.getByTestId("converted-amount").textContent).toBe("≈ -CN¥720.00");
      expect((await unpostedEntries(b.store.sql)).get(b.id)).toBe("pending");
    } finally { b.db.close(); }
  });

  it("a settled purchase: bank settlement with its date, Posted and the effective rate", async () => {
    const b = await book();
    try {
      await b.set({ currency: "USD", original_amount: "-100.00", original_currency: "USD", bank_posting_status: "posted", settlement_status: "settled",
        settled_amount: "-725.00", settled_currency: "CNY", settled_on: "2026-11-23" });
      await settle(b, "-725.00", "-100.00", true);
      const amounts = (await entryAmounts(b.store.sql, b.id))!;
      render(<AmountDetails amounts={amounts} locale="en" displayCurrency="CNY" sheet={b.sheet} today={today} />);
      expect(document.querySelector("[data-entry-status]")!.textContent).toBe("Posted");
      expect(screen.getByTestId("bank-settlement").textContent).toBe("-CN¥725.00 CNY · Nov 23, 2026");
      expect(screen.getByText("Effective rate")).toBeTruthy();
      expect(screen.getByTestId("settlement-rate").textContent).toBe("1 USD = 7.25 CNY");
      expect(screen.queryByTestId("converted-amount")).toBeNull();
      expect((await unpostedEntries(b.store.sql)).has(b.id)).toBe(false);
    } finally { b.db.close(); }
  });

  it("a partial settlement: Partially settled with the remaining estimate, in Japanese", async () => {
    const b = await book();
    try {
      await b.set({ currency: "USD", original_amount: "-100.00", original_currency: "USD", bank_posting_status: "posted", settlement_status: "partially_settled",
        settled_amount: "-362.50", settled_currency: "CNY", settled_on: "2026-11-23" });
      await settle(b, "-362.50", "-50.00", false);
      const amounts = (await entryAmounts(b.store.sql, b.id))!;
      render(<AmountDetails amounts={amounts} locale="ja" displayCurrency="CNY" sheet={b.sheet} today={today} />);
      expect(document.querySelector("[data-entry-status]")!.textContent).toBe("一部決済");
      expect(screen.getByTestId("estimated-amount").textContent).toContain("50.00");
      expect(screen.getByTestId("converted-amount").textContent).toMatch(/^≈ /);
      expect(screen.getByText("銀行決済")).toBeTruthy();
    } finally { b.db.close(); }
  });
});
