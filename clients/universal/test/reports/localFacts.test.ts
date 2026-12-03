// Reports 2.0 desktop fact provider over a synthetic local book (sql.js, never the owner's SQLite files).
// The same semantics as packages/reporting/fixtures/parity/basic.json: transfer, card payment, refund,
// missing FX rate, multiple tags, uncategorized, excluded, unknown balance, credit limit never a liability.
import { studio } from "@billie/reporting";
import { newStore } from "../helpers";
import { buildLocalFacts, flowOf } from "../../src/reports/localFacts";

async function book() {
  const { store, db } = await newStore();
  const L = store.ledger;
  await L.setBookCurrency("USD");
  const checking = await L.createAccount({ name: "Synthetic Checking", type: "checking", currency: "USD", openingBalanceCents: 100000, openingBalanceOn: "2025-12-31" });
  const card = await L.createAccount({ name: "Synthetic Card", type: "credit_card", currency: "USD", openingBalanceCents: 0, openingBalanceOn: "2025-12-31", creditLimitCents: 500000 });
  const euro = await L.createAccount({ name: "Synthetic Euro", type: "savings", currency: "EUR", openingBalanceCents: 10000, openingBalanceOn: "2025-12-31" });
  const ids: Record<string, number> = {};
  const add = async (name: string, input: Parameters<typeof L.createEntry>[0]) => { ids[name] = (await L.createEntry(input))[0]; };
  await add("salary", { kind: "income", amountCents: 500000, occurredOn: "2026-02-01", accountId: checking.id, category: "Salary", merchant: "Acme Corp" });
  await add("groceries", { kind: "expense", amountCents: 12000, occurredOn: "2026-02-03", accountId: card.id, category: "Groceries", merchant: "Market", tags: ["Home", "Family"] });
  await add("refund", { kind: "refund", amountCents: 2000, occurredOn: "2026-02-10", accountId: card.id, category: "Groceries", merchant: "Market", tags: ["Home"], refundOf: ids.groceries });
  await add("transfer", { kind: "transfer", amountCents: 100000, occurredOn: "2026-02-12", accountId: checking.id, toAccountId: euro.id, destinationAmountCents: 90000 });
  await add("cardPayment", { kind: "card_payment", amountCents: 10000, occurredOn: "2026-02-15", accountId: checking.id, toAccountId: card.id });
  await add("hotel", { kind: "expense", amountCents: 5000, occurredOn: "2026-02-20", accountId: euro.id, category: "Travel" });
  await add("dinner", { kind: "expense", amountCents: 8000, occurredOn: "2026-02-25", accountId: card.id, category: "Restaurants", merchant: "Bistro", tags: ["Family"] });
  await add("rent", { kind: "expense", amountCents: 15000, occurredOn: "2026-02-28", accountId: checking.id, category: "Rent", merchant: "Landlord", project: "Flat" });
  await add("unknown", { kind: "expense", amountCents: 3000, occurredOn: "2026-02-06", accountId: card.id, category: "Uncategorized" });
  await add("excluded", { kind: "expense", amountCents: 9999, occurredOn: "2026-02-05", accountId: checking.id, category: "Groceries" });
  db.run("UPDATE transactions SET excluded = 1 WHERE id = ?", [ids.excluded]);
  await add("january", { kind: "expense", amountCents: 20000, occurredOn: "2026-01-10", accountId: card.id, category: "Groceries", merchant: "Market" });
  await L.saveBudget({ period: "month", category: "Food & dining", amountCents: 20000 });
  return { store, db, ids, accounts: { checking, card, euro } };
}

describe("buildLocalFacts", () => {
  it("classifies with the ledger domain", () => {
    expect(flowOf({ kind: "income", excluded: false })).toBe("income");
    expect(flowOf({ kind: "refund", excluded: false })).toBe("expense");
    expect(flowOf({ kind: "card_payment", excluded: false })).toBe("transfer");
    expect(flowOf({ kind: "opening_balance", excluded: false })).toBe("excluded");
    expect(flowOf({ kind: "expense", excluded: true })).toBe("excluded");
  });

  it("builds facts that the shared engine reports correctly", async () => {
    const { store, ids, accounts } = await book();
    const facts = await buildLocalFacts(store, { start: "2026-01-01", end: "2026-02-28" }, { today: "2026-03-15", generatedAt: "2026-03-15T12:00:00Z" });
    expect(facts.schema).toBe("billie-report-facts/1");
    expect(facts.provider).toBe("local");
    expect(facts.currency).toBe("USD");
    const byId = new Map(facts.transactions.map((t) => [t.id, t]));
    const get = (name: string) => byId.get(String(ids[name]))!;

    expect(get("salary")).toMatchObject({ flow: "income", amount: 500000, category: ["Income", "Salary"], merchant: "Acme Corp" });
    expect(get("groceries")).toMatchObject({ flow: "expense", amount: 12000, category: ["Food & dining", "Groceries"] });
    expect(get("groceries").tags.map((t) => t.name).sort()).toEqual(["Family", "Home"]);
    expect(get("refund")).toMatchObject({ flow: "expense", amount: -2000 });
    expect(get("cardPayment")).toMatchObject({ flow: "transfer", amount: 10000 });
    expect(get("excluded")).toMatchObject({ flow: "excluded" });
    expect(get("unknown").category).toEqual([]);
    // No EUR rate exists in this book: the amount is unknown, never zero.
    expect(get("hotel")).toMatchObject({ flow: "expense", amount: null, originalAmount: -5000, originalCurrency: "EUR" });
    expect(get("rent").project?.name).toBe("Flat");
    expect(facts.quality.missingRates).toBeGreaterThanOrEqual(1);
    expect(facts.quality.earliestData).toBe("2026-01-10");

    // Balances: the card's liability is what is owed (Jan 20000 + 12000 − 2000 + 8000 + 3000 − 10000 = 31000), never its limit;
    // the EUR account cannot be valued without a rate, so it is missing, not zero.
    const card = facts.accounts!.find((a) => a.id === String(accounts.card.id))!;
    expect(card).toMatchObject({ side: "liability", balance: 31000 });
    expect(facts.accounts!.find((a) => a.id === String(accounts.euro.id))!.balance).toBeNull();
    expect(facts.balances!.map((p) => p.on)).toEqual(["2026-01-31", "2026-02-28"]);
    expect(facts.balances![1].missing).toBeGreaterThan(0);

    expect(facts.budgets?.find((l) => l.periodStart === "2026-02-01")).toMatchObject({ category: ["Food & dining"], budgeted: 20000 });

    const definition: studio.ReportDefinition = {
      schema: "billie-report/1", title: "February", period: { preset: "last_month" }, comparison: "previous_period", currency: "base", filters: [],
      blocks: [{ id: "kpis", type: "metric", metrics: ["total_income", "total_spending", "surplus"], comparison: true },
        { id: "tags", type: "table", query: { metrics: ["total_spending"], dimensions: [{ id: "tag" }] } }],
    };
    const result = await studio.runReport(definition, facts, { today: "2026-03-15" });
    const kpis = result.blocks.kpis as studio.Dataset;
    expect(kpis.totals).toMatchObject({ total_income: 500000, total_spending: 36000, surplus: 464000, total_spending__comparison: 20000 });
    expect(kpis.complete).toBe(false);
    const tags = result.blocks.tags as studio.Dataset;
    expect(tags.overlapping).toBe(true);
    expect(tags.totals.total_spending).toBe(36000);
  }, 60_000);

  it("truncates at the row limit and keeps the newest entries", async () => {
    const { store } = await book();
    const facts = await buildLocalFacts(store, { start: null, end: "2026-02-28" }, { today: "2026-03-15", generatedAt: "x", rowLimit: 3 });
    expect(facts.quality.truncated).toBe(true);
    expect(facts.transactions.map((t) => t.date)).toEqual(["2026-02-20", "2026-02-25", "2026-02-28"]);
  }, 60_000);
});
