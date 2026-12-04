// The deterministic engine against the parity fixtures (the same facts semantics the Ruby provider is
// checked against in test/services/finance/reports/fact_provider_test.rb).
import basic from "../../fixtures/parity/basic.json";
import { canonicalJson, factsDigest, runQuery, runReport, sha256Hex, type Dataset, type ReportDefinition, type ReportFacts, type SectionResult } from "../../src/studio";

const facts = basic.facts as unknown as ReportFacts;
const definition = basic.definition as unknown as ReportDefinition;
const col = (data: Dataset, key: string) => data.columns.findIndex((c) => c.key === key);
const byKey = (data: Dataset, dim: string, metric: string) => Object.fromEntries(data.rows.map((row) => [row[col(data, `${dim}__key`)], row[col(data, metric)]]));

describe("Reports 2.0 engine — parity fixture basic", async () => {
  const result = await runReport(definition, facts, { today: basic.today });
  const block = (id: string) => result.blocks[id] as Dataset;

  it("resolves the period and comparison", () => {
    expect(result.period).toEqual(basic.expected.period);
    expect(result.comparisonPeriod).toEqual(basic.expected.comparisonPeriod);
    expect(result.generatedAt).toBe(facts.generatedAt);
    expect(result.factsDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("facts flow totals match the fixture semantics", () => {
    const sums: Record<string, number> = { income: 0, expense: 0, transfer: 0, excluded: 0 };
    let nulls = 0;
    for (const t of facts.transactions.filter((t) => t.date >= "2026-02-01")) {
      if (t.amount === null) nulls += 1; else sums[t.flow] += t.amount;
    }
    expect({ ...sums, nullAmounts: nulls }).toEqual(basic.expected.flowTotals);
  });

  it("KPIs: income, spending (refund nets), transfers never count, missing FX is not zero", () => {
    const kpis = block("kpis");
    for (const [key, value] of Object.entries(basic.expected.blocks.kpis.totals)) expect([key, kpis.totals[key]]).toEqual([key, value]);
    expect(kpis.rows).toHaveLength(1);
    expect(kpis.rows[0][col(kpis, "total_spending")]).toBe(36000);
    expect(kpis.complete).toBe(false);
    expect(kpis.notes).toContainEqual({ key: "missing_amounts", params: { count: 1 } });
  });

  it("groups spending by top-level category with comparison columns", () => {
    const data = block("by_category");
    expect(data.rows.map((row) => row[col(data, "category__key")])).toEqual(basic.expected.blocks.by_category.rowKeys);
    expect(byKey(data, "category", "total_spending")).toEqual(basic.expected.blocks.by_category.values);
    expect(byKey(data, "category", "total_spending__comparison")).toEqual(basic.expected.blocks.by_category.comparison);
    expect(byKey(data, "category", "total_spending__change")).toMatchObject({ Food: -2000, Housing: 0, Travel: null });
    const food = data.rows.findIndex((row) => row[1] === "Food");
    expect(data.contributors?.[food].sort()).toEqual(["t2", "t3", "t7"]);
  });

  it("tags overlap; totals come from unique entries", () => {
    const data = block("by_tag");
    expect(data.overlapping).toBe(true);
    expect(data.totals).toEqual(basic.expected.blocks.by_tag.totals);
    expect(byKey(data, "tag", "total_spending")).toEqual(basic.expected.blocks.by_tag.values);
    const rowSum = data.rows.reduce((sum, row) => sum + ((row[col(data, "total_spending")] as number) ?? 0), 0);
    expect(rowSum).toBeGreaterThan(data.totals.total_spending as number);
  });

  it("counts, averages, recurring and project metrics", () => {
    expect(block("counts").totals).toMatchObject(basic.expected.blocks.counts.totals);
  });

  it("balances are point-in-time at the period end; an unknown balance is missing, not zero", () => {
    const data = block("balances");
    expect(data.totals).toMatchObject(basic.expected.blocks.balances.totals);
    expect(data.totals.net_worth__comparison).toBe(950000); // the comparison month's own balance point
    expect(data.complete).toBe(false);
    expect(data.notes).toContainEqual({ key: "missing_balances", params: { count: 1 } });
  });

  it("budget lines overlapping the period", () => {
    const data = block("budget");
    const values = Object.fromEntries(data.rows.map((row) => [row[1], row.slice(2)]));
    expect(values).toEqual(basic.expected.blocks.budget.values);
  });

  it("is deterministic and the digest is canonical", async () => {
    const again = await runReport(definition, structuredClone(facts), { today: basic.today });
    expect(again).toEqual(result);
    const reordered = Object.fromEntries(Object.entries(facts).reverse());
    expect(await factsDigest(reordered)).toBe(result.factsDigest);
    expect(canonicalJson({ b: 1, a: [2, { d: null, c: "x" }], u: undefined })).toBe('{"a":[2,{"c":"x","d":null}],"b":1}');
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("filters run before grouping; top N folds into Other", () => {
    const window = { start: "2026-02-01", end: "2026-02-28" };
    const food = runQuery({ metrics: ["total_spending"], dimensions: [], filters: [{ dimension: "category", op: "in", values: ["Food"] }] }, facts, window, null);
    expect(food.totals.total_spending).toBe(18000);
    const notTransfers = runQuery({ metrics: ["cash_outflows"], dimensions: [], filters: [{ dimension: "account", op: "in", values: ["acc-checking"] }] }, facts, window, null);
    expect(notTransfers.totals.cash_outflows).toBe(15000);
    const top = runQuery({ metrics: ["total_spending"], dimensions: [{ id: "merchant" }], top: { n: 2, other: true } }, facts, window, null);
    expect(top.rows.map((row) => row[1])).toEqual(["Landlord", "Market", "__other__"]);
    expect(top.rows[2][2]).toBe(11000); // Bistro 8000 + no merchant 3000; the Hotel entry is unknown, not zero
    expect(top.totals.total_spending).toBe(36000);
  });

  it("a date axis is continuous and aligned with the comparison by position", () => {
    const data = runQuery({ metrics: ["total_income"], dimensions: [{ id: "date", granularity: "month" }], comparison: true }, facts, { start: "2026-02-01", end: "2026-02-28" }, { start: "2026-01-01", end: "2026-01-31" });
    expect(data.rows).toEqual([["2026-02", "2026-02", 500000, 480000, 20000, 20000 / 480000]]);
    const weeks = runQuery({ metrics: ["total_spending"], dimensions: [{ id: "date", granularity: "week" }] }, facts, { start: "2026-02-01", end: "2026-02-28" }, null);
    expect(weeks.rows.map((row) => row[1])).toEqual(["2026-01-26", "2026-02-02", "2026-02-09", "2026-02-16", "2026-02-23"]);
    const history = runQuery({ metrics: ["net_worth"], dimensions: [{ id: "date", granularity: "month" }] }, facts, { start: "2026-01-01", end: "2026-02-28" }, null);
    expect(history.rows.map((row) => row[2])).toEqual([950000, 960000]);
  });

  it("savings rate is null without income; unsupported combinations are null, never invented", () => {
    const window = { start: "2026-02-01", end: "2026-02-28" };
    const noIncome = runQuery({ metrics: ["savings_rate"], dimensions: [], filters: [{ dimension: "transaction_type", op: "in", values: ["expense"] }] }, facts, window, null);
    expect(noIncome.totals.savings_rate).toBeNull();
    const bad = runQuery({ metrics: ["budget_amount"], dimensions: [{ id: "merchant" }] }, facts, window, null);
    expect(bad.complete).toBe(false);
    expect(bad.notes).toContainEqual({ key: "metric_dimension_unsupported", params: { source: "budgets" } });
    const none = runQuery({ metrics: ["net_worth"], dimensions: [] }, { ...facts, balances: null, accounts: null }, window, null);
    expect(none.totals.net_worth).toBeNull();
    expect(none.notes).toContainEqual({ key: "balances_unavailable" });
  });

  it("sections in the report", () => {
    const summary = result.blocks.summary as SectionResult;
    expect(summary.datasets?.kpis.totals.net_worth).toBe(960000);
    const quality = result.blocks.quality as SectionResult;
    const items = Object.fromEntries(quality.datasets!.items.rows.map((row) => [row[1], row[2]]));
    expect(items).toMatchObject({ missing_amounts: 1, uncategorized: 1, unknown_balances: 1, truncated: 0 });
  });
});
