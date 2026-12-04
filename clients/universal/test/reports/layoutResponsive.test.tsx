// @vitest-environment jsdom
// Reports 2.0 — layout / "visual regression" (workstream G), the structural half of the brief.
//
// jsdom has no real CSS layout engine (no computed sizes, no media queries), so pixel-level visual
// regression (screenshots) is not possible here — see docs/progress/REPORTS_2.md for why this task stayed
// with structural/DOM assertions instead of adding a Playwright screenshot suite. What IS real and testable
// in jsdom: which width class a block actually gets in the rendered DOM, that hidden sections leave no
// ghost grid cells, that a chart's intended height prop reaches the DOM, and that the one responsive CSS
// rule degrading the 6-column grid to a single column on narrow screens still exists in source (the only
// way to guard a @media rule without a real browser). A structural snapshot of a representative multi-block
// report's rendered block list is included so a future layout change shows up as a diff in review.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { studio } from "@billie/reporting";
import { I18nProvider } from "../../src/i18n";
import { GeneralReport } from "../../src/reports/GeneralReport";
import { ReportView } from "../../src/reports/view/ReportView";
import { clearFactsCache } from "../../src/reports/useReport";
import { fakeBackend, populatedFacts, type FakeBackend } from "./studioFixtures";
import { dataset, spendingByCategory } from "./chartsFixtures";

vi.mock("../../src/reports/charts/echarts", () => ({
  ensureEcharts: () => ({ init: () => ({ setOption: vi.fn(), dispose: vi.fn(), resize: vi.fn(), on: vi.fn(), off: vi.fn() }) }),
}));

const backends: FakeBackend[] = [];
afterEach(() => {
  cleanup();
  for (const backend of backends.splice(0)) clearFactsCache(backend);
});

// ------------------------------------------------------------------------------------------------
// A representative multi-block report: one of every width-bearing block type, at every width.

const widthDefinition: studio.ReportDefinition = {
  schema: "billie-report/1", title: "Layout sample", period: { preset: "last_12_months" }, comparison: "none", currency: "base", filters: [],
  blocks: [
    { id: "h1", type: "heading", text: "Overview", level: 1 },
    { id: "t1", type: "text", text: "Some notes for the reader." },
    { id: "m1", type: "metric", metrics: ["total_income", "total_spending"], width: "half" },
    { id: "c1", type: "chart", query: spendingByCategory.query, visualization: { type: "donut" }, width: "half" },
    { id: "tb1", type: "table", query: spendingByCategory.query, width: "third" },
    { id: "c2", type: "chart", query: spendingByCategory.query, visualization: { type: "bar_horizontal" }, width: "full" },
    { id: "d1", type: "divider" },
  ],
};

const widthResult: studio.ReportResult = {
  schema: "billie-report-result/1", calculationVersion: studio.CALCULATION_VERSION, policyVersion: "local/1", provider: "local",
  generatedAt: "2026-12-01T10:00:00.000Z", currency: "USD", exponent: 2, period: { start: "2025-12-01", end: "2026-11-30" }, comparisonPeriod: null,
  blocks: {
    m1: dataset(
      [{ key: "total_income", kind: "metric", ref: "total_income", unit: "money" }, { key: "total_spending", kind: "metric", ref: "total_spending", unit: "money" }],
      [[500000, 200000]],
      { total_income: 500000, total_spending: 200000 },
    ),
    c1: spendingByCategory.dataset,
    tb1: spendingByCategory.dataset,
    c2: spendingByCategory.dataset,
  },
  quality: { missingRates: 0, uncategorized: 0, truncated: false, earliestData: "2024-01-01", notes: [] } as unknown as studio.ReportResult["quality"],
  exchangeRates: [],
  factsDigest: "a".repeat(64),
};

function renderReport(mode: "screen" | "print" = "screen") {
  return render(<I18nProvider initial="en"><ReportView definition={widthDefinition} result={widthResult} mode={mode} /></I18nProvider>);
}

describe("Block width — DOM structure", () => {
  it("applies the block's own width as the rendered class, independent of its neighbors", () => {
    const { container } = renderReport();
    const blocksContainer = container.querySelector(".rs-blocks")!;
    const children = Array.from(blocksContainer.children);
    const classesOf = (el: Element) => Array.from(el.classList).filter((c) => c.startsWith("rs-w-"));
    // Order matches definition order: heading, text, metric(half), chart(half), table(third), chart(full), divider.
    expect(children.map(classesOf)).toEqual([["rs-w-full"], ["rs-w-full"], ["rs-w-half"], ["rs-w-half"], ["rs-w-third"], ["rs-w-full"], ["rs-w-full"]]);
  });

  it("keeps full/half/third width classes stable when the block is re-rendered standalone (table/pivot share the same width mechanism as chart)", () => {
    const soloDefinition: studio.ReportDefinition = { ...widthDefinition, blocks: [{ id: "tb1", type: "pivot", query: { metrics: ["total_spending"], dimensions: [{ id: "category" }, { id: "account" }] }, width: "half" }] };
    const soloResult: studio.ReportResult = { ...widthResult, blocks: { tb1: dataset([{ key: "category", kind: "dimension", ref: "category" }, { key: "account", kind: "dimension", ref: "account" }, { key: "total_spending", kind: "metric", ref: "total_spending", unit: "money" }], [["Groceries", "Checking", 100]]) } };
    const { container } = render(<I18nProvider initial="en"><ReportView definition={soloDefinition} result={soloResult} mode="screen" /></I18nProvider>);
    const block = container.querySelector(".rs-blocks > *")!;
    expect(block.classList.contains("rs-w-half")).toBe(true);
  });
});

describe("Chart containers — intended size reaches the DOM", () => {
  it("uses the default (320px) plot height for a standalone chart block on screen", async () => {
    const backend = fakeBackend(populatedFacts());
    backends.push(backend);
    const { container } = render(<I18nProvider initial="en"><GeneralReport backend={backend} /></I18nProvider>);
    await screen.findByRole("article");
    const screenPlot = container.querySelector(".rc-plot") as HTMLElement;
    expect(screenPlot).toBeTruthy();
    expect(screenPlot.style.height).toBe("320px");
  });

  it("passes the section chart's print height (260px) down to the plot container", async () => {
    const definition: studio.ReportDefinition = { ...widthDefinition, blocks: [{ id: "s1", type: "section", section: "income_expense" }] };
    const result: studio.ReportResult = {
      ...widthResult,
      blocks: {
        s1: {
          section: "income_expense",
          datasets: { monthly: dataset([{ key: "date", kind: "dimension", ref: "date" }, { key: "total_income", kind: "metric", ref: "total_income", unit: "money" }, { key: "total_spending", kind: "metric", ref: "total_spending", unit: "money" }], [["2026-01", 500000, 300000]]) },
          notes: [],
        },
      },
    };
    const screenRender = render(<I18nProvider initial="en"><ReportView definition={definition} result={result} mode="screen" /></I18nProvider>);
    expect((screenRender.container.querySelector(".rc-plot") as HTMLElement).style.height).toBe("320px");
    screenRender.unmount();
    const printRender = render(<I18nProvider initial="en"><ReportView definition={definition} result={result} mode="print" /></I18nProvider>);
    expect((printRender.container.querySelector(".rc-plot") as HTMLElement).style.height).toBe("260px");
  });
});

describe("General Report — sections stay a true single column however hiddenSections is set", () => {
  it("renders the remaining sections contiguously, all full width, with no ghost cells for hidden siblings", async () => {
    const backend = fakeBackend(populatedFacts());
    backends.push(backend);
    backend.prefs = { period: { preset: "year_to_date" }, comparison: "none", currency: "base", hiddenSections: ["income_sources", "net_worth_history"] };
    render(<I18nProvider initial="en"><GeneralReport backend={backend} /></I18nProvider>);
    const report = await screen.findByRole("article");
    // data_quality is deliberately rendered outside the .rs-blocks grid (ReportView.tsx), always last and
    // always present, so it's excluded from the "grid has no ghost cells" check below on its own terms.
    const blocksContainer = report.querySelector(".rs-blocks")!;
    const sections = Array.from(blocksContainer.querySelectorAll("[data-section]"));
    expect(sections.length).toBeGreaterThan(0);
    const names = sections.map((el) => el.getAttribute("data-section"));
    expect(names).not.toContain("income_sources");
    expect(names).not.toContain("net_worth_history");
    for (const section of sections) expect(section.classList.contains("rs-w-full")).toBe(true);
    // Every direct child of the blocks grid is one of these sections: hiding a sibling removes it from the
    // DOM entirely rather than leaving an empty grid cell that would show as a gap once the 6-column grid
    // collapses to one column on a narrow screen (reports.css's 760px rule, checked below).
    expect(blocksContainer.children.length).toBe(sections.length);
    expect(report.querySelector('[data-section="data_quality"]')).toBeTruthy();
  });
});

describe("Responsive CSS — the mobile single-column collapse still exists in source", () => {
  it("keeps the 760px rule that collapses the 6-column report grid and half/third blocks to one column", () => {
    const reportsCssPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../src/reports/reports.css");
    const css = readFileSync(reportsCssPath, "utf8");
    const media = /@media \(max-width:\s*760px\)\s*{([\s\S]*?)\n}/.exec(css);
    expect(media, "the 760px responsive block was removed or restructured; jsdom cannot execute media queries, so this source check is the only guard against silently losing the mobile collapse").toBeTruthy();
    const body = media![1];
    expect(body).toMatch(/\.rs-blocks\s*{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(body).toMatch(/\.rs-w-half,\s*\.rs-w-third\s*{\s*grid-column:\s*1\s*\/\s*-1/);
  });
});

describe("Structural snapshot — representative multi-block report", () => {
  it("matches the rendered block list's structural shape (width, tag, chart/table presence)", () => {
    const { container } = renderReport();
    const shape = Array.from(container.querySelectorAll(".rs-blocks > *")).map((el) => ({
      tag: el.tagName.toLowerCase(),
      classes: Array.from(el.classList).filter((c) => c !== "rs-block" && c !== "rs-section"),
      hasChart: Boolean(el.querySelector(".rc-chart")),
      hasTable: Boolean(el.querySelector(".rc-table, .rs-table")),
    }));
    expect(shape).toMatchSnapshot();
  });
});
