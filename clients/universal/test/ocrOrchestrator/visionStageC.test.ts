// Stage C: the app's macOS registration with the REAL Apple Vision adapter (fallback-free) and a
// stand-in for the Tauri commands, so the mapping of Vision's native codes to hold / fault / page
// fallback is pinned against the adapter's actual output. Tesseract is a fake. Synthetic data only.
import type { OcrEngine, OcrEvent } from "@billie/finance-core";
import { appleVisionDesktopEngine, type VisionStatus } from "../../src/services/ocr/nativeEngines";
import { OcrOrchestrator } from "../../src/services/ocr/orchestrator/orchestrator";
import { registerPlatformEngines } from "../../src/services/ocr/orchestrator/platformEngines";
import { visionHealth, visionOutputHealth, visionRequestLanguages } from "../../src/services/ocr/orchestrator/visionEngine";
import { output, page, request } from "./helpers";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

/** What `ocr_recognize_image` does for a page: a native error code to reject with, or nothing to read it. */
let native: (pageNumber: number) => string | undefined;
let status: VisionStatus;
let visionReads: number[];
let tesseractReads: number[][];
let prepared: number;

async function setup(breaker = { failureThreshold: 3, cooldownMs: 30_000, maxCooldownMs: 30_000 }) {
  const tesseract: OcrEngine = { info: { id: "tesseract-js", location: "device", languages: ["en", "zh-Hans", "zh-Hant"] },
    recognize: async ({ images }) => { tesseractReads.push(images.map((image) => image.page)); return output("tesseract-js", images.map((image) => image.page)); } };
  const orchestrator = new OcrOrchestrator({ platform: "macos", breaker });
  const registered = await registerPlatformEngines(orchestrator, {
    platform: "macos", allowed: () => true, hasWorker: true, desktopVision: async () => true,
    nativeEngines: async () => ({ appleVisionDesktopEngine, mobilePluginEngine: () => { throw new Error("not on macOS"); } }),
    tesseract: async () => tesseract, visionStatus: async () => status, prepareVision: async () => { prepared += 1; },
  });
  expect(registered).toEqual(["apple-vision", "tesseract-js"]);
  return orchestrator;
}
const vision = (orchestrator: OcrOrchestrator) => orchestrator.status().find((entry) => entry.descriptor.id === "apple-vision")!;
const collect = () => { const events: OcrEvent[] = []; return { events, onEvent: (event: OcrEvent) => { events.push(event); } }; };

beforeEach(() => {
  native = () => undefined;
  status = { phase: "ready", compilerBusy: false };
  visionReads = []; tesseractReads = []; prepared = 0;
  invoke.mockReset().mockImplementation(async (command: string, _bytes: unknown, options?: { headers: Record<string, string> }) => {
    if (command !== "ocr_recognize_image") return undefined;
    const number = Number(options!.headers["x-ocr-page"]);
    visionReads.push(number);
    const code = native(number);
    if (code) throw code;
    return { engine: { id: "apple-vision", version: "macOS-test" }, languages: ["en-US"], pages: [page(number)], errors: [], unsupported: [] };
  });
});

describe("Vision ready", () => {
  it("reads the whole document itself: no fallback, Tesseract untouched", async () => {
    const orchestrator = await setup();
    const { events, onEvent } = collect();
    const result = await orchestrator.recognize(request([1, 2], { onEvent }));
    expect(result.pages.map((item) => item.engine)).toEqual(["apple-vision", "apple-vision"]);
    expect(tesseractReads).toEqual([]);
    expect(events.filter((event) => event.type === "fallback")).toEqual([]);
    expect(result.warnings).not.toContain("fallback_used");
  });
});

describe("Vision not ready (ocr_preparing, ocr_busy, engine_unavailable)", () => {
  it.each(["ocr_preparing", "ocr_busy", "engine_unavailable"])("%s: Tesseract reads the whole document, with exactly one fallback event, and it is a hold, not a fault", async (code) => {
    native = () => code;
    const orchestrator = await setup({ failureThreshold: 1, cooldownMs: 30_000, maxCooldownMs: 30_000 });
    const { events, onEvent } = collect();
    const result = await orchestrator.recognize(request([1, 2, 3], { onEvent }));
    expect(visionReads).toEqual([1]); // no further page is sent once Vision says it is not ready
    expect(tesseractReads).toEqual([[1, 2, 3]]);
    expect(result.pages.map((item) => item.engine)).toEqual(["tesseract-js", "tesseract-js", "tesseract-js"]);
    expect(result.errors).toEqual([]);
    expect(events).toEqual([{ type: "engine", id: "apple-vision" }, { type: "fallback" }, { type: "engine", id: "tesseract-js" }]);
    expect(result.warnings).toContain("fallback_used");
    expect(vision(orchestrator)).toMatchObject({ breaker: "closed", consecutiveFailures: 0 });
    expect(vision(orchestrator).heldForMs).toBeGreaterThan(0);

    // While held, the next document does not go to Vision at all, and the breaker still has nothing against it.
    const again = collect();
    await orchestrator.recognize(request([1], { onEvent: again.onEvent }));
    expect(visionReads).toEqual([1]);
    expect(again.events).toEqual([{ type: "fallback" }, { type: "engine", id: "tesseract-js" }]);
    expect(vision(orchestrator)).toMatchObject({ breaker: "closed", consecutiveFailures: 0 });
  });

  it.each([
    [{ phase: "preparing", compilerBusy: false }], [{ phase: "ready", compilerBusy: true }], [{ phase: "failed", compilerBusy: false }],
  ] as Array<[VisionStatus]>)("status %o: no request is sent to Vision and nothing waits for a deadline", async (current) => {
    status = current;
    const orchestrator = await setup();
    const { events, onEvent } = collect();
    const started = performance.now();
    const result = await orchestrator.recognize(request([1, 2], { onEvent }));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(visionReads).toEqual([]);
    expect(tesseractReads).toEqual([[1, 2]]);
    expect(events).toEqual([{ type: "fallback" }, { type: "engine", id: "tesseract-js" }]);
    expect(result.attempts.map((attempt) => [attempt.engine.id, attempt.outcome, attempt.code ?? null])).toEqual([["apple-vision", "skipped", "unavailable"], ["tesseract-js", "success", null]]);
    expect(vision(orchestrator)).toMatchObject({ breaker: "closed", consecutiveFailures: 0, heldForMs: 0 });

    status = { phase: "ready", compilerBusy: false }; // as soon as the status says ready, Vision reads again
    expect((await orchestrator.recognize(request([1]))).engine.id).toBe("apple-vision");
  });

  it("an idle Vision is started (ocr_prepare) and still tried", async () => {
    status = { phase: "idle", compilerBusy: false };
    const orchestrator = await setup();
    expect((await orchestrator.recognize(request([1]))).engine.id).toBe("apple-vision");
    expect(prepared).toBeGreaterThanOrEqual(1);
  });
});

describe("Vision faults (ocr_crashed, ocr_timeout)", () => {
  it("a crash on page 2: only page 2 is read again, by Tesseract, with one fallback event and one breaker fault", async () => {
    native = (number) => (number === 2 ? "ocr_crashed" : undefined);
    const orchestrator = await setup();
    const { events, onEvent } = collect();
    const result = await orchestrator.recognize(request([1, 2, 3], { onEvent }));
    expect(visionReads).toEqual([1, 2, 3]);
    expect(tesseractReads).toEqual([[2]]);
    expect(result.pages.map((item) => [item.page, item.engine])).toEqual([[1, "apple-vision"], [2, "tesseract-js"], [3, "apple-vision"]]);
    expect(result.errors).toEqual([]);
    expect(events.filter((event) => event.type === "fallback")).toHaveLength(1);
    expect(vision(orchestrator)).toMatchObject({ breaker: "closed", consecutiveFailures: 1, heldForMs: 0 });
  });

  it("repeated ocr_timeout opens the breaker; a normal read in between resets the count", async () => {
    const orchestrator = await setup();
    native = () => "ocr_timeout";
    await orchestrator.recognize(request([1, 2]));
    expect(visionReads).toEqual([1]); // after a deadline no further page is sent
    expect(tesseractReads).toEqual([[1, 2]]);
    await orchestrator.recognize(request([1]));
    expect(vision(orchestrator)).toMatchObject({ breaker: "closed", consecutiveFailures: 2 });
    native = () => undefined;
    await orchestrator.recognize(request([1]));
    expect(vision(orchestrator).consecutiveFailures).toBe(0);
    native = () => "ocr_timeout";
    for (let i = 0; i < 3; i += 1) await orchestrator.recognize(request([1]));
    expect(vision(orchestrator).breaker).toBe("open");
    const reads = visionReads.length;
    const result = await orchestrator.recognize(request([1]));
    expect(visionReads.length).toBe(reads);
    expect(result.attempts.map((attempt) => [attempt.engine.id, attempt.code ?? null])).toEqual([["apple-vision", "circuit_open"], ["tesseract-js", null]]);
  });

  it("the adapter's own deadline or a broken native call is a fault as well", async () => {
    invoke.mockReset().mockImplementation(async (command: string) => { if (command === "ocr_recognize_image") throw new Error("ipc channel closed"); return undefined; });
    const orchestrator = await setup();
    const result = await orchestrator.recognize(request([1]));
    expect(result.pages.map((item) => item.engine)).toEqual(["tesseract-js"]);
    expect(vision(orchestrator).consecutiveFailures).toBe(1);
  });

  it("an unreadable page (native recognition_failed, too_large) is neither a fault nor a hold", async () => {
    native = () => "recognition_failed";
    const orchestrator = await setup({ failureThreshold: 1, cooldownMs: 30_000, maxCooldownMs: 30_000 });
    await orchestrator.recognize(request([1]));
    expect(tesseractReads).toEqual([[1]]);
    expect(vision(orchestrator)).toMatchObject({ breaker: "closed", consecutiveFailures: 0, heldForMs: 0 });
  });
});

describe("mapping helpers", () => {
  it("classify the adapter's page errors and the native status", () => {
    const error = (code: "recognition_failed" | "engine_unavailable", native?: string) => ({ page: 1, code, message: "Text recognition failed (ocr_crashed).", ...(native ? { native } : {}) });
    expect(visionOutputHealth({ errors: [] })).toBeUndefined();
    expect(visionOutputHealth({ errors: [error("recognition_failed", "ocr_crashed")] })).toBe("fault");
    expect(visionOutputHealth({ errors: [error("recognition_failed", "ocr_timeout")] })).toBe("fault");
    expect(visionOutputHealth({ errors: [error("recognition_failed", "call_failed")] })).toBe("fault");
    expect(visionOutputHealth({ errors: [error("recognition_failed", "recognition_failed")] })).toBeUndefined();
    expect(visionOutputHealth({ errors: [error("recognition_failed")] })).toBeUndefined(); // the message is never parsed
    expect(visionOutputHealth({ errors: [error("engine_unavailable", "ocr_busy")] })).toBe("unavailable");
    expect(visionHealth({ phase: "ready", compilerBusy: false })).toEqual({ status: "ready" });
    expect(visionHealth({ phase: "idle", compilerBusy: false })).toEqual({ status: "uninitialized" });
    expect(visionHealth({ phase: "idle", compilerBusy: true })).toEqual({ status: "unavailable", reason: "compiler_busy" });
    expect(visionHealth({ phase: "unavailable", compilerBusy: false })).toEqual({ status: "unavailable", reason: "no_native_engine" });
  });
});

describe("Stage C2 with the real Vision adapter", () => {
  const withOnnx = async () => {
    const onnxReads: number[][] = [];
    const onnx: OcrEngine = { info: { id: "ppocr-v6-small", location: "device", languages: ["en"] },
      recognize: async ({ images }) => { onnxReads.push(images.map((image) => image.page)); return output("ppocr-v6-small", images.map((image) => image.page)); } };
    const tesseract: OcrEngine = { info: { id: "tesseract-js", location: "device", languages: ["en"] }, recognize: async ({ images }) => { tesseractReads.push(images.map((image) => image.page)); return output("tesseract-js", images.map((image) => image.page)); } };
    const orchestrator = new OcrOrchestrator({ platform: "macos" });
    const registered = await registerPlatformEngines(orchestrator, {
      platform: "macos", allowed: () => true, hasWorker: true, desktopVision: async () => true,
      nativeEngines: async () => ({ appleVisionDesktopEngine, mobilePluginEngine: () => { throw new Error("not on macOS"); } }),
      tesseract: async () => tesseract, visionStatus: async () => status, prepareVision: async () => undefined, onnx: async () => onnx,
    });
    return { orchestrator, onnxReads, registered };
  };
  const visionReturns = (text: (pageNumber: number) => string) => invoke.mockReset().mockImplementation(async (command: string, _bytes: unknown, options?: { headers: Record<string, string> }) => {
    if (command !== "ocr_recognize_image") return undefined;
    const number = Number(options!.headers["x-ocr-page"]);
    visionReads.push(number);
    return { engine: { id: "apple-vision", version: "macOS-test" }, languages: ["en-US"], pages: [page(number, text(number))], errors: [], unsupported: [] };
  });

  it("a Vision receipt page with a garbled amount is read again by ONNX; clean pages stay Vision's", async () => {
    visionReturns((number) => (number === 2 ? "Closing balance 36,237.9łł" : "TOTAL 48.60"));
    const { orchestrator, onnxReads, registered } = await withOnnx();
    expect(registered).toEqual(["apple-vision", "ppocr-v6-small", "tesseract-js"]);
    const { events, onEvent } = collect();
    const result = await orchestrator.recognize(request([1, 2, 3], { documentType: "receipt", onEvent }));
    expect(visionReads).toEqual([1, 2, 3]);
    expect(onnxReads).toEqual([[2]]);
    expect(tesseractReads).toEqual([]);
    expect(result.pages.map((item) => [item.page, item.engine])).toEqual([[1, "apple-vision"], [2, "ppocr-v6-small"], [3, "apple-vision"]]);
    expect(events.filter((event) => event.type === "fallback")).toHaveLength(1);
    expect(vision(orchestrator)).toMatchObject({ breaker: "closed", consecutiveFailures: 0, heldForMs: 0 });
  });

  it("statements go to ONNX first and Vision is not asked when ONNX reads everything", async () => {
    const { orchestrator, onnxReads } = await withOnnx();
    const result = await orchestrator.recognize(request([1, 2], { documentType: "statement" }));
    expect(onnxReads).toEqual([[1, 2]]);
    expect(visionReads).toEqual([]);
    expect(result.engine.id).toBe("ppocr-v6-small");
  });

  it("Vision is given only the request's languages for one script: Chinese is never paired with ja/ko/es/fr/de", async () => {
    const sent: string[] = [];
    invoke.mockReset().mockImplementation(async (command: string, _bytes: unknown, options?: { headers: Record<string, string> }) => {
      if (command !== "ocr_recognize_image") return undefined;
      sent.push(options!.headers["x-ocr-languages"]);
      return { engine: { id: "apple-vision", version: "macOS-test" }, languages: [], pages: [page(1)], errors: [], unsupported: [] };
    });
    const { orchestrator } = await withOnnx();
    const read = (languages: string[]) => orchestrator.recognize(request([1], { documentType: "receipt", languages }));
    await read(["zh-Hans", "zh-Hant", "en", "ja", "ko", "es", "fr", "de"]);
    await read(["en", "es", "fr", "de", "zh-Hans", "ja", "ko"]);
    await read(["ja", "en", "zh-Hans", "ko"]);
    await read(["ko", "en", "zh-Hans"]);
    await read(["en"]);
    await read(["en", "zh-Hans", "zh-Hant"]); // today's default request: unchanged for Vision
    await read(["en", "es", "zh-Hans"]);
    expect(sent).toEqual(["zh-Hans,zh-Hant,en-US", "en-US,es-ES,fr-FR,de-DE", "ja-JP,en-US", "ko-KR", "en-US", "en-US,zh-Hans,zh-Hant", "en-US,es-ES"]);
    for (const header of sent.filter((value) => value.includes("zh"))) expect(header).not.toMatch(/ja|ko|es|fr|de/);
    expect(visionRequestLanguages([])).toEqual(["en"]);
  });
});
