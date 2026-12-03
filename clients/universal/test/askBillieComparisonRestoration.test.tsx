// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AskBillieFloating } from "../src/components/AskBilliePanel";
import { I18nProvider } from "../src/i18n";

let owner = "first";
vi.mock("../src/hooks/useAccount", () => ({useAccount: () => ({
  account: {ownerId: owner, email: owner + "@example.test"}, getToken: () => "synthetic-" + owner, offline: false
})}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); owner = "first"; });

it("reopens the owner's monthly comparison with exact sums and drops the card on account switch", async () => {
  let answerCalls = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).endsWith("/api/client/v1/ai")) return Response.json({
      managed: {configured: true, plan_name: "Free"}, providers: [], connections: [], preferences: {local_only: false}, usage: {requests: 0, tokens: 0},
      conversation: {provider: "Test provider", route_key: "a".repeat(64)},
      ask_billie: {permission: {state: "allowed", changed_at: null}, available: true, reason: null, financial_access: true}
    });
    expect(String(url)).toMatch(/\/api\/client\/v1\/ai\/ask$/);
    answerCalls++;
    return Response.json({provider: "Test provider", answer: "Quarterly comparison", financial_context: true,
      layout: {version: "billie-response/1", blocks: [{type: "markdown", ref: "answer"},
        {type: "monthly_comparison", ref: "monthly_summary", labels: ["Month", "Income", "Expenses"]}]},
      monthly_summary: {currency: "CNY", monthly: [{month: "2026-10", income: "400.01", expenses: "0.09"},
        {month: "2026-11", income: "92.00", expenses: "12.30"}, {month: "2026-12", income: "3.00", expenses: "1.00"}]}
    });
  });
  const widget = () => <I18nProvider initial="en"><AskBillieFloating /></I18nProvider>;
  const {rerender} = render(widget());
  fireEvent.click(screen.getByRole("button", {name: "Ask Billie"}));
  await screen.findByText("Financial data: allowed");
  fireEvent.change(screen.getByRole("textbox", {name: "Ask a question…"}), {target: {value: "Compare the last quarter"}});
  fireEvent.click(screen.getByRole("button", {name: "Send"}));
  await screen.findByRole("table");
  fireEvent.click(screen.getByRole("button", {name: "Minimize"}));
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.click(screen.getByRole("button", {name: "Ask Billie"}));
  const table = within(await screen.findByRole("table"));
  expect(table.getAllByRole("columnheader").map(cell => cell.textContent)).toEqual(["Month", "Income", "Expenses"]);
  expect(table.getByText("400.01")).toBeTruthy();
  expect(table.getByText("0.09")).toBeTruthy();
  expect(table.getByText("12.30")).toBeTruthy();
  expect(answerCalls).toBe(1);
  owner = "second";
  rerender(widget());
  expect(screen.queryByText("Quarterly comparison")).toBeNull();
  expect(screen.queryByText("400.01")).toBeNull();
  expect(screen.queryByRole("table")).toBeNull();
});
