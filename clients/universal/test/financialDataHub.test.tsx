// @vitest-environment jsdom
// Financial Data Hub (src/pages/FinancialDataHub.tsx): the four ingestion modes share one inline
// workspace — switching the active tab swaps which panel is shown without navigating away. Import and
// Scan are covered by their own suites (universalImport.test.ts, receiptCapture.test.tsx), and Paste's
// own pipeline reuse is covered by pasteImport.test.ts, so all three are replaced here with markers or a
// real-but-minimal store; this suite only covers the Hub's own tab-switching and that Connect is honest
// about not working yet rather than pretending to.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../src/i18n";
import { FinancialDataHub } from "../src/pages/FinancialDataHub";
import { newStore } from "./helpers";

const finance = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => finance.current, useOptionalCategoryTree: () => null }));
vi.mock("../src/pages/Import", () => ({ Import: ({ onReceipt }: { onReceipt?: () => void }) => <div data-testid="import-marker"><button type="button" onClick={onReceipt}>go to receipt</button></div> }));
vi.mock("../src/pages/Receipt", () => ({ Receipt: () => <div data-testid="receipt-marker" /> }));
vi.mock("../src/services/ocrFeature", async (importOriginal) => ({ ...(await importOriginal<typeof import("../src/services/ocrFeature")>()), ocrWorkflowEnabled: () => true }));
// Offline keeps "Plan with Billie" on its simple unavailable message, so this suite never needs to mock
// the AI status/conversation network calls (see test/budgets.test.tsx).
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: null, offline: true, getToken: () => null }) }));

beforeEach(async () => {
  const { store } = await newStore();
  finance.current = { store, refresh: vi.fn(async () => undefined), currency: "USD", customCategories: [] };
});
afterEach(cleanup);

// The page has two separate tablists (the four ingestion modes, and the Overview/Connections/History/
// Review Queue section below them) — "Connect" and "Connections" both match a loose name regex across
// the two, so mode-tab lookups are scoped to #hub-tabs specifically.
function modeTabs() {
  return within(document.getElementById("hub-tabs")!);
}

it("shows Import by default and lets Import hand off to Scan without navigating away", async () => {
  render(<I18nProvider><FinancialDataHub /></I18nProvider>);
  expect(await screen.findByTestId("import-marker")).toBeTruthy();
  expect(modeTabs().getByRole("tab", { name: /Import/ }).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(screen.getByText("go to receipt"));
  expect(await screen.findByTestId("receipt-marker")).toBeTruthy();
  expect(modeTabs().getByRole("tab", { name: /Scan/ }).getAttribute("aria-selected")).toBe("true");
});

it("previews pasted rows through the same review as an import, without navigating away, and is honest that Connect does not work yet", async () => {
  render(<I18nProvider><FinancialDataHub /></I18nProvider>);
  fireEvent.click(modeTabs().getByRole("tab", { name: /Paste/ }));
  const area = await screen.findByPlaceholderText("Paste rows here…");
  fireEvent.change(area, { target: { value: "Date,Description,Amount\n2026-01-02,Coffee,-4.50\n" } });
  fireEvent.click(screen.getByRole("button", { name: "Preview pasted rows" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /Import \d+ transactions/ })).toBeTruthy());
  expect(modeTabs().getByRole("tab", { name: /Paste/ }).getAttribute("aria-selected")).toBe("true");

  fireEvent.click(modeTabs().getByRole("tab", { name: "Connect" }));
  expect(await screen.findByText("Connect Financial Accounts")).toBeTruthy();
  expect(screen.getByText(/Not available yet/)).toBeTruthy();
});

// Design compliance (spec §17, mandatory): one main heading and no id used twice on any tab, the same
// check test/integration/page_structure_test.rb makes for every signed-in Rails page — this is the
// desktop SPA's equivalent "automated layout check" for a page that test can't see (it never navigates).
it("has exactly one h1 and no duplicate id on every tab (design compliance, spec §17)", async () => {
  render(<I18nProvider><FinancialDataHub /></I18nProvider>);
  for (const name of [/Import/, /Scan/, /Paste/, "Connect"]) {
    fireEvent.click(modeTabs().getByRole("tab", { name }));
    await modeTabs().findByRole("tab", { name, selected: true });
    const ids = Array.from(document.querySelectorAll("[id]")).map((node) => node.id);
    expect(ids.length).toBe(new Set(ids).size);
    expect(document.querySelectorAll("h1").length).toBe(1);
  }
});

// §10-12: real counts from the actual local database (not a guess), and an honest "not built yet"
// state everywhere the backing feature — Connect, the review queue — doesn't exist. The coverage matrix
// itself (§10.2) has its own test below; the Coverage *tile* still reads "Unknown" since the matrix
// doesn't roll up into a single precise percentage (spec explicitly forbids guessing one).
it("shows real data-quality metrics and honest Connections/Review Queue states in the Overview section", async () => {
  const { store } = finance.current as { store: import("../src/services/store").FinanceStore };
  await store.ledger.setBookCurrency("USD");
  const account = await store.ledger.createAccount({ name: "ZXQ Checking", type: "checking", openingBalanceCents: 0 });
  await store.ledger.createEntry({ kind: "expense", amountCents: 450, occurredOn: "2026-01-02", accountId: account.id, category: "Food", description: "ZXQ Coffee" });
  render(<I18nProvider><FinancialDataHub /></I18nProvider>);

  const overview = within(document.getElementById("hub-overview-panel")!.parentElement!);
  expect(await screen.findByText("1")).toBeTruthy(); // Transactions tile: the one entry just created
  expect(screen.getByText("Unknown")).toBeTruthy(); // Coverage: §10.2 matrix not built yet
  expect(screen.getByText("Insufficient Data")).toBeTruthy(); // Need Review: §12 queue not built yet

  fireEvent.click(overview.getByRole("tab", { name: "Connections" }));
  expect(await screen.findByText(/Not available yet/)).toBeTruthy();

  fireEvent.click(overview.getByRole("tab", { name: "Review Queue" }));
  expect(await screen.findByText(/review queue isn't built yet/)).toBeTruthy();
});

// §10.2: a real per-account, per-month matrix, and clicking a flagged period switches to Import and
// names the account/period that needs attention — never silently, and never a fabricated percentage.
it("renders the Account Data Coverage matrix from real records and focuses Import on a flagged period", async () => {
  const { store } = finance.current as { store: import("../src/services/store").FinanceStore };
  await store.ledger.setBookCurrency("USD");
  const account = await store.ledger.createAccount({ name: "ZXQ Checking", type: "checking", openingBalanceCents: 0 });
  await store.sql.execute("UPDATE accounts SET created_at = ? WHERE id = ?", ["2020-01-01T00:00:00.000Z", account.id]);
  // Give the account one real statement two months ago, so it's established as having a statement
  // cadence at all — otherwise a never-statemented account reads "unknown", not "missing" (§10.2: "do
  // not assume every account has monthly statement cycles"). The month in between is then a real gap.
  const twoMonthsAgo = new Date(); twoMonthsAgo.setUTCMonth(twoMonthsAgo.getUTCMonth() - 2, 15);
  await store.sql.execute(
    "INSERT INTO statements (sha256, filename, currency, source, source_format, account_id, closing_balance_on, closing_balance_cents, imported_at, transaction_count) VALUES ('h1','old.csv','USD','local','csv',?,?,0,?,1)",
    [account.id, twoMonthsAgo.toISOString().slice(0, 10), twoMonthsAgo.toISOString()],
  );
  render(<I18nProvider><FinancialDataHub /></I18nProvider>);

  const overview = within(document.getElementById("hub-overview-panel")!.parentElement!);
  expect(await overview.findByText("ZXQ Checking")).toBeTruthy();
  const missingCell = await overview.findAllByRole("button", { name: /ZXQ Checking.*Missing/ });
  expect(missingCell.length).toBeGreaterThan(0);

  fireEvent.click(missingCell[0]);
  expect(modeTabs().getByRole("tab", { name: /Import/ }).getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByText(/Showing Import for ZXQ Checking/)).toBeTruthy();
});
