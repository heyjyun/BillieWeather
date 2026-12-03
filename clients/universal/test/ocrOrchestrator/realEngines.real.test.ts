// The orchestrator with the REAL engines: Apple Vision (the Swift source the app links, run as a CLI
// in place of the Tauri command) and the bundled Tesseract WebAssembly. Synthetic fixtures only.
// Opt-in (BILLIE_OCR_REAL_ORCHESTRATOR=1) and only where Swift is available: preparing Vision's models
// can take many minutes on a cold Mac (QA D-17), which must not hold up or fail the general suite.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { adaptLegacyEngine, describeLegacyEngine, type OcrEngine } from "@billie/finance-core";
import { appleVisionDesktopEngine } from "../../src/services/ocr/nativeEngines";
import { orchestratorFacade } from "../../src/services/ocr/orchestrator/facade";
import { OcrOrchestrator } from "../../src/services/ocr/orchestrator/orchestrator";
import { ENGINE_DEADLINES, registerPlatformEngines } from "../../src/services/ocr/orchestrator/platformEngines";
import { tesseractEngine } from "../../src/services/ocr/tesseractEngine";
import { OCR_ASSETS } from "../../vite.config";
import { buildVisionCli, draftFor, imagesFor, score, TRUTH, VISION_SETUP_TIMEOUT } from "../ocr/realEngine";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const require = createRequire(import.meta.url);
const available = process.env.BILLIE_OCR_REAL_ORCHESTRATOR === "1" && process.platform === "darwin" && (() => { try { execFileSync("xcrun", ["--find", "swiftc"], { stdio: "ignore" }); return true; } catch { return false; } })();

describe.skipIf(!available)("orchestrator with real engines", () => {
  let cli = "";
  let dir = "";
  let lang = "";
  let failing = new Set<number>();
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "billie-orch-"));
    lang = mkdtempSync(join(tmpdir(), "billie-orch-lang-"));
    for (const [name, path] of Object.entries(OCR_ASSETS)) if (name.startsWith("ocr/lang/")) symlinkSync(path, join(lang, name.slice("ocr/lang/".length)));
    cli = buildVisionCli();
  }, VISION_SETUP_TIMEOUT);
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); rmSync(lang, { recursive: true, force: true }); });
  beforeEach(() => {
    failing = new Set();
    // Stands in for the Tauri command only; the recognition is real.
    invoke.mockReset().mockImplementation(async (command: string, bytes: Uint8Array, options: { headers: Record<string, string> }) => {
      if (command !== "ocr_recognize_image") return undefined;
      const page = Number(options.headers["x-ocr-page"]);
      if (failing.has(page)) throw "ocr_failed";
      const file = join(dir, `page-${page}.png`);
      writeFileSync(file, bytes);
      const result = JSON.parse(execFileSync(cli, [options.headers["x-ocr-languages"], file], { encoding: "utf8", timeout: 25_000, killSignal: "SIGKILL" }).trim());
      return { ...result, pages: result.pages.map((item: object) => ({ ...item, page })), errors: (result.errors ?? []).map((item: object) => ({ ...item, page })) };
    });
  });
  const tesseract = async (): Promise<OcrEngine> => tesseractEngine({ workerPath: join(dirname(require.resolve("tesseract.js/package.json")), "src/worker-script/node/index.js"), corePath: "node:tesseract.js-core", langPath: lang, cacheMethod: "none" });
  const nativeEngines = async () => ({ appleVisionDesktopEngine, mobilePluginEngine: () => { throw new Error("not on macOS"); } });

  it("the app's macOS registration (Vision, then Tesseract for the page Vision failed) reads every row correctly", async () => {
    failing = new Set([2]);
    const orchestrator = new OcrOrchestrator({ platform: "macos" });
    expect(await registerPlatformEngines(orchestrator, { platform: "macos", allowed: () => true, hasWorker: false, desktopVision: async () => true, nativeEngines, tesseract, visionStatus: async () => ({ phase: "ready", compilerBusy: false }), prepareVision: async () => undefined })).toEqual(["apple-vision", "tesseract-js"]);
    const result = await orchestratorFacade(orchestrator, "statement").recognize({ images: imagesFor("multipage"), languages: ["en", "zh-Hans", "zh-Hant"] });
    expect(result.pages.map((page) => page.page)).toEqual([1, 2]);
    expect(result.errors).toEqual([]);
    const s = score("multipage", await draftFor("multipage", result));
    expect(s.correctRows).toBe(TRUTH.multipage.rows.length);
    expect(s.wrongButReady).toBe(0);
  }, 240_000);

  it("Vision and Tesseract as separate engines: only the page Vision failed goes to Tesseract", async () => {
    failing = new Set([2]);
    const orchestrator = new OcrOrchestrator({ platform: "macos" });
    orchestrator.register(adaptLegacyEngine(appleVisionDesktopEngine(), describeLegacyEngine({ id: "apple-vision", location: "device", languages: ["en", "zh-Hans", "zh-Hant"] }, { platforms: ["macos"] })), { priority: 0, deadlines: ENGINE_DEADLINES.vision });
    orchestrator.register(adaptLegacyEngine(tesseract, describeLegacyEngine({ id: "tesseract-js", location: "device", languages: ["en", "zh-Hans", "zh-Hant"] }, { platforms: ["macos"] })), { priority: 1, deadlines: ENGINE_DEADLINES.tesseract });
    const result = await orchestrator.recognize({ images: imagesFor("multipage"), languages: ["en"], documentType: "statement" });
    expect(result.pages.map((page) => [page.page, page.engine])).toEqual([[1, "apple-vision"], [2, "tesseract-js"]]);
    expect(result.attempts.map((attempt) => [attempt.engine.id, attempt.outcome, attempt.pagesRequested])).toEqual([["apple-vision", "partial", [1, 2]], ["tesseract-js", "success", [2]]]);
    expect(result.warnings).toContain("fallback_used");
    const s = score("multipage", await draftFor("multipage", result));
    expect(s.correctRows).toBe(TRUTH.multipage.rows.length);
    expect(s.wrongButReady).toBe(0);
  }, 240_000);

  it("cancelling a real Tesseract read is acknowledged in well under a second, and the engine reads again afterwards", async () => {
    // Deterministic: the abort happens while the real read is running (QA D-22: a fixed 1.5 s wait raced
    // reads that finish in about 1.1 s). The wrapper only observes the real engine's call; it changes nothing.
    let readStarted!: () => void;
    const started = new Promise<void>((resolve) => { readStarted = resolve; });
    let readSettled = false;
    const observed = async (): Promise<OcrEngine> => {
      const real = await tesseract();
      return { info: real.info, recognize: (input) => {
        const read = real.recognize(input);
        readStarted();
        void read.then(() => { readSettled = true; }, () => { readSettled = true; });
        return read;
      } };
    };
    const orchestrator = new OcrOrchestrator({ platform: "windows" });
    orchestrator.register(adaptLegacyEngine(observed, describeLegacyEngine({ id: "tesseract-js", location: "device", languages: ["en", "zh-Hans", "zh-Hant"] }, { platforms: ["windows"] })), { deadlines: ENGINE_DEADLINES.tesseract });
    const facade = orchestratorFacade(orchestrator, "statement");
    const controller = new AbortController();
    const pending = facade.recognize({ images: imagesFor("multipage"), languages: ["en", "zh-Hans", "zh-Hant"], signal: controller.signal });
    await started; // the real worker is loading or reading now
    expect(readSettled).toBe(false);
    const aborted = performance.now();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    const acknowledgedMs = performance.now() - aborted;
    console.info(`cancel acknowledged after ${acknowledgedMs.toFixed(1)} ms`); // eslint-disable-line no-console
    expect(acknowledgedMs).toBeLessThan(1_000);
    const result = await facade.recognize({ images: imagesFor("us-debit-credit.png"), languages: ["en"] });
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0].lines.length).toBeGreaterThan(0);
    await orchestrator.shutdown();
  }, 240_000);
});
