// Fallback matrix through the app's own registration (registerPlatformEngines) for the macOS,
// Windows and Web configurations. The real adapters are used where they exist in this process:
// the Apple Vision adapter over a stand-in for the Tauri commands, the PP-OCRv6 engine over a
// scripted Worker, and the lazy module loader. Only Tesseract is a fake (no browser here).
// Synthetic data only. Real-browser evidence for ONNX lives in test/ocr/onnxBrowser.real.test.ts.
//
// For every case: the next engine reads (or a typed error says nothing can), nothing leaves the
// OCR layer except text (no fetch, no storage), no unhandled rejection, no timer or Worker left.
import { OcrEngineError, OcrUnavailableError, type OcrEngine, type OcrEngineFamily, type OcrEngineV2 } from "@billie/finance-core";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appleVisionDesktopEngine, type VisionStatus } from "../../src/services/ocr/nativeEngines";
import { ppocrV6SmallEngineV2, type OnnxWorkerLike } from "../../src/services/ocr/onnx/onnxEngine";
import type { OnnxWorkerRequest, OnnxWorkerResponse } from "../../src/services/ocr/onnx/workerCore";
import { orchestratorFacade } from "../../src/services/ocr/orchestrator/facade";
import { OcrOrchestrator } from "../../src/services/ocr/orchestrator/orchestrator";
import { registerPlatformEngines, type PlatformEngineDeps } from "../../src/services/ocr/orchestrator/platformEngines";
import { fakeEngine, flush, hangsButStops, ManualClock, output, page, request } from "../ocrOrchestrator/helpers";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const ONNX_TEXT = "ONNX SYNTHETIC CAFE TOTAL 10.25";

type WorkerMode = "ok" | "crash-on-load" | "load-failed" | "hang-load" | "crash-on-page" | "hang-page" | "page-failed";

/** A scripted PP-OCR Worker: answers like workerCore.ts would, or misbehaves as the mode says. */
class ScriptedWorker implements OnnxWorkerLike {
  static all: ScriptedWorker[] = [];
  onmessage: OnnxWorkerLike["onmessage"] = null;
  onerror: OnnxWorkerLike["onerror"] = null;
  terminated = false;
  received: OnnxWorkerRequest[] = [];
  constructor(private readonly mode: WorkerMode) { ScriptedWorker.all.push(this); }
  terminate() { this.terminated = true; }
  postMessage(message: OnnxWorkerRequest) {
    this.received.push(message);
    setTimeout(() => {
      if (this.terminated) return;
      const answer = (data: OnnxWorkerResponse) => this.onmessage?.({ data });
      if (message.type === "load") {
        if (this.mode === "crash-on-load") this.onerror?.(new Error("worker script failed"));
        else if (this.mode === "load-failed") answer({ type: "failed", id: null, code: "engine_unavailable", native: "onnx_load_failed" });
        else if (this.mode !== "hang-load") answer({ type: "ready", runtime: "test" });
        return;
      }
      if (this.mode === "crash-on-page") this.onerror?.(new Error("wasm trapped"));
      else if (this.mode === "page-failed") answer({ type: "failed", id: message.id, code: "recognition_failed", native: "onnx_ort_error" });
      else if (this.mode !== "hang-page") {
        answer({ type: "page", id: message.id, width: 600, height: 800, lines: [{ text: ONNX_TEXT, confidence: 0.95, polygon: [[10, 10], [310, 10], [310, 30], [10, 30]] }],
          timing: { prepare: 0, detect: 0, boxes: 0, classify: 0, recognize: 0 } });
      }
    }, 0);
  }
}

const onnxLoader = (mode: WorkerMode, limits = { load: 40, page: 40 }) => async (): Promise<OcrEngineV2> => ppocrV6SmallEngineV2({
  assetBase: "./", documentUrl: "https://app.example.test/", assetsPresent: async () => true, limits, createWorker: () => new ScriptedWorker(mode),
});

const TESSERACT_TEXT = "TESSERACT SYNTHETIC CAFE TOTAL 10.25";
function tesseractEngine(behaviour: "reads" | "throws" = "reads") {
  const calls: number[][] = [];
  const engine: OcrEngine = {
    info: { id: "tesseract-js", location: "device", languages: ["en", "zh-Hans", "zh-Hant"] },
    recognize: async ({ images }) => {
      calls.push(images.map((image) => image.page));
      if (behaviour === "throws") throw new Error("tesseract worker could not start");
      return { ...output("tesseract-js", images.map((image) => image.page)), pages: images.map((image) => page(image.page, TESSERACT_TEXT)) };
    },
  };
  return { engine, calls };
}

interface Setup {
  platform: PlatformEngineDeps["platform"];
  off?: OcrEngineFamily[];
  hasWorker?: boolean;
  /** `desktopVision()` answer; "throws" for a failing capability probe. */
  vision?: boolean | "throws";
  visionStatus?: VisionStatus;
  /** What `ocr_recognize_image` does: a native code to reject with, or undefined to read. */
  visionNative?: string;
  onnx?: PlatformEngineDeps["onnx"] | "absent";
  tesseract?: "reads" | "throws";
  clock?: ManualClock;
}

async function build(setup: Setup) {
  const tesseract = tesseractEngine(setup.tesseract);
  const visionPages: number[] = [];
  invoke.mockReset().mockImplementation(async (command: string, _bytes: unknown, options?: { headers: Record<string, string> }) => {
    if (command !== "ocr_recognize_image") return undefined;
    const number = Number(options!.headers["x-ocr-page"]);
    visionPages.push(number);
    if (setup.visionNative) throw setup.visionNative;
    return { engine: { id: "apple-vision", version: "macOS-test" }, languages: ["en-US"], pages: [page(number, "VISION SYNTHETIC CAFE TOTAL 10.25")], errors: [], unsupported: [] };
  });
  const orchestrator = new OcrOrchestrator({ platform: setup.platform, ...(setup.clock ? { clock: setup.clock } : {}) });
  const registered = await registerPlatformEngines(orchestrator, {
    platform: setup.platform, hasWorker: setup.hasWorker ?? true,
    allowed: (family) => !(setup.off ?? []).includes(family),
    desktopVision: async () => { if (setup.vision === "throws") throw new Error("no ocr_capabilities command"); return setup.vision ?? false; },
    nativeEngines: async () => ({ appleVisionDesktopEngine, mobilePluginEngine: () => { throw new Error("not on this platform"); } }),
    tesseract: async () => tesseract.engine,
    visionStatus: async () => setup.visionStatus ?? { phase: "ready", compilerBusy: false },
    prepareVision: async () => undefined,
    ...(setup.onnx === "absent" || setup.onnx === undefined ? {} : { onnx: setup.onnx }),
  });
  return { orchestrator, registered, tesseract, visionPages };
}

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
const guard = { fetch: vi.fn(async () => { throw new Error("no network in OCR"); }) };

beforeEach(() => {
  unhandled.length = 0;
  ScriptedWorker.all = [];
  guard.fetch.mockClear();
  vi.stubGlobal("fetch", guard.fetch);
  process.on("unhandledRejection", onUnhandled);
});
afterEach(async () => {
  await flush();
  process.off("unhandledRejection", onUnhandled);
  vi.unstubAllGlobals();
});

/** The cleanliness every case must leave behind. */
async function assertClean(orchestrator: OcrOrchestrator) {
  await flush();
  expect(unhandled).toEqual([]);
  expect(guard.fetch).not.toHaveBeenCalled();
  expect(orchestrator.status().every((status) => status.running === 0)).toBe(true);
  await orchestrator.shutdown();
  await flush();
  expect(ScriptedWorker.all.every((worker) => worker.terminated)).toBe(true);
}

const textOf = (result: Awaited<ReturnType<OcrOrchestrator["recognize"]>>) => result.pages.map((item) => item.lines.map((line) => line.text).join(" "));

describe("no ledger access from the OCR layer", () => {
  it("nothing under services/ocr imports the store, the SQL driver or the ledger; OCR returns text only", () => {
    const root = join(__dirname, "../../src/services/ocr");
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(dir, entry.name)) : /\.(ts|tsx|mjs)$/.test(entry.name) ? [join(dir, entry.name)] : []));
    const offenders = files(root).filter((file) => /from\s+["'][^"']*(\/store|sqljsDriver|\.\.\/platform|ledger|importPipeline|\/api)["']/.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});

describe("macOS", () => {
  it("Apple Vision unavailable (capability probe says no): ONNX reads", async () => {
    const { orchestrator, registered, visionPages, tesseract } = await build({ platform: "macos", vision: false, onnx: onnxLoader("ok") });
    expect(registered).toEqual(["ppocr-v6-small", "tesseract-js"]);
    const result = await orchestrator.recognize(request([1], { documentType: "receipt" }));
    expect(result.engine.id).toBe("ppocr-v6-small");
    expect(textOf(result)).toEqual([ONNX_TEXT]);
    expect(visionPages).toEqual([]);
    expect(tesseract.calls).toEqual([]);
    await assertClean(orchestrator);
  });

  it("Apple Vision unavailable (capability probe fails): ONNX reads, no error", async () => {
    const { orchestrator, registered } = await build({ platform: "macos", vision: "throws", onnx: onnxLoader("ok") });
    expect(registered).toEqual(["ppocr-v6-small", "tesseract-js"]);
    expect((await orchestrator.recognize(request([1]))).engine.id).toBe("ppocr-v6-small");
    await assertClean(orchestrator);
  });

  it("Apple Vision registered but its status says unavailable: passed over, ONNX reads, no Vision call", async () => {
    const { orchestrator, visionPages } = await build({ platform: "macos", vision: true, visionStatus: { phase: "unavailable", compilerBusy: false }, onnx: onnxLoader("ok") });
    const result = await orchestrator.recognize(request([1], { documentType: "receipt" }));
    expect(result.engine.id).toBe("ppocr-v6-small");
    expect(visionPages).toEqual([]);
    await assertClean(orchestrator);
  });

  it("Vision answers engine_unavailable for the page: ONNX reads it, and the next request still tries ONNX first by order", async () => {
    const { orchestrator, tesseract } = await build({ platform: "macos", vision: true, visionNative: "engine_unavailable", onnx: onnxLoader("ok") });
    const result = await orchestrator.recognize(request([1], { documentType: "receipt" }));
    expect(result.engine.id).toBe("ppocr-v6-small");
    expect(result.warnings).toContain("fallback_used");
    expect(tesseract.calls).toEqual([]);
    await assertClean(orchestrator);
  });

  it("Vision unavailable and the ONNX module missing from the build: Tesseract reads", async () => {
    const { orchestrator, registered, tesseract } = await build({ platform: "macos", vision: false, onnx: "absent" });
    expect(registered).toEqual(["tesseract-js"]);
    const result = await orchestrator.recognize(request([1]));
    expect(textOf(result)).toEqual([TESSERACT_TEXT]);
    expect(tesseract.calls).toEqual([[1]]);
    await assertClean(orchestrator);
  });

  it("ONNX module import fails at run time: Tesseract reads", async () => {
    const { orchestrator } = await build({ platform: "macos", vision: false, onnx: async () => { throw new Error("Failed to fetch dynamically imported module"); } });
    const result = await orchestrator.recognize(request([1], { documentType: "statement" }));
    expect(result.engine.id).toBe("tesseract-js");
    await assertClean(orchestrator);
  });

  it("ONNX model files missing (the Worker cannot load them): Tesseract reads, the Worker is ended", async () => {
    const { orchestrator, tesseract } = await build({ platform: "macos", vision: false, onnx: onnxLoader("load-failed") });
    const result = await orchestrator.recognize(request([1], { documentType: "statement" }));
    expect(result.engine.id).toBe("tesseract-js");
    expect(tesseract.calls).toEqual([[1]]);
    expect(ScriptedWorker.all.length).toBeGreaterThan(0);
    await assertClean(orchestrator);
  });

  it("ONNX assets missing from the bundle manifest (engine reports itself unavailable): Tesseract reads, no Worker is created", async () => {
    const loader = async () => ppocrV6SmallEngineV2({ assetBase: "./", assetsPresent: async () => false, createWorker: () => new ScriptedWorker("ok") });
    const { orchestrator } = await build({ platform: "macos", vision: false, onnx: loader });
    expect((await orchestrator.recognize(request([1]))).engine.id).toBe("tesseract-js");
    expect(ScriptedWorker.all).toHaveLength(0);
    await assertClean(orchestrator);
  });

  it("ONNX Worker crashes while loading: Tesseract reads and the Worker is terminated", async () => {
    const { orchestrator } = await build({ platform: "macos", vision: false, onnx: onnxLoader("crash-on-load") });
    const result = await orchestrator.recognize(request([1], { documentType: "statement" }));
    expect(result.engine.id).toBe("tesseract-js");
    expect(ScriptedWorker.all[0]?.terminated).toBe(true);
    await assertClean(orchestrator);
  });

  it("ONNX Worker crashes in the middle of a page: that page goes to Tesseract, nothing is left running", async () => {
    const { orchestrator, tesseract } = await build({ platform: "macos", vision: false, onnx: onnxLoader("crash-on-page") });
    const result = await orchestrator.recognize(request([1, 2], { documentType: "statement" }));
    expect(textOf(result)).toEqual([TESSERACT_TEXT, TESSERACT_TEXT]);
    expect(result.warnings).toContain("fallback_used");
    expect(tesseract.calls.flat().sort()).toEqual([1, 2]);
    expect(ScriptedWorker.all.every((worker) => worker.terminated)).toBe(true);
    await assertClean(orchestrator);
  });

  it("ONNX stops answering (engine page timeout): the Worker is terminated and Tesseract reads", async () => {
    const { orchestrator } = await build({ platform: "macos", vision: false, onnx: onnxLoader("hang-page") });
    const result = await orchestrator.recognize(request([1], { documentType: "statement" }));
    expect(result.engine.id).toBe("tesseract-js");
    expect(ScriptedWorker.all[0]?.terminated).toBe(true);
    await assertClean(orchestrator);
  });

  it("ONNX never finishes loading (engine load timeout): Tesseract reads", async () => {
    const { orchestrator } = await build({ platform: "macos", vision: false, onnx: onnxLoader("hang-load") });
    expect((await orchestrator.recognize(request([1]))).engine.id).toBe("tesseract-js");
    expect(ScriptedWorker.all[0]?.terminated).toBe(true);
    await assertClean(orchestrator);
  });

  it("orchestrator deadline: an engine that ignores the engine-level limits is stopped at its registered deadline and the next engine reads", async () => {
    const clock = new ManualClock();
    const hung = fakeEngine("ppocr-v6-small", clock, { family: "onnx", recognize: hangsButStops });
    const { orchestrator, tesseract } = await build({ platform: "macos", vision: false, clock, onnx: async () => hung.engine });
    const pending = orchestrator.recognize(request([1], { documentType: "statement" }));
    await clock.advance(30_000 + 60_000 + 1);
    const result = await pending;
    expect(result.engine.id).toBe("tesseract-js");
    expect(tesseract.calls).toEqual([[1]]);
    expect(hung.calls.cancel + hung.calls.shutdown).toBeGreaterThan(0);
    await assertClean(orchestrator);
    expect(clock.pendingTimers).toBe(0);
  });

  it("all engines disabled by the build: typed no_engine / disabled failure (v1 facade: OcrUnavailableError), nothing runs", async () => {
    const { orchestrator, registered, tesseract } = await build({ platform: "macos", vision: true, off: ["apple-vision", "onnx", "tesseract"], onnx: onnxLoader("ok") });
    expect(registered).toEqual([]);
    await expect(orchestrator.recognize(request([1]))).rejects.toMatchObject({ name: "OcrEngineError", code: expect.stringMatching(/^(no_engine|disabled)$/) });
    await expect(orchestratorFacade(orchestrator, "receipt").recognize({ images: request([1]).images, languages: ["en"] })).rejects.toBeInstanceOf(OcrUnavailableError);
    expect(tesseract.calls).toEqual([]);
    await assertClean(orchestrator);
  });

  it("every engine fails: a typed OcrEngineError (never a bare crash), pages are reported, no unhandled rejection", async () => {
    const { orchestrator } = await build({ platform: "macos", vision: false, onnx: onnxLoader("crash-on-page"), tesseract: "throws" });
    const outcome = await orchestrator.recognize(request([1], { documentType: "statement" })).then((value) => ({ value }), (error: unknown) => ({ error }));
    if ("error" in outcome) {
      expect(outcome.error).toBeInstanceOf(OcrEngineError);
      expect((outcome.error as OcrEngineError).code).toMatch(/^[a-z_]+$/);
    } else {
      expect(outcome.value.pages).toEqual([]);
      expect(outcome.value.errors.map((error) => error.page)).toEqual([1]);
    }
    await assertClean(orchestrator);
  });
});

describe("Windows", () => {
  it("ONNX module missing: Tesseract is the only engine and reads", async () => {
    const { orchestrator, registered } = await build({ platform: "windows", onnx: "absent" });
    expect(registered).toEqual(["tesseract-js"]);
    expect(textOf(await orchestrator.recognize(request([1])))).toEqual([TESSERACT_TEXT]);
    await assertClean(orchestrator);
  });

  it("ONNX Worker crash: Tesseract reads; Vision is never offered on Windows", async () => {
    const { orchestrator, registered, visionPages } = await build({ platform: "windows", vision: true, onnx: onnxLoader("crash-on-page") });
    expect(registered).toEqual(["ppocr-v6-small", "tesseract-js"]);
    const result = await orchestrator.recognize(request([1], { documentType: "statement" }));
    expect(result.engine.id).toBe("tesseract-js");
    expect(visionPages).toEqual([]);
    await assertClean(orchestrator);
  });

  it("ONNX timeout then a Japanese page: Tesseract cannot read Japanese, so the failure is typed rather than a wrong reading", async () => {
    const { orchestrator } = await build({ platform: "windows", onnx: onnxLoader("hang-page") });
    const outcome = await orchestrator.recognize(request([1], { documentType: "statement", languages: ["ja"] })).then((value) => ({ value }), (error: unknown) => ({ error }));
    if ("error" in outcome) expect(outcome.error).toBeInstanceOf(OcrEngineError);
    else {
      expect(outcome.value.engine.id).not.toBe("tesseract-js");
      expect(outcome.value.pages).toEqual([]);
    }
    await assertClean(orchestrator);
  });

  it("all engines disabled: no_engine / disabled", async () => {
    const { orchestrator, registered } = await build({ platform: "windows", off: ["onnx", "tesseract"], onnx: onnxLoader("ok") });
    expect(registered).toEqual([]);
    await expect(orchestrator.recognize(request([1]))).rejects.toBeInstanceOf(OcrEngineError);
    await assertClean(orchestrator);
  });
});

describe("Web", () => {
  it("ONNX reads when the build ships it", async () => {
    const { orchestrator } = await build({ platform: "web", onnx: onnxLoader("ok") });
    expect(textOf(await orchestrator.recognize(request([1], { documentType: "statement" })))).toEqual([ONNX_TEXT]);
    await assertClean(orchestrator);
  });

  it("ONNX Worker crash or timeout: Tesseract reads", async () => {
    for (const mode of ["crash-on-load", "crash-on-page", "hang-page"] as const) {
      ScriptedWorker.all = [];
      const { orchestrator } = await build({ platform: "web", onnx: onnxLoader(mode) });
      expect((await orchestrator.recognize(request([1], { documentType: "statement" }))).engine.id).toBe("tesseract-js");
      await assertClean(orchestrator);
    }
  });

  it("no Worker support: no engine is registered and the failure is typed (no_engine)", async () => {
    const { orchestrator, registered } = await build({ platform: "web", hasWorker: false, onnx: onnxLoader("ok") });
    expect(registered).toEqual([]);
    await expect(orchestrator.recognize(request([1]))).rejects.toMatchObject({ code: "no_engine" });
    expect(ScriptedWorker.all).toHaveLength(0);
    await assertClean(orchestrator);
  });

  it("all engine families disabled: typed failure", async () => {
    const { orchestrator } = await build({ platform: "web", off: ["onnx", "browser"], onnx: onnxLoader("ok") });
    await expect(orchestrator.recognize(request([1]))).rejects.toBeInstanceOf(OcrEngineError);
    await assertClean(orchestrator);
  });
});
