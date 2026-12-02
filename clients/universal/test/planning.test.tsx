// @vitest-environment jsdom
// Planning (src/pages/Planning.tsx) after budgets moved to their own page (pages/Budgets.tsx,
// spec §3): confirms only Recurring & Bills remains here, with no leftover budget UI.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CategoryTree } from "@billie/finance-core";
import { Planning } from "../src/pages/Planning";
import { I18nProvider } from "../src/i18n";

const finance = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => finance.current, useOptionalCategoryTree: () => null }));
afterEach(cleanup);

function rule(id: number, overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id, name: "Rent", paused: false, nextOn: "2027-01-01", frequency: "monthly", interval: 1, autoPost: false,
    template: { kind: "expense", amountCents: 150000, accountId: 1, toAccountId: null, category: "Housing" },
    ...overrides,
  };
}

function setup(rules: Array<ReturnType<typeof rule>> = []) {
  const saveRecurringRule = vi.fn(async (_args: unknown) => undefined);
  const setRecurringPaused = vi.fn(async () => undefined);
  finance.current = {
    store: {
      ledger: {
        recurringRules: async () => rules, dueOccurrences: async () => [], saveRecurringRule, setRecurringPaused,
        skipOccurrence: vi.fn(async () => undefined), deleteRecurringRule: vi.fn(async () => undefined),
        previewOccurrences: () => ["2027-01-01", "2027-02-01"],
      },
    },
    categoryTree: new CategoryTree([]), customCategories: [], accounts: [{ id: 1, name: "Checking", currency: "USD" }],
    currency: "USD", transactions: [], refresh: vi.fn(async () => undefined),
  };
  return { saveRecurringRule, setRecurringPaused };
}

it("only renders Recurring & Bills, with no budget UI left behind", async () => {
  setup([]);
  render(<I18nProvider><Planning /></I18nProvider>);
  expect(await screen.findByRole("heading", { name: "Recurring & Bills" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Recurring entries" })).toBeTruthy();
  expect(screen.getByText("No recurring entries yet.")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Budgets" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "My Budgets" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Templates" })).toBeNull();
  expect(screen.queryByText("Plan with Billie")).toBeNull();
});

it("adding a schedule saves a new recurring rule", async () => {
  const { saveRecurringRule } = setup([]);
  render(<I18nProvider><Planning /></I18nProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Add schedule" }));
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Rent" } });
  fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "1500.00" } });
  fireEvent.submit(screen.getByRole("form", { name: "Add schedule" }));
  await waitFor(() => expect(saveRecurringRule).toHaveBeenCalled());
  expect(saveRecurringRule.mock.calls[0][0]).toMatchObject({ name: "Rent", frequency: "monthly", interval: 1, template: { kind: "expense", amountCents: 150000 } });
});

it("lists an existing rule and can pause it", async () => {
  const { setRecurringPaused } = setup([rule(1)]);
  render(<I18nProvider><Planning /></I18nProvider>);
  await screen.findByText("Rent");
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  await waitFor(() => expect(setRecurringPaused).toHaveBeenCalledWith(1, true));
});
