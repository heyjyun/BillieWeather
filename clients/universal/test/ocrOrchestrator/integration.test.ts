// The orchestrator behind the app's existing OCR entry points: platform registration (with fake
// adapters), the v1 facade, and ocrEngine()/registerOcrEngine(). Synthetic data only.
import { OcrUnavailableError, type OcrEngine, type OcrEngineFamily, type OcrResult } from "@billie/finance-core";
import { orchestratorFacade } from "../../src/services/ocr/orchestrator/facade";
import { OcrOrchestrator } from "../../src/services/ocr/orchestrator/orchestrator";
import { lazyEngine, registerPlatformEngines, VISION_EMBEDS_TESSERACT_FALLBACK, type PlatformEngineDeps } from "../../src/services/ocr/orchestrator/platformEngines";
import { fakeEngine, ManualClock, output, page, request } from "./helpers";

function legacy(id: string, result: (pages: number[]) => OcrResult = (pages) => output(id, pages)): OcrEngine & { calls: number[][] } {
  const calls: number[][] = [];
  return { info: { id, location: "device", languages: ["en", "zh-Hans", "zh-Hant"] }, calls, recognize: async ({ images }) => { calls.push(images.map((image) => image.page)); return result(images.map((image) => image.page)); } };
}

function deps(platform: PlatformEngineDeps["platform"], options: { off?: OcrEngineFamily[]; vision?: boolean | "throws"; hasWorker?: boolean } = {}) {
  const fallbacks: Array<unknown> = [];
  const tesseract = legacy("tesseract-js");
  const value: PlatformEngineDeps = {
    platform, hasWorker: options.hasWorker ?? true,
    allowed: (family) => !(options.off ?? []).includes(family),
    desktopVision: async () => { if (options.vision === "throws") throw new Error("no command"); return options.vision ?? true; },
    nativeEngines: async () => ({
      appleVisionDesktopEngine: (fallback?: () => Promise<OcrEngine>) => { fallbacks.push(fallback); return legacy("apple-vision"); },
      mobilePluginEngine: (id: "apple-vision" | "mlkit-text-v2") => legacy(id),
    }),
    tesseract: async () => tesseract,
    visionStatus: async () => ({ phase: "ready", compilerBusy: false }),
    prepareVision: async () => undefined,
  };
  return { value, fallbacks };
}

describe("platform registration", () => {
  const ids = async (platform: PlatformEngineDeps["platform"], options: Parameters<typeof deps>[1] = {}) => {
    const orchestrator = new OcrOrchestrator({ platform });
    const { value, fallbacks } = deps(platform, options);
    const registered = await registerPlatformEngines(orchestrator, value);
    return { registered, orchestrator, fallbacks };
  };

  it("registers what each platform has, as before the orchestrator", async () => {
    expect(VISION_EMBEDS_TESSERACT_FALLBACK).toBe(false); // Stage C: the orchestrator owns fallback
    expect((await ids("macos")).registered).toEqual(["apple-vision", "tesseract-js"]);
    expect((await ids("macos", { off: ["tesseract"] })).registered).toEqual(["apple-vision"]);
    expect((await ids("macos", { vision: false })).registered).toEqual(["tesseract-js"]);
    expect((await ids("macos", { vision: "throws" })).registered).toEqual(["tesseract-js"]);
    expect((await ids("windows")).registered).toEqual(["tesseract-js"]);
    expect((await ids("linux")).registered).toEqual(["tesseract-js"]);
    expect((await ids("web")).registered).toEqual(["tesseract-js"]);
    expect((await ids("web", { hasWorker: false })).registered).toEqual([]);
    expect((await ids("ios")).registered).toEqual(["apple-vision"]);
    expect((await ids("android")).registered).toEqual(["mlkit-text-v2"]);
  });

  it("constructs Vision without an embedded fallback: Tesseract is a separate engine", async () => {
    const on = await ids("macos");
    const result = await on.orchestrator.recognize(request([1]));
    expect(on.fallbacks).toEqual([undefined]);
    expect(result.attempts.map((attempt) => attempt.engine.id)).toEqual(["apple-vision"]);
    expect(on.orchestrator.status().map((status) => [status.descriptor.id, status.priority])).toEqual([["apple-vision", 5], ["tesseract-js", 10]]);
  });

  it("registers the ONNX engine on the desktop and the Web when the build ships it and the onnx family is on", async () => {
    const withOnnx = async (platform: PlatformEngineDeps["platform"], off: OcrEngineFamily[] = []) => {
      const orchestrator = new OcrOrchestrator({ platform });
      return registerPlatformEngines(orchestrator, { ...deps(platform, { off }).value, onnx: async () => legacy("ppocr-v6-small") });
    };
    expect(await withOnnx("macos")).toEqual(["apple-vision", "ppocr-v6-small", "tesseract-js"]);
    expect(await withOnnx("windows")).toEqual(["ppocr-v6-small", "tesseract-js"]);
    expect(await withOnnx("linux")).toEqual(["ppocr-v6-small", "tesseract-js"]);
    expect(await withOnnx("web")).toEqual(["ppocr-v6-small", "tesseract-js"]);
    expect(await withOnnx("windows", ["onnx"])).toEqual(["tesseract-js"]);
    expect(await withOnnx("ios")).toEqual(["apple-vision"]);
    expect(await withOnnx("android")).toEqual(["mlkit-text-v2"]);
    expect((await ids("windows")).registered).toEqual(["tesseract-js"]); // a build without the adapter
  });

  it("registers a v2 ONNX engine lazily: nothing is imported until it is needed, and its own probe and health are used", async () => {
    const orchestrator = new OcrOrchestrator({ platform: "windows" });
    let imports = 0;
    const v2 = fakeEngine("ppocr-v6-small", new ManualClock(), { family: "onnx" });
    const registered = await registerPlatformEngines(orchestrator, { ...deps("windows").value, onnx: async () => { imports += 1; return v2.engine; } });
    expect(registered).toEqual(["ppocr-v6-small", "tesseract-js"]);
    expect(imports).toBe(0);
    const result = await orchestrator.recognize(request([1, 2], { documentType: "statement" }));
    expect(imports).toBe(1);
    expect(result.engine.id).toBe("ppocr-v6-small");
    expect(v2.calls.recognize).toEqual([[1, 2]]);
  });

  it("an ONNX module that fails to load or reports its assets missing is passed over for Tesseract", async () => {
    for (const load of [async () => { throw new Error("module missing"); }, async () => fakeEngine("ppocr-v6-small", new ManualClock(), { available: false }).engine]) {
      const orchestrator = new OcrOrchestrator({ platform: "web" });
      await registerPlatformEngines(orchestrator, { ...deps("web").value, onnx: load });
      const result = await orchestrator.recognize(request([1], { documentType: "statement" }));
      expect(result.engine.id).toBe("tesseract-js");
    }
    const lazy = lazyEngine(async () => { throw new Error("module missing"); }, { id: "ppocr-v6-small", version: "unknown", family: "onnx", location: "device", platforms: ["web"], languages: ["en"], documentTypes: ["generic"], maxConcurrency: 1 });
    expect(await lazy.available()).toBe(false);
    expect(await lazy.health()).toEqual({ status: "uninitialized" });
    await expect(lazy.shutdown()).resolves.toBeUndefined();
  });

  it("the app's ONNX loader is inert without the module (this build) and builds the engine from the module's factory when present", async () => {
    const { onnxEngineLoader } = await import("../../src/services/ocrEngine");
    expect(onnxEngineLoader({})).toBeUndefined();
    // The real build gate (virtual:billie-ocr-onnx from the ocrAssets() plugin): a loader exactly when this build ships the engine.
    const { ppocrEngineShipped } = await import("../../ocrAssets");
    expect(onnxEngineLoader() !== undefined).toBe(ppocrEngineShipped());
    const options: unknown[] = [];
    const engine = fakeEngine("ppocr-v6-small", new ManualClock()).engine;
    const load = onnxEngineLoader({ "./ocr/onnx/onnxEngine.ts": async () => ({ ppocrV6SmallEngineV2: (value: { assetBase: string }) => { options.push(value); return engine; } }) }, "./");
    expect(await load!()).toBe(engine);
    expect(options).toEqual([{ assetBase: "./" }]);
    await expect(onnxEngineLoader({ "./ocr/onnx/onnxEngine.ts": async () => ({}) })!()).rejects.toThrow("no engine factory");
  });

  it("follows the engine family switches", async () => {
    expect((await ids("macos", { off: ["apple-vision"] })).registered).toEqual(["tesseract-js"]);
    expect((await ids("web", { off: ["browser"] })).registered).toEqual([]);
    expect((await ids("windows", { off: ["tesseract"] })).registered).toEqual([]);
    expect((await ids("android", { off: ["mlkit"] })).registered).toEqual([]); // ML Kit is its own family (D-23)
    expect((await ids("android", { off: ["mobile"] })).registered).toEqual(["mlkit-text-v2"]);
    expect((await ids("ios", { off: ["mobile"] })).registered).toEqual([]);
    expect((await ids("ios", { off: ["mlkit"] })).registered).toEqual(["apple-vision"]);
  });

  it("reads through the registered engine lazily and returns the unified result", async () => {
    const { orchestrator } = await ids("windows");
    const result = await orchestrator.recognize(request([1, 2]));
    expect(result).toMatchObject({ contract: 2, engine: { id: "tesseract-js" }, partial: false, confidence: { calibrated: false } });
    expect(result.pages.map((item) => item.engine)).toEqual(["tesseract-js", "tesseract-js"]);
  });
});

describe("facade", () => {
  it("looks like the first engine to v1 consumers and maps errors to what they expect", async () => {
    const clock = new ManualClock();
    const orchestrator = new OcrOrchestrator({ platform: "macos", clock });
    orchestrator.register(fakeEngine("apple-vision", clock, { languages: ["en"] }).engine, { priority: 0 });
    orchestrator.register(fakeEngine("tesseract-js", clock, { languages: ["en", "zh-Hans"] }).engine, { priority: 1 });
    const facade = orchestratorFacade(orchestrator, "receipt");
    expect(facade.info).toEqual({ id: "apple-vision", location: "device", languages: ["en", "zh-Hans"] });
    const result = await facade.recognize({ images: request([1]).images, languages: ["en"] });
    expect(result.pages[0].lines[0].text).toBe(page(1).lines[0].text);

    const empty = orchestratorFacade(new OcrOrchestrator({ platform: "macos", clock }), "receipt");
    await expect(empty.recognize({ images: request([1]).images, languages: ["en"] })).rejects.toBeInstanceOf(OcrUnavailableError);
    const disabled = orchestratorFacade(new OcrOrchestrator({ platform: "macos", clock, allowDocumentType: () => false }), "statement");
    await expect(disabled.recognize({ images: request([1]).images, languages: ["en"] })).rejects.toBeInstanceOf(OcrUnavailableError);

    const controller = new AbortController();
    const slowFacade = new OcrOrchestrator({ platform: "macos", clock });
    slowFacade.register(fakeEngine("aa", clock, { recognize: () => new Promise(() => undefined) }).engine);
    const pending = orchestratorFacade(slowFacade, "receipt").recognize({ images: request([1]).images, languages: ["en"], signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("ocrEngine() and registerOcrEngine()", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  it("serve a registered engine through the orchestrator and clear it again", async () => {
    const { ocrEngine, ocrOrchestrator, registerOcrEngine } = await import("../../src/services/ocrEngine");
    const engine = legacy("fake-device-ocr");
    registerOcrEngine(engine);
    const facade = ocrEngine("receipt");
    expect(facade?.info).toMatchObject({ id: "fake-device-ocr", location: "device" });
    const events: unknown[] = [];
    // A v1 engine that knows nothing about events still works; the orchestrator reports the engine it used.
    const result = await facade!.recognize({ images: request([1]).images, languages: ["en"], onEvent: (event: unknown) => events.push(event) });
    expect(result).toMatchObject({ contract: 2, engine: { id: "fake-device-ocr" } });
    expect(events).toEqual([{ type: "engine", id: "fake-device-ocr" }]);
    expect(engine.calls).toEqual([[1]]);
    expect(ocrOrchestrator()?.status()[0].descriptor).toMatchObject({ id: "fake-device-ocr", family: "custom" });
    registerOcrEngine(null);
    expect(ocrEngine()).toBeNull();
    expect(() => registerOcrEngine({ ...engine, info: { ...engine.info, location: "cloud" } })).toThrow();
  });

  it("returns nothing for a workflow switched off in this build", async () => {
    vi.stubEnv("VITE_BILLIE_OCR_ENABLED", "1");
    vi.stubEnv("VITE_BILLIE_OCR_WORKFLOWS", "receipt");
    vi.resetModules();
    const { initOcrEngine, ocrEngine, registerOcrEngine } = await import("../../src/services/ocrEngine");
    registerOcrEngine(legacy("fake-device-ocr"));
    expect(ocrEngine("receipt")).not.toBeNull();
    expect(ocrEngine("scanned_pdf")).toBeNull();
    expect(ocrEngine("account_screenshot")).toBeNull();
    expect(await initOcrEngine("scanned_pdf")).toBeNull();
    await expect(ocrEngine()!.recognize({ images: request([1]).images, languages: ["en"] })).resolves.toMatchObject({ contract: 2 });
    registerOcrEngine(null);
  });

  it("is entirely off when the overall switch is not \"1\"", async () => {
    vi.stubEnv("VITE_BILLIE_OCR_ENABLED", "0");
    vi.resetModules();
    const { initOcrEngine, ocrEngine, registerOcrEngine } = await import("../../src/services/ocrEngine");
    registerOcrEngine(legacy("fake-device-ocr"));
    expect(ocrEngine()).toBeNull();
    expect(ocrEngine("receipt")).toBeNull();
    expect(await initOcrEngine()).toBeNull();
    registerOcrEngine(null);
  });
});

describe("mobile engines get deadlines and cancellation too (QA D-05)", () => {
  it("a plugin call that never returns is acknowledged on abort, timed out, shut down and counted against the engine", async () => {
    const clock = new ManualClock();
    const orchestrator = new OcrOrchestrator({ platform: "android", clock, breaker: { failureThreshold: 2, cooldownMs: 1_000, maxCooldownMs: 1_000 } });
    const hanging: OcrEngine = { info: { id: "mlkit-text-v2", location: "device", languages: ["en", "zh-Hans", "zh-Hant"] }, recognize: () => new Promise(() => undefined) };
    await registerPlatformEngines(orchestrator, { ...deps("android").value, nativeEngines: async () => ({ appleVisionDesktopEngine: () => hanging, mobilePluginEngine: () => hanging }) });
    const facade = orchestratorFacade(orchestrator, "receipt");

    const controller = new AbortController();
    const cancelled = facade.recognize({ images: request([1]).images, languages: ["en"], signal: controller.signal });
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(clock.now()).toBe(0);
    await clock.advance(2_000); // the plugin ignored the abort: shut down after the grace period
    expect(orchestrator.status()[0]).toMatchObject({ lifecycle: "idle", consecutiveFailures: 1 });

    const timedOut = facade.recognize({ images: request([1]).images, languages: ["en"] });
    const settled = timedOut.catch((error: unknown) => error);
    await clock.advance(60_000 + 60_000); // ENGINE_DEADLINES.mobile for one page
    await clock.advance(2_000);
    expect(await settled).toMatchObject({ code: "recognize_timeout", engine: "mlkit-text-v2" });
    expect(orchestrator.status()[0].breaker).toBe("open"); // marked unhealthy
  });
});

describe("per-workflow switches reach the consumers", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 10, 0, 0, 0, 10]);
  const load = async (workflows: string) => {
    vi.stubEnv("VITE_BILLIE_OCR_ENABLED", "1");
    vi.stubEnv("VITE_BILLIE_OCR_WORKFLOWS", workflows);
    vi.resetModules();
    const [engine, receipt, imports, input] = await Promise.all([import("../../src/services/ocrEngine"), import("../../src/services/receipt"), import("../../src/services/universalImport"), import("../../src/services/documentInput")]);
    const fake = legacy("fake-device-ocr");
    engine.registerOcrEngine(fake);
    return { engine, receipt, imports, input, fake };
  };

  it("receipts only: statement photos and scanned PDFs are not offered or read; receipts are", async () => {
    const { engine, receipt, imports, input, fake } = await load("receipt");
    expect(input.statementExtensions).not.toContain("png");
    expect(imports.UNIVERSAL_ACCEPT).not.toContain("image/");
    expect(await imports.importScannedPdf({} as never, new Uint8Array(), "statement.pdf", "USD")).toBeNull();
    const recognized = await receipt.recognizeReceipt(PNG, "receipt.png");
    expect(recognized.engine).toBe("fake-device-ocr");
    expect(fake.calls).toEqual([[1]]);
    engine.registerOcrEngine(null);
  });

  it("statements only: a receipt photo is refused as unavailable without reaching the engine; statement inputs are offered", async () => {
    const { engine, receipt, imports, input, fake } = await load("scanned_pdf");
    expect(input.statementExtensions).toContain("png");
    expect(imports.UNIVERSAL_ACCEPT).toContain("image/");
    await expect(receipt.recognizeReceipt(PNG, "receipt.png")).rejects.toMatchObject({ code: "ocr_unavailable" });
    expect(fake.calls).toEqual([]);
    engine.registerOcrEngine(null);
  });
});
