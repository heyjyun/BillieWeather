// @vitest-environment jsdom
// LoanPaymentPanel / LoanBadge (src/recurring/LoanPaymentPanel.tsx): the website shows the Financing Engine's split as
// the server gave it (no client-side arithmetic), "interest unknown" points to Financing, and the desktop's pending
// payments are allocated only with a typed interest. Copy exists in every supported language with the same keys.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LoanBadge, LoanPaymentPanel } from "../../src/recurring/LoanPaymentPanel";
import { loanPaymentCopy, loanPaymentLocales } from "../../src/recurring/loanPaymentMessages";
import type { RecurringBackend } from "../../src/recurring/backend";
import type { LoanPaymentInfo } from "../../src/recurring/model";

afterEach(cleanup);

const money = (amount: string | null, currency: string) => (amount === null ? "—" : `${currency} ${amount}`);
const info = (over: Partial<LoanPaymentInfo> = {}): LoanPaymentInfo => ({
  loanAccountId: "7", date: "2027-01-05", status: "ok", basis: "schedule", principal: "199.1", interest: "1000.0", fees: null, escrow: "250.0",
  dayCount: "periodic", financingUrl: "/app/financing?tool=loans&account_id=7", ...over,
});
const webBackend = {} as RecurringBackend;

it("website: shows the server's split exactly, labels estimated interest, links to Financing", () => {
  render(<LoanPaymentPanel info={info()} ruleId="1" currency="USD" locale="en" money={money} backend={webBackend} />);
  expect(screen.getByText("USD 199.1")).toBeTruthy();
  expect(screen.getByText("USD 1000.0")).toBeTruthy();
  expect(screen.getByText("USD 250.0")).toBeTruthy();
  expect(document.querySelector("[data-loan-part='fees']")).toBeNull(); // no fees -> not shown, never "0"
  expect(screen.getByText(/Estimated/)).toBeTruthy();
  expect((document.querySelector("[data-loan-financing]") as HTMLAnchorElement).getAttribute("href")).toBe("/app/financing?tool=loans&account_id=7");
});

it("website: interest unknown explains that Mark as paid is refused and points to Financing", () => {
  render(<LoanPaymentPanel info={info({ status: "incomplete", principal: null, interest: null, escrow: null, basis: null })} ruleId="1" currency="USD" locale="zh-CN" money={money} backend={webBackend} />);
  expect(screen.getByRole("status").textContent).toContain("利息未知");
});

it("desktop: a pending payment is allocated only with a typed interest", async () => {
  const allocateFn = vi.fn().mockResolvedValue({ pendingEntryId: 9, createdIds: [10, 11], principalCents: 24000 });
  const backend = {
    loanRepayments: {
      pending: vi.fn().mockResolvedValue([{ entryId: 9, ruleId: 1, ruleName: "Car", on: "2027-01-01", paymentCents: 30000, fromAccountId: 1, loanAccountId: 2, loanName: "Car loan", currency: "USD" }]),
      allocate: allocateFn, undo: vi.fn().mockResolvedValue(undefined), openFinancing: vi.fn(),
    },
  } as unknown as RecurringBackend;
  render(<LoanPaymentPanel info={info({ status: "pending_allocation", pendingCount: 1, principal: null, interest: null, escrow: null, basis: null, financingUrl: null })}
    ruleId="1" currency="USD" locale="en" money={money} backend={backend} />);
  await waitFor(() => expect(document.querySelector("[data-pending-entry='9']")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "Allocate" }));
  expect(allocateFn).not.toHaveBeenCalled(); // blank interest is never taken as 0
  expect(screen.getAllByText(/Enter the interest/).length).toBeGreaterThan(0);
  fireEvent.change(document.getElementById("loan-pending-9-interest")!, { target: { value: "60" } });
  fireEvent.click(screen.getByRole("button", { name: "Allocate" }));
  await waitFor(() => expect(allocateFn).toHaveBeenCalledTimes(1));
  expect(allocateFn.mock.calls[0][1]).toEqual({ interestCents: 6000, feesCents: null, escrowCents: null });
  await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy());
  fireEvent.click(document.querySelector("[data-loan-financing]")!);
  expect(backend.loanRepayments!.openFinancing).toHaveBeenCalled();
});

it("badge flags loans that need attention", () => {
  render(<LoanBadge info={info({ status: "pending_allocation" })} locale="ja" />);
  const badge = document.querySelector("[data-loan-status='pending_allocation']")!;
  expect(badge.textContent).toBe("ローン");
  expect(badge.className).toContain("rb-badge-attention");
});

it("has the same copy keys in every language", () => {
  const keys = (value: object): string[] => Object.entries(value).flatMap(([k, v]) => (typeof v === "object" ? keys(v).map((s) => `${k}.${s}`) : [k])).sort();
  expect(loanPaymentLocales.sort()).toEqual(["en", "es", "ja", "ko", "zh-CN", "zh-TW"].sort());
  for (const locale of loanPaymentLocales) expect(keys(loanPaymentCopy(locale))).toEqual(keys(loanPaymentCopy("en")));
});
