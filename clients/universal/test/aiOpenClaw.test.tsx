// @vitest-environment jsdom
// E. Advanced › OpenClaw Gateway token in the Mac Dev App (components/ai/LocalCard.tsx): a password field
// read once and cleared before the native call, an optional loopback endpoint, and the saved / removed
// state afterwards. The token never reaches React state, the page or storage. Also: consent for the
// custom endpoint and the gateway names only the SAVED endpoint, and saving a key or token drops routes.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NativeLocalProvider } from "../src/services/ai/contract";

vi.mock("../src/services/ai/contract", async (original) => ({ ...(await original<typeof import("../src/services/ai/contract")>()), DEVELOPER_AI: true }));
const tauri = vi.hoisted(() => ({ invoke: (async () => undefined) as (command: string, args?: Record<string, unknown>) => Promise<unknown> }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (command: string, args?: Record<string, unknown>) => tauri.invoke(command, args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: { ownerId: "owner-1", email: "dev@example.com" }, getToken: () => "tok", offline: false }) }));
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => ({ transactions: [], accounts: [], statements: [], currency: "USD", store: {} }) }));

const { I18nProvider } = await import("../src/i18n");
const { LocalCard } = await import("../src/components/ai/LocalCard");
const { CloudCard } = await import("../src/components/ai/CloudCard");
const { CLOUD_API_COMMANDS, LOCAL_AI_COMMANDS, aiDeviceRouteKey, developerAiSwitchKey } = await import("../src/services/ai/contract");

const SECRET = "synthetic-gateway-secret";
const detected: NativeLocalProvider = { id: "openclaw", installed: true, running: true, endpoint: "http://127.0.0.1:18789", execution: "detection_only", reason: "Enter the Gateway token", state: "not_connected" };
const ready: NativeLocalProvider = { ...detected, execution: "available", reason: undefined, models: [{ id: "synthetic-agent", displayName: "synthetic-agent" }] };

const card = () => document.querySelector<HTMLElement>("[data-ai-provider=openclaw]")!;
const field = () => card().querySelector<HTMLInputElement>("[data-ai-openclaw-token-field]")!;
const view = async () => { await act(async () => { render(<I18nProvider initial="en"><LocalCard row={detected} /></I18nProvider>); }); };

beforeEach(() => { localStorage.clear(); localStorage.setItem(developerAiSwitchKey, "1"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("saves the token straight to the native layer, clears the field first, and shows it is saved", async () => {
  let valueDuringCall: string | null = null;
  const invoke = vi.fn(async (command: string) => {
    valueDuringCall = field().value;
    if (command === LOCAL_AI_COMMANDS.saveToken) return ready;
    throw new Error("unexpected");
  });
  tauri.invoke = invoke;
  await view();
  expect(field().type).toBe("password");
  const save = screen.getByRole("button", { name: "Save token" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.change(card().querySelector("[data-ai-openclaw-endpoint]")!, { target: { value: "http://127.0.0.1:18790" } });
  fireEvent.change(field(), { target: { value: `  ${SECRET} ` } });
  await act(async () => { fireEvent.click(save); });
  expect(invoke).toHaveBeenCalledWith(LOCAL_AI_COMMANDS.saveToken, { id: "openclaw", token: SECRET, endpoint: "http://127.0.0.1:18790" });
  expect(valueDuringCall).toBe("");
  expect(field().value).toBe("");
  expect(card().querySelector("[data-ai-has-token]")?.getAttribute("data-ai-has-token")).toBe("true");
  expect(screen.getByText("Token saved in the Keychain")).toBeTruthy();
  expect(screen.getByText("Token saved.")).toBeTruthy();
  // The re-detected gateway is shown: it can now be tested.
  expect(screen.getByRole("button", { name: "Test connection" })).toBeTruthy();
  expect(document.body.innerHTML).not.toContain(SECRET);
  expect(JSON.stringify({ ...localStorage })).not.toContain(SECRET);
});

it("an empty endpoint uses the default, remove deletes the token, and failures are reported", async () => {
  const invoke = vi.fn(async (command: string) => {
    if (command === LOCAL_AI_COMMANDS.saveToken) return ready;
    if (command === LOCAL_AI_COMMANDS.removeToken) return detected;
    throw new Error("unexpected");
  });
  tauri.invoke = invoke;
  await view();
  fireEvent.change(field(), { target: { value: SECRET } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save token" })); });
  expect(invoke).toHaveBeenCalledWith(LOCAL_AI_COMMANDS.saveToken, { id: "openclaw", token: SECRET, endpoint: null });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Remove token" })); });
  expect(invoke).toHaveBeenCalledWith(LOCAL_AI_COMMANDS.removeToken, { id: "openclaw" });
  expect(screen.getByText("No token saved")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Remove token" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Test connection" })).toBeNull();

  tauri.invoke = async () => { throw JSON.stringify({ code: "permission_denied", detail: "synthetic: endpoint is not loopback" }); };
  fireEvent.change(field(), { target: { value: SECRET } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save token" })); });
  expect(field().value).toBe("");
  expect(card().textContent).toContain("Error code: permission_denied");
  expect(card().textContent).toContain("synthetic: endpoint is not loopback");
  expect(screen.getByText("No token saved")).toBeTruthy();
});

it("only OpenClaw has a token form", async () => {
  await act(async () => { render(<I18nProvider initial="en"><LocalCard row={{ ...ready, id: "ollama" }} /></I18nProvider>); });
  expect(document.querySelector("[data-ai-openclaw-token]")).toBeNull();
});

const routeFor = (provider: string) => JSON.stringify({ provider, model: "m", destination: provider === "openclaw" ? "gateway" : "custom", consentAt: "2026-11-30T12:00:00Z", verifiedAt: "2026-11-30T12:00:00Z", endpoint: "http://127.0.0.1:18789", configRevision: "rev-1" });

it("custom endpoint consent names the saved endpoint only, and an unsaved edit cannot be used", async () => {
  const saved = { id: "openai_compatible" as const, hasKey: true, state: "not_connected" as const, endpoint: "https://saved.example.test/v1", configRevision: "rev-7" };
  tauri.invoke = vi.fn(async (command: string) => {
    if (command === CLOUD_API_COMMANDS.listModels) return [{ id: "m", displayName: "m" }];
    if (command === CLOUD_API_COMMANDS.test) return { ...saved, state: "connected", verifiedAt: "2026-11-30T12:00:00Z" };
    throw new Error(command);
  });
  await act(async () => { render(<I18nProvider initial="en"><CloudCard row={saved} /></I18nProvider>); });
  const root = document.querySelector<HTMLElement>("[data-ai-provider=openai_compatible]")!;
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Find models" })); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Test connection" })); });
  // Editing the endpoint field without saving hides "Assign to AI features".
  fireEvent.change(root.querySelector("[data-ai-endpoint]")!, { target: { value: "https://typed.example.test/v1" } });
  expect(screen.queryByRole("button", { name: "Assign to AI features" })).toBeNull();
  expect(root.querySelector("[data-ai-endpoint-unsaved]")).toBeTruthy();
  fireEvent.change(root.querySelector("[data-ai-endpoint]")!, { target: { value: "https://saved.example.test/v1" } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Assign to AI features" })); });
  expect(screen.getByText("Your question and a minimized financial summary will be sent to Custom API endpoint (saved.example.test).")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "I understand and agree" }));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Use Custom API endpoint" })); });
  expect(JSON.parse(localStorage.getItem(aiDeviceRouteKey("owner-1"))!)).toMatchObject({ provider: "openai_compatible", endpoint: "https://saved.example.test/v1", configRevision: "rev-7", destination: "custom" });
});

it("saving or removing a cloud key or the gateway token drops that provider's routes", async () => {
  localStorage.setItem(aiDeviceRouteKey("owner-1"), routeFor("openai_compatible"));
  localStorage.setItem(aiDeviceRouteKey("owner-2"), routeFor("openclaw"));
  tauri.invoke = vi.fn(async (command: string) => {
    if (command === CLOUD_API_COMMANDS.saveKey) return { id: "openai_compatible", hasKey: true, state: "not_connected", endpoint: "https://new.example.test/v1", configRevision: "rev-2" };
    if (command === LOCAL_AI_COMMANDS.saveToken) return { ...ready, hasToken: true };
    throw new Error(command);
  });
  await act(async () => { render(<I18nProvider initial="en"><CloudCard row={{ id: "openai_compatible", hasKey: false, state: "not_connected" }} /><LocalCard row={detected} /></I18nProvider>); });
  const cloudKey = document.querySelector<HTMLInputElement>("[data-ai-key-field=openai_compatible]")!;
  fireEvent.change(cloudKey, { target: { value: SECRET } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save key" })); });
  expect(localStorage.getItem(aiDeviceRouteKey("owner-1"))).toBe(JSON.stringify("disabled"));
  expect(localStorage.getItem(aiDeviceRouteKey("owner-2"))).not.toBeNull();
  fireEvent.change(field(), { target: { value: SECRET } });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save token" })); });
  expect(localStorage.getItem(aiDeviceRouteKey("owner-2"))).toBe(JSON.stringify("disabled"));
  expect(card().querySelector("[data-ai-has-token]")?.getAttribute("data-ai-has-token")).toBe("true");
});

it("the gateway's saved hasToken is shown from detection", async () => {
  await act(async () => { render(<I18nProvider initial="en"><LocalCard row={{ ...detected, hasToken: true }} /></I18nProvider>); });
  expect(screen.getByText("Token saved in the Keychain")).toBeTruthy();
});
