// @vitest-environment jsdom
// AI Insight in the Mac Dev App (AskBilliePanel + components/ai/DeviceAsk.tsx): with a tested, consented
// device route the answer streams from that provider with Stop; a failure shows the classified error and
// a manual "Use BillieWeather AI instead" (never a silent fallback); without a route the server path
// is unchanged.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../src/services/ai/contract", async (original) => ({ ...(await original<typeof import("../src/services/ai/contract")>()), DEVELOPER_AI: true }));
vi.mock("../src/services/platform", async (original) => ({ ...(await original<typeof import("../src/services/platform")>()), isTauri: () => true }));
const tauri = vi.hoisted(() => ({
  shell: true,
  invoke: (async () => undefined) as (command: string, args?: Record<string, unknown>) => Promise<unknown>,
  listeners: new Map<string, (message: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (command: string, args?: Record<string, unknown>) => tauri.invoke(command, args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async (event: string, handler: (message: { payload: unknown }) => void) => { tauri.listeners.set(event, handler); return () => { tauri.listeners.delete(event); }; } }));
const emit = (event: string, payload: unknown) => tauri.listeners.get(event)?.({ payload });
const signedIn = vi.hoisted(() => ({ operator: true }));
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: { ownerId: "owner-1", email: "dev@example.com", developmentOperator: signedIn.operator || undefined }, getToken: () => "synthetic-token", offline: false }) }));
// The device route hands the ledger summary over, so it is Developer AI Ledger Access: execution
// re-verifies the operator with the server (mocked here, no network) and needs the account's switch.
vi.mock("../src/services/session", async (original) => ({ ...(await original<typeof import("../src/services/session")>()), loadToken: async () => "synthetic-token" }));
vi.mock("../src/services/account", async (original) => ({ ...(await original<typeof import("../src/services/account")>()),
  fetchAccount: async () => ({ email: "dev@example.com", ownerId: "owner-1", badges: [], ...(signedIn.operator ? { developmentOperator: true } : {}) }) }));
const transactions = [
  { id: 1, statementId: 1, bookedOn: "2026-11-02", amountCents: 300_000, category: "Salary", kind: "income", taxReview: false, excluded: false, description: "PAYROLL 123456789", accountId: 1 },
  { id: 2, statementId: 1, bookedOn: "2026-11-03", amountCents: -4_500, category: "Groceries", kind: "expense", taxReview: false, excluded: false, description: "MART 4111111111111111", accountId: 1 },
];
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => ({ transactions, accounts: [], statements: [], currency: "USD", store: {} }) }));

const { I18nProvider } = await import("../src/i18n");
const { AskBilliePanel } = await import("../src/components/AskBilliePanel");
const { CHATGPT_COMMANDS, CHATGPT_EVENTS, aiDeviceRouteKey, developerAiLedgerKeyFor, developerAiSwitchKey } = await import("../src/services/ai/contract");
const { clearLedgerAccessCache } = await import("../src/services/ai/ledgerAccess");

const route = { configRevision: "synthetic-account|synthetic-model|fixture", provider: "chatgpt", model: "synthetic-model", destination: "openai", consentAt: "2026-11-30T12:00:00.000Z", verifiedAt: "2026-11-30T11:59:00.000Z" };
const view = () => render(<I18nProvider initial="en"><AskBilliePanel /></I18nProvider>);

beforeEach(() => {
  localStorage.clear(); localStorage.setItem(developerAiSwitchKey, "1"); localStorage.setItem(developerAiLedgerKeyFor("owner-1"), "1");
  signedIn.operator = true; clearLedgerAccessCache(); tauri.listeners.clear(); tauri.invoke = async () => undefined;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function ask(question: string) {
  fireEvent.change(await screen.findByRole("textbox", { name: "Your question" }), { target: { value: question } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send" })); });
}

it("streams through the device route with a Stop button and sends only the minimized summary", async () => {
  localStorage.setItem(aiDeviceRouteKey("owner-1"), JSON.stringify(route));
  const fetcher = vi.spyOn(globalThis, "fetch");
  let finish: (value: unknown) => void = () => {};
  let sent: Record<string, unknown> = {};
  tauri.invoke = async (command, args) => {
    if (command === CHATGPT_COMMANDS.stream) { sent = args!; return new Promise((resolve) => { finish = resolve; }); }
    return undefined;
  };
  view();
  expect(await screen.findByText("Answered by ChatGPT · synthetic-model on this Mac")).toBeTruthy();
  expect(document.querySelector("[data-ai-preview] pre")?.textContent).toContain("2026-11: income 3,000.00 USD, spending 45.00 USD");
  await ask("How was November?");
  expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  await act(async () => { emit(CHATGPT_EVENTS.delta, { requestId: sent.requestId, delta: "Income was " }); });
  expect(document.querySelector("[data-ai-streaming]")?.textContent).toContain("Income was");
  await act(async () => { finish({ text: "Income was 3,000.00 USD." }); });
  expect(await screen.findByText("Income was 3,000.00 USD.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  const instructions = String(sent.instructions);
  expect(instructions).not.toMatch(/123456789|4111|PAYROLL|MART/);
  expect(sent.input).toEqual([{ role: "user", content: "How was November?" }]);
  expect(fetcher).not.toHaveBeenCalled();
});

it("Stop cancels the native stream", async () => {
  localStorage.setItem(aiDeviceRouteKey("owner-1"), JSON.stringify(route));
  const calls: string[] = [];
  let cancel: (reason: unknown) => void = () => {};
  tauri.invoke = async (command) => {
    calls.push(command);
    if (command === CHATGPT_COMMANDS.stream) return new Promise((_, reject) => { cancel = reject; });
    if (command === CHATGPT_COMMANDS.cancelStream) cancel(JSON.stringify({ code: "cancelled" }));
    return undefined;
  };
  view();
  await ask("Anything?");
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Stop" })); });
  expect(await screen.findByText("Stopped.")).toBeTruthy();
  expect(calls).toContain(CHATGPT_COMMANDS.cancelStream);
});

it("a device failure is reported with its error; BillieWeather AI is used only when chosen", async () => {
  localStorage.setItem(aiDeviceRouteKey("owner-1"), JSON.stringify(route));
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ managed: { configured: true, plan_name: "Free" }, providers: [], connections: [], preferences: { local_only: false }, usage: { requests: 0, tokens: 0 }, conversation: { provider: "BillieWeather AI", route_key: "a".repeat(64) } }));
  tauri.invoke = async () => { throw JSON.stringify({ code: "usage_limit", detail: "synthetic limit" }); };
  view();
  await ask("Am I over budget?");
  const failure = await waitFor(() => { const node = document.querySelector<HTMLElement>("[data-ai-device-failure]"); expect(node).toBeTruthy(); return node!; });
  expect(failure.dataset.aiDeviceFailure).toBe("usage_limit");
  expect(failure.textContent).toContain("ChatGPT could not answer. The usage limit was reached.");
  expect(failure.textContent).toContain("synthetic limit");
  expect(fetcher).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Use BillieWeather AI instead" })); });
  expect(screen.getByRole("button", { name: "Ask Billie" })).toBeTruthy();
  expect(fetcher).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Use ChatGPT again" })).toBeTruthy();
});

it("without a device route (or with the switch off) the server conversation is shown unchanged", async () => {
  view();
  expect(await screen.findByRole("button", { name: "Ask Billie" })).toBeTruthy();
  cleanup();
  localStorage.setItem(aiDeviceRouteKey("owner-1"), JSON.stringify(route));
  localStorage.removeItem(developerAiSwitchKey);
  view();
  expect(await screen.findByRole("button", { name: "Ask Billie" })).toBeTruthy();
  expect(screen.queryByText(/on this Mac/)).toBeNull();
});

it("without Developer AI Ledger Access (switch off, or not an operator) the ledger summary stays on the server path", async () => {
  localStorage.setItem(aiDeviceRouteKey("owner-1"), JSON.stringify(route));
  localStorage.removeItem(developerAiLedgerKeyFor("owner-1"));
  view();
  expect(await screen.findByRole("button", { name: "Ask Billie" })).toBeTruthy();
  expect(screen.queryByText(/on this Mac/)).toBeNull();
  cleanup();
  localStorage.setItem(developerAiLedgerKeyFor("owner-1"), "1");
  signedIn.operator = false;
  view();
  expect(await screen.findByRole("button", { name: "Ask Billie" })).toBeTruthy();
  expect(document.querySelector("[data-ai-preview]")).toBeNull();
});

it("a message with an account number or credential is refused before anything is sent", async () => {
  localStorage.setItem(aiDeviceRouteKey("owner-1"), JSON.stringify(route));
  const calls: string[] = [];
  tauri.invoke = async (command) => { calls.push(command); return { text: "should not happen" }; };
  view();
  await ask("Why was card 4111 1111 1111 1111 charged?");
  const refusal = await waitFor(() => { const node = document.querySelector<HTMLElement>("[data-ai-refusal]"); expect(node).toBeTruthy(); return node!; });
  expect(refusal.dataset.aiRefusal).toBe("sensitive_content");
  expect(refusal.textContent).toContain("Nothing was sent.");
  expect(refusal.textContent).toContain("Remove it and ask again.");
  expect(calls).toEqual([]);
  // The draft stays so it can be edited; no switch to another provider is offered for this.
  expect((screen.getByRole("textbox", { name: "Your question" }) as HTMLTextAreaElement).value).toContain("charged?");
  expect(screen.queryByRole("button", { name: "Use BillieWeather AI instead" })).toBeNull();
});

it("the native refusal (consent_required / sensitive_content) shows the same message", async () => {
  localStorage.setItem(aiDeviceRouteKey("owner-1"), JSON.stringify(route));
  tauri.invoke = async () => { throw JSON.stringify({ code: "consent_required", detail: "sensitive_content" }); };
  view();
  await ask("Anything new?");
  expect((await screen.findByText(/Nothing was sent\. Your message looks like/)).closest("[data-ai-refusal]")).toBeTruthy();
});

it("a provider whose saved endpoint or key changed after consent is refused and the route is dropped on request", async () => {
  const custom = { provider: "openai_compatible", model: "m", destination: "custom", consentAt: "2026-11-30T12:00:00.000Z", verifiedAt: "2026-11-30T11:59:00.000Z", endpoint: "https://llm.example.test/v1", configRevision: "rev-1" };
  localStorage.setItem(aiDeviceRouteKey("owner-1"), JSON.stringify(custom));
  const calls: string[] = [];
  tauri.invoke = async (command) => {
    calls.push(command);
    if (command === "cloud_api_list") return [{ id: "openai_compatible", hasKey: true, state: "connected", endpoint: "https://llm.example.test/v1", configRevision: "rev-2" }];
    return { text: "should not happen" };
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ managed: { configured: true, plan_name: "Free" }, providers: [], connections: [], preferences: {}, usage: { requests: 0, tokens: 0 } }));
  view();
  expect(await screen.findByText(/Custom API endpoint · m on this Mac/)).toBeTruthy();
  await ask("How was November?");
  expect((await screen.findByText(/changed after you agreed/)).closest("[data-ai-refusal]")?.getAttribute("data-ai-refusal")).toBe("config_changed");
  expect(calls).toEqual(["cloud_api_list"]);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Use BillieWeather AI instead" })); });
  expect(localStorage.getItem(aiDeviceRouteKey("owner-1"))).toBe(JSON.stringify("managed"));
  expect(await screen.findByRole("button", { name: "Ask Billie" })).toBeTruthy();
});
