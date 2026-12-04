// @vitest-environment jsdom
// Reports Studio shell (workstream A): four tabs with General Report as the default, an ARIA tablist with a
// roving tabindex, the open tab kept in the URL hash, and "open in builder" across tabs. The Builder and
// My Reports (workstream D) are stubbed here; their own tests cover them.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../../src/i18n";
import { clearFactsCache } from "../../src/reports/useReport";
import { fakeBackend, populatedFacts, type FakeBackend } from "./studioFixtures";

vi.mock("../../src/reports/charts/echarts", () => ({
  ensureEcharts: () => ({ init: () => ({ setOption: vi.fn(), dispose: vi.fn(), resize: vi.fn(), on: vi.fn(), off: vi.fn() }) }),
}));
vi.mock("../../src/reports/builder/ReportBuilder", () => ({
  ReportBuilder: (props: { initialDefinition?: { title: string; template?: { id: string } }; initialUuid?: string; initialRequest?: string }) => (
    <p data-testid="builder">builder:{props.initialDefinition?.template?.id ?? props.initialDefinition?.title ?? "new"}:{props.initialUuid ?? "-"}:{props.initialRequest ?? "-"}</p>
  ),
}));
vi.mock("../../src/reports/my/MyReports", () => ({
  MyReports: (props: { onOpenInBuilder: (definition: unknown, uuid: string) => void }) => (
    <button type="button" onClick={() => props.onOpenInBuilder({ schema: "billie-report/1", title: "Saved one", period: { preset: "this_month" }, comparison: "none", currency: "base", filters: [], blocks: [] }, "uuid-1")}>open saved</button>
  ),
}));

import { ReportsStudio } from "../../src/reports/ReportsStudio";

let backend: FakeBackend;
function mount(props: Partial<Parameters<typeof ReportsStudio>[0]> = {}) {
  backend = fakeBackend(populatedFacts());
  return render(<I18nProvider initial="en"><ReportsStudio backend={backend} {...props} /></I18nProvider>);
}

afterEach(() => {
  cleanup();
  clearFactsCache(backend);
  window.history.replaceState(null, "", "/");
});

describe("Reports Studio tabs", () => {
  it("shows four tabs with General Report selected by default", async () => {
    mount();
    const tabs = within(screen.getByRole("tablist", { name: "Reports" })).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["General Report", "Report Library", "Report Builder", "My Reports"]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1]);
    const panel = screen.getByRole("tabpanel");
    expect(panel.getAttribute("aria-labelledby")).toBe(tabs[0].id);
    expect(await within(panel).findByRole("article")).toBeTruthy();
  });

  it("moves selection and focus with the arrow keys, Home and End (roving tabindex)", () => {
    mount();
    const tabs = () => screen.getAllByRole("tab");
    tabs()[0].focus();
    fireEvent.keyDown(tabs()[0], { key: "ArrowRight" });
    expect(tabs()[1].getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tabs()[1]);
    expect(tabs().map((tab) => tab.tabIndex)).toEqual([-1, 0, -1, -1]);
    fireEvent.keyDown(tabs()[1], { key: "End" });
    expect(document.activeElement).toBe(tabs()[3]);
    fireEvent.keyDown(tabs()[3], { key: "ArrowRight" });
    expect(document.activeElement).toBe(tabs()[0]);
    fireEvent.keyDown(tabs()[0], { key: "ArrowLeft" });
    expect(tabs()[3].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tabs()[3], { key: "Home" });
    expect(tabs()[0].getAttribute("aria-selected")).toBe("true");
  });

  it("keeps the open tab in the URL hash and restores it", () => {
    mount();
    fireEvent.click(screen.getByRole("tab", { name: "Report Library" }));
    expect(window.location.hash).toBe("#library");
    fireEvent.click(screen.getByRole("tab", { name: "General Report" }));
    expect(window.location.hash).toBe("");
    cleanup();
    window.history.replaceState(null, "", "/#my");
    mount();
    expect(screen.getByRole("tab", { name: "My Reports" }).getAttribute("aria-selected")).toBe("true");
  });

  it("opens a BillieCommand navigation.open deep link's tab from the hash", () => {
    window.history.replaceState(null, "", "/#library");
    mount();
    expect(screen.getByRole("tab", { name: "Report Library" }).getAttribute("aria-selected")).toBe("true");
  });

  it("runs a BillieCommand deep-link Build-with-AI request from the hash, then strips it so reload does not repeat it", async () => {
    window.history.replaceState(null, "", "/#builder?request=rent%20last%20month");
    mount();
    expect(screen.getByRole("tab", { name: "Report Builder" }).getAttribute("aria-selected")).toBe("true");
    expect((await screen.findByTestId("builder")).textContent).toBe("builder:new:-:rent last month");
    expect(window.location.hash).toBe("#builder");
  });

  it("runs a Build-with-AI request passed directly, for desktop (no real URL hash)", async () => {
    mount({ initialRequest: "coffee spending this year" });
    expect(screen.getByRole("tab", { name: "Report Builder" }).getAttribute("aria-selected")).toBe("true");
    expect((await screen.findByTestId("builder")).textContent).toBe("builder:new:-:coffee spending this year");
  });

  it("a deep link's request takes over even while already on another tab (hashchange)", async () => {
    mount();
    expect(screen.getByRole("tab", { name: "General Report" }).getAttribute("aria-selected")).toBe("true");
    window.history.replaceState(null, "", "/#builder?request=uber");
    fireEvent(window, new HashChangeEvent("hashchange"));
    expect(screen.getByRole("tab", { name: "Report Builder" }).getAttribute("aria-selected")).toBe("true");
    expect((await screen.findByTestId("builder")).textContent).toBe("builder:new:-:uber");
    expect(window.location.hash).toBe("#builder");
  });

  it("opens a Library template in the Builder", async () => {
    mount();
    fireEvent.click(screen.getByRole("tab", { name: "Report Library" }));
    const card = (await screen.findByRole("heading", { name: "Spending Breakdown" })).closest("article")!;
    fireEvent.click(within(card).getByRole("button", { name: "Customize in Report Builder" }));
    expect(screen.getByRole("tab", { name: "Report Builder" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("builder").textContent).toBe("builder:spending_breakdown:-:-");
  });

  it("opens a saved report from My Reports in the Builder with its uuid", () => {
    mount();
    fireEvent.click(screen.getByRole("tab", { name: "My Reports" }));
    fireEvent.click(screen.getByRole("button", { name: "open saved" }));
    expect(screen.getByTestId("builder").textContent).toBe("builder:Saved one:uuid-1:-");
  });

  it("opens the General Report in the Builder", async () => {
    mount();
    await screen.findByRole("article");
    fireEvent.click(screen.getByRole("button", { name: "Customize in Report Builder" }));
    await waitFor(() => expect(screen.getByTestId("builder").textContent).toBe("builder:general_financial_report:-:-"));
  });

  it("renders the business-accounting entry point", async () => {
    mount({ business: <a href="#business-accounting">Business accounting entry</a> });
    expect(await screen.findByText("Business accounting entry")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Report Library" }));
    expect(await screen.findByText("Business accounting entry")).toBeTruthy();
  });
});
