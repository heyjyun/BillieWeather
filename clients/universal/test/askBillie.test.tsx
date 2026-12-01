// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../src/i18n";
import { API_ORIGIN } from "../src/services/account";
import { askWebsiteLedger } from "../src/services/aiConversation";
import { AskBilliePanel } from "../src/components/AskBilliePanel";

let owner = "first";
vi.mock("../src/hooks/useAccount", () => ({useAccount: () => ({account: {ownerId: owner}, getToken: () => "synthetic-" + owner, offline: false})}));
const route = "a".repeat(64);
const status = {managed: {configured: false, plan_name: "Free"}, providers: [], connections: [], preferences: {local_only: false},
  usage: {requests: 0, tokens: 0}, conversation: {provider: "Test provider", route_key: route}};
afterEach(() => { cleanup(); vi.restoreAllMocks(); owner = "first"; });

it("pins the user's consent to the displayed processor and clears the conversation on an account change", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).endsWith("/ai")) return Response.json(status);
    expect(url).toBe(API_ORIGIN + "/api/client/v1/ai/ask");
    expect(init).toMatchObject({method: "POST", credentials: "omit", redirect: "error", headers: {Authorization: "Bearer synthetic-first"}});
    expect(JSON.parse(String(init?.body))).toEqual({consent: true, route_key: route, messages: [{role: "user", content: "Check my inbox"}]});
    return Response.json({provider: "Test provider", answer: "One pending draft.", usage: {tokens: 19}, sources: [],
      monthly_summary: {currency: "USD", monthly: [{month: "2026-01-01", income: "2.00", expenses: "1.00"}]}});
  });
  const view = () => <I18nProvider initial="en"><AskBilliePanel /></I18nProvider>;
  const {rerender} = render(view());
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", {name: "Start conversation"}));
  const question = await screen.findByRole("textbox", {name: "Your question"});
  fireEvent.change(question, {target: {value: "Check my inbox"}});
  const send = screen.getByRole("button", {name: "Send"}) as HTMLButtonElement;
  expect(send.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox", {name: /Test provider/}));
  fireEvent.click(send);
  expect(await screen.findByText("One pending draft.")).toBeTruthy();
  expect(screen.getByRole("table", {name: "USD"})).toBeTruthy();
  expect(screen.getByText(/19 tokens/)).toBeTruthy();
  owner = "second";
  rerender(view());
  expect(screen.queryByText("One pending draft.")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

it("rejects a changed route and only exposes source links to the website transaction list", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, {status: 409}));
  const ask = () => askWebsiteLedger("test", route, [{role: "user", content: "Find coffee"}], new AbortController().signal);
  await expect(ask()).rejects.toThrow("route_changed");
  fetcher.mockResolvedValueOnce(Response.json({provider: "test", answer: "Found it.", usage: {}, sources: [
    {url: "/app/transactions?search=coffee"}, {url: "https://outside.invalid/app/transactions"}, {url: "/app/settings"}]}));
  const answer = await ask();
  expect(answer.sources).toEqual([API_ORIGIN + "/app/transactions?search=coffee"]);
  expect(answer.tokens).toBeUndefined();
});

it("offers the server's suggested questions and shows its fixed notices and tax disclaimer under the answer", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async url => {
    if (String(url).endsWith("/ai")) return Response.json({...status, suggestions: ["Which outstanding invoices are most risky?", 7, ""]});
    return Response.json({provider: "Test provider", answer: "INV-2 is the riskiest.", usage: {}, sources: [],
      notice_texts: ["Collection probabilities are uncalibrated estimates, not guarantees.", 3],
      disclaimer: "General information assuming Canada tax rules. This is not professional tax advice."});
  });
  render(<I18nProvider initial="en"><AskBilliePanel /></I18nProvider>);
  fireEvent.click(screen.getByRole("button", {name: "Start conversation"}));
  fireEvent.click(await screen.findByRole("button", {name: "Which outstanding invoices are most risky?"}));
  const question = screen.getByRole("textbox", {name: "Your question"}) as HTMLTextAreaElement;
  expect(question.value).toBe("Which outstanding invoices are most risky?");
  fireEvent.click(screen.getByRole("checkbox", {name: /Test provider/}));
  fireEvent.click(screen.getByRole("button", {name: "Send"}));
  expect(await screen.findByText("INV-2 is the riskiest.")).toBeTruthy();
  expect(screen.getByText("Collection probabilities are uncalibrated estimates, not guarantees.")).toBeTruthy();
  expect(screen.getByText(/assuming Canada tax rules/)).toBeTruthy();
  expect(screen.queryByRole("button", {name: "Which outstanding invoices are most risky?"})).toBeNull();
});
