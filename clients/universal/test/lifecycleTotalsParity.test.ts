// PWA-024 / A04a-03: the device's Overview flow, Overview spending, AI context and command totals count an entry
// the way Reports (FinanceLedger#ledgerEntries) and Rails (Finance::Transaction.included, Amounts::Sql BASIS_AMOUNT
// and currency) do: a settled entry at its settled amount in its settled currency, a cancelled entry never, and a
// settled_into evidence row not at all. Synthetic data only.
import { describe, expect, it } from "vitest";
import { countedCurrencyLookup, localSources } from "../src/overview/local";
import { buildFinancialSummary } from "../src/services/ai/context";
import { createHandlers } from "../src/commands/handlers";
import { newStore } from "./helpers";

const FROM = "2026-11-01", TO = "2026-11-30";

// Lifecycle cases in a CNY book with one CNY card. Expected totals follow the Rails rules:
//   CNY expense = 50.00 (plain) + 725.00 (USD entry settled into CNY) = 775.00; CNY income = 200.00
//   cancelled 30.00 and the 725.00 evidence row merged into the settled entry never count;
//   the pending USD entry counts at its 20.00 USD estimate, in USD only.
async function book() {
  const made = await newStore();
  const { store } = made;
  await store.ledger.setBookCurrency("CNY");
  const card = await store.ledger.createAccount({ name: "ZXQ Card", type: "credit_card", currency: "CNY" });
  const entry = async (kind: "expense" | "income", amountCents: number, description: string, occurredOn = "2026-11-02") =>
    (await store.ledger.createEntry({ kind, amountCents, occurredOn, accountId: card.id, category: kind === "income" ? "Income" : "Shopping", description }))[0];
  const set = (id: number, fields: Record<string, string | number | null>) =>
    store.sql.execute(`UPDATE transactions SET ${Object.keys(fields).map((k) => `${k} = ?`).join(", ")} WHERE id = ?`, [...Object.values(fields), id]);

  await entry("expense", 5000, "ZXQ plain");
  const settled = await entry("expense", 10000, "ZXQ USD SHOP", "2026-11-03");
  await set(settled, { currency: "USD", original_amount: "-100.00", original_currency: "USD", bank_posting_status: "posted", settlement_status: "settled",
    settled_amount: "-725.00", settled_currency: "CNY", settled_on: "2026-11-04" });
  const evidence = await entry("expense", 72500, "ZXQ USD SHOP posted", "2026-11-04");
  await set(evidence, { settled_into_id: settled });
  const cancelled = await entry("expense", 3000, "ZXQ cancelled", "2026-11-05");
  await set(cancelled, { bank_posting_status: "cancelled" });
  await entry("income", 20000, "ZXQ refund of salary", "2026-11-06");
  const pending = await entry("expense", 2000, "ZXQ USD pending", "2026-11-07");
  await set(pending, { currency: "USD", original_amount: "-20.00", original_currency: "USD", bank_posting_status: "pending", settlement_status: "unsettled" });

  const finance = { transactions: await store.transactions(), statements: await store.statements(), accounts: await store.ledger.accounts({ includeArchived: true }),
    currency: "CNY", categoryTree: { ancestors: () => [] }, store };
  return { ...made, finance };
}

describe("lifecycle totals parity (PWA-024)", () => {
  it("Overview flow and spending, AI context, commands and Reports agree on settled, cancelled and evidence rows", async () => {
    const b = await book();
    try {
      const overview = (currency: string) =>
        localSources(b.finance as never, { account: "", currency, period: { startDate: FROM, endDate: TO } } as never, "2026-12-10", (n) => n);

      const days = await overview("CNY").flow();
      const flow = days.reduce((sum, d) => ({ income: sum.income + d.income, expenses: sum.expenses + d.expenses }), { income: 0, expenses: 0 });
      expect(flow).toEqual({ income: 20000, expenses: 77500 });
      const spending = (await overview("CNY").spending()).reduce((sum, c) => sum + c.amount, 0);
      expect(spending).toBe(77500);
      const recent = await overview("CNY").recent();
      expect(recent.find((r) => r.name === "ZXQ USD SHOP")?.amount).toBe(-72500);

      // The pending foreign entry counts at its estimate in its own currency, never in CNY.
      const usd = await overview("USD").flow();
      expect(usd.reduce((sum, d) => sum + d.expenses, 0)).toBe(2000);

      const summary = buildFinancialSummary({ transactions: b.finance.transactions, currency: "CNY", today: "2026-11-30", months: 1,
        currencyOf: countedCurrencyLookup(b.finance.accounts, b.finance.statements, "CNY") });
      expect(summary.months).toEqual([expect.objectContaining({ month: "2026-11", incomeMinor: 20000, spendingMinor: 77500 })]);

      const handlers = createHandlers({ data: () => ({ transactions: b.finance.transactions, currency: "CNY", categoryTree: null }) } as never);
      const period = { period: { start: FROM, end: TO } } as never;
      expect((await handlers["finance.spending"].execute(undefined as never, period, undefined as never)).data).toEqual({ totalCents: 77500, count: 2 });
      expect((await handlers["finance.income"].execute(undefined as never, period, undefined as never)).data).toEqual({ totalCents: 20000, count: 1 });

      // Reports (ledgerEntries): the same CNY totals; the pending USD estimate has no rate here, so it is reported missing.
      const report = await b.finance.store.ledger.report("month", { from: FROM, to: TO }, null, "CNY");
      expect(report).toMatchObject({ missing: 1, incomeMinor: flow.income, expenseMinor: flow.expenses });
    } finally { b.db.close(); }
  });
});
