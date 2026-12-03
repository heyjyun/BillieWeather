// @vitest-environment jsdom
// Ask Billie in the apps: the floating assistant, its one-time financial-data prompt and the Settings control.
// Every server response here is MOCKED (fetch is replaced); nothing leaves the test process.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../src/i18n";
import { API_ORIGIN } from "../src/services/account";
import { askWebsiteLedger } from "../src/services/aiConversation";
import { AskBillieFloating, AskBilliePanel } from "../src/components/AskBilliePanel";
import { AiPrivacySection } from "../src/settings/centerSections";

let owner = "first";
vi.mock("../src/hooks/useAccount", () => ({useAccount: () => ({account: {ownerId: owner, email: owner + "@example.test"}, getToken: () => "synthetic-" + owner, offline: false})}));
const route = "a".repeat(64);
type Permission = "not_configured" | "allowed" | "denied";
const status = (permission: Permission, extra: Record<string, unknown> = {}) => ({
  managed: {configured: true, plan_name: "Free"}, providers: [], connections: [], preferences: {local_only: false}, usage: {requests: 0, tokens: 0},
  conversation: {provider: "BillieWeather AI (Test provider)", route_key: route},
  ask_billie: {permission: {state: permission, changed_at: null}, available: permission !== "not_configured", reason: permission === "not_configured" ? "permission_required" : null,
    financial_access: permission === "allowed"}, ...extra});
afterEach(() => { cleanup(); vi.restoreAllMocks(); owner = "first"; });

const floating = (locale: "en" | "zh-CN" = "en") => <I18nProvider initial={locale}><AskBillieFloating /></I18nProvider>;
const body = (init?: RequestInit) => JSON.parse(String(init?.body));

it("asks once for the financial-data permission, stores the decision on the account, then answers in general mode", async () => {
  let permission: Permission = "not_configured";
  const asked: unknown[] = [];
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const path = String(url).replace(API_ORIGIN, "");
    if (path === "/api/client/v1/ai") return Response.json(status(permission));
    if (path === "/api/client/v1/ai/ask_billie_permission") {
      expect(init).toMatchObject({method: "PATCH", credentials: "omit", redirect: "error", headers: {Authorization: "Bearer synthetic-first"}});
      permission = body(init).state;
      return Response.json({ask_billie: status(permission).ask_billie});
    }
    expect(path).toBe("/api/client/v1/ai/ask");
    asked.push(body(init));
    return Response.json({provider: "BillieWeather AI (Test provider)", answer: "Open Add & Sync.", financial_context: false, usage: {tokens: 19}, sources: []});
  });
  render(floating());
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", {name: "Ask Billie"}));
  expect(await screen.findByRole("heading", {name: "Can Ask Billie use your financial data?"})).toBeTruthy();
  expect(screen.getByText(/sends your questions to BillieWeather AI \(Test provider\)/)).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect((screen.getByRole("button", {name: "Send"}) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("textbox", {name: "Ask a question…"}) as HTMLTextAreaElement).disabled).toBe(true);

  fireEvent.click(screen.getByRole("button", {name: "Continue without financial data"}));
  expect(await screen.findByText("Financial data: not used")).toBeTruthy();
  expect(permission).toBe("denied");
  expect(screen.queryByRole("heading", {name: "Can Ask Billie use your financial data?"})).toBeNull();

  const question = screen.getByRole("textbox", {name: "Ask a question…"});
  fireEvent.change(question, {target: {value: "How do I import a statement?"}});
  fireEvent.click(screen.getByRole("button", {name: "Send"}));
  expect(await screen.findByText("Open Add & Sync.")).toBeTruthy();
  expect(asked).toEqual([{consent: true, route_key: route, messages: [{role: "user", content: "How do I import a statement?"}]}]);
  expect(screen.queryByText("Using your financial data")).toBeNull();
});

it("skips the prompt when the permission was already set elsewhere, and marks answers that used financial data", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).endsWith("/ai")) return Response.json(status("allowed"));
    return Response.json({provider: "BillieWeather AI (Test provider)", answer: "You spent 5.00 USD.", financial_context: true, usage: {}, sources: []});
  });
  render(floating());
  fireEvent.click(screen.getByRole("button", {name: "Ask Billie"}));
  expect(await screen.findByText("Financial data: allowed")).toBeTruthy();
  expect(screen.queryByRole("heading", {name: "Can Ask Billie use your financial data?"})).toBeNull();
  fireEvent.change(screen.getByRole("textbox", {name: "Ask a question…"}), {target: {value: "What did I spend?"}});
  fireEvent.click(screen.getByRole("button", {name: "Send"}));
  expect(await screen.findByText("You spent 5.00 USD.")).toBeTruthy();
  expect(screen.getByText("Using your financial data")).toBeTruthy();
});

it("after a revocation elsewhere, earlier financial answers are never sent again", async () => {
  let permission: Permission = "allowed";
  const asked: Array<{messages: unknown[]}> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).endsWith("/ai")) return Response.json(status(permission));
    asked.push(body(init));
    if (asked.length === 1) return Response.json({provider: "p", answer: "Willow-7 owes 890 USD.", financial_context: true, usage: {}, sources: []});
    if (asked.length === 2) { permission = "denied"; return new Response(null, {status: 409}); }
    return Response.json({provider: "p", answer: "Open Receivables.", financial_context: false, usage: {}, sources: []});
  });
  render(floating());
  fireEvent.click(screen.getByRole("button", {name: "Ask Billie"}));
  const input = await screen.findByRole("textbox", {name: "Ask a question…"});
  await waitFor(() => expect((input as HTMLTextAreaElement).disabled).toBe(false));
  fireEvent.change(input, {target: {value: "Check Willow-7"}});
  fireEvent.click(screen.getByRole("button", {name: "Send"}));
  expect(await screen.findByText("Willow-7 owes 890 USD.")).toBeTruthy();
  fireEvent.change(input, {target: {value: "What next?"}});
  fireEvent.click(screen.getByRole("button", {name: "Send"}));
  expect(await screen.findByText("Financial data: not used")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe("Billie could not answer. Please try again.");
  fireEvent.click(screen.getByRole("button", {name: "Send"}));
  expect(await screen.findByText("Open Receivables.")).toBeTruthy();
  expect(asked[2].messages).toEqual([{role: "user", content: "What next?"}]);
});

it("explains an unavailable service and never enables Send", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(status("denied", {conversation: null,
    ask_billie: {permission: {state: "denied"}, available: false, reason: "service_unavailable", financial_access: false}})));
  render(floating());
  fireEvent.click(screen.getByRole("button", {name: "Ask Billie"}));
  expect(await screen.findByText(/not turned on for this BillieWeather environment yet/)).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", {name: "Ask a question…"}), {target: {value: "Hello"}});
  expect((screen.getByRole("button", {name: "Send"}) as HTMLButtonElement).disabled).toBe(true);
});

it("opens, expands, minimizes and closes with Escape, and clears the conversation on an account change", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).endsWith("/ai")) return Response.json(status("denied", {suggestions: ["How do I use BillieWeather?"]}));
    return Response.json({provider: "p", answer: "Start with Add & Sync.", usage: {cost_kind: "actual", estimated_cost_micros: 1}, sources: [], notice_texts: ["Fixed notice."],
      disclaimer: "General information, not professional tax advice."});
  });
  const {rerender, container} = render(floating());
  const launcher = screen.getByRole("button", {name: "Ask Billie"});
  const panel = container.querySelector("#ask-billie-panel")!;
  expect(panel.getAttribute("aria-hidden")).toBe("true");
  fireEvent.click(launcher);
  expect(panel.getAttribute("aria-hidden")).toBe("false");
  expect(launcher.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(screen.getByRole("button", {name: "Expand"}));
  expect(container.querySelector(".abw-maximized")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", {name: "How do I use BillieWeather?"}));
  expect(await screen.findByText("Start with Add & Sync.")).toBeTruthy();
  expect(screen.getByText("Fixed notice.")).toBeTruthy();
  expect(screen.getByText(/not professional tax advice/)).toBeTruthy();
  expect(screen.getByText(/Reported cost \$0\.000001/)).toBeTruthy();
  fireEvent.keyDown(panel, {key: "Escape"});
  expect(panel.getAttribute("aria-hidden")).toBe("true");
  fireEvent.click(launcher);
  fireEvent.click(screen.getByRole("button", {name: "Minimize"}));
  expect(panel.getAttribute("aria-hidden")).toBe("true");
  owner = "second";
  rerender(floating());
  expect(screen.queryByText("Start with Add & Sync.")).toBeNull();
});

it("the Assistant page card opens the floating assistant", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(status("denied")));
  const {container} = render(<I18nProvider initial="en"><AskBilliePanel /><AskBillieFloating /></I18nProvider>);
  const buttons = screen.getAllByRole("button", {name: "Ask Billie"});
  act(() => { fireEvent.click(buttons[0]); });
  expect(container.querySelector("#ask-billie-panel")!.getAttribute("aria-hidden")).toBe("false");
});

it("the prompt is localized", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(status("not_configured")));
  render(floating("zh-CN"));
  fireEvent.click(screen.getByRole("button", {name: "问问 Billie"}));
  expect(await screen.findByRole("heading", {name: "允许问问 Billie 使用你的财务数据吗？"})).toBeTruthy();
  expect(screen.getByRole("button", {name: "不使用财务数据，继续"})).toBeTruthy();
});

it("Settings › Privacy & Permissions shows and changes the account's Ask Billie permission", async () => {
  let saved: unknown = null;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).endsWith("/ask_billie_permission")) { saved = body(init); return Response.json({ask_billie: status("denied").ask_billie}); }
    return Response.json(status("allowed"));
  });
  render(<I18nProvider initial="en"><AiPrivacySection /></I18nProvider>);
  expect(await screen.findByText("Current setting: Allowed")).toBeTruthy();
  expect(screen.getByText(/does not erase conversations that were already processed/)).toBeTruthy();
  const save = screen.getByRole("button", {name: "Save Ask Billie permission"}) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByRole("radio", {name: /Don't allow/}));
  fireEvent.click(save);
  expect(await screen.findByText("Ask Billie permission saved.")).toBeTruthy();
  expect(saved).toEqual({state: "denied"});
  expect(screen.getByText("Current setting: Denied")).toBeTruthy();
});

it("rejects a changed route and only exposes source links to the website transaction list", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, {status: 409}));
  const ask = () => askWebsiteLedger("test", route, [{role: "user", content: "Find coffee"}], new AbortController().signal);
  await expect(ask()).rejects.toThrow("route_changed");
  fetcher.mockResolvedValueOnce(new Response(null, {status: 403}));
  await expect(ask()).rejects.toThrow("permission_required");
  fetcher.mockResolvedValueOnce(Response.json({provider: "test", answer: "Found it.", usage: {}, sources: [
    {url: "/app/transactions?search=coffee"}, {url: "https://outside.invalid/app/transactions"}, {url: "/app/settings"}]}));
  const answer = await ask();
  expect(answer.sources).toEqual([API_ORIGIN + "/app/transactions?search=coffee"]);
  expect(answer.tokens).toBeUndefined();
  expect(answer.financial).toBe(false);
  expect(answer.costMicros).toBeUndefined();
  for (const [usage, cost, kind] of [
    [{cost_kind: "actual", estimated_cost_micros: 0}, 0, "actual"],
    [{estimated_cost_micros: 3}, 3, "estimated"],
    [{cost_kind: "unknown", estimated_cost_micros: 0}, undefined, undefined],
  ] as const) {
    fetcher.mockResolvedValueOnce(Response.json({provider: "test", answer: "Done.", usage}));
    const observed = await ask();
    expect(observed.costMicros).toBe(cost);
    expect(observed.costKind).toBe(kind);
  }
});
