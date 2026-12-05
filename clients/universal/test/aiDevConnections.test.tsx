// @vitest-environment jsdom
// BillieWeather Mac Dev App (DEVELOPER_AI true): the device-local switch in Settings › Features & Sidebar
// shows and hides AI Connections; the page follows the approved taxonomy; cloud keys go straight to the
// native layer and the field is cleared; local providers show what local_ai_detect reports.
// The public build (DEVELOPER_AI false) is covered in featureLibrary.test.tsx and settingsCenter.test.tsx.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import initSqlJs from "sql.js";
import { migrate } from "./helpers";
import { sqljsDriver } from "../src/services/sqljsDriver";

function leavesOf(node: unknown, path = ""): Array<[string, string]> {
  if (typeof node === "string") return [[path, node]];
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) => leavesOf(value, path ? `${path}.${key}` : key));
}

vi.mock("../src/services/ai/contract", async (original) => ({ ...(await original<typeof import("../src/services/ai/contract")>()), DEVELOPER_AI: true }));
const tauri = vi.hoisted(() => ({ invoke: (async () => undefined) as (command: string, args?: Record<string, unknown>) => Promise<unknown> }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (command: string, args?: Record<string, unknown>) => tauri.invoke(command, args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
const files = new Map<string, ReturnType<typeof sqljsDriver>>();
vi.mock("../src/services/platform", async () => {
  const SQL = await initSqlJs();
  return {
    isTauri: () => false,
    openDatabase: async (file = "billieweather.db") => {
      if (!files.has(file)) {
        const db = new SQL.Database();
        migrate(db);
        db.run("INSERT INTO settings (key, value) VALUES ('owner_account_id', 'id:12345678-1234-4123-8123-1234567890fe')");
        db.run("INSERT INTO settings (key, value) VALUES ('database_name', 'Dev book')");
        files.set(file, sqljsDriver(db));
      }
      return { driver: files.get(file)!, persistent: true };
    },
    deviceName: async () => "Mac",
    deviceIdentity: async () => null,
    saveFile: async () => true,
    listSnapshots: async () => [],
  };
});

const { default: App } = await import("../src/App");
const { CLOUD_API_COMMANDS, LOCAL_AI_COMMANDS, developerAiSwitchKey } = await import("../src/services/ai/contract");
const { AI_DEV_MESSAGES } = await import("../src/i18n/aiDev");
const { LOCALES } = await import("../src/i18n");

function mockWebsite(developmentOperator = false) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith("/account")) return new Response(JSON.stringify({ account: { email: "dev@example.com", nickname: null, locale: "en", time_zone: null, usage_region: "US", registered_at: null, badges: [], development_operator: developmentOperator, owner_id: "12345678-1234-4123-8123-1234567890fe" } }), { status: 200 });
    if (url.endsWith("/api/client/v1/ai")) return new Response(JSON.stringify({ managed: { configured: true, plan_name: "Free" }, providers: [], connections: [], preferences: { local_only: false }, usage: { tokens: 0, requests: 0 }, conversation: { provider: "BillieWeather AI", route_key: "a".repeat(64) } }), { status: 200 });
    return new Response(JSON.stringify({ currency: null, version: "0", statement_count: 0, transaction_count: 0, statements: [], transactions: [], next_after_id: null, rules: [], categories: [] }), { status: 200 });
  });
}

const native = vi.fn(async (command: string, args?: Record<string, unknown>): Promise<unknown> => {
  switch (command) {
    case "developer_ai_set_enabled": return undefined;
    case LOCAL_AI_COMMANDS.detect: return [
      { id: "claude_code", installed: true, version: "9.9.9-synthetic", auth: "signed_in", execution: "detection_only", reason: "Synthetic reason", state: "not_connected" },
      { id: "ollama", installed: true, running: true, endpoint: "http://127.0.0.1:11434", execution: "available", models: [{ id: "synthetic:1b", displayName: "synthetic:1b" }], state: "not_connected" },
    ];
    case LOCAL_AI_COMMANDS.test: return { id: args!.id, installed: true, execution: "available", state: "connected" };
    case CLOUD_API_COMMANDS.list: return [{ id: "openai", hasKey: false, state: "not_connected" }];
    case CLOUD_API_COMMANDS.saveKey: return { id: args!.id, hasKey: true, state: "not_connected" };
    case CLOUD_API_COMMANDS.listModels: return [{ id: "synthetic-cloud", displayName: "Synthetic cloud" }];
    case CLOUD_API_COMMANDS.test: return { id: args!.id, hasKey: true, state: "failed", errorCode: "permission_denied", detail: "synthetic" };
    case "chatgpt_status": return { supported: true, planUsageGranted: false, state: "not_connected" };
    default: throw JSON.stringify({ code: "unavailable_here" });
  }
});

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); files.clear(); native.mockClear();
  sessionStorage.setItem("billie.token", "tok"); localStorage.setItem("billie.locale", "en");
  tauri.invoke = native;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const click = async (element: HTMLElement) => act(async () => { fireEvent.click(element); });
const sidebar = async () => within(await screen.findByRole("navigation"));

it("opens managed controls for an authenticated Development operator with personal routing off", async () => {
  mockWebsite(true);
  render(<App />);
  await click(await (await sidebar()).findByRole("button", { name: "AI Connections" }));
  expect(await screen.findByText("Learning Control Center")).toBeTruthy();
  expect(screen.getByText("Development credentials and intelligence layers")).toBeTruthy();
  expect(document.querySelector("[data-ai-provider=codex]")).toBeNull();
  expect(native.mock.calls.some(([command]) => [LOCAL_AI_COMMANDS.detect as string, CLOUD_API_COMMANDS.list].includes(command))).toBe(false);
  expect(localStorage.getItem(developerAiSwitchKey)).toBeNull();
});

it("the Dev app's local switch shows and hides AI Connections; it is saved on this device only", async () => {
  mockWebsite();
  render(<App />);
  const navigation = await sidebar();
  expect(navigation.queryByRole("button", { name: "AI Connections" })).toBeNull();
  await click(navigation.getByRole("button", { name: "Settings" }));
  const toggle = await screen.findByRole("switch", { name: "AI Connections" }, { timeout: 5000 });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(screen.getAllByText("Developer only — Mac Dev App").length).toBeGreaterThan(0);

  await click(toggle);
  expect(localStorage.getItem(developerAiSwitchKey)).toBe("1");
  expect(native).toHaveBeenCalledWith("developer_ai_set_enabled", { enabled: true });
  await click(await navigation.findByRole("button", { name: "AI Connections" }));
  expect(await screen.findByRole("heading", { name: "AI Connections", level: 1 })).toBeTruthy();
  const sections = [...document.querySelectorAll<HTMLElement>("[data-ai-section]")].map((node) => node.dataset.aiSection);
  expect(sections).toEqual(["builtin", "accounts", "local_agents", "local_models", "cloud_apis", "advanced"]);
  expect(screen.getByRole("heading", { name: "Built-in AI" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "A. AI Accounts" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "E. Advanced Connections" })).toBeTruthy();
  expect(screen.getByText(/Third-party apps may not use Claude.ai subscription credentials/)).toBeTruthy();
  expect((document.querySelector("[data-ai-advanced]") as HTMLDetailsElement).open).toBe(false);
  await waitFor(() => expect(document.querySelector("[data-ai-current-route]")?.textContent).toBe("AI Insight uses BillieWeather AI."));
  await waitFor(() => expect(document.querySelector("[data-ai-builtin-state]")?.getAttribute("data-ai-builtin-state")).toBe("connected"));

  // Nothing about the switch went to the server.
  const urls = vi.mocked(globalThis.fetch).mock.calls.map(([url]) => String(url));
  expect(urls.some((url) => url.includes("/ai/features"))).toBe(false);

  await click(navigation.getByRole("button", { name: "Settings" }));
  await click(await screen.findByRole("switch", { name: "AI Connections" }));
  await waitFor(() => expect(navigation.queryByRole("button", { name: "AI Connections" })).toBeNull());
  expect(localStorage.getItem(developerAiSwitchKey)).toBeNull();
  expect(native).toHaveBeenCalledWith("developer_ai_set_enabled", { enabled: false });
  expect(navigation.getByRole("button", { name: "AI Insight" })).toBeTruthy();
});

it("Developer AI Ledger Access is default-off, per account, and shown only to a Development operator", async () => {
  const { developerAiLedgerKeyFor } = await import("../src/services/ai/contract");
  const ownerKey = "12345678-1234-4123-8123-1234567890fe";
  localStorage.setItem(developerAiSwitchKey, "1");
  // Another account's (or the signed-out device's) "on" is never inherited.
  localStorage.setItem(developerAiLedgerKeyFor("other-account"), "1");
  localStorage.setItem(developerAiLedgerKeyFor("device"), "1");
  mockWebsite(true);
  render(<App />);
  await click(await (await sidebar()).findByRole("button", { name: "AI Connections" }));
  const ledger = await screen.findByRole("switch", { name: "Developer AI Ledger Access" }, { timeout: 5000 });
  expect(ledger.getAttribute("aria-checked")).toBe("false");
  expect(document.querySelector("[data-ai-ledger-chat]")).toBeNull();
  await click(ledger);
  expect(localStorage.getItem(developerAiLedgerKeyFor(ownerKey))).toBe("1");
  await waitFor(() => expect(document.querySelector("[data-ai-ledger-chat]")).toBeTruthy());
  cleanup();

  vi.restoreAllMocks();
  mockWebsite(false);
  render(<App />);
  await click(await (await sidebar()).findByRole("button", { name: "AI Connections" }));
  expect(await screen.findByRole("heading", { name: "AI Connections", level: 1 })).toBeTruthy();
  expect(screen.queryByRole("switch", { name: "Developer AI Ledger Access" })).toBeNull();
});

it("local providers show detection honestly; a cloud key goes straight to the native layer and the field is cleared", async () => {
  mockWebsite();
  localStorage.setItem(developerAiSwitchKey, "1");
  render(<App />);
  await click(await (await sidebar()).findByRole("button", { name: "AI Connections" }));
  const claudeCode = await waitFor(() => { const node = document.querySelector<HTMLElement>("[data-ai-provider=claude_code]"); expect(node).toBeTruthy(); return node!; });
  expect(claudeCode.textContent).toContain("Version 9.9.9-synthetic");
  expect(claudeCode.textContent).toContain("Signed in");
  expect(claudeCode.textContent).toContain("Detected only");
  expect(within(claudeCode).queryByRole("button", { name: "Test connection" })).toBeNull();
  expect(document.querySelector("[data-ai-provider=codex]")?.textContent).toContain("Not found on this Mac");

  const ollama = document.querySelector<HTMLElement>("[data-ai-provider=ollama]")!;
  await click(within(ollama).getByRole("button", { name: "Test connection" }));
  expect(native).toHaveBeenCalledWith(LOCAL_AI_COMMANDS.test, { id: "ollama", model: "synthetic:1b", endpoint: "http://127.0.0.1:11434" });
  expect(ollama.dataset.aiCardState).toBe("connected");
  await click(within(ollama).getByRole("button", { name: "Assign to AI features" }));
  expect(within(ollama).getByText("Your question and a minimized financial summary stay on this Mac (Ollama).")).toBeTruthy();

  const openai = await waitFor(() => { const node = document.querySelector<HTMLElement>("[data-ai-provider=openai]"); expect(node).toBeTruthy(); return node!; });
  const field = openai.querySelector<HTMLInputElement>("[data-ai-key-field=openai]")!;
  expect(field.type).toBe("password");
  fireEvent.change(field, { target: { value: "synthetic-cloud-secret" } });
  await click(within(openai).getByRole("button", { name: "Save key" }));
  expect(native).toHaveBeenCalledWith(CLOUD_API_COMMANDS.saveKey, { id: "openai", apiKey: "synthetic-cloud-secret", endpoint: null });
  expect(field.value).toBe("");
  expect(document.body.innerHTML).not.toContain("synthetic-cloud-secret");
  expect(JSON.stringify({ ...localStorage })).not.toContain("synthetic-cloud-secret");
  expect(openai.querySelector("[data-ai-has-key]")?.getAttribute("data-ai-has-key")).toBe("true");
  await click(within(openai).getByRole("button", { name: "Find models" }));
  await click(within(openai).getByRole("button", { name: "Test connection" }));
  expect(openai.dataset.aiCardState).toBe("failed");
  expect(openai.textContent).toContain("Error code: permission_denied");
  expect(within(openai).queryByRole("button", { name: "Assign to AI features" })).toBeNull();
});

it("every language has the same Dev-only keys and placeholders", () => {
  const english = leavesOf(AI_DEV_MESSAGES.en);
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const locale of LOCALES) {
    const entries = leavesOf(AI_DEV_MESSAGES[locale]);
    expect(entries.map(([key]) => key).sort(), locale).toEqual(english.map(([key]) => key).sort());
    const reference = new Map(english);
    for (const [key, text] of entries) {
      expect(text.trim(), `${locale} ${key}`).not.toBe("");
      expect(placeholders(text), `${locale} ${key}`).toEqual(placeholders(reference.get(key)!));
    }
  }
  expect(AI_DEV_MESSAGES.ja.chatgpt.continue).not.toBe(AI_DEV_MESSAGES.en.chatgpt.continue);
});
