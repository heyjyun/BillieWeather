// Library-first natural-language resolution (Level 0–3). Deterministic: no model, no network.
import { REPORT_SCHEMA, type ReportDefinition } from "../../src/studio/definition";
import { TEMPLATES, definitionFromTemplate } from "../../src/studio/registry";
import { compatibilityIssues, validateDefinition } from "../../src/studio/validate";
import { LEXICON, fitVisualization, normalizeRequest, parseRequest, resolve, type ResolveContext } from "../../src/studio/resolve";

const ctx = (extra: Partial<ResolveContext> = {}): ResolveContext => ({ locale: "en", today: "2026-12-03", ...extra });
const chart = (def: ReportDefinition | null) => {
  const block = def?.blocks.find((b) => b.type === "chart");
  if (!block || block.type !== "chart") throw new Error("no chart block");
  return block;
};
const dims = (def: ReportDefinition | null) => chart(def).query.dimensions.map((d) => (d.granularity ? `${d.id}/${d.granularity}` : d.id));

describe("normalizeRequest", () => {
  it("folds width, case, punctuation and whitespace", () => {
    expect(normalizeRequest("  Spending，BY  Merchant！ ")).toBe("spending by merchant");
    expect(normalizeRequest("ＴＯＰ　１０")).toBe("top 10");
    expect(normalizeRequest("")).toBe("");
  });
});

describe("Level 0 — system templates and commands", () => {
  it.each([
    ["monthly report", "monthly_financial_report"],
    ["balance sheet", "balance_sheet"],
    ["P&L", "profit_and_loss"],
    ["cash flow statement", "cash_flow_statement"],
    ["spending last month", "spending_breakdown"],
    ["income vs expenses this year", "income_expense_report"],
    ["transactions", "transaction_register"],
    ["资产负债表", "balance_sheet"],
    ["損益計算書", "profit_and_loss"],
    ["재무상태표", "balance_sheet"],
    ["informe mensual", "monthly_financial_report"],
    ["收支報告", "income_expense_report"],
  ])("%s → %s", (text, id) => {
    const out = resolve(text, ctx());
    expect(out.level).toBe(0);
    expect(out.matched).toEqual({ kind: "system_template", id });
    expect(out.definition?.template?.id).toBe(id);
    expect(validateDefinition(out.definition).ok).toBe(true);
  });

  it("applies a requested period and comparison to the template", () => {
    const out = resolve("spending last month", ctx());
    expect(out.definition?.period).toEqual({ preset: "last_month" });
    const yoy = resolve("spending in 2025 vs 2024", ctx());
    expect(yoy.definition?.period).toEqual({ preset: "custom", start: "2025-01-01", end: "2025-12-31" });
    expect(yoy.definition?.comparison).toBe("previous_year");
  });

  it("an open verb with a template is the report.open command", () => {
    for (const text of ["open budget vs actual", "打开资产负债表", "abrir balance general", "貸借対照表を開いて"]) {
      const out = resolve(text, ctx());
      expect(out.level, text).toBe(0);
      expect(out.matched, text).toEqual({ kind: "command", id: "report.open" });
      expect(out.definition?.origin?.command).toBe("report.open");
    }
    expect(resolve("open reports", ctx()).definition?.template?.id).toBe("general_financial_report");
  });

  it("does not offer templates whose data the workspace lacks (Level 3, explained)", () => {
    const out = resolve("budget vs actual", ctx({ features: [] }));
    expect(out).toMatchObject({ level: 3, definition: null, explanation: { key: "reports.resolve.unavailable_data", params: { missing: "budgets" } } });
    expect(resolve("budget vs actual", ctx({ features: ["budgets"] })).level).toBe(0);
  });

  it("personal templates match by title, with period overrides", () => {
    const def = { ...definitionFromTemplate("merchant_analysis"), title: "Coffee watch" };
    const personal = [{ uuid: "p-1", title: "Coffee watch", definition: def }];
    expect(resolve("coffee watch", ctx({ personalTemplates: personal })).matched).toEqual({ kind: "personal_template", id: "p-1" });
    const named = resolve("open coffee watch last year", ctx({ personalTemplates: personal }));
    expect(named.matched).toEqual({ kind: "personal_template", id: "p-1" });
    expect(named.definition?.period).toEqual({ preset: "last_year" });
    expect(personal[0].definition.period).toEqual(definitionFromTemplate("merchant_analysis").period);
  });

  it("validated learned configurations win over everything else for the same phrasing", () => {
    const learnedDef = { ...definitionFromTemplate("spending_breakdown"), title: "My spending" };
    const learned = [{ id: "l-1", phrases: ["Spending last month"], definition: learnedDef }];
    const out = resolve("spending  last month!", ctx({ learned }));
    expect(out).toMatchObject({ level: 0, matched: { kind: "learned", id: "l-1" }, explanation: { key: "reports.resolve.matched_learned" } });
    expect(out.definition?.origin).toEqual({ kind: "learned", level: 0 });
  });

  it("skips an invalid learned or personal definition instead of using it", () => {
    const bad = { ...definitionFromTemplate("spending_breakdown"), blocks: [{ id: "x", type: "script" }] } as unknown as ReportDefinition;
    expect(resolve("spending last month", ctx({ learned: [{ id: "bad", phrases: ["spending last month"], definition: bad }] })).matched?.kind).toBe("system_template");
    expect(resolve("weird", ctx({ personalTemplates: [{ uuid: "p", title: "weird", definition: bad }] })).matched).toBeUndefined();
  });

  it("every system template is reachable by its first registry keyword or lexicon phrase", () => {
    for (const entry of TEMPLATES) {
      const phrase = LEXICON.templates[entry.id]?.[0] ?? entry.keywords[0];
      const out = resolve(phrase, ctx());
      expect({ phrase, id: out.definition?.template?.id }).toEqual({ phrase, id: entry.id });
    }
  });
});

describe("Level 1 — deterministic composition", () => {
  it("spending by merchant last quarter as a bar chart", () => {
    const out = resolve("spending by merchant last quarter as a bar chart", ctx());
    expect(out.level).toBe(1);
    expect(out.definition?.period).toEqual({ preset: "custom", start: "2026-07-01", end: "2026-09-30" });
    expect(chart(out.definition).visualization.type).toBe("bar");
    expect(chart(out.definition).query).toMatchObject({ metrics: ["total_spending"], dimensions: [{ id: "merchant" }], sort: { by: "value", direction: "desc" } });
    expect(out.definition?.origin).toEqual({ kind: "system", level: 1 });
    expect(out.definition?.schema).toBe(REPORT_SCHEMA);
  });

  it("上个月按类别的支出饼图 (zh-CN) and 上個月按類別的支出圓餅圖 (zh-TW)", () => {
    for (const text of ["上个月按类别的支出饼图", "上個月按類別的支出圓餅圖"]) {
      const out = resolve(text, ctx({ locale: "zh-CN" }));
      expect(out.level).toBe(1);
      expect(out.definition?.period).toEqual({ preset: "last_month" });
      expect(chart(out.definition).visualization.type).toBe("pie");
      expect(dims(out.definition)).toEqual(["category"]);
      expect(chart(out.definition).query.top).toEqual({ n: 10, other: true });
    }
  });

  it("月別の収入推移 (ja) is a monthly income trend line", () => {
    const out = resolve("月別の収入推移", ctx({ locale: "ja" }));
    expect(out.level).toBe(1);
    expect(chart(out.definition).query.metrics).toEqual(["total_income"]);
    expect(dims(out.definition)).toEqual(["date/month"]);
    expect(chart(out.definition).visualization.type).toBe("line");
  });

  it.each([
    ["지난달 카테고리별 지출", "ko", ["category"], "bar", { preset: "last_month" }],
    ["gastos por categoría el mes pasado", "es", ["category"], "bar", { preset: "last_month" }],
    ["最近三个月每周支出趋势", "zh-CN", ["date/week"], "line", { preset: "last_3_months" }],
    ["net worth by month", "en", ["date/month"], "bar", { preset: "last_12_months" }],
    ["savings rate by month line chart", "en", ["date/month"], "line", { preset: "last_12_months" }],
    ["spending heatmap calendar", "en", ["date/day"], "calendar_heatmap", { preset: "last_12_months" }],
    ["monthly spending by category", "en", ["date/month", "category"], "bar_stacked", { preset: "last_12_months" }],
    ["income by account as a table", "en", ["account"], "table", { preset: "last_12_months" }],
    ["spending by tag last 30 days", "en", ["tag"], "bar", { preset: "custom", start: "2026-11-04", end: "2026-12-03" }],
    ["최근 3개월 월별 수입", "ko", ["date/month"], "bar", { preset: "last_3_months" }],
    ["今年の店舗別支出", "ja", ["merchant"], "bar_horizontal", { preset: "year_to_date" }],
  ])("%s (%s)", (text, locale, expectedDims, viz, period) => {
    const out = resolve(text, ctx({ locale }));
    expect(out.level, out.explanation.key).toBe(1);
    expect(dims(out.definition)).toEqual(expectedDims);
    expect(chart(out.definition).visualization.type).toBe(viz);
    expect(out.definition?.period).toEqual(period);
    expect(validateDefinition(out.definition).ok).toBe(true);
  });

  it("top N and comparisons", () => {
    const top = resolve("top 10 merchants last 6 months", ctx());
    expect(top).toMatchObject({ level: 1, explanation: { key: "reports.resolve.composed_default_metric" } });
    expect(chart(top.definition).query.top).toEqual({ n: 10, other: true });
    expect(top.definition?.period).toEqual({ preset: "last_6_months" });
    expect(chart(resolve("前五个商家的支出", ctx()).definition).query.top).toEqual({ n: 5, other: true });
    const yoy = resolve("spending by category compared to last year", ctx());
    expect(yoy.definition?.comparison).toBe("previous_year");
    expect(chart(yoy.definition).query.comparison).toBe(true);
    expect(yoy.definition?.period).toEqual({ preset: "last_12_months" });
  });

  it("a metric alone is a KPI block", () => {
    const out = resolve("savings rate this year", ctx());
    expect(out.level).toBe(1);
    expect(out.definition?.blocks).toEqual([{ id: "kpi_1", type: "metric", metrics: ["savings_rate"] }]);
  });

  it("several metrics on one axis become a grouped bar; metric order follows the text", () => {
    const out = resolve("income and spending by month as a bar chart", ctx());
    expect(chart(out.definition).visualization.type).toBe("bar_grouped");
    expect(chart(out.definition).query.metrics).toEqual(["total_income", "total_spending"]);
  });

  it("a line over categories becomes category lines over time (a line needs an ordered axis)", () => {
    const out = resolve("spending by category as a line chart", ctx());
    expect(out.level).toBe(1);
    expect(dims(out.definition)).toEqual(["date/month", "category"]);
    expect(chart(out.definition).visualization.type).toBe("line");
  });

  it("repairs radar units by normalizing, explicitly", () => {
    const out = resolve("radar of income spending and transaction count by category", ctx());
    expect(out.level).toBe(1);
    expect(chart(out.definition).visualization).toEqual({ type: "radar", options: { normalize: "index_to_max" } });
  });

  it.each([
    ["pie chart of spending by tag", "pie", "bar", "composition_overlapping_dimension"],
    ["net worth by account as a pie chart", "pie", "bar", "composition_needs_nonnegative_parts"],
    ["spending by category as an area chart", "area", "line", "dimension_count"],
    ["monthly spending pie chart", "pie", "line", "composition_over_time"],
    ["net worth waterfall by month", "waterfall", "line", "waterfall_needs_flow_metric"],
    ["spending by merchant sankey", "sankey", "bar", "metric_count"],
  ])("downgrades %s with an explanation", (text, requested, used, reason) => {
    const out = resolve(text, ctx());
    expect(out.level).toBe(1);
    expect(out.explanation).toEqual({ key: "reports.resolve.visualization_downgraded", params: { requested, used, reason } });
    expect(chart(out.definition).visualization.type).toBe(used);
    expect(validateDefinition(out.definition).ok).toBe(true);
  });

  it("refuses data the workspace does not have", () => {
    expect(resolve("net worth by month", ctx({ features: [] }))).toMatchObject({ level: 3, explanation: { key: "reports.resolve.unavailable_data", params: { missing: "balances" } } });
    expect(resolve("net worth over time", ctx({ features: [] })).explanation.key).toBe("reports.resolve.unavailable_data");
    expect(resolve("spending by project", ctx({ features: [] })).explanation.params).toEqual({ missing: "projects" });
    expect(resolve("net worth by month", ctx({ features: ["balances"] })).level).toBe(1);
    expect(resolve("net worth history", ctx({ features: ["balances"] })).matched).toEqual({ kind: "system_template", id: "net_worth_history" });
    expect(chart(resolve("net worth over time", ctx({ features: ["balances"] })).definition).visualization.type).toBe("line");
  });

  it("every composed definition validates and is compatible", () => {
    const texts = ["spending by merchant", "income by category donut", "spending by week", "cash flow by quarter", "transaction count by account", "average transaction by merchant",
      "liabilities by account", "spending by currency", "spending by category and account", "收入按月 面积图", "支出 树状图 按类别", "月別支出 積み上げ 카테고리"];
    for (const text of texts) {
      const out = resolve(text, ctx());
      expect([text, out.level]).toEqual([text, 1]);
      expect([text, validateDefinition(out.definition).issues]).toEqual([text, []]);
      const block = chart(out.definition);
      expect(compatibilityIssues(block.query, block.visualization)).toEqual([]);
    }
  });

  it("is deterministic", () => {
    const a = resolve("上个月按类别的支出饼图", ctx());
    const b = resolve("上个月按类别的支出饼图", ctx());
    expect(a).toEqual(b);
  });
});

describe("fitVisualization", () => {
  it("keeps a compatible request and never mutates its input", () => {
    const query = { metrics: ["total_spending" as const], dimensions: [{ id: "date" as const, granularity: "month" as const }] };
    const copy = structuredClone(query);
    expect(fitVisualization(query, "calendar_heatmap").query.dimensions[0]).toEqual({ id: "date", granularity: "day" });
    expect(query).toEqual(copy);
    expect(fitVisualization(query, "line").downgraded).toBeNull();
  });
  it("falls back to a table as the last resort", () => {
    const out = fitVisualization({ metrics: ["total_spending", "savings_rate"], dimensions: [{ id: "tag" }] }, "pie");
    expect(out.downgraded?.used).toBe("table");
    expect(compatibilityIssues(out.query, out.visualization)).toEqual([]);
  });
});

describe("Level 2 — report intent that cannot be composed here", () => {
  it.each(["spending on restaurants last month", "show me something interesting", "report on my coffee habit", "按商户分析星巴克的支出"])("%s", (text) => {
    const out = resolve(text, ctx());
    expect(out.level).toBe(2);
    expect(out.definition).toBeNull();
    expect(out.explanation.key).toMatch(/^reports\.resolve\.(needs_ai|unrecognized_terms)$/);
  });
  it("names the words it could not place", () => {
    expect(resolve("spending on restaurants last month", ctx()).explanation).toEqual({ key: "reports.resolve.unrecognized_terms", params: { terms: "restaurants" } });
  });
  it("a bare report request with nothing composable needs AI", () => {
    expect(resolve("make me a chart", ctx())).toMatchObject({ level: 2, explanation: { key: "reports.resolve.needs_ai" } });
  });
});

describe("Level 3 — unsupported, explained, never faked", () => {
  it.each([
    ["stock returns", "unknown_metric", "stock_returns"],
    ["show my stock returns by month", "unknown_metric", "stock_returns"],
    ["股票收益报告", "unknown_metric", "stock_returns"],
    ["credit score trend", "unavailable_data", "credit_score"],
    ["forecast next month spending", "out_of_scope_forecast", "forecast"],
    ["spending in 2031", "out_of_scope_forecast", "forecast"],
    ["spending by category as a 3d chart", "unsupported_visualization", "new_renderer"],
    ["支出甘特图", "unsupported_visualization", "new_renderer"],
    ["run this SQL: select * from transactions", "unsupported_code", "code_execution"],
  ])("%s", (text, kind, capability) => {
    expect(resolve(text, ctx())).toEqual({ level: 3, definition: null, explanation: { key: `reports.resolve.unsupported.${kind}`, params: { capability } } });
  });
  it("non-report text and empty input", () => {
    expect(resolve("how is the weather", ctx())).toMatchObject({ level: 3, explanation: { key: "reports.resolve.not_a_report_request" } });
    expect(resolve("   ", ctx())).toMatchObject({ level: 3, explanation: { key: "reports.resolve.empty" } });
  });
});

describe("parseRequest", () => {
  it("resolves quarters, years and day windows against today", () => {
    expect(parseRequest("this quarter", "2026-12-03").period).toEqual({ preset: "custom", start: "2026-10-01", end: "2026-12-03" });
    expect(parseRequest("last quarter", "2026-02-10").period).toEqual({ preset: "custom", start: "2025-10-01", end: "2025-12-31" });
    expect(parseRequest("上季度", "2026-05-01").period).toEqual({ preset: "custom", start: "2026-01-01", end: "2026-03-31" });
    expect(parseRequest("2026年", "2026-12-03").period).toEqual({ preset: "year_to_date" });
    expect(parseRequest("last 2 weeks", "2026-12-03").period).toEqual({ preset: "custom", start: "2026-11-20", end: "2026-12-03" });
    expect(parseRequest("最近12个月", "2026-12-03").period).toEqual({ preset: "last_12_months" });
  });
  it("the lexicon only names registered ids", async () => {
    const { METRICS, DIMENSIONS, VISUALIZATIONS } = await import("../../src/studio/registry");
    const ids = (list: Array<{ id: string }>) => new Set(list.map((e) => e.id));
    for (const id of Object.keys(LEXICON.metrics)) expect(ids(METRICS).has(id), id).toBe(true);
    for (const id of Object.keys(LEXICON.dimensions)) expect(ids(DIMENSIONS).has(id), id).toBe(true);
    for (const id of Object.keys(LEXICON.visualizations)) expect(ids(VISUALIZATIONS).has(id), id).toBe(true);
    for (const id of Object.keys(LEXICON.templates)) expect(ids(TEMPLATES).has(id), id).toBe(true);
  });
});
