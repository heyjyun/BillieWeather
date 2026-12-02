// @vitest-environment jsdom
// No real microphone or native plugin here: @tauri-apps/api/core is mocked, and nothing in this
// file calls the OS. See clients/universal/src-tauri/plugins/billie-speech for the native side.
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { startVoiceInput, voiceInputCapability } from "../../src/services/voice/voiceInputService";

function asTauriMac() {
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true });
  Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", configurable: true });
  Object.defineProperty(navigator, "maxTouchPoints", { value: 0, configurable: true });
}

function asPlainBrowser() {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
}

beforeEach(() => {
  invoke.mockReset();
  asPlainBrowser();
  vi.useRealTimers();
});

describe("voiceInputCapability", () => {
  it("is always unavailable outside Tauri (no browser can be trusted to recognize on-device)", async () => {
    asPlainBrowser();
    expect(await voiceInputCapability("en-US")).toEqual({ available: false, reason: "unsupported_platform" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("asks the native plugin on a Tauri macOS build", async () => {
    asTauriMac();
    invoke.mockResolvedValueOnce(true);
    expect(await voiceInputCapability("en-US")).toEqual({ available: true });
    expect(invoke).toHaveBeenCalledWith("plugin:billie-speech|capability", { locale: "en-US" });
  });

  it("reports on_device_unavailable rather than available when the native side says no", async () => {
    asTauriMac();
    invoke.mockResolvedValueOnce(false);
    expect(await voiceInputCapability("fr-FR")).toEqual({ available: false, reason: "on_device_unavailable" });
  });
});

describe("startVoiceInput", () => {
  it("refuses a second session while one is already listening", async () => {
    asTauriMac();
    invoke.mockImplementation(async (command: string) => {
      if (command === "plugin:billie-speech|start") return undefined;
      if (command === "plugin:billie-speech|poll") return new Promise(() => {}); // never resolves: stays "listening"
      return undefined;
    });
    const first = startVoiceInput("en-US", { onStateChange: vi.fn() });
    const onError = vi.fn();
    const second = startVoiceInput("en-US", { onError });
    await Promise.resolve();
    expect(onError).toHaveBeenCalledWith("already_active");
    first.cancel();
    second.cancel();
  });

  it("polls until a final result, then reports it and frees the session for the next caller", async () => {
    asTauriMac();
    let polls = 0;
    invoke.mockImplementation(async (command: string) => {
      if (command === "plugin:billie-speech|start") return undefined;
      if (command === "plugin:billie-speech|poll") {
        polls += 1;
        if (polls === 1) return { state: "listening", interim: "turn on" };
        if (polls === 2) return { state: "listening", interim: "turn on wifi" };
        return { state: "done", interim: "turn on wifi", final: "turn on wifi" };
      }
      return undefined;
    });
    const interim: string[] = [];
    const states: string[] = [];
    let final: string | null = null;
    startVoiceInput("en-US", {
      onStateChange: (state) => states.push(state),
      onInterim: (text) => interim.push(text),
      onFinal: (text) => { final = text; },
    });
    // Let the poll loop's setTimeout(..., 150) chain run its course with real timers; each tick is
    // a cheap mocked promise, so this settles almost immediately.
    await vi.waitUntil(() => final !== null, { timeout: 2000, interval: 5 });
    // The terminal poll still carries the matching interim text alongside `final`; harmless (a
    // caller mirroring interim into a draft field just sees it settle on the same text).
    expect(interim).toEqual(["turn on", "turn on wifi", "turn on wifi"]);
    expect(final).toBe("turn on wifi");
    expect(states.at(-1)).toBe("idle");

    // The slot is free again: a new session should be able to start without an already_active error.
    invoke.mockResolvedValue({ state: "listening", interim: "" });
    const onError = vi.fn();
    const controller = startVoiceInput("en-US", { onError });
    await Promise.resolve();
    expect(onError).not.toHaveBeenCalled();
    controller.cancel();
  });

  it("never reports an empty or whitespace-only final transcript", async () => {
    asTauriMac();
    invoke.mockImplementation(async (command: string) => {
      if (command === "plugin:billie-speech|start") return undefined;
      if (command === "plugin:billie-speech|poll") return { state: "done", final: "   " };
      return undefined;
    });
    const onFinal = vi.fn();
    startVoiceInput("en-US", { onFinal });
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("plugin:billie-speech|poll"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onFinal).not.toHaveBeenCalled();
  });

  it("cancel() stops polling and tells the native plugin to discard the session", async () => {
    asTauriMac();
    invoke.mockImplementation(async (command: string) => {
      if (command === "plugin:billie-speech|poll") return { state: "listening", interim: "" };
      return undefined;
    });
    const controller = startVoiceInput("en-US", {});
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("plugin:billie-speech|poll"));
    const pollsBeforeCancel = invoke.mock.calls.filter(([command]) => command === "plugin:billie-speech|poll").length;
    controller.cancel();
    // cancel() tells the native plugin through a dynamic import() + .then(), which resolves on a
    // microtask rather than synchronously.
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("plugin:billie-speech|cancel"));
    await new Promise((resolve) => setTimeout(resolve, 250));
    const pollsAfterCancel = invoke.mock.calls.filter(([command]) => command === "plugin:billie-speech|poll").length;
    expect(pollsAfterCancel).toBe(pollsBeforeCancel);
  });

  it("start() rejecting as unsupported_platform reports the \"unsupported\" state, not \"error\"", async () => {
    asTauriMac();
    invoke.mockImplementation(async (command: string) => {
      if (command === "plugin:billie-speech|start") throw new Error("unsupported_platform");
      return undefined;
    });
    const states: string[] = [];
    startVoiceInput("en-US", { onStateChange: (s) => states.push(s) });
    await vi.waitUntil(() => states.includes("unsupported"), { timeout: 1000, interval: 5 });
  });
});
