// @vitest-environment jsdom
// Budgets (src/pages/Budgets.tsx): empty state, My Budgets rendering, template search/filter, and
// Quick Creation — the slice of the Budget Engine redesign (docs/architecture/budget-engine.md) that
// is unblocked by the db/schema.rb and billie_command claims.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CategoryTree } from "@billie/finance-core";
import { Budgets } from "../src/pages/Budgets";
import { I18nProvider } from "../src/i18n";

const finance = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => finance.current, useOptionalCategoryTree: () => null }));
// offline (or no token) keeps "Plan with Billie" on its simple unavailable message, so most tests
// never need to mock the AI status/conversation network calls. The W10 seed test below overrides
// this to an "allowed" account so the embedded compose box actually becomes usable.
const account = vi.hoisted(() => ({ current: { account: null as unknown, offline: true, getToken: () => null as string | null } }));
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => account.current }));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  account.current = { account: null, offline: true, getToken: () => null };
});

function budget(id: number, overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id, uuid: String(id), period: "month", category: "Dining", projectId: null, projectName: null,
    amountCents: 50000, alertPercent: 90, from: "2026-12-01", to: "2026-12-31", view: null,
    status: { spentMinor: 46000, limitMinor: 50000, remainingMinor: 4000, ratio: 0.92, level: "warning" },
    missingValuations: false, ...overrides,
  };
}

function setupWith(budgets: Array<ReturnType<typeof budget>>) { return setup(budgets); }

function setup(budgets: Array<ReturnType<typeof budget>> = []) {
  const saveBudget = vi.fn(async () => undefined);
  const deleteBudget = vi.fn(async () => undefined);
  const setBudgetView = vi.fn(async () => undefined);
  finance.current = {
    store: { sql: { select: async () => [] }, ledger: { budgets: async () => budgets, dimensions: async () => [], monthStartDay: async () => 1, setMonthStartDay: async () => undefined, saveBudget, deleteBudget, setBudgetView } },
    categoryTree: new CategoryTree([]), customCategories: [], accounts: [{ id: 1, name: "Checking", currency: "USD" }],
    currency: "USD", transactions: [], refresh: vi.fn(async () => undefined),
  };
  return { saveBudget, deleteBudget, setBudgetView };
}

it("shows the first-time empty state with three entry points when there are no budgets", async () => {
  setup([]);
  render(<I18nProvider><Budgets /></I18nProvider>);
  expect(await screen.findByText("Create your first budget")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Create with Billie" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Explore templates" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Create manually" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "My Budgets" })).toBeNull();
});

it("lists existing budgets under My Budgets, with spend and remaining amounts, and hides the empty state", async () => {
  setup([budget(1), budget(2, { category: null, projectId: 7, projectName: "Japan trip", amountCents: 400000, status: { spentMinor: 450000, limitMinor: 400000, remainingMinor: -50000, ratio: 1.125, level: "over" } })]);
  render(<I18nProvider><Budgets /></I18nProvider>);
  expect(await screen.findByRole("heading", { name: "My Budgets" })).toBeTruthy();
  expect(screen.queryByText("Create your first budget")).toBeNull();
  expect(screen.getByText("Dining")).toBeTruthy();
  expect(screen.getByText("Japan trip")).toBeTruthy();
  expect(screen.getByText(/\$460\.00 of \$500\.00/)).toBeTruthy();
  expect(screen.getByText(/\$500\.00 over/)).toBeTruthy();
});

it("W8: switching a budget's display view calls ledger.setBudgetView and reloads", async () => {
  const { setBudgetView } = setup([budget(1)]);
  render(<I18nProvider><Budgets /></I18nProvider>);
  const select = await screen.findByLabelText("View as");
  expect((select as HTMLSelectElement).value).toBe("card");
  fireEvent.change(select, { target: { value: "variance" } });
  await waitFor(() => expect(setBudgetView).toHaveBeenCalledWith(1, "variance"));
});

it("deletes a budget through My Budgets", async () => {
  const { deleteBudget } = setup([budget(1)]);
  render(<I18nProvider><Budgets /></I18nProvider>);
  await screen.findByText("Dining");
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(deleteBudget).not.toHaveBeenCalled();
  expect(screen.getByText("Delete this budget?")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Delete budget" }));
  await waitFor(() => expect(deleteBudget).toHaveBeenCalledWith(1));
});

it("searching a travel synonym surfaces only travel templates (spec §24)", async () => {
  setup([]);
  render(<I18nProvider><Budgets /></I18nProvider>);
  const search = await screen.findByPlaceholderText("Search travel, shopping, wedding, business, or anything you're planning...");
  fireEvent.change(search, { target: { value: "vacation" } });
  expect(await screen.findByText("International trip")).toBeTruthy();
  expect(screen.queryByText("Wedding")).toBeNull();
  expect(screen.queryByText("Emergency fund")).toBeNull();
});

it("an unmatched search offers to create a custom budget with Billie instead of showing nothing", async () => {
  setup([]);
  render(<I18nProvider><Budgets /></I18nProvider>);
  const search = await screen.findByPlaceholderText("Search travel, shopping, wedding, business, or anything you're planning...");
  fireEvent.change(search, { target: { value: "zzz-not-a-real-budget-topic" } });
  expect(await screen.findByText("No matching templates.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Create a custom budget with Billie" })).toBeTruthy();
});

it("W10: creating a custom budget with Billie after an unmatched search seeds the embedded conversation with that search", async () => {
  account.current = { account: { ownerId: "a", email: "a@example.test" }, offline: false, getToken: () => "synthetic-a" };
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
    managed: { configured: true, plan_name: "Free" }, providers: [], connections: [], preferences: { local_only: false }, usage: { requests: 0, tokens: 0 },
    conversation: { provider: "BillieWeather AI (Test provider)", route_key: "a".repeat(64) },
    ask_billie: { permission: { state: "allowed", changed_at: null }, available: true, reason: null, financial_access: true },
  }));
  setup([]);
  render(<I18nProvider><Budgets /></I18nProvider>);
  const search = await screen.findByPlaceholderText("Search travel, shopping, wedding, business, or anything you're planning...");
  fireEvent.change(search, { target: { value: "zzz-not-a-real-budget-topic" } });
  fireEvent.click(await screen.findByRole("button", { name: "Create a custom budget with Billie" }));
  const input = await screen.findByLabelText("What are you planning for? I'll help you build a budget.") as HTMLTextAreaElement;
  await waitFor(() => expect(input.value).toBe("Help me create a budget for: zzz-not-a-real-budget-topic"));
  expect(document.activeElement).toBe(input);
});

it("the category filter narrows the template grid to just that category", async () => {
  setup([]);
  render(<I18nProvider><Budgets /></I18nProvider>);
  const templates = within(await screen.findByRole("heading", { name: "Templates" }).then((h) => h.closest("section")!));
  fireEvent.click(templates.getByRole("button", { name: "Business & Freelance" }));
  expect(templates.getByText("Freelance income & expenses")).toBeTruthy();
  expect(templates.queryByText("Wedding")).toBeNull();
});

it("Quick Creation submits a simple spending-limit budget with the entered scope, amount and alert", async () => {
  const { saveBudget } = setup([]);
  render(<I18nProvider><Budgets /></I18nProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Create manually" }));
  fireEvent.change(await screen.findByLabelText("Amount"), { target: { value: "250.00" } });
  fireEvent.change(screen.getByLabelText("Warn at (%)"), { target: { value: "80" } });
  fireEvent.submit(screen.getByRole("form", { name: "Add budget" }));
  await waitFor(() => expect(saveBudget).toHaveBeenCalledWith({ period: "month", category: null, projectId: null, amountCents: 25000, alertPercent: 80 }));
});

it("keeps Plan with Billie visible with active budgets and never shows a permanent creation form (spec §3.1/§3.2)", async () => {
  setup([budget(1)]);
  render(<I18nProvider><Budgets /></I18nProvider>);
  await screen.findByRole("heading", { name: "My Budgets" });
  expect(screen.getByRole("heading", { name: "Plan with Billie" })).toBeTruthy();
  expect(screen.queryByRole("form", { name: "Add budget" })).toBeNull();
  expect(screen.queryByLabelText("Warn at (%)")).toBeNull();
  expect(screen.getByRole("heading", { name: "Insights & history" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "New budget" }));
  const form = await screen.findByRole("form", { name: "Add budget" });
  for (const label of ["For", "Period", "Budget method", "Amount", "Warn at (%)"]) expect(within(form).getByLabelText(label)).toBeTruthy();
});

it("edits a budget's period, amount and alert in place, keeping its scope", async () => {
  const { saveBudget } = setupWith([budget(1)]);
  render(<I18nProvider><Budgets /></I18nProvider>);
  await screen.findByText("Dining");
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const form = await screen.findByRole("form", { name: "Edit: Dining" });
  fireEvent.change(within(form).getByLabelText("Period"), { target: { value: "year" } });
  fireEvent.change(within(form).getByLabelText("Amount"), { target: { value: "600" } });
  fireEvent.change(within(form).getByLabelText("Warn at (%)"), { target: { value: "75" } });
  fireEvent.submit(form);
  await waitFor(() => expect(saveBudget).toHaveBeenCalledWith({ id: 1, period: "year", category: "Dining", projectId: null, amountCents: 60000, alertPercent: 75 }));
});

it("a template opens the New budget flow with its recommended method", async () => {
  setup([]);
  render(<I18nProvider><Budgets /></I18nProvider>);
  const templates = within(await screen.findByRole("heading", { name: "Templates" }).then((h) => h.closest("section")!));
  fireEvent.click(templates.getAllByRole("button", { name: "Use this template" })[0]);
  const form = await screen.findByRole("form", { name: "Add budget" });
  expect((within(form).getByLabelText("Budget method") as HTMLSelectElement).value).toBe("category");
});
