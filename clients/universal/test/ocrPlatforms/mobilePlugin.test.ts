// QA D-05, JS side: the billie-ocr mobile adapter sends each page as a job with its own id and native
// deadline, releases the caller at once on cancellation or when the plugin does not answer, tells the
// plugin to stop that job, and is never force-shut by the orchestrator for it. The plugin is stood in
// for (mocked `invoke`); the native side is covered by OcrJobsTest.kt (JVM, not run here) and the macOS
// harness in src-tauri/plugins/billie-ocr/ios/Tests. Synthetic data only.
import { OcrEngineError } from "@billie/finance-core";
import { MOBILE_NATIVE_TIMEOUT_MS, MOBILE_RESPONSE_GRACE_MS, mobilePluginEngine } from "../../src/services/ocr/nativeEngines";
import { OcrOrchestrator } from "../../src/services/ocr/orchestrator/orchestrator";
import { ENGINE_DEADLINES, MOBILE_UNAVAILABLE_HOLD_MS, registerPlatformEngines, type PlatformEngineDeps } from "../../src/services/ocr/orchestrator/platformEngines";
import { flush, ManualClock, page, request } from "../ocrOrchestrator/helpers";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

type Call = { command: string; args: Record<string, unknown> };
const calls = (): Call[] => invoke.mock.calls.map(([command, args]) => ({ command: command as string, args: (args ?? {}) as Record<string, unknown> }));
const recognizeCalls = () => calls().filter((call) => call.command === "plugin:billie-ocr|recognize_job");
const cancelCalls = () => calls().filter((call) => call.command === "plugin:billie-ocr|cancel");

const contract = (pageNumber: number, errors: unknown[] = []) => ({
  engine: { id: "mlkit-text-v2", version: "ML Kit test" }, languages: ["en"], pages: errors.length ? [] : [page(pageNumber)], errors, unsupported: [],
});

const input = (pages: number[], signal?: AbortSignal) => ({ images: pages.map((number) => ({ page: number, bytes: new Uint8Array([number, 2, 3]), kind: "png" as const })), languages: ["en", "zh-Hans"], ...(signal ? { signal } : {}) });

beforeEach(() => { invoke.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

describe("mobile plugin adapter (billie-ocr)", () => {
  it("sends every page as its own job with an id and the native deadline, through recognize_job", async () => {
    invoke.mockImplementation(async (command: string, args: { page: number }) => (command.endsWith("recognize_job") ? contract(args.page) : {}));
    const result = await mobilePluginEngine("mlkit-text-v2").recognize(input([1, 2]));
    expect(result.pages.map((item) => item.page)).toEqual([1, 2]);
    const sent = recognizeCalls();
    expect(sent).toHaveLength(2);
    for (const call of sent) {
      expect(call.args).toMatchObject({ timeoutMs: MOBILE_NATIVE_TIMEOUT_MS, languages: ["en", "zh-Hans"] });
      expect(call.args.job).toMatch(/^[A-Za-z0-9_-]{8,}$/);
      expect(typeof call.args.image).toBe("string");
    }
    expect(sent[0].args.job).not.toBe(sent[1].args.job);
    expect(sent.map((call) => call.args.image)).toEqual([btoa(String.fromCharCode(1, 2, 3)), btoa(String.fromCharCode(2, 2, 3))]);
    expect(cancelCalls()).toEqual([]);
  });

  it("maps iOS languages to Vision's codes", async () => {
    invoke.mockImplementation(async (_command: string, args: { page: number }) => contract(args.page));
    await mobilePluginEngine("apple-vision").recognize(input([1]));
    expect(recognizeCalls()[0].args.languages).toEqual(["en-US", "zh-Hans"]);
  });

  it("on abort: answers at once, cancels exactly the running job, and never sends the remaining pages", async () => {
    invoke.mockImplementation((command: string) => (command.endsWith("recognize_job") ? new Promise(() => undefined) : Promise.resolve({ cancelled: 1 })));
    const controller = new AbortController();
    const started = performance.now();
    const pending = mobilePluginEngine("mlkit-text-v2").recognize(input([1, 2], controller.signal));
    await flush();
    controller.abort();
    const result = await pending;
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(result.errors).toEqual([{ page: 1, code: "cancelled", message: "Cancelled." }, { page: 2, code: "cancelled", message: "Cancelled." }]);
    expect(recognizeCalls()).toHaveLength(1);
    expect(cancelCalls()).toEqual([{ command: "plugin:billie-ocr|cancel", args: { job: recognizeCalls()[0].args.job } }]);
  });

  it("a plugin that never answers is given up 5 s after its native deadline, and told to stop that job", async () => {
    vi.useFakeTimers();
    invoke.mockImplementation((command: string) => (command.endsWith("recognize_job") ? new Promise(() => undefined) : Promise.resolve({ cancelled: 1 })));
    const pending = mobilePluginEngine("mlkit-text-v2").recognize(input([1]));
    await vi.advanceTimersByTimeAsync(MOBILE_NATIVE_TIMEOUT_MS + MOBILE_RESPONSE_GRACE_MS - 1);
    expect(cancelCalls()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ pages: [], errors: [{ page: 1, code: "recognition_failed", native: "ocr_timeout" }] });
    expect(cancelCalls()).toEqual([{ command: "plugin:billie-ocr|cancel", args: { job: recognizeCalls()[0].args.job } }]);
    // Stays inside the orchestrator's mobile deadline for one page, so the adapter answers first.
    expect(MOBILE_NATIVE_TIMEOUT_MS + MOBILE_RESPONSE_GRACE_MS).toBeLessThan(ENGINE_DEADLINES.mobile.recognizeBaseMs + ENGINE_DEADLINES.mobile.recognizePerPageMs);
  });

  it("passes the plugin's own deadline answer through with its native code", async () => {
    invoke.mockImplementation(async (_command: string, args: { page: number }) => contract(args.page, [{ page: args.page, code: "recognition_failed", message: "Text recognition took too long.", native: "ocr_timeout" }]));
    const result = await mobilePluginEngine("mlkit-text-v2").recognize(input([3]));
    expect(result.errors).toEqual([{ page: 3, code: "recognition_failed", message: "Text recognition took too long.", native: "ocr_timeout" }]);
  });
});

describe("mobile engines through the orchestrator", () => {
  const deps = (platform: "android" | "ios"): PlatformEngineDeps => ({
    platform, hasWorker: true, allowed: () => true,
    desktopVision: async () => false,
    nativeEngines: async () => ({ appleVisionDesktopEngine: () => { throw new Error("not on mobile"); }, mobilePluginEngine }),
    tesseract: async () => { throw new Error("not on mobile"); },
    visionStatus: async () => ({ phase: "unavailable", compilerBusy: false }),
    prepareVision: async () => undefined,
  });

  const setup = async (platform: "android" | "ios" = "android") => {
    const clock = new ManualClock();
    const orchestrator = new OcrOrchestrator({ platform, clock, breaker: { failureThreshold: 2, cooldownMs: 1_000, maxCooldownMs: 1_000 } });
    expect(await registerPlatformEngines(orchestrator, deps(platform))).toEqual([platform === "android" ? "mlkit-text-v2" : "apple-vision"]);
    return { clock, orchestrator };
  };

  it("cancellation releases the engine: no forced shutdown, no breaker fault, and the next document reads", async () => {
    let hang = true;
    invoke.mockImplementation((command: string, args: { page: number }) => {
      if (command.endsWith("cancel")) return Promise.resolve({ cancelled: 1 });
      return hang ? new Promise(() => undefined) : Promise.resolve(contract(args.page));
    });
    const { clock, orchestrator } = await setup();
    const controller = new AbortController();
    const first = orchestrator.recognize(request([1], { signal: controller.signal }));
    const settled = first.catch((error: unknown) => error);
    await flush();
    controller.abort();
    expect(await settled).toBeInstanceOf(OcrEngineError);
    expect(await settled).toMatchObject({ code: "cancelled" });
    await clock.advance(5_000); // well past the 2 s grace
    expect(cancelCalls()).toHaveLength(1);
    // Before D-05 the hung invoke kept the engine busy until the grace ran out: forced shutdown + one fault.
    expect(orchestrator.status()[0]).toMatchObject({ lifecycle: "ready", consecutiveFailures: 0, breaker: "closed" });

    hang = false;
    const next = await orchestrator.recognize(request([2]));
    expect(next.pages.map((item) => [item.page, item.engine])).toEqual([[2, "mlkit-text-v2"]]);
  });

  it("a native deadline counts against the engine's circuit breaker", async () => {
    invoke.mockImplementation(async (_command: string, args: { page: number }) => contract(args.page, [{ page: args.page, code: "recognition_failed", message: "Text recognition took too long.", native: "ocr_timeout" }]));
    const { orchestrator } = await setup();
    await orchestrator.recognize(request([1]));
    expect(orchestrator.status()[0].consecutiveFailures).toBe(1);
    await orchestrator.recognize(request([1]));
    expect(orchestrator.status()[0].breaker).toBe("open");
    await expect(orchestrator.recognize(request([1]))).rejects.toMatchObject({ code: "circuit_open" });
  });

  it("a busy plugin is passed over only briefly, not counted as a fault", async () => {
    invoke.mockImplementation(async (_command: string, args: { page: number }) => contract(args.page, [{ page: args.page, code: "engine_unavailable", message: "Text recognition is busy.", native: "ocr_busy" }]));
    const { clock, orchestrator } = await setup("ios");
    await orchestrator.recognize(request([1])).catch(() => undefined);
    const status = orchestrator.status()[0];
    expect(status).toMatchObject({ consecutiveFailures: 0, breaker: "closed" });
    expect(status.heldForMs).toBeGreaterThan(0);
    expect(status.heldForMs).toBeLessThanOrEqual(MOBILE_UNAVAILABLE_HOLD_MS);
    invoke.mockImplementation(async (_command: string, args: { page: number }) => contract(args.page));
    await clock.advance(MOBILE_UNAVAILABLE_HOLD_MS);
    expect((await orchestrator.recognize(request([2]))).pages.map((item) => item.page)).toEqual([2]);
  });
});
