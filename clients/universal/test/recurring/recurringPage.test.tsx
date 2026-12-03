// @vitest-environment jsdom
// Regression coverage for a real Production incident (2026-12-03): the Recurring & Bills page rendered
// completely blank. The root cause there was a stale deployed bundle, not a source bug, but there was
// also no test anywhere that mounted RecurringPage itself — so a genuine render-time crash (an
// uncaught TypeError reading a summary bucket) would have shipped silently. These tests mount the real
// component with populated and empty data, and exercise the malformed-payload contract that guards it.
import { cleanup, render, screen } from "@testing-library/react";
import { RecurringPage, type PageData } from "../../src/recurring/RecurringPage";
import type { RecurringBackend } from "../../src/recurring/backend";
import { summaryFromJson } from "../../web/recurringBackend";
import type { RuleRow, Summary } from "../../src/recurring/model";

afterEach(cleanup);

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});

const accounts = [{ id: "1", name: "Checking", currency: "USD" }];

function bucket(total: string | null): Summary["income"] { return { total, estimated: false }; }

const summary: Summary = {
  period: "this_month", from: "2026-12-01", to: "2026-12-31", currency: "USD",
  income: bucket("3000.00"), expenses: bucket("1200.00"), transfers: bucket("0"), netCashFlow: bucket("1800.00"),
};

const rule: RuleRow = {
  id: "1", uuid: "u1", name: "Rent", kind: "expense", category: "Rent and housing", tags: [], merchantName: null,
  accountId: "1", toAccountId: null, currency: "USD", amount: "1200.00", destinationAmount: null, fee: null,
  amountKind: "fixed", estimatedMin: null, estimatedMax: null, frequency: "monthly", interval: 1,
  startOn: "2026-01-01", endOn: null, occurrencesLimit: null, nextOn: "2026-12-05", paused: false,
  scheduleStatus: "active", recordingMethod: "confirm_before_recording", personalOrBusiness: "personal",
  note: null, description: null, upcoming: ["2026-12-05"], fixedAssetCashFlowId: null,
};

function stubBackend(overrides: Partial<RecurringBackend> = {}): RecurringBackend {
  return {
    list: vi.fn().mockResolvedValue({ rules: [rule], suggestionsCount: 0, matchSuggestionsCount: 0 }),
    summary: vi.fn().mockResolvedValue(summary),
    create: vi.fn(), update: vi.fn(), destroy: vi.fn(), toggle: vi.fn(), skip: vi.fn(), confirmOccurrence: vi.fn(),
    postDue: vi.fn(), suggestions: vi.fn().mockResolvedValue([]), confirmSuggestion: vi.fn(), dismissSuggestion: vi.fn(),
    ...overrides,
  } as unknown as RecurringBackend;
}

function pageData(overrides: Partial<PageData> = {}): PageData {
  return {
    rules: [rule], summary, suggestionsCount: 0, matchSuggestionsCount: 0, accounts, categories: ["Rent and housing"],
    locale: "en", today: "2026-12-03", hasTransactionHistory: true, editUrlTemplate: "/app/recurring/__ID__/edit",
    ...overrides,
  };
}

it("renders the populated state: summary cards, nav and the rule list, not a blank page", () => {
  render(<RecurringPage initial={pageData()} backend={stubBackend()} />);
  expect(screen.getByText("Rent")).toBeTruthy();
  // The exact bug this guards: summary.income/expenses/transfers/netCashFlow buckets must render
  // without a page-ending throw. If any bucket were ever undefined, this line would already have crashed.
  expect(screen.getByText("$3,000.00")).toBeTruthy();
  expect(screen.getAllByText("$1,200.00").length).toBeGreaterThan(0);
});

it("renders empty-state guidance instead of a blank page when there are no recurring entries", () => {
  render(<RecurringPage initial={pageData({ rules: [] })} backend={stubBackend({ list: vi.fn().mockResolvedValue({ rules: [], suggestionsCount: 0, matchSuggestionsCount: 0 }) })} />);
  expect(screen.queryByText("Rent")).toBeNull();
  // RecurringEmptyState's own heading/add-first copy, not an empty <main>.
  expect(document.querySelector(".rb-empty-state")).toBeTruthy();
  expect(document.body.textContent?.trim().length).toBeGreaterThan(0);
});

it("a zero-total summary (new workspace, nothing posted yet) still renders every bucket", () => {
  const zero = { period: "this_month", from: "2026-12-01", to: "2026-12-31", currency: "USD",
    income: bucket("0"), expenses: bucket("0"), transfers: bucket("0"), netCashFlow: bucket("0") } as const;
  render(<RecurringPage initial={pageData({ rules: [], summary: zero })} backend={stubBackend()} />);
  expect(screen.getAllByText("$0.00").length).toBeGreaterThan(0);
});

// summaryFromJson is the one guard standing between a malformed/incomplete backend payload and the
// render-time crash above (RecurringPage assumes summary.income/expenses/transfers/netCashFlow are all
// present). Any bucket missing must fail fast here, not reach the component.
describe("summaryFromJson: the contract that must hold for RecurringPage's buckets to be safe", () => {
  const valid = { period: "this_month", from: "2026-12-01", to: "2026-12-31", currency: "USD",
    income: { total: "1", estimated: false }, expenses: { total: "1", estimated: false },
    transfers: { total: "1", estimated: false }, net_cash_flow: { total: "1", estimated: false } };

  it("accepts a fully-populated payload", () => {
    expect(() => summaryFromJson(valid)).not.toThrow();
  });

  it.each(["income", "expenses", "transfers", "net_cash_flow"])("rejects a payload missing the %s bucket", (key) => {
    const broken = { ...valid, [key]: undefined };
    expect(() => summaryFromJson(broken)).toThrow();
  });

  it("rejects a non-string currency", () => {
    expect(() => summaryFromJson({ ...valid, currency: null })).toThrow();
  });
});
