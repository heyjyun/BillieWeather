// @vitest-environment jsdom
// General Report (workstream A) with fixture facts: populated, empty, partial, negative values and long
// names; preferences; section selection; download. ECharts is mocked (no canvas in jsdom).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { studio } from "@billie/reporting";
import { I18nProvider } from "../../src/i18n";
import { GeneralReport, generalDefinition, DEFAULT_PREFERENCES } from "../../src/reports/GeneralReport";
import { clearFactsCache } from "../../src/reports/useReport";
import { facts, fakeBackend, populatedFacts, tx, type FakeBackend } from "./studioFixtures";

vi.mock("../../src/reports/charts/echarts", () => ({
  ensureEcharts: () => ({ init: () => ({ setOption: vi.fn(), dispose: vi.fn(), resize: vi.fn(), on: vi.fn(), off: vi.fn(), renderToSVGString: () => "<svg></svg>" }) }),
}));

const backends: FakeBackend[] = [];
function mount(backend: FakeBackend) {
  backends.push(backend);
  return render(<I18nProvider initial="en"><GeneralReport backend={backend} /></I18nProvider>);
}

afterEach(() => {
  cleanup();
  for (const backend of backends.splice(0)) clearFactsCache(backend);
});

describe("General Report", () => {
  it("defaults to the last 12 months with the previous period and every section", () => {
    const definition = generalDefinition(DEFAULT_PREFERENCES);
    expect(definition.period).toEqual({ preset: "last_12_months" });
    expect(definition.comparison).toBe("previous_period");
    expect(definition.blocks.map((block) => block.type === "section" && block.section)).toEqual([
      "executive_summary", "income_expense", "income_sources", "spending_composition", "cash_flow_history", "net_worth_history",
      "assets_liabilities", "budget_vs_actual", "recurring_expenses", "major_changes", "data_quality",
    ]);
  });

  it("renders a readable report from populated facts", async () => {
    const backend = fakeBackend(populatedFacts());
    mount(backend);
    const report = await screen.findByRole("article");
    expect(within(report).getByRole("heading", { level: 2, name: "General Financial Report" })).toBeTruthy();
    for (const name of ["Executive summary", "Income and spending", "Income sources", "Spending composition", "Assets and liabilities", "Data quality"]) {
      expect(within(report).getByRole("heading", { name })).toBeTruthy();
    }
    // Period totals come straight from the engine: 11 × $5,000.00 income.
    expect(report.textContent).toContain("$55,000.00");
    expect(report.textContent).toMatch(/In .* you received \$55,000\.00 and spent/);
    // Point-in-time balances are labelled with their date, not as period totals.
    const assets = report.querySelector('[data-section="assets_liabilities"]')!;
    expect(assets.textContent).toContain("As of Dec 3, 2026");
    expect(backend.facts).toHaveBeenCalledWith(studio.factsWindow(generalDefinition(DEFAULT_PREFERENCES), "2026-12-03"), expect.anything());
  });

  it("explains an empty workspace instead of showing zeros", async () => {
    mount(fakeBackend(facts()));
    expect(await screen.findByText("No records in this period")).toBeTruthy();
    expect(screen.queryByText("$0.00")).toBeNull();
  });

  it("marks partial data, keeps unknown amounts unknown and lists sections without data", async () => {
    const data = facts({
      transactions: [tx("2026-11-02", "income", 100000, ["Salary"]), tx("2026-11-04", "expense", null, ["Travel"], { originalCurrency: "EUR" })],
      quality: { missingRates: 1, uncategorized: 0, truncated: false, earliestData: "2026-11-02", notes: [] },
    });
    mount(fakeBackend(data));
    const report = await screen.findByRole("article");
    expect(within(report).getByText(/Some figures are unknown or approximate/)).toBeTruthy();
    const omitted = within(report).getByRole("region", { name: "Not included" });
    expect(omitted.textContent).toContain("Budget vs. actual");
    expect(omitted.textContent).toContain("Net worth history");
    expect(within(report).queryByRole("heading", { name: "Budget vs. actual" })).toBeNull();
  });

  it("shows a deficit as a negative figure with its own label", async () => {
    const data = facts({ transactions: [tx("2026-11-01", "income", 100000, ["Salary"]), tx("2026-11-05", "expense", 250000, ["Housing"])] });
    mount(fakeBackend(data));
    const report = await screen.findByRole("article");
    const summary = report.querySelector('[data-section="executive_summary"]')!;
    const deficit = within(summary as HTMLElement).getByText("Deficit").closest(".rs-kpi")!;
    expect(deficit.querySelector('[data-negative="true"]')?.textContent).toBe("-$1,500.00");
    expect(summary.textContent).toContain("Spending exceeded income by $1,500.00.");
  });

  it("keeps very long category and merchant names readable", async () => {
    const long = "Professional development, conferences, certifications and continuing education subscriptions";
    const data = facts({ transactions: [tx("2026-11-01", "income", 100000, ["Salary"]), tx("2026-11-05", "expense", 25000, [long], { merchant: long })] });
    mount(fakeBackend(data));
    const report = await screen.findByRole("article");
    expect(report.textContent).toContain(long);
  });

  it("persists toolbar changes and refetches only for a new window", async () => {
    const backend = fakeBackend(populatedFacts());
    mount(backend);
    await screen.findByRole("article");
    expect(backend.facts).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("Compare with"), { target: { value: "none" } });
    await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ comparison: "none" })));
    fireEvent.change(screen.getByLabelText("Reporting period"), { target: { value: "this_month" } });
    await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ period: { preset: "this_month" } })));
    const window = studio.factsWindow({ period: { preset: "this_month" }, comparison: "none" }, "2026-12-03");
    await waitFor(() => expect(backend.facts).toHaveBeenLastCalledWith(window, expect.anything()));
  });

  it("restores saved preferences and lets the person exclude sections", async () => {
    const backend = fakeBackend(populatedFacts());
    backend.prefs = { period: { preset: "year_to_date" }, comparison: "none", currency: "base", hiddenSections: ["major_changes"] };
    mount(backend);
    const report = await screen.findByRole("article");
    expect((screen.getByLabelText("Reporting period") as HTMLSelectElement).value).toBe("year_to_date");
    expect(report.querySelector('[data-section="major_changes"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Sections ·/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Income sources" }));
    await waitFor(() => expect(backend.savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ hiddenSections: ["major_changes", "income_sources"] })));
    await waitFor(() => expect(document.querySelector('[data-section="income_sources"]')).toBeNull());
    expect((screen.getByRole("checkbox", { name: "Data quality" }) as HTMLInputElement).disabled).toBe(true);
  });

  it("downloads through the export engine, saves the file and records metadata only", async () => {
    const backend = fakeBackend(populatedFacts());
    mount(backend);
    await screen.findByRole("article");
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toContain("JSON data.json");
    await act(async () => { fireEvent.click(within(menu).getByRole("menuitem", { name: /JSON data/ })); });
    await waitFor(() => expect(backend.saveFile).toHaveBeenCalled());
    expect(backend.saved[0].filename).toMatch(/\.json$/);
    expect(backend.recordExport).toHaveBeenCalledWith(expect.objectContaining({ format: "json", scope: "report", status: "completed", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }));
    expect(backend.signal).toHaveBeenCalledWith("report_exported", expect.objectContaining({ format: "json", templateId: "general_financial_report" }));
  });

  it("offers every report-scoped format in the Download menu", async () => {
    mount(fakeBackend(populatedFacts()));
    await screen.findByRole("article");
    fireEvent.click(screen.getByRole("button", { name: "Download" }));
    const offered = within(screen.getByRole("menu")).getAllByRole("menuitem").map((item) => item.textContent?.split(".").pop());
    const reportScoped = studio.EXPORT_FORMATS.filter((entry) => entry.scopes.includes("report")).map((entry) => entry.extension);
    expect(offered).toEqual(reportScoped);
    expect(offered).toEqual(expect.arrayContaining(["pdf", "xlsx", "html", "json", "docx", "pptx", "zip"]));
  });

  it("exports one section dataset from its own Export menu (block scope, images only for charts)", async () => {
    const backend = fakeBackend(populatedFacts());
    mount(backend);
    await screen.findByRole("article");
    const menus = screen.getAllByRole("button", { name: /^Export / });
    expect(menus.length).toBeGreaterThan(1);
    const names = menus.map((button) => button.getAttribute("aria-label"));
    expect(new Set(names).size).toBe(names.length);
    const section = document.querySelector<HTMLElement>("[data-section='spending_composition']")!;
    const button = within(section).getAllByRole("button", { name: /^Export / })[0];
    fireEvent.click(button);
    const items = within(screen.getByRole("menu")).getAllByRole("menuitem").map((item) => item.textContent?.split(".").pop());
    expect(items).toEqual(expect.arrayContaining(["csv", "png", "svg"]));
    await act(async () => { fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: /CSV/ })); });
    await waitFor(() => expect(backend.saveFile).toHaveBeenCalled());
    expect(backend.saved[0].filename).toMatch(/\.csv$/);
    expect(backend.recordExport).toHaveBeenCalledWith(expect.objectContaining({ format: "csv", scope: "block", blockKey: "spending_composition", status: "completed" }));
  });

  it("shows an offline state with a retry when facts cannot be fetched", async () => {
    const { ReportsBackendError } = await import("../../src/reports/backend");
    let fail = true;
    const backend = fakeBackend(async () => { if (fail) throw new ReportsBackendError("network"); return populatedFacts(); });
    mount(backend);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("offline");
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("article")).toBeTruthy();
  });

  it("offers AI commentary only when the backend has it, and labels it", async () => {
    mount(fakeBackend(populatedFacts()));
    await screen.findByRole("article");
    expect(screen.queryByRole("button", { name: "Add AI commentary" })).toBeNull();
    cleanup();
    const commentary = vi.fn(async () => ({ text: "Spending was steady.", layer: "S2" as const }));
    mount(fakeBackend(populatedFacts(), { commentary }));
    await screen.findByRole("article");
    fireEvent.click(screen.getByRole("button", { name: "Add AI commentary" }));
    expect(await screen.findByText("Spending was steady.")).toBeTruthy();
    expect(screen.getByText(/Written by AI \(S2\)/)).toBeTruthy();
  });
});
