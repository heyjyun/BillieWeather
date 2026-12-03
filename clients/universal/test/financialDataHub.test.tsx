// @vitest-environment jsdom
// Financial Data Hub (src/pages/FinancialDataHub.tsx): the four ingestion modes share one inline
// workspace — switching the active tab swaps which panel is shown without navigating away. Import and
// Scan are covered by their own suites (universalImport.test.ts, receiptCapture.test.tsx), and Paste's
// own pipeline reuse is covered by pasteImport.test.ts, so all three are replaced here with markers or a
// real-but-minimal store; this suite only covers the Hub's own tab-switching and that Connect is honest
// about not working yet rather than pretending to.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

it("shows Import by default and lets Import hand off to Scan without navigating away", async () => {
  render(<I18nProvider><FinancialDataHub /></I18nProvider>);
  expect(await screen.findByTestId("import-marker")).toBeTruthy();
  expect(screen.getByRole("tab", { name: /Import/ }).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(screen.getByText("go to receipt"));
  expect(await screen.findByTestId("receipt-marker")).toBeTruthy();
  expect(screen.getByRole("tab", { name: /Scan/ }).getAttribute("aria-selected")).toBe("true");
});

it("previews pasted rows through the same review as an import, without navigating away, and is honest that Connect does not work yet", async () => {
  render(<I18nProvider><FinancialDataHub /></I18nProvider>);
  fireEvent.click(screen.getByRole("tab", { name: /Paste/ }));
  const area = await screen.findByPlaceholderText("Paste rows here…");
  fireEvent.change(area, { target: { value: "Date,Description,Amount\n2026-01-02,Coffee,-4.50\n" } });
  fireEvent.click(screen.getByRole("button", { name: "Preview pasted rows" }));
  await waitFor(() => expect(screen.getByRole("button", { name: /Import \d+ transactions/ })).toBeTruthy());
  expect(screen.getByRole("tab", { name: /Paste/ }).getAttribute("aria-selected")).toBe("true");

  fireEvent.click(screen.getByRole("tab", { name: /Connect/ }));
  expect(await screen.findByText("Connect Financial Accounts")).toBeTruthy();
  expect(screen.getByText(/Not available yet/)).toBeTruthy();
});

// Design compliance (spec §17, mandatory): one main heading and no id used twice on any tab, the same
// check test/integration/page_structure_test.rb makes for every signed-in Rails page — this is the
// desktop SPA's equivalent "automated layout check" for a page that test can't see (it never navigates).
it("has exactly one h1 and no duplicate id on every tab (design compliance, spec §17)", async () => {
  render(<I18nProvider><FinancialDataHub /></I18nProvider>);
  for (const name of [/Import/, /Scan/, /Paste/, /Connect/]) {
    fireEvent.click(screen.getByRole("tab", { name }));
    await screen.findByRole("tab", { name, selected: true });
    const ids = Array.from(document.querySelectorAll("[id]")).map((node) => node.id);
    expect(ids.length).toBe(new Set(ids).size);
    expect(document.querySelectorAll("h1").length).toBe(1);
  }
});
