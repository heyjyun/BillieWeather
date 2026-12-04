// Reports 2.0 visualization library: option builder per type, refusals, stable colors, compatibility, SSR SVG.
import { JSDOM } from "jsdom";
import { color } from "@billie/design-tokens";
import type { studio } from "@billie/reporting";
import {
  assertWaterfallReconciles, buildChart, buildChartOption, categoryColor, colorsWithCollisions, compatibleVisualizations, ECHARTS_TYPES,
  isRefusal, paletteSlot, renderChartSvg, stableHash, svgToPng, ChartRefusedError, RasterUnavailableError, WaterfallReconciliationError,
  type ChartBuild, type ChartInput,
} from "../../src/reports/charts";
import {
  dataset, flowsByCategory, incomeSpendingByMonth, kpis, LONG_NAME, radarByAccount, scatterByMerchant, spendingByCategory,
  spendingByCategoryAndAccount, spendingByDay, spendingByMonthAndCategory, surplusByMonth,
} from "./chartsFixtures";

type Fixture = { query: studio.Query; dataset: studio.Dataset };
type AnyRecord = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const input = (type: studio.VisualizationId, fixture: Fixture, extra: Partial<ChartInput> = {}): ChartInput => ({
  spec: { type }, query: fixture.query, dataset: fixture.dataset, currency: "USD", exponent: 2, locale: "en-US", theme: "light", title: "Test chart", ...extra,
});

function chart(type: studio.VisualizationId, fixture: Fixture, extra: Partial<ChartInput> = {}): Omit<ChartBuild, "option"> & { option: AnyRecord } {
  const result = buildChart(input(type, fixture, extra));
  if (result.kind !== "chart") throw new Error(`expected a chart for ${type}, got ${JSON.stringify(result)}`);
  return result as Omit<ChartBuild, "option"> & { option: AnyRecord };
}

const series = (option: AnyRecord) => option.series as AnyRecord[];
const light = color.light;

const FIXTURE_FOR: Record<string, Fixture> = {
  bar: spendingByCategory, bar_horizontal: spendingByCategory, bar_grouped: incomeSpendingByMonth, bar_stacked: spendingByMonthAndCategory,
  bar_stacked_100: spendingByCategoryAndAccount, line: surplusByMonth, area: incomeSpendingByMonth, area_stacked: spendingByMonthAndCategory,
  pie: spendingByCategory, donut: spendingByCategory, treemap: spendingByCategoryAndAccount, waterfall: surplusByMonth,
  calendar_heatmap: spendingByDay, matrix_heatmap: spendingByCategoryAndAccount, sankey: flowsByCategory, scatter: scatterByMerchant,
  radar: radarByAccount, kpi: kpis,
};

describe("buildChartOption: one option per registry type", () => {
  it("bar: category axis with truncated long names, stable per-category colors, uncategorized label, confined tooltip", () => {
    const { option, summary } = chart("bar", spendingByCategory);
    const axis = option.xAxis as AnyRecord;
    expect(axis.type).toBe("category");
    expect(axis.data).toContain(LONG_NAME);
    expect(axis.data).toContain("Uncategorized");
    expect(axis.axisLabel).toMatchObject({ overflow: "truncate", ellipsis: "…" });
    expect(option.tooltip).toMatchObject({ confine: true });
    const data = series(option)[0].data as AnyRecord[];
    expect(data[0].itemStyle.color).toBe(categoryColor("Groceries", "light"));
    expect(data[0].rows).toEqual([0]);
    expect(option.grid).toMatchObject({ outerBoundsMode: "same", outerBoundsContain: "axisLabel" });
    expect(summary).toMatch(/Bar chart of Total spending by Category, 6 items\. Highest: Housing, \$1,500\.00/);
    // the tooltip shows the full name and the full value
    const html = option.tooltip.formatter([{ dataIndex: 2, seriesName: "Total spending", color: "#000", data: { value: 18050 } }]);
    expect(html).toContain(LONG_NAME.replace("é", "é"));
    expect(html).toContain("$180.50");
  });

  it("bar: Top-N folds the rest into Other (last, summed, vizOther color)", () => {
    const fixture = { ...spendingByCategory, query: { ...spendingByCategory.query, top: { n: 2, other: true } } };
    const { option, notes } = chart("bar", fixture);
    const axis = option.xAxis as AnyRecord;
    expect(axis.data).toEqual(["Groceries", "Housing", "Other"]);
    const other = series(option)[0].data[2];
    expect(other.value).toBe(18050 + 9900 - 1200 + 3000);
    expect(other.itemStyle.color).toBe(light.vizOther);
    expect(other.rows).toEqual([2, 3, 4, 5]);
    expect(notes.map((note) => note.key)).toContain("folded_into_other");
  });

  it("bar: sorting by value", () => {
    const fixture = { ...spendingByCategory, query: { ...spendingByCategory.query, sort: { by: "value", direction: "desc" } } } as Fixture;
    expect((chart("bar", fixture).option.xAxis as AnyRecord).data.slice(0, 2)).toEqual(["Housing", "Groceries"]);
  });

  it("bar over a signed metric colors by sign and labels carry a sign", () => {
    const { option } = chart("bar", surplusByMonth, { spec: { type: "bar", options: { dataLabels: true } } });
    const data = series(option)[0].data as AnyRecord[];
    expect(data[0].itemStyle.color).toBe(light.positive);
    expect(data[1].itemStyle.color).toBe(light.negative);
    expect(series(option)[0].label.formatter({ value: 50000 })).toBe("+$500");
    expect(series(option)[0].label.formatter({ value: -20000 })).toMatch(/^-\$200/);
  });

  it("bar_horizontal: categories on the inverted y axis", () => {
    const { option } = chart("bar_horizontal", spendingByCategory);
    expect(option.yAxis).toMatchObject({ type: "category", inverse: true });
    expect(option.xAxis).toMatchObject({ type: "value" });
  });

  it("bar_grouped: one series per metric with semantic income/spending colors and a bottom legend", () => {
    const { option } = chart("bar_grouped", incomeSpendingByMonth);
    expect(series(option).map((s) => s.name)).toEqual(["Total income", "Total spending"]);
    expect(series(option)[0].color).toBe(light.vizIncome);
    expect(series(option)[1].color).toBe(light.vizExpense);
    expect(option.legend).toMatchObject({ show: true, bottom: 0, type: "scroll" });
    expect((option.grid as AnyRecord).bottom).toBeGreaterThanOrEqual(40);
    expect((option.xAxis as AnyRecord).data).toEqual(["Jan 2026", "Feb 2026", "Mar 2026"]);
  });

  it("bar_stacked: one stacked series per second-dimension key", () => {
    const { option } = chart("bar_stacked", spendingByMonthAndCategory);
    expect(series(option).map((s) => s.name)).toEqual(["Groceries", "Housing", "Transport"]);
    expect(new Set(series(option).map((s) => s.stack))).toEqual(new Set(["m0"]));
    expect(series(option)[2].data[0].value).toBeNull(); // no Transport in January: unknown, not zero
  });

  it("bar_stacked_100: shares per primary key add up to 100 % (not over time: registry rule)", () => {
    const { option } = chart("bar_stacked_100", spendingByCategoryAndAccount);
    expect((option.yAxis as AnyRecord).max).toBe(1);
    const groceries = series(option).map((s) => s.data[0].value ?? 0).reduce((a: number, b: number) => a + b, 0);
    expect(groceries).toBeCloseTo(1, 10);
    expect(series(option)[0].data[0].value).toBeCloseTo(30000 / 42000, 10);
    expect(isRefusal(buildChartOption(input("bar_stacked_100", spendingByMonthAndCategory)))).toBe(true);
  });

  it("line: comparison is a dashed, labelled series; unknown values are gaps", () => {
    const { option } = chart("line", surplusByMonth);
    const [current, previous] = series(option);
    expect(current.connectNulls).toBe(false);
    expect(previous.name).toBe("Surplus (comparison)");
    expect(previous.lineStyle.type).toBe("dashed");
    expect(previous.data[3].value).toBeNull();
  });

  it("area and area_stacked", () => {
    expect(series(chart("area", incomeSpendingByMonth).option)[0].areaStyle).toBeDefined();
    const stacked = series(chart("area_stacked", spendingByMonthAndCategory).option);
    expect(stacked.every((s) => s.stack === "m0" && s.areaStyle)).toBe(true);
  });

  it("pie: drops negative groups with a disclosure note, labels percentages", () => {
    const { option, notes } = chart("pie", spendingByCategory);
    const data = series(option)[0].data as AnyRecord[];
    expect(data.map((d) => d.name)).not.toContain("Refunds");
    expect(data[0].name).toBe("Housing");
    expect(notes.find((note) => note.key === "negative_groups_dropped")?.text).toMatch(/^1 group/);
    expect(series(option)[0].label.formatter({ name: "Housing", percent: 67.6 })).toBe("Housing\n68%");
  });

  it("pie: more than 12 slices fold into Other", () => {
    const rows = Array.from({ length: 20 }, (_, i) => [`Cat ${i}`, 1000 + i]);
    const { option } = chart("pie", { query: spendingByCategory.query, dataset: dataset(spendingByCategory.dataset.columns, rows) });
    const data = series(option)[0].data as AnyRecord[];
    expect(data).toHaveLength(12);
    expect(data[11].name).toBe("Other");
  });

  it("donut: ring with the total in the middle", () => {
    const { option } = chart("donut", spendingByCategory);
    expect(series(option)[0].radius).toEqual(["42%", "68%"]);
    expect(option.graphic[0].style.text).toMatch(/^Total\n\$2\.2K/);
  });

  it("treemap: hierarchical over two dimensions", () => {
    const { option } = chart("treemap", spendingByCategoryAndAccount);
    const data = series(option)[0].data as AnyRecord[];
    expect(data.find((d) => d.name === "Groceries")).toMatchObject({ value: 42000, children: [{ name: "Checking", value: 30000 }, { name: "Credit card", value: 12000 }] });
    expect(series(option)[0].breadcrumb.show).toBe(false);
  });

  it("waterfall: steps reconcile to the end bar and to the dataset total", () => {
    const { option, summary } = chart("waterfall", surplusByMonth);
    expect((option.xAxis as AnyRecord).data).toEqual(["Jan 2026", "Feb 2026", "Mar 2026", "Apr 2026", "End"]);
    const [basePos, , up, down] = series(option);
    const endIndex = 4;
    expect(up.data[endIndex].cumulative).toBe(77000);
    expect(up.data[endIndex].value).toBe(77000);
    // February (-200.00) floats from 500.00 down to 300.00: invisible base 300.00, visible 200.00 in the decrease color
    expect(basePos.data[1]).toBe(30000);
    expect(up.data[1]).toMatchObject({ value: 20000, step: -20000, cumulative: 30000 });
    expect(up.data[1].itemStyle.color).toBe(light.negative);
    expect(down.data[1].value).toBeNull();
    expect(series(option)[3].label.formatter({ data: { labelHere: true, step: -20000, cumulative: 30000 } })).toBe("-$200");
    expect(summary).toContain("End: $770.00");
  });

  it("calendar_heatmap: calendar over the day range with a value scale", () => {
    const { option } = chart("calendar_heatmap", spendingByDay);
    expect(option.calendar[0].range).toEqual(["2026-03-01", "2026-04-02"]);
    expect(series(option)[0].data[0].value).toEqual(["2026-03-01", 1200]);
    expect(option.visualMap).toMatchObject({ min: 0, max: 15000, orient: "horizontal" });
  });

  it("matrix_heatmap: two category axes", () => {
    const { option } = chart("matrix_heatmap", spendingByCategoryAndAccount);
    expect((option.xAxis as AnyRecord).data).toEqual(["Groceries", "Housing", "Transport"]);
    expect((option.yAxis as AnyRecord).data).toEqual(["Checking", "Credit card"]);
    expect(series(option)[0].data[0].value).toEqual([0, 0, 30000]);
  });

  it("sankey: income sources → total → spending + surplus, balanced", () => {
    const { option } = chart("sankey", flowsByCategory);
    const links = series(option)[0].links as AnyRecord[];
    expect(links.filter((l) => l.target === "total").map((l) => l.value)).toEqual([500000, 80000]);
    expect(links.find((l) => l.target === "surplus")?.value).toBe(580000 - 201900);
    const into = links.filter((l) => l.target === "total").reduce((s, l) => s + l.value, 0);
    const out = links.filter((l) => l.source === "total").reduce((s, l) => s + l.value, 0);
    expect(into).toBe(out);
  });

  it("sankey: deficit node when spending exceeds income; conceptual is labelled", () => {
    const deficit = { query: flowsByCategory.query, dataset: dataset(flowsByCategory.dataset.columns, [["Salary", 100000, 0], ["Housing", 0, 150000]]) };
    const { option, notes } = chart("sankey", deficit, { spec: { type: "sankey", options: { conceptual: true } } });
    expect((series(option)[0].links as AnyRecord[]).find((l) => l.source === "deficit")?.value).toBe(50000);
    expect(option.title.subtext).toMatch(/Conceptual/);
    expect(notes.map((n) => n.key)).toContain("conceptual");
  });

  it("scatter: two numeric axes named after the metrics", () => {
    const { option } = chart("scatter", scatterByMerchant);
    expect(option.xAxis).toMatchObject({ type: "value", name: "Transaction count" });
    expect(series(option)[0].data[0]).toMatchObject({ name: "Market", value: [12, 42000] });
  });

  it("radar: one polygon per row over the metrics; normalization is labelled", () => {
    const plain = chart("radar", radarByAccount);
    expect(plain.option.radar.indicator).toHaveLength(3);
    expect(series(plain.option)[0].data).toHaveLength(3);
    const normalized = chart("radar", radarByAccount, { spec: { type: "radar", options: { normalize: "index_to_max" } } });
    expect(series(normalized.option)[0].data[0].value).toEqual([1, 1, 1]);
    expect(normalized.notes.map((n) => n.key)).toContain("normalized_index");
  });

  it("kpi: one card per metric with signed change", () => {
    const { option, summary } = chart("kpi", kpis, { size: { width: 900, height: 200 } });
    expect(option.graphic.elements).toHaveLength(3);
    expect(summary).toContain("Total income: $5,200.00 (+$200.00)");
    expect(summary).toContain("Savings rate: 26.9%");
  });

  it("table and pivot are not ECharts: a typed refusal from buildChartOption", () => {
    expect(buildChart(input("table", spendingByCategory)).kind).toBe("table");
    const refusal = buildChartOption(input("pivot", spendingByCategoryAndAccount));
    expect(isRefusal(refusal) && refusal.codes).toEqual(["rendered_as_table"]);
  });

  it("dark theme uses the dark tokens", () => {
    const { option } = chart("bar_grouped", incomeSpendingByMonth, { theme: "dark" });
    expect(series(option)[0].color).toBe(color.dark.vizIncome);
    expect(option.aria.enabled).toBe(true);
  });

  it("animation off when asked (reduced motion, exports)", () => {
    expect(chart("bar", spendingByCategory, { animation: false }).option.animation).toBe(false);
  });

  it("long names stay escaped in tooltips (no markup injection)", () => {
    const fixture = { query: spendingByCategory.query, dataset: dataset(spendingByCategory.dataset.columns, [["<img src=x onerror=alert(1)>", 100]]) };
    const { option } = chart("bar", fixture);
    const html = option.tooltip.formatter([{ dataIndex: 0, seriesName: "S", color: "#000", data: { value: 100 } }]);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});

describe("refusals instead of misleading charts", () => {
  const refusal = (type: studio.VisualizationId, fixture: Fixture, extra: Partial<ChartInput> = {}) => {
    const result = buildChartOption(input(type, fixture, extra));
    expect(isRefusal(result)).toBe(true);
    return (result as { codes: string[] }).codes;
  };

  it("line over an unordered dimension", () => {
    expect(refusal("line", spendingByCategory)).toContain("needs_ordered_dimension");
  });

  it("pie over tags (overlapping groups)", () => {
    const tags = { query: { metrics: ["total_spending"], dimensions: [{ id: "tag" }] } as studio.Query, dataset: { ...spendingByCategory.dataset, overlapping: true } };
    expect(refusal("pie", tags)).toContain("composition_overlapping_dimension");
  });

  it("pie with only negative parts", () => {
    const negative = { query: spendingByCategory.query, dataset: dataset(spendingByCategory.dataset.columns, [["Refunds", -500]]) };
    expect(refusal("pie", negative)).toContain("composition_has_no_positive_parts");
  });

  it("radar with mixed units (balance and flow) unless normalized", () => {
    const mixed = {
      query: { metrics: ["assets", "total_income", "surplus"], dimensions: [{ id: "account" }] } as studio.Query,
      dataset: dataset([{ key: "account", kind: "dimension", ref: "account" }, { key: "assets", kind: "metric", ref: "assets", unit: "money" }, { key: "total_income", kind: "metric", ref: "total_income", unit: "money" }, { key: "surplus", kind: "metric", ref: "surplus", unit: "money" }], [["A", 1, 2, 3]]),
    };
    expect(refusal("radar", mixed)).toContain("mixed_units_need_normalization");
    expect(isRefusal(buildChartOption(input("radar", mixed, { spec: { type: "radar", options: { normalize: "index_to_max" } } })))).toBe(false);
    const percentAndMoney = {
      query: { metrics: ["total_income", "total_spending", "savings_rate"], dimensions: [{ id: "account" }] } as studio.Query,
      dataset: dataset([{ key: "account", kind: "dimension", ref: "account" }, { key: "total_income", kind: "metric", ref: "total_income", unit: "money" }, { key: "total_spending", kind: "metric", ref: "total_spending", unit: "money" }, { key: "savings_rate", kind: "metric", ref: "savings_rate", unit: "percent" }], [["A", 1, 2, 0.3]]),
    };
    expect(refusal("radar", percentAndMoney)).toContain("mixed_units_need_normalization");
  });

  it("waterfall that does not reconcile with the dataset total", () => {
    const wrong = { ...surplusByMonth, dataset: { ...surplusByMonth.dataset, totals: { surplus: 99999 } } };
    expect(refusal("waterfall", wrong)).toContain("waterfall_does_not_reconcile");
  });

  it("waterfall with Top-N but no Other row cannot reconcile", () => {
    const top = { ...surplusByMonth, query: { ...surplusByMonth.query, top: { n: 2, other: false } } };
    expect(refusal("waterfall", top)).toContain("waterfall_does_not_reconcile");
  });

  it("waterfall over unknown values", () => {
    const unknown = { ...surplusByMonth, dataset: dataset(surplusByMonth.dataset.columns, [["2026-01", 100, 0], ["2026-02", null, 0]]) };
    expect(refusal("waterfall", unknown)).toContain("waterfall_unknown_values");
  });

  it("waterfall over a balance metric", () => {
    const balance = { query: { metrics: ["net_worth"], dimensions: [{ id: "date", granularity: "month" }] } as studio.Query, dataset: surplusByMonth.dataset };
    expect(refusal("waterfall", balance)).toContain("waterfall_needs_flow_metric");
  });

  it("assertWaterfallReconciles throws a typed error", () => {
    expect(() => assertWaterfallReconciles(100, [10, -5], 105)).not.toThrow();
    expect(() => assertWaterfallReconciles(100, [10, -5], 106)).toThrow(WaterfallReconciliationError);
  });

  it("sankey without income/spending columns", () => {
    const counts = dataset([{ key: "category", kind: "dimension", ref: "category" }, { key: "transaction_count", kind: "metric", ref: "transaction_count", unit: "count" }], [["Groceries", 3]]);
    expect(refusal("sankey", { query: flowsByCategory.query, dataset: counts })).toContain("sankey_needs_flow_columns");
  });

  it("calendar heatmap needs daily granularity", () => {
    expect(refusal("calendar_heatmap", surplusByMonth)).toContain("needs_daily_granularity");
  });

  it("empty dataset", () => {
    expect(refusal("bar", { query: spendingByCategory.query, dataset: dataset(spendingByCategory.dataset.columns, []) })).toEqual(["no_data"]);
  });
});

describe("stable category colors", () => {
  it("the same key gets the same color in every chart type and position", () => {
    const pie = series(chart("pie", spendingByCategory).option)[0].data as AnyRecord[];
    const stacked = series(chart("bar_stacked", spendingByMonthAndCategory).option);
    const pieGroceries = pie.find((d) => d.name === "Groceries")!.itemStyle.color;
    expect(stacked.find((s) => s.name === "Groceries")!.color).toBe(pieGroceries);
    expect(categoryColor("Groceries", "light")).toBe(pieGroceries);
  });

  it("is a deterministic hash over the token palette, per theme", () => {
    expect(stableHash("Groceries")).toBe(stableHash("Groceries"));
    expect(stableHash("")).toBe(0x811c9dc5);
    const slot = paletteSlot("Groceries");
    expect(slot).toBeGreaterThanOrEqual(0);
    expect(categoryColor("Groceries", "light")).toBe((light as unknown as Record<string, string>)[`viz${slot}`]);
    expect(categoryColor("Groceries", "dark")).toBe((color.dark as unknown as Record<string, string>)[`viz${slot}`]);
  });

  it("Other and uncategorized use their own tokens; user colors win", () => {
    expect(categoryColor("__other__", "light")).toBe(light.vizOther);
    expect(categoryColor("", "dark")).toBe(color.dark.vizUncategorized);
    expect(categoryColor("Groceries", "light", (key) => (key === "Groceries" ? "#123456" : null))).toBe("#123456");
  });

  it("flags within-chart collisions so they get a pattern", () => {
    const keys = Array.from({ length: 10 }, (_, i) => `k${i}`);
    const colors = colorsWithCollisions(keys, "light");
    expect(colors.some((entry) => entry.collides)).toBe(true); // 10 keys over 7 slots
    expect(colors.filter((entry) => !entry.collides).length).toBeLessThanOrEqual(7);
  });
});

describe("compatibleVisualizations", () => {
  it("offers only valid switches for a category breakdown", () => {
    const types = compatibleVisualizations(spendingByCategory.query, spendingByCategory.dataset);
    expect(types).toEqual(expect.arrayContaining(["bar", "bar_horizontal", "pie", "donut", "treemap", "table", "waterfall"]));
    expect(types).not.toContain("line");
    expect(types).not.toContain("calendar_heatmap");
    expect(types).not.toContain("kpi");
  });

  it("time series offers lines but not pies; data-level refusals drop waterfall", () => {
    const types = compatibleVisualizations(surplusByMonth.query);
    expect(types).toEqual(expect.arrayContaining(["line", "area", "bar", "waterfall"]));
    expect(types).not.toContain("pie");
    const wrong = { ...surplusByMonth.dataset, totals: { surplus: 1 } };
    expect(compatibleVisualizations(surplusByMonth.query, wrong)).not.toContain("waterfall");
  });
});

describe("renderChartSvg (ECharts SSR)", () => {
  const parser = new new JSDOM("").window.DOMParser();
  const expectedText: Record<string, string[]> = {
    bar: ["Housing", "Groceries"], bar_horizontal: ["Housing"], bar_grouped: ["Jan 2026", "Total income"], bar_stacked: ["Jan 2026", "Groceries"],
    bar_stacked_100: ["Groceries", "Checking"], line: ["Jan 2026", "Surplus (comparison)"], area: ["Mar 2026"], area_stacked: ["Feb 2026"],
    pie: ["Housing"], donut: ["Housing", "Total"], treemap: ["Housing"], waterfall: ["Jan 2026", "End"], calendar_heatmap: ["Mar"],
    matrix_heatmap: ["Groceries", "Checking"], sankey: ["Salary", "Surplus"], scatter: ["Transaction count"], radar: ["Total income"], kpi: ["Total income", "$5,200.00"],
  };

  for (const type of ECHARTS_TYPES) {
    it(`${type}: well-formed SVG with the size, title and labels`, () => {
      const svg = renderChartSvg({ ...input(type, FIXTURE_FOR[type], { title: `Title for ${type}` }), width: 720, height: 400 });
      const doc = parser.parseFromString(svg, "image/svg+xml");
      expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
      const root = doc.documentElement;
      expect(root.tagName).toBe("svg");
      expect(root.getAttribute("width")).toBe("720");
      expect(root.getAttribute("height")).toBe("400");
      expect(root.getAttribute("role")).toBe("img");
      expect(root.getAttribute("style")).toContain("-apple-system");
      expect(svg).toContain(`Title for ${type}`);
      for (const text of expectedText[type]) expect(svg).toContain(text);
      expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/); // nothing remote
    });
  }

  it("throws a typed error for a refused chart", () => {
    expect(() => renderChartSvg({ ...input("line", spendingByCategory), width: 400, height: 300 })).toThrow(ChartRefusedError);
  });

  it("svgToPng needs a DOM canvas (typed error in Node)", async () => {
    await expect(svgToPng("<svg/>", 10, 10)).rejects.toBeInstanceOf(RasterUnavailableError);
  });
});
