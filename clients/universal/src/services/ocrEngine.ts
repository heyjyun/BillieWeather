import { OCR_CAPABILITIES, OCR_ENABLED, ocrDocumentTypeEnabled, ocrEngineFamilyEnabled, ocrWorkflowEnabled, WORKFLOW_DOCUMENT_TYPE, type OcrCapabilities, type OcrWorkflow } from "./ocrFeature";
// The on-device OCR for this platform, behind the OCR orchestrator
// (docs/architecture/ocr/OCR_ARCHITECTURE.md). Engines registered per platform
// (ocr/orchestrator/platformEngines.ts):
// - macOS (Tauri): Apple Vision (native, src-tauri/src/ocr), with Tesseract as its fallback.
// - iOS (Tauri): Apple Vision via the billie-ocr mobile plugin.
// - Android (Tauri): ML Kit Text Recognition v2 (bundled models) via the billie-ocr plugin.
// - Windows / Linux (Tauri) and browsers: Tesseract compiled to WebAssembly, shipped with the app
//   (src/services/ocr/tesseractEngine.ts; assets under /ocr/ from vite.config.ts).
// Consumers receive an `OcrEngine` facade; the orchestrator does selection, deadlines, fallback,
// circuit breaking, cancellation and local statistics. Only on-device engines can be registered.
import { adaptLegacyEngine, describeLegacyEngine, ocrFamilyForId, OCR_PLATFORMS, type OcrDocumentType, type OcrEngine, type OcrEngineV2, type OcrImage, type OcrPlatform } from "@billie/finance-core";
import { orchestratorFacade } from "./ocr/orchestrator/facade";
import { OcrOrchestrator } from "./ocr/orchestrator/orchestrator";
import { currentPlatformProbe, detectOcrPlatform } from "./ocr/orchestrator/platform";
import { registerPlatformEngines } from "./ocr/orchestrator/platformEngines";
import { localOcrStatsStorage, OcrStats } from "./ocr/orchestrator/stats";
import { isTauri } from "./platform";
import { modules as onnxBuildModules } from "virtual:billie-ocr-onnx";

/** The part of the PP-OCRv6 module (services/ocr/onnx/onnxEngine.ts) this file uses. */
interface OnnxEngineModule {
  ppocrV6SmallEngineV2?: (options: { assetBase: string }) => OcrEngineV2;
}

/**
 * The ONNX module, from the build (DECISIONS.md D-22): the `ocrAssets()` Vite plugin provides
 * `virtual:billie-ocr-onnx` with `modules.onnx` only when the build ships every PP-OCR asset, and `{}`
 * otherwise. App code never imports services/ocr/onnx directly: that would put its Worker and
 * onnxruntime's WebAssembly into every build, Production included.
 */
const ONNX_MODULES = onnxBuildModules as Record<string, () => Promise<OnnxEngineModule>>;

/** The ONNX engine's loader for registerPlatformEngines, or undefined when this build has no such module. */
export function onnxEngineLoader(modules: Record<string, () => Promise<OnnxEngineModule>> = ONNX_MODULES, assetBase: string = import.meta.env.BASE_URL ?? "/"): (() => Promise<OcrEngineV2>) | undefined {
  const load = Object.values(modules)[0];
  if (!load) return undefined;
  return async () => {
    const factory = (await load()).ppocrV6SmallEngineV2;
    if (typeof factory !== "function") throw new Error("The ONNX OCR module has no engine factory.");
    return factory({ assetBase });
  };
}

let orchestrator: OcrOrchestrator | null = null;
const facades = new Map<OcrDocumentType, OcrEngine>();
let initializing: Promise<void> | null = null;
/** Bumped whenever the registration is replaced, so a slow initOcrEngine() cannot install a stale one. */
let generation = 0;
let stats: OcrStats | null = null;

const documentType = (workflow?: OcrWorkflow): OcrDocumentType => (workflow ? WORKFLOW_DOCUMENT_TYPE[workflow] : "generic");

function newOrchestrator(platform: OcrPlatform): OcrOrchestrator {
  stats ??= new OcrStats(localOcrStatsStorage());
  return new OcrOrchestrator({
    platform, stats,
    allowEngine: (descriptor) => ocrEngineFamilyEnabled(descriptor.family),
    allowDocumentType: (type) => ocrDocumentTypeEnabled(type),
  });
}

function install(next: OcrOrchestrator | null): void {
  const previous = orchestrator;
  generation += 1;
  orchestrator = next;
  facades.clear();
  if (previous && previous !== next) void previous.shutdown();
}

/**
 * This platform's OCR as a v1 engine, or null when OCR (or the given workflow) is off in this build
 * or no engine has been set up yet (call initOcrEngine()).
 */
export function ocrEngine(workflow?: OcrWorkflow): OcrEngine | null {
  if (!OCR_ENABLED || !orchestrator || orchestrator.engines().length === 0) return null;
  if (workflow && !ocrWorkflowEnabled(workflow)) return null;
  const type = documentType(workflow);
  let facade = facades.get(type);
  if (!facade) {
    facade = orchestratorFacade(orchestrator, type);
    facades.set(type, facade);
  }
  return facade;
}

/** The orchestrator behind ocrEngine(), for status and statistics screens and diagnostics. */
export function ocrOrchestrator(): OcrOrchestrator | null {
  return orchestrator;
}

/** Local OCR statistics (counts and timings only), shared by every orchestrator in this session. */
export function ocrStatistics(): OcrStats | null {
  return stats;
}

/**
 * For platform adapters (and tests): replaces the registration with exactly this engine, or with
 * nothing. Only on-device engines are accepted.
 */
export function registerOcrEngine(next: OcrEngine | null): void {
  if (next && next.info.location !== "device") throw new Error("Only on-device OCR engines can be registered.");
  if (!next) {
    install(null);
    return;
  }
  const platform = detectOcrPlatform(currentPlatformProbe(isTauri()));
  const replacement = newOrchestrator(platform);
  replacement.register(adaptLegacyEngine(next, describeLegacyEngine(next.info, { platforms: [...OCR_PLATFORMS], family: ocrFamilyForId(next.info.id, platform) })));
  install(replacement);
}

/** Rotates an image by a quarter turn with a canvas (browsers, WebViews). */
async function rotateWithCanvas(image: OcrImage, degrees: 90 | 180 | 270): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(new Blob([image.bytes as BlobPart], { type: `image/${image.kind}` }));
  const swapped = degrees !== 180;
  const canvas = new OffscreenCanvas(swapped ? bitmap.height : bitmap.width, swapped ? bitmap.width : bitmap.height);
  const context = canvas.getContext("2d")!;
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((degrees * Math.PI) / 180);
  context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  bitmap.close();
  return new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
}

/**
 * Browsers only: a service worker keeps the OCR engine files (and nothing else) for offline use.
 * Resolves once the page is controlled, so the first recognition already fills the cache.
 */
export async function enableOfflineOcr(): Promise<boolean> {
  if (isTauri() || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return false;
  try {
    await navigator.serviceWorker.register(new URL("ocr-sw.js", new URL(import.meta.env.BASE_URL ?? "/", window.location.href)).href, { scope: import.meta.env.BASE_URL ?? "/" });
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => {
        navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true });
        setTimeout(resolve, 3000);
      });
    }
    return Boolean(navigator.serviceWorker.controller);
  } catch {
    return false;
  }
}

/** Whether this build may start Tesseract at all: the "tesseract" (desktop) or "browser" (Web) family is on. */
export function tesseractAllowed(capabilities: OcrCapabilities = OCR_CAPABILITIES): boolean {
  return ocrEngineFamilyEnabled("tesseract", capabilities) || ocrEngineFamilyEnabled("browser", capabilities);
}

/**
 * The bundled Tesseract for this app. Refuses (before importing tesseract.js or fetching anything) when the
 * build's engine list leaves both Tesseract families out: such a build does not ship its files either
 * (ocrAssets.ts tesseractAssetsWanted). Pages reach it only as platform-decoded pixels (ocr/pixelInput.ts).
 */
export async function tesseractForThisApp(capabilities: OcrCapabilities = OCR_CAPABILITIES): Promise<OcrEngine> {
  if (!tesseractAllowed(capabilities)) throw new Error("Tesseract is not enabled in this build.");
  void enableOfflineOcr();
  const [{ tesseractEngine }, { platformPixelDecoder }] = await Promise.all([import("./ocr/tesseractEngine"), import("./ocr/pixelInput")]);
  const base = new URL("ocr/", new URL(import.meta.env.BASE_URL ?? "/", window.location.href)).href;
  return tesseractEngine({
    workerPath: `${base}worker.min.js`, corePath: `${base}core`, langPath: `${base}lang`,
    // Installed apps bundle the models; browsers keep them via the OCR service worker (enableOfflineOcr).
    cacheMethod: "none",
    rotate: typeof OffscreenCanvas === "undefined" ? undefined : rotateWithCanvas,
    pixels: platformPixelDecoder(),
  });
}

/**
 * Desktop Vision only: starts the one-time model preparation in the background, so the first
 * document does not have to wait for it. Best effort; recognition starts it too when needed.
 */
export async function prepareOcr(): Promise<void> {
  if (!OCR_ENABLED || !isTauri()) return;
  try {
    if (!ocrEngine()) await initOcrEngine();
    // Vision may not be the first engine for every document type; prepare it whenever it is registered.
    if (!orchestrator?.engines().some((engine) => engine.id === "apple-vision") || /iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.maxTouchPoints > 1) return;
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("ocr_prepare");
  } catch {
    // Reading a document reports its own errors.
  }
}

/**
 * Detects the platform and registers its engines in an orchestrator. Never throws: without an
 * engine, OCR imports are refused clearly. Returns the facade for the workflow (or generic use).
 */
export async function initOcrEngine(workflow?: OcrWorkflow): Promise<OcrEngine | null> {
  if (!OCR_ENABLED) return null;
  if (workflow && !ocrWorkflowEnabled(workflow)) return null;
  if (!orchestrator) {
    initializing ??= (async () => {
      const started = generation;
      try {
        const tauri = isTauri();
        const hasWorker = typeof window !== "undefined" && typeof Worker !== "undefined";
        if (!tauri && !hasWorker) return;
        const platform = detectOcrPlatform(currentPlatformProbe(tauri));
        const next = newOrchestrator(platform);
        await registerPlatformEngines(next, {
          platform, hasWorker,
          allowed: (family) => ocrEngineFamilyEnabled(family),
          desktopVision: async () => {
            const { invoke } = await import("@tauri-apps/api/core");
            return (await invoke<{ engine: string | null }>("ocr_capabilities")).engine === "apple-vision";
          },
          nativeEngines: () => import("./ocr/nativeEngines"),
          visionStatus: async () => (await import("./ocr/nativeEngines")).visionStatus(),
          prepareVision: async () => { await (await import("@tauri-apps/api/core")).invoke("ocr_prepare"); },
          tesseract: () => tesseractForThisApp(),
          onnx: onnxEngineLoader(),
        });
        if (started === generation && next.engines().length > 0) install(next);
        else void next.shutdown();
      } catch {
        // No engine: ocrEngine() stays null and readers report "OCR unavailable".
      }
    })().finally(() => { initializing = null; });
    await initializing;
  }
  return ocrEngine(workflow);
}
