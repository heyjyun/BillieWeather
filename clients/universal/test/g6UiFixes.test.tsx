// @vitest-environment jsdom
// Audit round G6: PWA-068 month-start input, PWA-206 credit-line save failures, PWA-207 category expand revert,
// PWA-208 safe tax links, and the R6 nits (Library status on query change, feedback failure reset on cancel).
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CategoryTree as Tree } from "@billie/finance-core";
import { Budgets } from "../src/pages/Budgets";
import { CategoryTree } from "../src/components/CategoryTree";
import { SafeLink, safeHttpUrl } from "../src/components/tax/common";
import { FeedbackControls } from "../src/insights/FeedbackControls";
import { insightsMessages } from "../src/i18n/insights";
import { I18nProvider } from "../src/i18n";
import { Library } from "../src/reports/Library";
import { clearFactsCache } from "../src/reports/useReport";
import { localBackend } from "../src/accounts/localBackend";
import { fakeBackend, populatedFacts, type FakeBackend } from "./reports/studioFixtures";

const finance = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => finance.current, useOptionalCategoryTree: () => null }));
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: null, offline: true, getToken: () => null }) }));
vi.mock("../src/reports/charts/echarts", () => ({
  ensureEcharts: () => ({ init: () => ({ setOption: vi.fn(), dispose: vi.fn(), resize: vi.fn(), on: vi.fn(), off: vi.fn() }) }),
}));
afterEach(cleanup);

describe("PWA-208 safeHttpUrl", () => {
  it("accepts http(s) only", () => {
    expect(safeHttpUrl("https://www.irs.gov/x")).toBe("https://www.irs.gov/x");
    expect(safeHttpUrl("http://a.test/")).toBe("http://a.test/");
    for (const bad of ["javascript:alert(1)", " JaVaScript:alert(1)", "data:text/html,x", "file:///etc/passwd", "//evil.test", "not a url", "", null, undefined]) expect(safeHttpUrl(bad as never)).toBeNull();
  });
  it("renders an unsafe URL as plain text, not a link", () => {
    render(<><SafeLink href="javascript:alert(1)">Bad</SafeLink><SafeLink href="https://ok.test/">Good</SafeLink></>);
    expect(screen.queryByRole("link", { name: "Bad" })).toBeNull();
    expect(screen.getByText("Bad")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Good" }).getAttribute("href")).toBe("https://ok.test/");
  });
});

describe("PWA-206 credit-line save failure", () => {
  it("reports which accounts lost their structured profile, and still writes the note", async () => {
    const updateAccount = vi.fn(async () => undefined);
    const ledger = { createAccounts: vi.fn(async () => [{ id: 7, name: "Visa" }]), updateAccount } as never;
    const credit = { save: vi.fn(async () => { throw new Error("boom"); }) };
    const backend = localBackend({ ledger, credit, rows: () => [], today: () => "2026-12-02", primary: () => "USD", refresh: async () => {} });
    const result = await backend.createAccounts([{ name: "Visa", type: "credit_card", currency: "USD", institution: "", last4: "", amount: "", date: "", creditLimit: "1000", availableCredit: "500", note: "n" } as never], "text", "k");
    expect(result.ids).toEqual(["7"]);
    expect(result.creditProfileFailed).toEqual(["Visa"]);
    expect(updateAccount).toHaveBeenCalledWith(7, { note: "n" });
  });
});

describe("PWA-207 category expand", () => {
  it("reverts the row when the save fails", async () => {
    const setCategoryExpanded = vi.fn(async () => { throw new Error("db"); });
    finance.current = { store: { ledger: { setCategoryExpanded } }, categoryTree: new Tree([
      { name: "Food", parent: null, key: null, kind: "expense", sortOrder: 0, hidden: false, expanded: true },
      { name: "Snacks", parent: "Food", key: null, kind: "expense", sortOrder: 0, hidden: false, expanded: true },
    ]), refresh: vi.fn(async () => undefined) };
    render(<I18nProvider><CategoryTree /></I18nProvider>);
    const toggle = document.querySelector("button[aria-expanded]") as HTMLButtonElement;
    expect(toggle).toBeTruthy();
    const before = toggle.getAttribute("aria-expanded");
    fireEvent.click(toggle);
    await waitFor(() => expect(setCategoryExpanded).toHaveBeenCalled());
    await waitFor(() => expect((document.querySelector("button[aria-expanded]") as HTMLButtonElement).getAttribute("aria-expanded")).toBe(before));
  });
});

describe("PWA-068 month-start day", () => {
  function mount(setMonthStartDay: (d: number) => Promise<void>) {
    finance.current = {
      store: { sql: { select: async () => [] }, ledger: { budgets: async () => [], dimensions: async () => [], monthStartDay: async () => 1, setMonthStartDay, saveBudget: vi.fn(), deleteBudget: vi.fn(), setBudgetView: vi.fn() } },
      categoryTree: new Tree([]), customCategories: [], accounts: [{ id: 1, name: "Checking", currency: "USD" }], currency: "USD", transactions: [], refresh: vi.fn(async () => undefined),
    };
    render(<I18nProvider><Budgets /></I18nProvider>);
  }
  const input = async () => { fireEvent.click(await screen.findByRole("button", { name: "Create manually" })); return (await screen.findByRole("spinbutton", { name: /Month starts on day/ })) as HTMLInputElement; };

  it("clamps and rounds into the field, then saves", async () => {
    const save = vi.fn(async () => undefined);
    mount(save);
    const field = await input();
    fireEvent.change(field, { target: { value: "99" } });
    fireEvent.blur(field);
    await waitFor(() => expect(save).toHaveBeenCalledWith(28));
    expect(field.value).toBe("28");
  });
  it("reverts to the saved value and shows an error when the save fails", async () => {
    mount(vi.fn(async () => { throw new Error("db"); }));
    const field = await input();
    fireEvent.change(field, { target: { value: "5" } });
    fireEvent.blur(field);
    expect((await screen.findByRole("alert")).textContent).toBe("Something went wrong.");
    expect(field.value).toBe("1");
  });
});

describe("R6 nits", () => {
  it("Library clears the generation failure when the query changes", async () => {
    let reject!: (e: unknown) => void;
    const promise = new Promise((_, r) => { reject = r; });
    const backend: FakeBackend = fakeBackend(populatedFacts(), { generateDefinition: (() => promise) as never });
    render(<I18nProvider initial="en"><Library backend={backend} features={[]} onOpenInBuilder={vi.fn()} /></I18nProvider>);
    const input = screen.getByRole("searchbox", { name: "Search reports" });
    fireEvent.change(input, { target: { value: "zebra quarterly pivot of dining by weekday" } });
    fireEvent.submit(input.closest("form")!);
    await act(async () => { reject(new Error("offline")); await promise.catch(() => undefined); });
    expect(await screen.findAllByText(/could not generate a custom report/)).not.toHaveLength(0);
    fireEvent.change(input, { target: { value: "zebra" } });
    expect(screen.queryAllByText(/could not generate a custom report/)).toHaveLength(0);
    clearFactsCache(backend);
  });

  it("FeedbackControls drops the failure note on cancel", async () => {
    const copy = insightsMessages.en!;
    const card = { id: "1", feedback: null } as never;
    render(<FeedbackControls card={card} copy={copy} onRate={vi.fn().mockRejectedValue(new Error("x"))} onWithdraw={vi.fn()} />);
    fireEvent.click(screen.getAllByRole("button")[0]);
    fireEvent.click(screen.getByText(copy.submit));
    expect(await screen.findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByText(copy.cancel));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getAllByRole("button")[0]);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
