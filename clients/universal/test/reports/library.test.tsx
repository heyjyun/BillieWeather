// @vitest-environment jsdom
// Report Library (workstream A): registry templates adapted to the workspace, personal and business
// groups with the accounting basis disclosed, keyword search, deterministic natural-language matching,
// and the card actions (preview, download, customize).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { studio } from "@billie/reporting";
import { I18nProvider } from "../../src/i18n";
import { Library, templateFacts } from "../../src/reports/Library";
import { clearFactsCache } from "../../src/reports/useReport";
import { fakeBackend, populatedFacts, type FakeBackend } from "./studioFixtures";

vi.mock("../../src/reports/charts/echarts", () => ({
  ensureEcharts: () => ({ init: () => ({ setOption: vi.fn(), dispose: vi.fn(), resize: vi.fn(), on: vi.fn(), off: vi.fn() }) }),
}));

let backend: FakeBackend;
function mount(features: string[], onOpenInBuilder = vi.fn()) {
  backend = fakeBackend(populatedFacts());
  render(<I18nProvider initial="en"><Library backend={backend} features={features} onOpenInBuilder={onOpenInBuilder} /></I18nProvider>);
  return onOpenInBuilder;
}
const cards = () => screen.queryAllByRole("article").filter((node) => node.hasAttribute("data-template"));
const ids = () => cards().map((card) => card.getAttribute("data-template"));

afterEach(() => { cleanup(); clearFactsCache(backend); });

describe("Report Library", () => {
  it("lists only the templates the workspace can use", () => {
    mount([]);
    expect(ids()).toEqual(studio.availableTemplates([]).map((entry) => entry.id));
    expect(ids()).not.toContain("net_worth_history");
    expect(screen.getByText(/Business reports appear when business accounting or projects are set up/)).toBeTruthy();
  });

  it("shows business templates with their accounting basis when supported", () => {
    mount(["business_accounting", "accounts", "balances"]);
    const business = screen.getByRole("region", { name: "Business" });
    const pnl = within(business).getByRole("heading", { name: "Profit and Loss" }).closest("article")!;
    expect(pnl.textContent).toContain("Accounting basis");
    expect(pnl.textContent).toContain("Cash-basis management report from your ledger; not an audited statement.");
    expect(within(screen.getByRole("region", { name: "Personal" })).queryByRole("heading", { name: "Profit and Loss" })).toBeNull();
  });

  it("describes each card: data needed, measures, visuals and formats, with aligned actions", () => {
    mount(["budgets"]);
    const card = screen.getByRole("heading", { name: "Spending Breakdown" }).closest("article")!;
    expect(card.querySelector(".rs-card-preview svg")).toBeTruthy();
    const text = card.textContent!;
    expect(text).toContain("Needs");
    expect(text).toContain("Spending");
    expect(text).toContain("Donut");
    expect(text).toContain("PDF document".split(" (")[0]);
    const actions = within(card.querySelector(".rs-card-actions") as HTMLElement).getAllByRole("button").map((button) => button.textContent);
    expect(actions).toEqual(["Preview", "Download", "Customize in Report Builder"]);
    const budget = screen.getByRole("heading", { name: "Budget versus Actual" }).closest("article")!;
    expect(budget.textContent).toContain("Budgets");
  });

  it("filters by keyword", () => {
    mount([]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search reports" }), { target: { value: "merchant" } });
    expect(ids()).toEqual(["merchant_analysis"]);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search reports" }), { target: { value: "zzzz" } });
    expect(ids()).toEqual([]);
    expect(screen.getByText("No report matches “zzzz”.")).toBeTruthy();
  });

  it("matches a described request with the deterministic resolver", () => {
    mount([]);
    const input = screen.getByRole("searchbox", { name: "Search reports" });
    fireEvent.change(input, { target: { value: "monthly financial report" } });
    fireEvent.submit(input.closest("form")!);
    expect(screen.getByText(/Best match for your request: Monthly Financial Report/)).toBeTruthy();
    expect(ids()[0]).toBe("monthly_financial_report");
    expect(backend.signal).toHaveBeenCalledWith("template_selected", { templateId: "monthly_financial_report" });
  });

  it("previews a template with the shared report view", async () => {
    mount([]);
    const card = screen.getByRole("heading", { name: "Income and Expense Report" }).closest("article")!;
    fireEvent.click(within(card).getByRole("button", { name: "Preview" }));
    const preview = screen.getByRole("region", { name: "Preview: Income and Expense Report" });
    expect(await within(preview).findByRole("article")).toBeTruthy();
    fireEvent.click(within(preview).getByRole("button", { name: "Close preview" }));
    expect(screen.queryByRole("region", { name: /Preview:/ })).toBeNull();
  });

  it("downloads a template and opens it in the Builder", async () => {
    const open = mount([]);
    const card = screen.getByRole("heading", { name: "Transaction Register" }).closest("article")!;
    fireEvent.click(within(card).getByRole("button", { name: "Download" }));
    await act(async () => { fireEvent.click(within(card).getByRole("menuitem", { name: /JSON data/ })); });
    await waitFor(() => expect(backend.saveFile).toHaveBeenCalled());
    expect(backend.recordExport).toHaveBeenCalledWith(expect.objectContaining({ format: "json", title: "Transaction Register" }));
    fireEvent.click(within(card).getByRole("button", { name: "Customize in Report Builder" }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ template: { id: "transaction_register", version: 1 } }));
  });

  it("derives card facts from the template definition", () => {
    const facts = templateFacts(studio.template("spending_breakdown")!);
    expect(facts.metrics).toEqual(["total_spending", "transaction_count"]);
    expect(facts.visuals).toEqual(expect.arrayContaining(["donut", "bar_stacked", "treemap", "table", "section"]));
  });
});
