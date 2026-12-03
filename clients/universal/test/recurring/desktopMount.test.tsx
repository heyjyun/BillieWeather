// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Recurring } from "../../src/pages/Recurring";

const backend = vi.hoisted(() => ({ list: vi.fn(), summary: vi.fn() }));
const book = vi.hoisted(() => ({ ownerKey: "alice", activeDatabaseId: "personal", store: { ledger: {} }, accounts: [], customCategories: [], transactions: [] }));
vi.mock("../../src/hooks/useFinance", () => ({ useFinance: () => book }));
vi.mock("../../src/hooks/useAccount", () => ({ useAccount: () => ({}) }));
vi.mock("../../src/i18n", () => ({ useI18n: () => ({ locale: "en" }) }));
vi.mock("../../src/recurring/localBackend", () => ({ localBackend: () => backend }));
vi.mock("../../src/recurring/loanRepayment", () => ({ withLoanRepayments: () => backend }));
vi.mock("../../src/components/LocalAssetsAndLoans", () => ({ LocalAssetsAndLoans: () => null }));
afterEach(cleanup);
it("shows loading and retry, then reloads the active book when its identity changes", async () => {
  const bucket = { total: "0.00", estimated: false };
  backend.summary.mockResolvedValue({ currency: "USD", income: bucket, expenses: bucket, transfers: bucket, netCashFlow: bucket });
  backend.list.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue({ rules: [], suggestionsCount: 0 });
  HTMLDialogElement.prototype.close = vi.fn();
  const page = render(<Recurring />);
  expect(screen.getByRole("status").textContent).toContain("Loading");
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Add your first recurring entry");
  book.activeDatabaseId = "business";
  page.rerender(<Recurring />);
  expect(screen.getByRole("status").textContent).toContain("Loading");
  await screen.findByText("Add your first recurring entry");
  expect(backend.list).toHaveBeenCalledTimes(3);
});
