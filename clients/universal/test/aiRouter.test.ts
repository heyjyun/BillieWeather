// @vitest-environment jsdom
// AI Insight device routing (services/ai/router.ts, registry.ts): a route only after a successful test
// and consent naming the destination; no silent fallback; streaming through the native contract.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/services/ai/contract", async (original) => ({ ...(await original<typeof import("../src/services/ai/contract")>()), DEVELOPER_AI: true }));
vi.mock("../src/services/platform", async (original) => ({ ...(await original<typeof import("../src/services/platform")>()), isTauri: () => tauri.shell }));
const tauri = vi.hoisted(() => ({
  shell: true,
  invoke: (async () => undefined) as (command: string, args?: Record<string, unknown>) => Promise<unknown>,
  listeners: new Map<string, (message: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (command: string, args?: Record<string, unknown>) => tauri.invoke(command, args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async (event: string, handler: (message: { payload: unknown }) => void) => { tauri.listeners.set(event, handler); return () => { tauri.listeners.delete(event); }; } }));
const emit = (event: string, payload: unknown) => tauri.listeners.get(event)?.({ payload });

const { AiProviderError, aiDeviceRouteKey, developerAiSwitchKey, CHATGPT_COMMANDS, CHATGPT_EVENTS, CLOUD_API_COMMANDS, LOCAL_AI_COMMANDS } = await import("../src/services/ai/contract");
const { askDevice, clearDeviceRoute, clearProviderRoutes, readDeviceRoute, saveDeviceRoute, INSTRUCTIONS } = await import("../src/services/ai/router");
const { deviceProvider } = await import("../src/services/ai/registry");
type Provider = import("../src/services/ai/contract").AiProvider;

const tested = { state: "connected" as const, verifiedAt: "2026-11-30T12:00:00.000Z" };
const consent = { accepted: true, destination: "openai" };

beforeEach(() => { localStorage.clear(); localStorage.setItem(developerAiSwitchKey, "1"); });
afterEach(() => { tauri.shell = true; tauri.listeners.clear(); vi.restoreAllMocks(); });

describe("device route preference", () => {
  it("is saved only after a successful test and explicit consent to this provider's destination", () => {
    expect(() => saveDeviceRoute("acct", { provider: "chatgpt", model: "m", tested: { state: "authenticated_no_inference" }, consent })).toThrow(AiProviderError);
    expect(() => saveDeviceRoute("acct", { provider: "chatgpt", model: "m", tested: { state: "connected" }, consent })).toThrow(AiProviderError);
    expect(() => saveDeviceRoute("acct", { provider: "chatgpt", model: "m", tested, consent: { accepted: false, destination: "openai" } })).toThrow(/consent_required/);
    expect(() => saveDeviceRoute("acct", { provider: "chatgpt", model: "m", tested, consent: { accepted: true, destination: "anthropic" } })).toThrow(/consent_required/);
    expect(() => saveDeviceRoute("acct", { provider: "billieweather", model: "m", tested, consent: { accepted: true, destination: "billieweather" } })).toThrow(AiProviderError);
    expect(() => saveDeviceRoute("acct", { provider: "claude_ai", model: "m", tested, consent: { accepted: true, destination: "anthropic" } })).toThrow(AiProviderError);
    expect(localStorage.getItem(aiDeviceRouteKey("acct"))).toBeNull();
    expect(readDeviceRoute("acct")).toBeNull();

    const route = saveDeviceRoute("acct", { provider: "chatgpt", model: "m", tested, consent }, new Date("2026-11-30T12:01:00.000Z"));
    expect(route).toEqual({ provider: "chatgpt", model: "m", destination: "openai", consentAt: "2026-11-30T12:01:00.000Z", verifiedAt: tested.verifiedAt });
    expect(readDeviceRoute("acct")).toEqual(route);
    expect(readDeviceRoute("other-account")).toBeNull();
    clearDeviceRoute("acct");
    expect(readDeviceRoute("acct")).toBeNull();
  });

  it("is ignored while the developer switch is off, and refused when tampered with", () => {
    saveDeviceRoute("acct", { provider: "ollama", model: "local", tested, consent: { accepted: true, destination: "on_device" } });
    expect(readDeviceRoute("acct")?.provider).toBe("ollama");
    localStorage.removeItem(developerAiSwitchKey);
    expect(readDeviceRoute("acct")).toBeNull();
    expect(() => saveDeviceRoute("acct", { provider: "ollama", model: "local", tested, consent: { accepted: true, destination: "on_device" } })).toThrow(/unavailable_here/);
    localStorage.setItem(developerAiSwitchKey, "1");
    // A stored route whose destination no longer matches the provider (edited by hand) is not used.
    localStorage.setItem(aiDeviceRouteKey("acct"), JSON.stringify({ provider: "ollama", model: "local", destination: "openai", consentAt: "2026-11-30T12:00:00Z", verifiedAt: "2026-11-30T12:00:00Z" }));
    expect(readDeviceRoute("acct")).toBeNull();
    localStorage.setItem(aiDeviceRouteKey("acct"), JSON.stringify({ provider: "ollama", model: "local", destination: "on_device", verifiedAt: "2026-11-30T12:00:00Z" }));
    expect(readDeviceRoute("acct")).toBeNull();
  });
});

describe("asking through the device route", () => {
  const route = { configRevision: "account|m|fixture", provider: "chatgpt" as const, model: "m", destination: "openai" as const, consentAt: "2026-11-30T12:00:00Z", verifiedAt: "2026-11-30T12:00:00Z" };

  it("streams through chatgpt_stream with the summary in the instructions and no tools", async () => {
    const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      if (command === CHATGPT_COMMANDS.stream) {
        emit(CHATGPT_EVENTS.delta, { requestId: args!.requestId, delta: "Spending " });
        emit(CHATGPT_EVENTS.delta, { requestId: "someone-else", delta: "IGNORED" });
        emit(CHATGPT_EVENTS.delta, { requestId: args!.requestId, delta: "fell." });
        return { text: "Spending fell." };
      }
      throw new Error("unexpected");
    });
    tauri.invoke = invoke;
    const deltas: string[] = [];
    const result = await askDevice({ route, question: "How did I do?", history: [], summary: "Monthly totals:\n- 2026-11: income 1,000.00 USD", locale: "en", onDelta: (d) => deltas.push(d) });
    expect(result.text).toBe("Spending fell.");
    expect(deltas.join("")).toBe("Spending fell.");
    const [, args] = invoke.mock.calls[0] as [string, Record<string, unknown>];
    expect(args.model).toBe("m");
    expect(args.feature).toBe("insight");
    expect(args.instructions).toContain(INSTRUCTIONS);
    expect(args.instructions).toContain("2026-11: income 1,000.00 USD");
    expect(args.input).toEqual([{ role: "user", content: "How did I do?" }]);
    expect(Object.keys(args).sort()).toEqual(["configRevision", "feature", "input", "instructions", "model", "requestId", "timeoutMs"]);
    expect(tauri.listeners.size).toBe(0);
  });

  it("Stop cancels the native stream", async () => {
    let cancel: (reason: unknown) => void = () => {};
    const invoke = vi.fn((command: string) => {
      if (command === CHATGPT_COMMANDS.stream) return new Promise((_, reject) => { cancel = reject; });
      if (command === CHATGPT_COMMANDS.cancelStream) cancel(JSON.stringify({ code: "cancelled" }));
      return Promise.resolve(undefined);
    });
    tauri.invoke = invoke;
    const controller = new AbortController();
    const pending = askDevice({ route, question: "q", history: [], summary: "s", locale: "en", signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    expect(invoke.mock.calls.map(([command]) => command)).toContain(CHATGPT_COMMANDS.cancelStream);
  });

  it("reports a classified failure and never tries another provider", async () => {
    const invoke = vi.fn(async (_command: string) => { throw JSON.stringify({ code: "usage_limit", detail: "synthetic" }); });
    tauri.invoke = invoke;
    await expect(askDevice({ route, question: "q", history: [], summary: "s", locale: "en" })).rejects.toMatchObject({ code: "usage_limit", detail: "synthetic" });
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([CHATGPT_COMMANDS.stream]);
    const fetcher = vi.spyOn(globalThis, "fetch");
    const other: Provider = { ...deviceProvider("ollama"), stream: vi.fn() };
    await expect(askDevice({ route, question: "q", history: [], summary: "s", locale: "en" }, { ...deviceProvider("chatgpt"), stream: async () => { throw new AiProviderError("network"); } })).rejects.toMatchObject({ code: "network" });
    expect(other.stream).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("local models stream through local_ai_stream with their id and endpoint", async () => {
    const invoke = vi.fn(async (_command: string, _args?: Record<string, unknown>) => ({ text: "ok" }));
    tauri.invoke = invoke;
    await askDevice({ route: { ...route, configRevision: undefined, provider: "ollama", destination: "on_device", endpoint: "http://127.0.0.1:11434" }, question: "q", history: [], summary: "s", locale: "ja" }, { currentConfig: async () => ({ endpoint: "http://127.0.0.1:11434" }) });
    const [command, args] = invoke.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(command).toBe(LOCAL_AI_COMMANDS.stream);
    expect(args).toMatchObject({ id: "ollama", endpoint: "http://127.0.0.1:11434", model: "m" });
    expect(String(args.instructions)).toContain('"ja"');
  });

  // AI Insight 2.0 §6: Developer AI Ledger Access's own admin check is enforced here, at the actual
  // execution boundary -- not only by whether AiConnections.tsx chose to render the switch -- so a
  // direct call with requireAdmin set still fails closed for a non-admin, even with a valid, tested,
  // consented route and the general developer switch on.
  it("requireAdmin refuses a non-admin at the execution boundary, independent of rendering", async () => {
    const invoke = vi.fn(async (_command: string) => ({ text: "ok" }));
    tauri.invoke = invoke;
    await expect(askDevice({ route, question: "q", history: [], summary: "s", locale: "en", requireAdmin: true, isAdmin: false }))
      .rejects.toMatchObject({ code: "unavailable_here" });
    await expect(askDevice({ route, question: "q", history: [], summary: "s", locale: "en", requireAdmin: true }))
      .rejects.toMatchObject({ code: "unavailable_here" });
    expect(invoke).not.toHaveBeenCalled();
    await expect(askDevice({ route, question: "q", history: [], summary: "s", locale: "en", requireAdmin: true, isAdmin: true })).resolves.toMatchObject({ text: "ok" });
    // Every caller that never opts in is unaffected: the existing non-ledger device route still works.
    await expect(askDevice({ route, question: "q", history: [], summary: "s", locale: "en" })).resolves.toMatchObject({ text: "ok" });
  });

  it("outside the native shell, ChatGPT is unavailable_here and never invoked", async () => {
    tauri.shell = false;
    const invoke = vi.fn(async () => undefined);
    tauri.invoke = invoke;
    expect((await deviceProvider("chatgpt").status()).state).toBe("unavailable_here");
    await expect(askDevice({ route, question: "q", history: [], summary: "s", locale: "en" })).rejects.toMatchObject({ code: "unavailable_here" });
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("consent is bound to the saved endpoint and configuration (MEDIUM-2)", () => {
  const custom = { provider: "openai_compatible" as const, model: "m", destination: "custom" as const, consentAt: "2026-11-30T12:00:00Z", verifiedAt: "2026-11-30T12:00:00Z", endpoint: "https://llm.example.test/v1", configRevision: "rev-1" };

  it("a custom endpoint or gateway route needs the saved endpoint, and stores endpoint and configRevision", () => {
    expect(() => saveDeviceRoute("acct", { provider: "openai_compatible", model: "m", tested, consent: { accepted: true, destination: "custom" } })).toThrow(/consent_required/);
    expect(() => saveDeviceRoute("acct", { provider: "openclaw", model: "m", tested, consent: { accepted: true, destination: "gateway" } })).toThrow(/consent_required/);
    const saved = saveDeviceRoute("acct", { provider: "openai_compatible", model: "m", tested, endpoint: custom.endpoint, configRevision: "rev-1", consent: { accepted: true, destination: "custom" } });
    expect(saved).toMatchObject({ endpoint: custom.endpoint, configRevision: "rev-1" });
    expect(readDeviceRoute("acct")).toEqual(saved);
    localStorage.setItem(aiDeviceRouteKey("acct"), JSON.stringify({ ...custom, endpoint: undefined }));
    expect(readDeviceRoute("acct")).toBeNull();
  });

  it("refuses and drops the route when the saved endpoint or revision changed; otherwise streams with the revision", async () => {
    const invoke = vi.fn(async (_command: string, _args?: Record<string, unknown>) => ({ text: "ok" }));
    tauri.invoke = invoke;
    const stale = vi.fn();
    for (const current of [null, { endpoint: custom.endpoint, configRevision: "rev-2" }, { endpoint: "https://other.example.test/v1", configRevision: "rev-1" }]) {
      await expect(askDevice({ route: custom, question: "q", history: [], summary: "s", locale: "en" }, { currentConfig: async () => current, onStaleRoute: stale }))
        .rejects.toMatchObject({ code: "consent_required", detail: "config_changed" });
    }
    expect(stale).toHaveBeenCalledTimes(3);
    expect(invoke).not.toHaveBeenCalled();

    // Default: the current configuration comes from cloud_api_list.
    tauri.invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
      if (command === CLOUD_API_COMMANDS.list) return [{ id: "openai_compatible", hasKey: true, state: "connected", endpoint: custom.endpoint, configRevision: "rev-1" }];
      if (command === CLOUD_API_COMMANDS.stream) return { text: "ok", echo: args };
      throw new Error(command);
    });
    await askDevice({ route: custom, question: "q", history: [], summary: "s", locale: "en" });
    const streamCall = vi.mocked(tauri.invoke).mock.calls.find(([command]) => command === CLOUD_API_COMMANDS.stream)!;
    expect(streamCall[1]).toMatchObject({ id: "openai_compatible", model: "m", configRevision: "rev-1" });
  });

  it("saving or removing a key clears that provider's routes on every account, and only those", () => {
    saveDeviceRoute("a", { provider: "openai_compatible", model: "m", tested, endpoint: custom.endpoint, consent: { accepted: true, destination: "custom" } });
    saveDeviceRoute("b", { provider: "openai_compatible", model: "m", tested, endpoint: custom.endpoint, consent: { accepted: true, destination: "custom" } });
    saveDeviceRoute("c", { provider: "chatgpt", model: "m", tested, consent });
    clearProviderRoutes("openai_compatible");
    expect(readDeviceRoute("a")).toBeNull();
    expect(readDeviceRoute("b")).toBeNull();
    expect(readDeviceRoute("c")?.provider).toBe("chatgpt");
  });
});

describe("sensitive content never leaves through the device route (MEDIUM-3)", () => {
  const route = { configRevision: "account|m|fixture", provider: "chatgpt" as const, model: "m", destination: "openai" as const, consentAt: "2026-11-30T12:00:00Z", verifiedAt: "2026-11-30T12:00:00Z" };
  it.each([
    ["the question", "My card 4111 1111 1111 1111 was charged twice", []],
    ["a history turn", "And now?", [{ role: "user" as const, content: "password: synthetic" }]],
    ["an assistant turn", "And now?", [{ role: "assistant" as const, content: "Bearer abc.def" }]],
  ])("refuses when %s looks like an account number or credential", async (_where, question, history) => {
    const invoke = vi.fn(async () => ({ text: "should not happen" }));
    tauri.invoke = invoke;
    await expect(askDevice({ route, question, history, summary: "s", locale: "en" })).rejects.toMatchObject({ code: "consent_required", detail: "sensitive_content" });
    expect(invoke).not.toHaveBeenCalled();
  });
});
