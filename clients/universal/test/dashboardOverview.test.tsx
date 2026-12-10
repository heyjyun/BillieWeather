// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Transaction } from "@billie/shared-types";
import { Dashboard } from "../src/pages/Dashboard";
import { I18nProvider } from "../src/i18n";
import { CategoryTree } from "@billie/finance-core";

const finance = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => finance.current, useOptionalCategoryTree: () => null }));
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: null, getToken: () => null }) }));
// The Overview opens on "This month" and greets by the hour, both read from the device clock. The clock is
// pinned (the date only; timers stay real for waitFor) so the same assertions run on every day, hour and zone.
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 15, 9, 0) }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

function txn(id: number, description: string, amountCents: number, kind: Transaction["kind"], accountId: number, bookedOn: string): Transaction {
  return { id, statementId: 1, description, amountCents, kind, accountId, bookedOn, category: kind === "income" ? "Income" : "Shopping",
    excluded: false, taxReview: false };
}
const data = [
  txn(1, "Synthetic salary", 100_000, "income", 1, "2026-10-01"),
  txn(2, "Synthetic purchase", -8_000, "expense", 2, "2026-10-05"),
  txn(3, "Synthetic refund", 3_000, "refund", 2, "2026-10-06"),
  txn(4, "Synthetic card payment", -5_000, "card_payment", 1, "2026-10-07"),
  txn(5, "Previous month", 80_000, "income", 1, "2026-09-12"),
];

it("filters accounts and custom dates, with interactive month figures calculated by economic kind", async () => {
  const switchDatabase = vi.fn(async () => undefined);
  finance.current = {
    store: { ledger: { recurringRules: async () => [] } }, categoryTree: new CategoryTree([]), transactions: data, statements: [], currency: "USD", ownerKey: null, accounts: [{ id: 1, name: "Checking" }, { id: 2, name: "Card" }],
    activeDatabaseId: "one", databaseIds: ["one", "two"], databaseName: "Home",
    openStore: vi.fn(async () => ({ databaseName: async () => "Work" })), switchDatabase,
  };
  const view = render(<I18nProvider><Dashboard go={vi.fn()} /></I18nProvider>);
  expect(await screen.findByRole("option", { name: "Work" })).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Account"), { target: { value: "2" } });
  expect(screen.queryByLabelText("Start date")).toBeNull();
  fireEvent.change(screen.getByLabelText("Date range"), { target: { value: "custom" } });
  fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-10-01" } });
  fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2026-10-31" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply dates" }));
  await waitFor(() => expect(view.container.querySelector("#dashboard-expenses strong")?.textContent).toBe("$50.00"));
  expect(view.container.querySelector("#dashboard-income strong")?.textContent).toBe("$0.00");
  expect(screen.queryByText("Synthetic salary")).toBeNull();
  expect(screen.getByText("Synthetic refund")).toBeTruthy();
  const trends = within(screen.getByRole("region", { name: "Income and expense trends" }));
  fireEvent.change(trends.getByLabelText("Group by"), {target: {value: "monthly"}});
  fireEvent.focus(trends.getByRole("slider"));
  expect(trends.getByText("$50.00")).toBeTruthy();

  fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-11-01" } });
  fireEvent.click(screen.getByRole("button", { name: "Apply dates" }));
  expect(screen.getByRole("alert").textContent).toContain("valid");
  expect(view.container.querySelector("#dashboard-expenses strong")?.textContent).toBe("$50.00");

  fireEvent.change(screen.getByLabelText("Ledger"), { target: { value: "two" } });
  await waitFor(() => expect(switchDatabase).toHaveBeenCalledWith("two"));
});

// Local 23:30 on the last day of a month is already the next month in UTC for zones behind UTC, and local 00:30
// on the first is still the previous month in UTC for zones ahead of it: a month taken from the UTC date fails
// one of the two wherever the suite runs. February also checks the month's own last day.
it.each([
  ["Jan 31 23:30", new Date(2027, 0, 31, 23, 30), "Good evening! · Jan 1, 2027 – Jan 31, 2027 · USD"],
  ["Feb 1 00:30", new Date(2027, 1, 1, 0, 30), "Good evening! · Feb 1, 2027 – Feb 28, 2027 · USD"],
  ["Feb 29 09:00", new Date(2028, 1, 29, 9, 0), "Good morning! · Feb 1, 2028 – Feb 29, 2028 · USD"],
])("hides the Ledger choice for one ledger, opens on This month of the device's local date (%s), and remembers a chosen range", async (_at, now, heading) => {
  vi.setSystemTime(now);
  localStorage.clear();
  finance.current = {
    store: { ledger: { recurringRules: async () => [] } }, categoryTree: new CategoryTree([]), transactions: data, statements: [], currency: "USD", ownerKey: "owner-1",
    accounts: [{ id: 1, name: "Checking" }], activeDatabaseId: "one", databaseIds: ["one"], databaseName: "MacBook Air",
    openStore: vi.fn(), switchDatabase: vi.fn(),
  };
  const first = render(<I18nProvider><Dashboard go={vi.fn()} /></I18nProvider>);
  expect(screen.queryByLabelText("Ledger")).toBeNull();
  expect(screen.queryByText("MacBook Air")).toBeNull();
  expect(screen.getByRole("group", { name: "Financial filters" })).toBeTruthy();
  expect((screen.getByLabelText("Date range") as HTMLSelectElement).value).toBe("this_month");
  expect(screen.getByRole("heading", { level: 1 }).parentElement!.textContent).toBe(`Financial Overview${heading}`);
  // The account, currency and range controls keep accessible names without visible labels.
  for (const name of ["Account", "Currency", "Date range"]) expect(screen.getByLabelText(name).closest("label")!.querySelector(".fo-sr")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Date range"), { target: { value: "last_year" } });
  first.unmount();
  render(<I18nProvider><Dashboard go={vi.fn()} /></I18nProvider>);
  expect((screen.getByLabelText("Date range") as HTMLSelectElement).value).toBe("last_year");
});

it("offers no AI Assistant Bar visibility switch in Customize", async () => {
  localStorage.clear();
  render(<I18nProvider><Dashboard go={vi.fn()} /></I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Customize" }));
  await screen.findByRole("region", { name: "Customize" }).catch(() => null);
  expect(screen.queryByText(/AI Assistant Bar/)).toBeNull();
  expect(screen.queryAllByRole("checkbox").some((box) => /assistant/i.test(box.closest("label")?.textContent ?? ""))).toBe(false);
});

it("keeps an unknown cash balance distinct from a confirmed zero in the rendered cards", async () => {
  const cash = { type: "cash", accountClass: "asset", includeInNetWorth: true, balanceCents: 0 };
  finance.current = {
    store: { ledger: { recurringRules: async () => [], budgets: async () => [] } },
    categoryTree: new CategoryTree([]), transactions: [], statements: [], currency: "USD", ownerKey: "balances",
    activeDatabaseId: "one", databaseIds: ["one"], openStore: vi.fn(), switchDatabase: vi.fn(),
    accounts: [
      { ...cash, id: 1, name: "Unknown", currency: "USD", openingBalanceSource: "unknown" },
      { ...cash, id: 2, name: "Confirmed zero", currency: "EUR", openingBalanceSource: "user" },
    ],
  };
  const go = vi.fn();
  const view = render(<I18nProvider initial="en"><Dashboard go={go} /></I18nProvider>);
  const amounts = () => [...view.container.querySelectorAll(".fo-metric strong")].map(node => node.textContent);
  await screen.findByText("No spending recorded for this period.");
  expect(amounts()).toEqual(["—", "—", "—", "—"]);
  fireEvent.change(screen.getByLabelText("Account"), {target: {value: "2"}});
  await waitFor(() => expect(amounts()).toEqual(["€0.00", "€0.00", "—", "—"]));
  fireEvent.change(screen.getByLabelText("Account"), {target: {value: "1"}});
  await waitFor(() => expect(amounts()).toEqual(["—", "—", "—", "—"]));
  fireEvent.click(view.container.querySelector("#dashboard-worth button")!);
  expect(go).toHaveBeenCalledWith("accounts");
});
