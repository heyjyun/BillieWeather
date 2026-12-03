// @vitest-environment jsdom
// Financial Data Hub (src/pages/FinancialDataHub.tsx): the four ingestion modes share one inline
// workspace — switching the active tab swaps which panel is shown without navigating away. Import and
// Scan are covered by their own suites (universalImport.test.ts, receiptCapture.test.tsx), so they are
// replaced here with markers; this suite only covers the Hub's own tab-switching, and that Paste/Connect
// are honest about not working yet rather than pretending to.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../src/i18n";
import { FinancialDataHub } from "../src/pages/FinancialDataHub";

vi.mock("../src/pages/Import", () => ({ Import: ({ onReceipt }: { onReceipt?: () => void }) => <div data-testid="import-marker"><button type="button" onClick={onReceipt}>go to receipt</button></div> }));
vi.mock("../src/pages/Receipt", () => ({ Receipt: () => <div data-testid="receipt-marker" /> }));
vi.mock("../src/services/ocrFeature", () => ({ ocrWorkflowEnabled: () => true }));
// Offline keeps "Plan with Billie" on its simple unavailable message, so this suite never needs to mock
// the AI status/conversation network calls (see test/budgets.test.tsx).
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: null, offline: true, getToken: () => null }) }));

afterEach(cleanup);

it("shows Import by default and lets Import hand off to Scan without navigating away", async () => {
  render(<I18nProvider><FinancialDataHub /></I18nProvider>);
  expect(await screen.findByTestId("import-marker")).toBeTruthy();
  expect(screen.getByRole("tab", { name: /Import/ }).getAttribute("aria-selected")).toBe("true");
  fireEvent.click(screen.getByText("go to receipt"));
  expect(await screen.findByTestId("receipt-marker")).toBeTruthy();
  expect(screen.getByRole("tab", { name: /Scan/ }).getAttribute("aria-selected")).toBe("true");
});

it("switches tabs on click without unmounting the Hub, and is honest that Paste and Connect do not work yet", async () => {
  render(<I18nProvider><FinancialDataHub /></I18nProvider>);
  fireEvent.click(screen.getByRole("tab", { name: /Paste/ }));
  expect((await screen.findByPlaceholderText("Paste rows here…") as HTMLTextAreaElement).disabled).toBe(true);
  expect(screen.getByText(/Not available yet/)).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: /Connect/ }));
  expect(await screen.findByText("Connect Financial Accounts")).toBeTruthy();
  expect(screen.getByText(/Not available yet/)).toBeTruthy();
});
