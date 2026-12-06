// Core flow on an isolated in-memory ledger (sql.js, the real migrations, foreign keys on, synthetic data only):
// create a transaction -> change a budget -> undo the budget change -> generate a report.
// This is the headless stand-in for the manual checks the desktop runtime test could not drive.
import initSqlJs from "sql.js";
import { studio } from "@billie/reporting";
import { migrate } from "./helpers";
import { recordedStore } from "../src/services/history/recorded";
import { FinanceStore } from "../src/services/store";
import { sqljsDriver } from "../src/services/sqljsDriver";
import { buildLocalFacts } from "../src/reports/localFacts";

it("creates a transaction, changes and undoes a budget, then reports over the result", async () => {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  migrate(db);
  db.run("PRAGMA foreign_keys = ON");
  const store = recordedStore(new FinanceStore(sqljsDriver(db)));
  const L = store.ledger;
  await L.setBookCurrency("USD");
  const checking = await L.createAccount({ name: "Synthetic Checking", type: "checking", currency: "USD", openingBalanceCents: 100000, openingBalanceOn: "2026-02-01" });

  // 1. Create transactions.
  await L.createEntry({ kind: "income", amountCents: 300000, occurredOn: "2026-03-01", accountId: checking.id, category: "Salary", merchant: "Acme" });
  const [groceries] = await L.createEntry({ kind: "expense", amountCents: 12000, occurredOn: "2026-03-05", accountId: checking.id, category: "Groceries", merchant: "Market" });
  expect((await L.entry(groceries)).amountCents).toBe(-12000);

  // 2. Change a budget, then undo that change.
  await L.saveBudget({ period: "month", category: "Food & dining", amountCents: 20000 });
  const [created] = await L.budgets("2026-03-15");
  expect(created.amountCents).toBe(20000);
  expect(created.status.level).not.toBe("over");
  await L.saveBudget({ id: created.id, period: "month", category: "Food & dining", amountCents: 5000 });
  expect((await L.budgets("2026-03-15"))[0]).toMatchObject({ amountCents: 5000, status: { level: "over", spentMinor: 12000 } });
  const undo = (await store.history.state()).undo!;
  expect(await store.history.step("undo", undo.id)).toBe("done");
  expect((await L.budgets("2026-03-15"))[0]).toMatchObject({ amountCents: 20000 });

  // 3. Report over the same ledger.
  const facts = await buildLocalFacts(store, { start: "2026-03-01", end: "2026-03-31" }, { today: "2026-04-02", generatedAt: "2026-04-02T00:00:00Z" });
  expect(facts.budgets?.find((line) => line.periodStart === "2026-03-01")).toMatchObject({ budgeted: 20000 });
  const definition: studio.ReportDefinition = {
    schema: "billie-report/1", title: "March", period: { preset: "last_month" }, comparison: "none", currency: "base", filters: [],
    blocks: [{ id: "kpis", type: "metric", metrics: ["total_income", "total_spending", "surplus"] }],
  };
  const result = await studio.runReport(definition, facts, { today: "2026-04-02" });
  expect((result.blocks.kpis as studio.Dataset).totals).toMatchObject({ total_income: 300000, total_spending: 12000, surplus: 288000 });
}, 60_000);
