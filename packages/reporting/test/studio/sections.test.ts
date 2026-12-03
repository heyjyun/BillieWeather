// All 13 standard sections: documented dataset keys, unavailable data is null (never invented), templates run.
import basic from "../../fixtures/parity/basic.json";
import { SECTIONS, SECTION_DATASETS, TEMPLATES, definitionFromTemplate, runReport, type Dataset, type ReportDefinition, type ReportFacts, type SectionId, type SectionResult } from "../../src/studio";

const facts = basic.facts as unknown as ReportFacts;
const allSections = (comparison: ReportDefinition["comparison"] = "previous_period"): ReportDefinition => ({
  schema: "billie-report/1", title: "All sections", period: { preset: "last_month" }, comparison, currency: "base", filters: [],
  blocks: SECTIONS.map((section) => ({ id: section, type: "section" as const, section })),
});
const col = (data: Dataset, key: string) => data.columns.findIndex((c) => c.key === key);

describe("Reports 2.0 sections", async () => {
  const result = await runReport(allSections(), facts, { today: basic.today });
  const section = (id: SectionId) => result.blocks[id] as SectionResult;

  it("every section returns exactly its documented datasets", () => {
    for (const id of SECTIONS) {
      const s = section(id);
      expect(s.section).toBe(id);
      expect(s.datasets).not.toBeNull();
      expect(Object.keys(s.datasets!).sort()).toEqual([...SECTION_DATASETS[id]].sort());
      for (const data of Object.values(s.datasets!)) for (const row of data.rows) expect(row).toHaveLength(data.columns.length);
    }
  });

  it("income vs expense, cash flow and spending composition", () => {
    const monthly = section("income_expense").datasets!.monthly;
    expect(monthly.rows).toEqual([["2026-02", "2026-02", 500000, 480000, 20000, 20000 / 480000, 36000, 35000, 1000, 1000 / 35000, 464000, 445000, 19000, 19000 / 445000]]);
    const cash = section("cash_flow_history").datasets!.monthly;
    expect(cash.totals).toMatchObject({ cash_inflows: 502000, cash_outflows: 38000, net_cash_flow: 464000 });
    const composition = section("spending_composition").datasets!;
    expect(composition.by_category.totals.total_spending).toBe(36000);
    expect(composition.monthly.rows.map((row) => row[3])).toEqual(expect.arrayContaining(["Food", "Housing", "Uncategorized", "Travel"]));
    const sources = section("income_sources").datasets!.by_category;
    expect(sources.rows.map((row) => [row[1], row[2]])).toEqual([["Income", 500000]]);
  });

  it("net worth, assets and liabilities (credit card = amount owed), budgets and recurring", () => {
    const series = section("net_worth_history").datasets!.series;
    expect(series.rows.map((row) => row[col(series, "net_worth")])).toEqual([960000]);
    const accounts = section("assets_liabilities").datasets!.accounts;
    expect(accounts.totals).toEqual({ assets: 1000000, liabilities: 40000, net_worth: 960000 });
    expect(accounts.complete).toBe(false);
    expect(accounts.rows.find((row) => row[1] === "acc-eur")?.[5]).toBeNull();
    const lines = section("budget_vs_actual").datasets!.lines;
    expect(lines.rows.map((row) => [row[3], row[4], row[5], row[6]])).toEqual([["Food", 20000, 18000, 2000], ["Housing", 15000, 15000, 0]]);
    const items = section("recurring_expenses").datasets!.items;
    expect(items.rows.map((row) => [row[0], row[3]])).toEqual([["Rent", 15000], ["Gym", null]]);
    expect(items.totals.monthly_amount).toBe(15000);
    expect(items.complete).toBe(false);
  });

  it("major changes, merchants and the register", () => {
    const changes = section("major_changes").datasets!.changes;
    expect(changes.rows.map((row) => [row[1], row[2], row[5]])).toEqual([["Income", "income", 20000], ["Uncategorized", "expense", 3000], ["Food", "expense", -2000]]);
    const merchants = section("merchant_analysis").datasets!.by_merchant;
    expect(merchants.rows[0].slice(0, 3)).toEqual(["Landlord", "Landlord", 15000]);
    const register = section("transaction_register").datasets!.transactions;
    expect(register.rows.map((row) => row[col(register, "id")])).toEqual(["t8", "t7", "t6", "t5", "t4", "t3", "t10", "t9", "t2", "t1"]);
    expect(register.rows.find((row) => row[10] === "t6")?.[7]).toBeNull();
  });

  it("sections without data are null with a reason", async () => {
    const empty: ReportFacts = { ...facts, balances: null, accounts: null, budgets: null, recurring: null, transactions: facts.transactions.filter((t) => t.flow !== "expense" || !t.recurring) };
    const r = await runReport(allSections("none"), empty, { today: basic.today });
    for (const [id, key] of [["net_worth_history", "balance_history_unavailable"], ["assets_liabilities", "balances_unavailable"], ["budget_vs_actual", "budgets_unavailable"], ["recurring_expenses", "recurring_unavailable"]] as const) {
      expect((r.blocks[id] as SectionResult).datasets).toBeNull();
      expect((r.blocks[id] as SectionResult).notes).toContainEqual({ key });
    }
    const allTime = await runReport({ ...allSections("none"), period: { preset: "all_time" } }, facts, { today: basic.today });
    expect((allTime.blocks.major_changes as SectionResult).datasets).toBeNull();
    expect((allTime.blocks.income_expense as SectionResult).datasets!.monthly.rows.map((row) => row[1])).toEqual(["2026-01", "2026-02", "2026-03"]);
  });

  it("every system template runs over the fixture", async () => {
    for (const entry of TEMPLATES) {
      const r = await runReport(definitionFromTemplate(entry.id), facts, { today: basic.today });
      expect(Object.keys(r.blocks).length).toBeGreaterThan(0);
    }
  });
});
