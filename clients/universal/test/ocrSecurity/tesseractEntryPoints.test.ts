// Every code path that can start the bundled Tesseract, proved closed while the build's engine list leaves
// the "tesseract" and "browser" families out (the Dev app: apple-vision,onnx; Production: OCR off).
// Inventory and reasoning: docs/handoff/ocr/agent-f1-security.md. Mocked engines and synthetic bytes only.
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { OcrOrchestrator } from "../../src/services/ocr/orchestrator/orchestrator";
import { registerPlatformEngines, VISION_EMBEDS_TESSERACT_FALLBACK, type PlatformEngineDeps } from "../../src/services/ocr/orchestrator/platformEngines";
import { ocrEngineFamilyEnabled, resolveOcrCapabilities } from "../../src/services/ocrFeature";

const { createWorker, tesseractModule } = vi.hoisted(() => ({ createWorker: vi.fn(), tesseractModule: vi.fn() }));
vi.mock("tesseract.js", () => { tesseractModule(); return { createWorker, OEM: { LSTM_ONLY: 1 } }; });

const DEV = resolveOcrCapabilities({ VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: "apple-vision,onnx" });
const OFF = resolveOcrCapabilities({});
const WITH = resolveOcrCapabilities({ VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: "apple-vision,onnx,tesseract,browser" });
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 10, 0, 0, 0, 10, 8, 2, 0, 0, 0]);

function deps(platform: PlatformEngineDeps["platform"], caps: typeof DEV) {
  const fakeEngine = (id: string) => ({ info: { id, location: "device" as const, languages: ["en"] }, recognize: vi.fn(async () => ({ engine: { id, version: "1" }, languages: ["en"], pages: [], errors: [], unsupported: [] })) });
  const tesseract = vi.fn(async () => fakeEngine("tesseract-js"));
  const appleVisionDesktopEngine = vi.fn((_fallback?: unknown) => fakeEngine("apple-vision"));
  const value: PlatformEngineDeps = {
    platform, hasWorker: true,
    allowed: (family) => ocrEngineFamilyEnabled(family, caps),
    desktopVision: async () => true,
    nativeEngines: async () => ({ appleVisionDesktopEngine, mobilePluginEngine: (id: "apple-vision" | "mlkit-text-v2") => fakeEngine(id) }) as never,
    visionStatus: async () => ({ state: "ready" }) as never,
    prepareVision: async () => undefined,
    tesseract,
    onnx: async () => fakeEngine("ppocr-v6-small"),
  };
  return { value, tesseract, appleVisionDesktopEngine };
}

describe("Tesseract entry points with the tesseract and browser families off", () => {
  beforeEach(() => { createWorker.mockReset(); tesseractModule.mockReset(); });

  it("the Dev app's list and OCR-off both leave the two Tesseract families off", () => {
    for (const caps of [DEV, OFF]) expect([caps.engines.tesseract, caps.engines.browser]).toEqual([false, false]);
    expect([WITH.engines.tesseract, WITH.engines.browser]).toEqual([true, true]);
  });

  it("1. platform registration (desktop and Web): no Tesseract engine is registered, its loader is never called, and reads never reach it", async () => {
    for (const platform of ["macos", "windows", "linux", "web"] as const) {
      for (const caps of [DEV, OFF]) {
        const { value, tesseract } = deps(platform, caps);
        const orchestrator = new OcrOrchestrator({ platform, allowEngine: (descriptor) => ocrEngineFamilyEnabled(descriptor.family, caps) });
        const ids = await registerPlatformEngines(orchestrator, value);
        expect(ids).not.toContain("tesseract-js");
        expect(orchestrator.engines().map((engine) => engine.id)).not.toContain("tesseract-js");
        await orchestrator.recognize({ images: [{ page: 1, bytes: png, kind: "png" }], languages: ["ko"], documentType: "statement" }).catch(() => undefined);
        expect(tesseract).not.toHaveBeenCalled();
        await orchestrator.shutdown();
      }
    }
  });

  it("control: with the families on, the same registration does register Tesseract (the test can see it)", async () => {
    for (const platform of ["macos", "web"] as const) {
      const { value } = deps(platform, WITH);
      expect(await registerPlatformEngines(new OcrOrchestrator({ platform }), value)).toContain("tesseract-js");
    }
  });

  it("2. Vision's embedded fallback is off (VISION_EMBEDS_TESSERACT_FALLBACK=false), and Vision is created without a fallback", async () => {
    expect(VISION_EMBEDS_TESSERACT_FALLBACK).toBe(false);
    const { value, appleVisionDesktopEngine } = deps("macos", DEV);
    const orchestrator = new OcrOrchestrator({ platform: "macos" });
    await registerPlatformEngines(orchestrator, value);
    await orchestrator.recognize({ images: [{ page: 1, bytes: png, kind: "png" }], languages: ["en"], documentType: "receipt" }).catch(() => undefined);
    for (const call of appleVisionDesktopEngine.mock.calls) expect(call[0]).toBeUndefined();
    // The embedded branch (if the constant is ever flipped back) passes a fallback only when "tesseract" is allowed.
    const source = readFileSync(join(__dirname, "../../src/services/ocr/orchestrator/platformEngines.ts"), "utf8");
    expect(source).toMatch(/const fallback = allowed\("tesseract"\) \? deps\.tesseract : undefined;/);
    await orchestrator.shutdown();
  });

  it("3. an engine registered directly in an orchestrator is still refused at read time by the family switch", async () => {
    for (const [family, platform] of [["tesseract", "macos"], ["browser", "web"]] as const) {
      const recognize = vi.fn();
      const orchestrator = new OcrOrchestrator({ platform, allowEngine: (descriptor) => ocrEngineFamilyEnabled(descriptor.family, DEV) });
      orchestrator.register({
        descriptor: { id: "tesseract-js", version: "1", family, location: "device", platforms: [platform], languages: ["en"], documentTypes: ["generic", "receipt", "statement", "account_screenshot"], maxConcurrency: 1, readingOrder: "geometric" },
        available: async () => true, initialize: async () => undefined, recognize, cancel: async () => undefined, shutdown: async () => undefined, health: async () => ({ status: "ready" }),
      } as never);
      await expect(orchestrator.recognize({ images: [{ page: 1, bytes: png, kind: "png" }], languages: ["en"], documentType: "receipt" })).rejects.toMatchObject({ code: "disabled" });
      expect(recognize).not.toHaveBeenCalled();
      await orchestrator.shutdown();
    }
  });

  it("4. the app's Tesseract factory (tesseractForThisApp, also used by the e2e harness) refuses before importing tesseract.js", async () => {
    const { tesseractAllowed, tesseractForThisApp } = await import("../../src/services/ocrEngine");
    for (const caps of [DEV, OFF]) {
      expect(tesseractAllowed(caps)).toBe(false);
      await expect(tesseractForThisApp(caps)).rejects.toThrow(/not enabled/);
    }
    expect(tesseractAllowed(WITH)).toBe(true);
    expect(tesseractModule).not.toHaveBeenCalled();
    expect(createWorker).not.toHaveBeenCalled();
  });

  it("5. the facade path (registerOcrEngine, any caller): a Tesseract engine is refused at read time in a build with the families off", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_BILLIE_OCR_ENABLED", "1");
    vi.stubEnv("VITE_BILLIE_OCR_ENGINES", "apple-vision,onnx");
    try {
      const app = await import("../../src/services/ocrEngine");
      const recognize = vi.fn();
      app.registerOcrEngine({ info: { id: "tesseract-js", location: "device", languages: ["en"] }, recognize });
      // The orchestrator lists only engines its family switch allows, so no facade is even handed out.
      expect(app.ocrOrchestrator()?.engines().map((engine) => engine.id) ?? []).not.toContain("tesseract-js");
      expect(app.ocrEngine("receipt")).toBeNull();
      expect(app.ocrEngine()).toBeNull();
      await app.ocrOrchestrator()?.recognize({ images: [{ page: 1, bytes: png, kind: "png" }], languages: ["en"], documentType: "receipt" }).catch(() => undefined);
      expect(recognize).not.toHaveBeenCalled();
      await expect(app.tesseractForThisApp()).rejects.toThrow(/not enabled/);
      app.registerOcrEngine(null);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("6. the only other importers of the Tesseract adapter are the Rails page (its own bundle, switched by Rails) and the e2e harness", () => {
    // A plain file walk, not `git grep`: the suite also runs on a `git archive` export, which has no .git.
    const root = join(__dirname, "../..");
    const importer = /tesseractEngine\(|from "tesseract\.js"|import\("tesseract\.js"\)|tesseractForThisApp\(/;
    const hits = ["src", "e2e"].flatMap((dir) => (readdirSync(join(root, dir), { recursive: true }) as string[])
      .filter((file) => /\.(ts|tsx|js|mjs)$/.test(file) && importer.test(readFileSync(join(root, dir, file), "utf8")))
      .map((file) => `${dir}/${file.split(sep).join("/")}`)).sort();
    expect(hits).toEqual(["e2e/ocrHarness.ts", "src/railsOcr.ts", "src/services/ocr/tesseractEngine.ts", "src/services/ocrEngine.ts"]);
  });
});
