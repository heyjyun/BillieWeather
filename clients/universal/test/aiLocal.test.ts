import type { NativeLocalProvider } from "../src/services/ai/contract";

const { invoke, listen, handlers } = vi.hoisted(() => {
  const handlers = new Map<string, (event: { payload: unknown }) => void>();
  return {
    handlers,
    invoke: vi.fn(),
    listen: vi.fn(async (event: string, handler: (event: { payload: unknown }) => void) => {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    }),
  };
});
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));
vi.mock("../src/services/ai/contract", async (original) => ({ ...(await original<typeof import("../src/services/ai/contract")>()), DEVELOPER_AI: true }));

import { createLocalProvider, detectLocalProviders, resetLocalVerification, saveOpenClawToken } from "../src/services/ai/local";

const ollama: NativeLocalProvider = { id: "ollama", installed: true, running: true, execution: "available", state: "not_connected", endpoint: "http://127.0.0.1:11434/v1", models: [{ id: "gemma3:270m", displayName: "gemma3:270m" }] };

const emit = (requestId: string, delta: string) => handlers.get("local_ai://delta")?.({ payload: { requestId, delta } });

beforeEach(() => { invoke.mockReset(); listen.mockClear(); handlers.clear(); resetLocalVerification(); });

it("detects through the native command and reports honest states", async () => {
  invoke.mockResolvedValue([ollama, { id: "claude_code", installed: true, execution: "detection_only", state: "not_connected", reason: "API key needed" }]);
  expect(await detectLocalProviders()).toHaveLength(2);
  expect(invoke).toHaveBeenCalledWith("local_ai_detect", undefined);
  const status = await createLocalProvider("claude_code").status();
  expect(status).toMatchObject({ id: "claude_code", state: "not_connected", detail: "API key needed" });
  expect(status.verifiedAt).toBeUndefined();
});

it("is connected only after a real test succeeded", async () => {
  const provider = createLocalProvider("ollama", { endpoint: "http://127.0.0.1:11434" });
  invoke.mockResolvedValueOnce({ ...ollama, state: "connected" });
  const tested = await provider.test("gemma3:270m");
  expect(invoke).toHaveBeenCalledWith("local_ai_test", { id: "ollama", model: "gemma3:270m", endpoint: "http://127.0.0.1:11434" });
  expect(tested).toMatchObject({ state: "connected", selectedModel: "gemma3:270m" });
  expect(tested.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  invoke.mockResolvedValueOnce([ollama]);
  expect((await provider.status()).state).toBe("connected");

  invoke.mockRejectedValueOnce(JSON.stringify({ code: "provider_unavailable", detail: "nothing is listening" }));
  expect(await provider.test("gemma3:270m")).toMatchObject({ state: "failed", errorCode: "provider_unavailable", detail: "nothing is listening" });
  invoke.mockResolvedValueOnce([ollama]);
  expect((await provider.status()).state).toBe("not_connected");
});

it("streams deltas for its own request id and resolves with the native result", async () => {
  let args: Record<string, unknown> = {};
  invoke.mockImplementation(async (command: string, a: Record<string, unknown>) => {
    if (command !== "local_ai_stream") return undefined;
    args = a;
    emit("someone-else", "ignored");
    emit(a.requestId as string, "Hel");
    emit(a.requestId as string, "lo");
    return { text: "Hello", usage: { inputTokens: 3, outputTokens: 2 }, requestId: a.requestId };
  });
  const deltas: string[] = [];
  const result = await createLocalProvider("codex").stream({ model: "default", instructions: "Be brief.", input: [{ role: "user", content: "hi" }], onDelta: (d) => deltas.push(d) });
  expect(deltas).toEqual(["Hel", "lo"]);
  expect(result).toMatchObject({ text: "Hello", usage: { inputTokens: 3, outputTokens: 2 } });
  expect(args).toMatchObject({ id: "codex", model: "default", instructions: "Be brief.", input: [{ role: "user", content: "hi" }], endpoint: null });
  expect(typeof args.requestId).toBe("string");
  expect(handlers.size).toBe(0);
});

it("maps native errors with nativeError()", async () => {
  invoke.mockRejectedValue(JSON.stringify({ code: "not_eligible", detail: "Claude Code runs here only with your Anthropic API key", requestId: "x" }));
  await expect(createLocalProvider("claude_code").stream({ model: "default", instructions: "", input: [{ role: "user", content: "x" }] })).rejects.toMatchObject({ code: "not_eligible" });
});

it("AbortSignal cancels the native stream", async () => {
  invoke.mockImplementation((command: string) => (command === "local_ai_stream" ? new Promise(() => {}) : Promise.resolve()));
  const controller = new AbortController();
  const pending = createLocalProvider("lmstudio").stream({ model: "m", instructions: "", input: [{ role: "user", content: "x" }], signal: controller.signal });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("local_ai_stream", expect.anything()));
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: "cancelled" });
  const requestId = invoke.mock.calls.find((c) => c[0] === "local_ai_stream")![1].requestId;
  expect(invoke).toHaveBeenCalledWith("local_ai_cancel_stream", { requestId });
  expect(handlers.size).toBe(0);
});

it("an already aborted signal never starts a stream", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(createLocalProvider("mlx").stream({ model: "m", instructions: "", input: [], signal: controller.signal })).rejects.toMatchObject({ code: "cancelled" });
  expect(invoke).not.toHaveBeenCalled();
});

it("the deadline cancels the native stream with a timeout", async () => {
  vi.useFakeTimers();
  try {
    invoke.mockImplementation((command: string) => (command === "local_ai_stream" ? new Promise(() => {}) : Promise.resolve()));
    const pending = createLocalProvider("ollama").stream({ model: "m", instructions: "", input: [{ role: "user", content: "x" }], timeoutMs: 1000 });
    const outcome = expect(pending).rejects.toMatchObject({ code: "timeout" });
    await vi.advanceTimersByTimeAsync(1500);
    await outcome;
    expect(invoke).toHaveBeenCalledWith("local_ai_cancel_stream", expect.objectContaining({ requestId: expect.any(String) }));
  } finally {
    vi.useRealTimers();
  }
});

it("the OpenClaw token goes to the native layer and is never returned", async () => {
  invoke.mockResolvedValue({ id: "openclaw", installed: true, running: true, execution: "available", state: "not_connected" });
  const saved = await saveOpenClawToken("gateway-token-123456", "http://127.0.0.1:18789");
  expect(invoke).toHaveBeenCalledWith("local_ai_save_token", { id: "openclaw", token: "gateway-token-123456", endpoint: "http://127.0.0.1:18789" });
  expect(JSON.stringify(saved)).not.toContain("gateway-token");
  expect(createLocalProvider("openclaw")).toMatchObject({ section: "advanced", kind: "gateway", destination: "gateway" });
  expect(createLocalProvider("claude_code")).toMatchObject({ section: "local_agents", destination: "anthropic" });
  expect(createLocalProvider("ollama")).toMatchObject({ section: "local_models", destination: "on_device" });
});

describe("without DEVELOPER_AI", () => {
  it("refuses every call before reaching the native layer", async () => {
    vi.resetModules();
    vi.doMock("../src/services/ai/contract", async (original) => ({ ...(await original<typeof import("../src/services/ai/contract")>()), DEVELOPER_AI: false }));
    const local = await import("../src/services/ai/local");
    await expect(local.detectLocalProviders()).rejects.toMatchObject({ code: "unavailable_here" });
    const provider = local.createLocalProvider("ollama");
    expect(provider.runtime()).toBe("none");
    expect(await provider.status()).toMatchObject({ state: "unavailable_here" });
    await expect(provider.stream({ model: "m", instructions: "", input: [{ role: "user", content: "x" }] })).rejects.toMatchObject({ code: "unavailable_here" });
    expect(invoke).not.toHaveBeenCalled();
    vi.doUnmock("../src/services/ai/contract");
  });
});

it("a bound configRevision travels with the stream, and a changed configuration is refused", async () => {
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command !== "local_ai_stream") return undefined;
    if (args.configRevision !== "rev-1") throw JSON.stringify({ code: "consent_required", detail: "config_changed" });
    return { text: "ok" };
  });
  const input = [{ role: "user" as const, content: "x" }];
  await expect(createLocalProvider("ollama", { configRevision: "rev-1" }).stream({ model: "m", instructions: "", input })).resolves.toMatchObject({ text: "ok" });
  await expect(createLocalProvider("ollama", { configRevision: "rev-0" }).stream({ model: "m", instructions: "", input })).rejects.toMatchObject({ code: "consent_required", detail: "config_changed" });
  invoke.mockRejectedValue(JSON.stringify({ code: "consent_required", detail: "sensitive_content" }));
  await expect(createLocalProvider("ollama").stream({ model: "m", instructions: "", input })).rejects.toMatchObject({ code: "consent_required", detail: "sensitive_content" });
});

it("sends the exact authorized feature and fixture task through the actual CLI bridge", async () => {
  invoke.mockResolvedValue({ text: "fixture" });
  await createLocalProvider("codex", { configRevision: "rev-test" }).stream({
    feature: "evaluation", task: "fixture_evaluation", model: "synthetic-model", instructions: "", input: [],
  });
  expect(invoke).toHaveBeenCalledWith("local_ai_stream", expect.objectContaining({
    id: "codex", feature: "evaluation", task: "fixture_evaluation", model: "synthetic-model",
    configRevision: "rev-test", instructions: "", input: [],
  }));
});
