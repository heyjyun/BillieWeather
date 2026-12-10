// @vitest-environment jsdom
// R5b remediation: date-only formatting west of UTC, insight action failures surfaced, keyboard-reachable
// chart legends, and stale Report Library describe results.
process.env.TZ = "America/Chicago";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatDateOnly } from "../src/pages/BudgetsHome";
import { InsightCard } from "../src/insights/InsightCard";
import { insightsMessages } from "../src/i18n/insights";
import type { InsightCardData } from "../src/insights/types";
import { CategoriesDonut } from "../src/categories/CategoriesCharts";
import { pageCopy as categoriesCopy } from "../src/categories/categoriesMessages";
import { RecurringCharts } from "../src/recurring/RecurringCharts";
import { pageCopy as recurringCopy } from "../src/recurring/recurringMessages";
import { I18nProvider } from "../src/i18n";
import { Library } from "../src/reports/Library";
import { clearFactsCache } from "../src/reports/useReport";
import { fakeBackend, populatedFacts, type FakeBackend } from "./reports/studioFixtures";

vi.mock("../src/reports/charts/echarts", () => ({
  ensureEcharts: () => ({ init: () => ({ setOption: vi.fn(), dispose: vi.fn(), resize: vi.fn(), on: vi.fn(), off: vi.fn() }) }),
}));

afterEach(cleanup);

describe("C1 date-only formatting", () => {
  it("runs in a zone west of UTC", () => { expect(new Date(2026, 0, 1).getTimezoneOffset()).toBeGreaterThan(0); });
  it("shows the calendar day, not the previous day", () => {
    expect(formatDateOnly("2026-12-01", "en")).toBe("12/1/2026");
    expect(formatDateOnly("2026-01-01", "en")).toBe("1/1/2026");
    // the pre-fix expression, kept to prove the zone really reproduces the bug
    expect(new Date("2026-12-01").toLocaleDateString("en")).toBe("11/30/2026");
  });
});

const copy = insightsMessages.en!;
const fm = (c: number, cur: string) => `${cur} ${c / 100}`;
function card(): InsightCardData {
  return {
    id: "42", kind: "general", category: "cash_flow", priority: "high", title: "T", description: "D", evidence: [], explanation: "E",
    impact: {amount_cents: null, currency: null, direction: null}, recommended_action: null, context: {},
    data_freshness: {as_of: "2026-12-01T00:00:00Z", coverage: null}, generated_at: "2026-12-03T00:00:00Z", confidence: null,
    feedback: null, action_state: "new", outcome_state: "pending",
  } as unknown as InsightCardData;
}

describe("C2 insight action failures", () => {
  it("surfaces a rejected dismiss and keeps the card", async () => {
    const onEvent = vi.fn((kind: string) => kind === "dismissed" ? Promise.reject(new Error("net")) : Promise.resolve());
    render(<InsightCard card={card()} copy={copy} locale="en" onEvent={onEvent as never} onRate={vi.fn()} onWithdrawRating={vi.fn()} formatMoney={fm} />);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByText(copy.dismiss));
    expect((await screen.findByRole("alert")).textContent).toBe(copy.actionFailed);
    expect(screen.getByText("T")).toBeTruthy();
  });
  it("surfaces a rejected later, rate and withdraw", async () => {
    const onEvent = vi.fn((kind: string) => kind === "deferred" ? Promise.reject(new Error("x")) : Promise.resolve());
    const onRate = vi.fn().mockRejectedValue(new Error("x"));
    render(<InsightCard card={card()} copy={copy} locale="en" onEvent={onEvent as never} onRate={onRate} onWithdrawRating={vi.fn()} formatMoney={fm} />);
    fireEvent.click(screen.getByText(copy.later));
    await screen.findByRole("alert");
    cleanup();
    render(<InsightCard card={card()} copy={copy} locale="en" onEvent={vi.fn().mockResolvedValue(undefined)} onRate={onRate} onWithdrawRating={vi.fn()} formatMoney={fm} />);
    fireEvent.click(screen.getByLabelText(copy.helpful));
    fireEvent.click(screen.getByText(copy.submit));
    expect((await screen.findByRole("alert")).textContent).toBe(copy.actionFailed);
    expect(screen.getByText(copy.submit)).toBeTruthy(); // still in the picking view, nothing lost
    cleanup();
    const withdraw = vi.fn().mockRejectedValue(new Error("x"));
    const rated = {...card(), feedback: {rating: "helpful", reasons: [], note: ""}} as unknown as InsightCardData;
    render(<InsightCard card={rated} copy={copy} locale="en" onEvent={vi.fn().mockResolvedValue(undefined)} onRate={onRate} onWithdrawRating={withdraw} formatMoney={fm} />);
    fireEvent.click(screen.getByText(copy.withdrawRating));
    await screen.findByRole("alert");
  });
  it("has the message in every locale", () => {
    for (const [locale, c] of Object.entries(insightsMessages)) expect(c.actionFailed, locale).toBeTruthy();
  });
});

describe("C3 legends are keyboard reachable", () => {
  it("categories legend uses real buttons", () => {
    const onSelect = vi.fn();
    const rows = [{ id: "1", description: "x", originalDescription: null, amount: "-5", currency: "USD", amountReportCurrency: "-5", bookedOn: "2026-12-01", category: "Food", tags: [], merchantName: null, projectName: null, accountId: null, accountName: null, kind: "expense", excluded: false, isTransfer: false, note: null }];
    render(<CategoriesDonut rows={rows as never} c={categoriesCopy("en")} money={(a) => String(a)} currency="USD" onSelect={onSelect} />);
    const button = screen.getByRole("button", { name: /Food/ });
    expect(button.tagName).toBe("BUTTON");
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledWith("Food");
  });
  it("recurring legend uses real buttons", () => {
    const onSelect = vi.fn();
    const row = { id: "r", uuid: "r", name: "Rent", kind: "expense", category: "Housing", tags: [], merchantName: null, accountId: "a", toAccountId: null, currency: "USD", amount: "100.00", amountKind: "fixed", estimatedMin: null, estimatedMax: null, frequency: "monthly", interval: 1, startOn: "2026-01-01", endOn: null, occurrencesLimit: null, nextOn: "2026-12-05", paused: false, scheduleStatus: "active", recordingMethod: "auto", personalOrBusiness: null, note: null, description: null, upcoming: [], fixedAssetCashFlowId: null };
    render(<RecurringCharts rows={[row] as never} c={recurringCopy("en")} fmt={{ money: (a) => String(a), date: (d) => String(d) }} today="2026-12-01" onSelectCategory={onSelect} />);
    const button = screen.getByRole("button", { name: /Housing/ });
    fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledWith("Housing");
  });
});

describe("C4 Library describe requests", () => {
  let backend: FakeBackend;
  afterEach(() => clearFactsCache(backend));
  const deferred = () => { let resolve!: (v: unknown) => void, reject!: (e: unknown) => void; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
  function mount(generate: ReturnType<typeof vi.fn>) {
    backend = fakeBackend(populatedFacts(), { generateDefinition: generate as never });
    render(<I18nProvider initial="en"><Library backend={backend} features={[]} onOpenInBuilder={vi.fn()} /></I18nProvider>);
    return screen.getByRole("searchbox", { name: "Search reports" });
  }
  const submit = (input: HTMLElement, text: string) => { fireEvent.change(input, { target: { value: text } }); fireEvent.submit(input.closest("form")!); };

  it("surfaces a failed generation", async () => {
    const d = deferred();
    const generate = vi.fn(() => d.promise);
    const input = mount(generate);
    submit(input, "zebra quarterly pivot of dining by weekday");
    await waitFor(() => expect(generate).toHaveBeenCalled());
    await act(async () => { d.reject(new Error("offline")); await d.promise.catch(() => undefined); });
    expect(await screen.findAllByText(/could not generate a custom report/)).not.toHaveLength(0);
  });

  it("ignores a stale result after a newer submit", async () => {
    const first = deferred(), second = deferred();
    const generate = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const input = mount(generate);
    fireEvent.change(input, { target: { value: "zebra quarterly pivot of dining by weekday" } });
    fireEvent.submit(input.closest("form")!);
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
    const outcome = (title: string) => ({ level: 1, definition: { schema: "billie-report/1", title, period: { preset: "last_12_months" }, comparison: "none", currency: "base", filters: [], blocks: [] }, explanation: { key: "generated" } });
    await act(async () => { second.resolve(outcome("FRESH TWO")); await second.promise; });
    expect(screen.getAllByText(/FRESH TWO/)).not.toHaveLength(0);
    await act(async () => { first.resolve(outcome("STALE ONE")); await first.promise; });
    expect(document.body.textContent).not.toContain("STALE ONE");
    expect(screen.getAllByText(/FRESH TWO/)).not.toHaveLength(0);
  });
});
