// Reports 2.0 — financial data integrity (owner spec §19) over the parity fixture: every rule is checked
// against the engine's own output, and the figures are reconciled across report totals, chart rows,
// exports (CSV/JSON) and drill-down contributors.
import basic from "../../fixtures/parity/basic.json";
import { runQuery, runReport, fxDisclosure, type Dataset, type ReportDefinition, type ReportFacts, type FactTransaction } from "../../src/studio";
import { exportBlock, parseCsv } from "../../src/export";

const facts = basic.facts as unknown as ReportFacts;
const definition = basic.definition as unknown as ReportDefinition;
const FEB = { start: "2026-02-01", end: "2026-02-28" };
const JAN = { start: "2026-01-01", end: "2026-01-31" };
const col = (data: Dataset, key: string) => data.columns.findIndex((c) => c.key === key);
const byId = new Map(facts.transactions.map((t) => [t.id, t]));
const sumOf = (ids: string[], keep: (t: FactTransaction) => boolean = () => true) =>
  ids.map((id) => byId.get(id)!).filter((t) => keep(t) && t.amount !== null).reduce((s, t) => s + (t.amount as number), 0);

describe("Reports 2.0 integrity (§19)", () => {
  it("transfers and credit-card payments are never income, spending or cash flow", () => {
    const transfers = facts.transactions.filter((t) => t.flow === "transfer").map((t) => t.id);
    expect(transfers).toEqual(["t4", "t5"]); // t5 is the card payment
    const data = runQuery({ metrics: ["total_income", "total_spending", "cash_inflows", "cash_outflows", "transaction_count"], dimensions: [{ id: "transaction_type" }] }, facts, FEB, null);
    expect(data.rows.map((row) => row[1])).not.toContain("transfer");
    expect(data.contributors!.flat()).not.toEqual(expect.arrayContaining(["t4"]));
    expect(data.contributors!.flat()).not.toContain("t5");
    // Even an explicit filter on transfers yields no income, spending or flows.
    const only = runQuery({ metrics: ["total_income", "total_spending", "cash_inflows", "cash_outflows", "transaction_count"], dimensions: [], filters: [{ dimension: "transaction_type", op: "in", values: ["transfer"] }] }, facts, FEB, null);
    expect(only.totals).toEqual({ total_income: 0, total_spending: 0, cash_inflows: 0, cash_outflows: 0, transaction_count: 0 });
  });

  it("refunds net within their category (and appear as inflows, not as income)", () => {
    const data = runQuery({ metrics: ["total_spending"], dimensions: [{ id: "category", level: 2 }] }, facts, FEB, null);
    const groceries = data.rows.find((row) => row[1] === "Food › Groceries")!;
    expect(groceries[2]).toBe(12000 - 2000);
    const kpi = runQuery({ metrics: ["total_income", "cash_inflows", "cash_outflows", "net_cash_flow", "surplus"], dimensions: [] }, facts, FEB, null);
    expect(kpi.totals.total_income).toBe(500000);
    expect(kpi.totals.cash_inflows).toBe(502000);
    expect(kpi.totals.net_cash_flow).toBe(kpi.totals.surplus);
  });

  it("a credit limit is never a liability; liabilities are the amount owed", () => {
    const data = runQuery({ metrics: ["liabilities"], dimensions: [{ id: "account" }] }, facts, { start: "2026-02-01", end: facts.coverage.end }, null);
    // Asset accounts owe nothing (0); the card owes 400.00; nothing else (a limit, an unknown asset) is a liability.
    expect(Object.fromEntries(data.rows.map((row) => [row[1], row[2]]))).toEqual({ "acc-card": 40000, "acc-checking": 0, "acc-eur": 0 });
    expect(data.totals.liabilities).toBe(40000);
  });

  it("a missing balance or rate is never zero", () => {
    const spend = runQuery({ metrics: ["total_spending"], dimensions: [{ id: "category" }] }, facts, FEB, null);
    expect(spend.rows.find((row) => row[1] === "Travel")![2]).toBeNull();
    expect(spend.complete).toBe(false);
    const onlyUnknown = runQuery({ metrics: ["total_spending"], dimensions: [], filters: [{ dimension: "currency", op: "in", values: ["EUR"] }] }, facts, FEB, null);
    expect(onlyUnknown.totals.total_spending).toBeNull();
    const balances = runQuery({ metrics: ["assets"], dimensions: [{ id: "account" }] }, facts, { start: "2026-02-01", end: facts.coverage.end }, null);
    expect(balances.rows.find((row) => row[1] === "acc-eur")![2]).toBeNull();
    expect(balances.totals.assets).toBe(1000000);
    expect(balances.complete).toBe(false);
  });

  it("historical vs current FX is disclosed", async () => {
    expect(fxDisclosure(facts, FEB)).toEqual(["fx_entries_at_entry_date", "fx_balances_at_as_of_date"]);
    expect(fxDisclosure(facts, JAN)).toEqual(["fx_balances_at_as_of_date"]); // no foreign entry in January
    const withRates = { ...facts, exchangeRates: [{ from: "EUR", to: "USD", rate: "1.08", on: "2026-02-28", source: "Fixture" }] };
    expect(fxDisclosure(withRates, FEB)).toContain("fx_rates_listed_as_of_end");
    const report = await runReport(definition, facts, { today: basic.today });
    expect(report.quality.notes).toEqual(expect.arrayContaining(["fx_entries_at_entry_date", "fx_balances_at_as_of_date"]));
    const usdOnly = { ...facts, transactions: facts.transactions.filter((t) => t.originalCurrency === "USD"), accounts: facts.accounts!.filter((a) => a.originalCurrency === "USD") };
    expect(fxDisclosure(usdOnly, FEB)).toEqual([]);
  });

  it("tags never double-count totals", () => {
    const data = runQuery({ metrics: ["total_spending", "transaction_count"], dimensions: [{ id: "tag" }] }, facts, FEB, null);
    expect(data.overlapping).toBe(true);
    const plain = runQuery({ metrics: ["total_spending", "transaction_count"], dimensions: [] }, facts, FEB, null);
    expect(data.totals).toEqual(plain.totals);
    expect(new Set(data.contributors!.flat()).size).toBeLessThan(data.contributors!.flat().length); // t2 is in two tag rows
  });

  it("balance metrics are point-in-time, never summed over the period", () => {
    const monthly = runQuery({ metrics: ["net_worth"], dimensions: [{ id: "date", granularity: "month" }] }, facts, { start: "2026-01-01", end: "2026-02-28" }, null);
    const quarter = runQuery({ metrics: ["net_worth"], dimensions: [{ id: "date", granularity: "quarter" }] }, facts, { start: "2026-01-01", end: "2026-02-28" }, null);
    expect(monthly.rows.map((row) => row[2])).toEqual([950000, 960000]);
    expect(quarter.rows.map((row) => row[2])).toEqual([960000]); // the last point in the bucket, not 950000 + 960000
    const jan = runQuery({ metrics: ["net_worth"], dimensions: [] }, facts, JAN, null);
    expect(jan.totals.net_worth).toBe(950000);
  });

  it("report totals = chart rows = drill-down contributors = CSV and JSON exports", async () => {
    const report = await runReport(definition, facts, { today: basic.today });
    const table = report.blocks.by_category as Dataset;
    const values = table.rows.map((row) => row[col(table, "total_spending")]);
    // Chart rows add up to the total (single-valued dimension) and each row equals its contributors.
    expect(values.reduce((s: number, v) => s + ((v as number | null) ?? 0), 0)).toBe(table.totals.total_spending);
    table.rows.forEach((row, i) => {
      const value = row[col(table, "total_spending")];
      const ids = table.contributors![i];
      if (value === null) expect(ids.every((id) => byId.get(id)!.amount === null)).toBe(true);
      else expect(sumOf(ids)).toBe(value);
    });
    // KPI drill-down lists only the entries its metric uses.
    const income = runQuery({ metrics: ["total_income"], dimensions: [] }, facts, FEB, null);
    expect(income.contributors).toEqual([["t1"]]);
    expect(sumOf(income.contributors![0])).toBe(income.totals.total_income);
    // CSV: the same numbers in major units, unknown as —.
    const csv = await exportBlock("csv", { definition, result: report, locale: "en", options: {}, blockId: "by_category", generatedAt: "2026-03-15T12:00:00Z" });
    const rows = parseCsv(new TextDecoder().decode(csv.bytes));
    const at = rows[0].indexOf("Spending");
    expect(at).toBeGreaterThan(0);
    const money = rows.slice(1).map((r) => r[at]);
    const expected = [...values.map((v) => (v === null ? "—" : (v as number / 100).toFixed(2))), (table.totals.total_spending as number / 100).toFixed(2)];
    expect(money).toEqual(expected);
    // JSON: the result verbatim.
    const json = JSON.parse(new TextDecoder().decode((await exportBlock("json", { definition, result: report, locale: "en", options: {}, blockId: "by_category", generatedAt: "2026-03-15T12:00:00Z" })).bytes));
    const block = json.data;
    expect(block.totals.total_spending).toBe(table.totals.total_spending);
    expect(block.rows).toEqual(table.rows);
  });

  it("caps drill-down contributors with a note", () => {
    const many: FactTransaction[] = Array.from({ length: 501 }, (_, i) => ({ ...(facts.transactions[0]), id: `x${i}`, flow: "expense", amount: 1, category: ["Food"], tags: [] }));
    const data = runQuery({ metrics: ["total_spending"], dimensions: [{ id: "category" }] }, { ...facts, transactions: many }, FEB, null);
    expect(data.contributors![0]).toHaveLength(500);
    expect(data.rows[0][2]).toBe(501);
    expect(data.notes).toContainEqual({ key: "contributors_capped", params: { count: 500 } });
  });
});
