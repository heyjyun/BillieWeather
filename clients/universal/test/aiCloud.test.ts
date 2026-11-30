import type { NativeCloudProvider } from "../src/services/ai/contract";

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

import { createCloudProvider, listCloudProviders, removeCloudKey, saveCloudKey } from "../src/services/ai/cloud";

const openai: NativeCloudProvider = { id: "openai", hasKey: true, endpoint: "https://api.openai.com/v1", state: "not_connected" };

beforeEach(() => { invoke.mockReset(); handlers.clear(); });

it("saves a key through the native layer and only ever sees hasKey", async () => {
  invoke.mockResolvedValueOnce(openai);
  const saved = await saveCloudKey("openai", "sk-test-0123456789");
  expect(invoke).toHaveBeenCalledWith("cloud_api_save_key", { id: "openai", apiKey: "sk-test-0123456789", endpoint: null });
  expect(saved.hasKey).toBe(true);
  expect(JSON.stringify(saved)).not.toContain("sk-test");
  invoke.mockResolvedValueOnce({ ...openai, hasKey: false });
  expect((await removeCloudKey("openai")).hasKey).toBe(false);
  expect(invoke).toHaveBeenLastCalledWith("cloud_api_remove_key", { id: "openai" });
  invoke.mockResolvedValueOnce([openai]);
  expect(await listCloudProviders()).toEqual([openai]);
});

it("a custom endpoint is passed with its key", async () => {
  invoke.mockResolvedValueOnce({ id: "openai_compatible", hasKey: true, endpoint: "https://llm.example.com/v1", state: "not_connected" });
  await saveCloudKey("openai_compatible", "key-0123456789", "https://llm.example.com/v1");
  expect(invoke).toHaveBeenCalledWith("cloud_api_save_key", { id: "openai_compatible", apiKey: "key-0123456789", endpoint: "https://llm.example.com/v1" });
});

it("test reports the native outcome; connected requires verifiedAt", async () => {
  const provider = createCloudProvider("anthropic");
  invoke.mockResolvedValueOnce({ id: "anthropic", hasKey: true, state: "connected", verifiedAt: "2026-11-30T12:00:00Z" });
  expect(await provider.test("claude-sonnet-4-5")).toMatchObject({ state: "connected", verifiedAt: "2026-11-30T12:00:00Z", selectedModel: "claude-sonnet-4-5" });
  expect(invoke).toHaveBeenCalledWith("cloud_api_test", { id: "anthropic", model: "claude-sonnet-4-5" });
  invoke.mockResolvedValueOnce({ id: "anthropic", hasKey: true, state: "reauthorization_required", errorCode: "reauthorization_required", detail: "HTTP 401" });
  expect(await provider.test("claude-sonnet-4-5")).toMatchObject({ state: "reauthorization_required", errorCode: "reauthorization_required" });
  invoke.mockResolvedValueOnce([{ id: "anthropic", hasKey: true, state: "connected" }]);
  expect((await provider.status()).state).toBe("not_connected");
  invoke.mockRejectedValueOnce(JSON.stringify({ code: "network" }));
  expect(await provider.test("m")).toMatchObject({ state: "failed", errorCode: "network" });
});

it("streams over cloud_api_stream with its own events and destinations", async () => {
  invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
    if (command !== "cloud_api_stream") return undefined;
    handlers.get("cloud_api://delta")?.({ payload: { requestId: args.requestId, delta: "ok" } });
    return { text: "ok", requestId: args.requestId };
  });
  const deltas: string[] = [];
  const result = await createCloudProvider("gemini").stream({ model: "gemini-2.5-flash", feature: "document", instructions: "x", input: [{ role: "user", content: "hi" }], onDelta: (d) => deltas.push(d) });
  expect(result.text).toBe("ok");
  expect(deltas).toEqual(["ok"]);
  expect(invoke).toHaveBeenCalledWith("cloud_api_stream", expect.objectContaining({ id: "gemini", model: "gemini-2.5-flash", feature: "document", instructions: "x" }));
  expect(createCloudProvider("gemini").destination).toBe("google");
  expect(createCloudProvider("openai_compatible").destination).toBe("custom");
  expect(createCloudProvider("openai")).toMatchObject({ kind: "cloud_api", section: "cloud_apis" });
});

it("abort cancels a cloud stream and errors keep their code", async () => {
  invoke.mockImplementation((command: string) => (command === "cloud_api_stream" ? new Promise(() => {}) : Promise.resolve()));
  const controller = new AbortController();
  const pending = createCloudProvider("openai").stream({ model: "m", instructions: "", input: [{ role: "user", content: "x" }], signal: controller.signal });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("cloud_api_stream", expect.anything()));
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: "cancelled" });
  expect(invoke).toHaveBeenCalledWith("cloud_api_cancel_stream", expect.objectContaining({ requestId: expect.any(String) }));

  invoke.mockReset();
  invoke.mockRejectedValue(JSON.stringify({ code: "usage_limit", detail: "HTTP 429: Rate limit reached" }));
  await expect(createCloudProvider("openai").stream({ model: "m", instructions: "", input: [{ role: "user", content: "x" }] })).rejects.toMatchObject({ code: "usage_limit", detail: "HTTP 429: Rate limit reached" });
});

describe("without DEVELOPER_AI", () => {
  it("never reaches the native layer", async () => {
    vi.resetModules();
    vi.doMock("../src/services/ai/contract", async (original) => ({ ...(await original<typeof import("../src/services/ai/contract")>()), DEVELOPER_AI: false }));
    const cloud = await import("../src/services/ai/cloud");
    await expect(cloud.saveCloudKey("openai", "sk-test-0123456789")).rejects.toMatchObject({ code: "unavailable_here" });
    expect(await cloud.createCloudProvider("openai").status()).toMatchObject({ state: "unavailable_here" });
    expect(invoke).not.toHaveBeenCalled();
    vi.doUnmock("../src/services/ai/contract");
  });
});

it("passes the bound configRevision to cloud_api_stream", async () => {
  invoke.mockResolvedValue({ text: "ok" });
  await createCloudProvider("openai_compatible", { configRevision: "rev-9" }).stream({ model: "m", instructions: "", input: [{ role: "user", content: "x" }] });
  expect(invoke).toHaveBeenCalledWith("cloud_api_stream", expect.objectContaining({ id: "openai_compatible", configRevision: "rev-9" }));
});
