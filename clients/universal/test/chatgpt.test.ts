// @vitest-environment jsdom
// The ChatGPT provider binding (src/services/ai/chatgpt.ts) over MOCKED Tauri invoke/listen. No native
// code or network runs here; src-tauri/src/chatgpt/tests.rs covers the OAuth flow against a mock server.
const { invoke, listen } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

type Handler = (message: { payload: unknown }) => void;
let handlers: Record<string, Handler[]>;

async function load(developerAi: boolean) {
  vi.resetModules();
  vi.stubEnv("VITE_BILLIE_DEVELOPER_AI", developerAi ? "1" : "");
  return import("../src/services/ai/chatgpt");
}

beforeEach(() => {
  handlers = {};
  invoke.mockReset();
  listen.mockReset();
  listen.mockImplementation(async (event: string, handler: Handler) => {
    (handlers[event] ??= []).push(handler);
    return () => { handlers[event] = handlers[event].filter((h) => h !== handler); };
  });
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const emit = (event: string, payload: unknown) => (handlers[event] ?? []).forEach((h) => h({ payload }));

it("refuses everything without the Dev build flag and never calls the native layer", async () => {
  const { chatgptProvider, chatgptAccount } = await load(false);
  expect(chatgptProvider.runtime()).toBe("none");
  expect(await chatgptProvider.status()).toMatchObject({ id: "chatgpt", state: "unavailable_here" });
  await expect(chatgptProvider.listModels()).rejects.toMatchObject({ code: "unavailable_here" });
  await expect(chatgptProvider.stream({ model: "m", instructions: "", input: [] })).rejects.toMatchObject({ code: "unavailable_here" });
  await expect(chatgptAccount.beginLogin()).rejects.toMatchObject({ code: "unavailable_here" });
  expect(invoke).not.toHaveBeenCalled();
});

it("maps native status and reports a Stable refusal (supported: false) as unavailable", async () => {
  const { chatgptProvider } = await load(true);
  invoke.mockResolvedValueOnce({ supported: true, planUsageGranted: true, state: "connected", verifiedAt: "2026-11-30T12:00:00Z", account: { key: "acct_1", label: "a@example.test" } });
  expect(await chatgptProvider.status()).toEqual({ id: "chatgpt", state: "connected", verifiedAt: "2026-11-30T12:00:00Z", account: { key: "acct_1", label: "a@example.test" } });
  invoke.mockResolvedValueOnce({ supported: false, planUsageGranted: false, state: "not_connected" });
  expect((await chatgptProvider.status()).state).toBe("unavailable_here");
  expect(invoke).toHaveBeenCalledWith("chatgpt_status", undefined);
});

it("turns native error JSON into AiProviderError codes", async () => {
  const { chatgptProvider, chatgptAccount } = await load(true);
  invoke.mockRejectedValueOnce('{"code":"login_in_progress"}');
  await expect(chatgptAccount.beginLogin()).rejects.toMatchObject({ name: "AiProviderError", code: "login_in_progress" });
  invoke.mockRejectedValueOnce("Command chatgpt_begin_login not found");
  await expect(chatgptAccount.beginLogin()).rejects.toMatchObject({ code: "unavailable_here" });
  invoke.mockRejectedValueOnce('{"code":"usage_limit","detail":"subscription_sharing_usage_limit_exceeded","requestId":"req_1"}');
  await expect(chatgptProvider.listModels()).rejects.toMatchObject({ code: "usage_limit", detail: "subscription_sharing_usage_limit_exceeded" });
});

it("streams deltas for its own request only and resolves with the native result", async () => {
  const { chatgptProvider } = await load(true);
  invoke.mockImplementation(async (command: string, args: { requestId: string }) => {
    expect(command).toBe("chatgpt_stream");
    emit("chatgpt://delta", { requestId: "someone-else", delta: "X" });
    emit("chatgpt://delta", { requestId: args.requestId, delta: "Hel" });
    emit("chatgpt://delta", { requestId: args.requestId, delta: "lo" });
    return { text: "Hello", requestId: "req_stream" };
  });
  const deltas: string[] = [];
  const result = await chatgptProvider.stream({ model: "gpt-test", instructions: "Be brief.", input: [{ role: "user", content: "hi" }], onDelta: (d) => deltas.push(d) });
  expect(result).toEqual({ text: "Hello", requestId: "req_stream" });
  expect(deltas.join("")).toBe("Hello");
  const args = invoke.mock.calls[0][1];
  expect(args).toMatchObject({ model: "gpt-test", instructions: "Be brief.", input: [{ role: "user", content: "hi" }], timeoutMs: 120000 });
  expect(handlers["chatgpt://delta"]).toHaveLength(0);
});

it("cancels the native stream when the AbortSignal fires", async () => {
  const { chatgptProvider } = await load(true);
  let reject!: (reason: unknown) => void;
  invoke.mockImplementation((command: string) => {
    if (command === "chatgpt_cancel_stream") { reject('{"code":"cancelled"}'); return Promise.resolve(); }
    return new Promise((_, r) => { reject = r; });
  });
  const controller = new AbortController();
  const pending = chatgptProvider.stream({ model: "m", instructions: "", input: [], signal: controller.signal });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("chatgpt_stream", expect.anything()));
  const id = invoke.mock.calls[0][1].requestId;
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: "cancelled" });
  expect(invoke).toHaveBeenCalledWith("chatgpt_cancel_stream", { requestId: id });
});

it("passes account commands through with camelCase arguments", async () => {
  const { chatgptAccount, chatgptProvider } = await load(true);
  invoke.mockResolvedValue({ supported: true, planUsageGranted: true, state: "waiting_for_authorization" });
  await chatgptAccount.beginLogin("acct_1");
  await chatgptAccount.switchAccount("acct_2");
  await chatgptAccount.selectModel("gpt-test");
  await chatgptProvider.test("gpt-test");
  invoke.mockResolvedValue({ remoteRevoked: false, status: { supported: true, planUsageGranted: false, state: "not_connected" } });
  expect((await chatgptAccount.disconnect()).remoteRevoked).toBe(false);
  expect(invoke.mock.calls.map((c) => [c[0], c[1]])).toEqual([
    ["chatgpt_begin_login", { accountKey: "acct_1" }],
    ["chatgpt_switch_account", { accountKey: "acct_2" }],
    ["chatgpt_select_model", { model: "gpt-test" }],
    ["chatgpt_test", { model: "gpt-test" }],
    ["chatgpt_disconnect", {}],
  ]);
  const seen: string[] = [];
  await chatgptAccount.onStatus((s) => seen.push(s.state));
  emit("chatgpt://status", { supported: true, planUsageGranted: true, state: "connected" });
  expect(seen).toEqual(["connected"]);
});
