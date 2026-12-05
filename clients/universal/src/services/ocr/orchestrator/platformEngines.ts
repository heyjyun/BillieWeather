// Engine registration per platform (OCR_ARCHITECTURE.md §5). The only place that knows which
// adapters exist; changing what runs where means changing this file, never a consumer.
import { adaptLegacyEngine, OCR_DOCUMENT_TYPES, OCR_LANGUAGES, type OcrEngine, type OcrEngineDescriptor, type OcrEngineFamily, type OcrEngineV2, type OcrPlatform } from "@billie/finance-core";

import type { VisionStatus } from "../nativeEngines";
import type { OcrDeadlines, OcrOrchestrator, OcrRegistrationOptions } from "./orchestrator";
import { visionDesktopEngine, visionOutputHealth } from "./visionEngine";

/**
 * Since Stage C (2026-12-02) this is false: Vision runs without its embedded fallback
 * (./visionEngine.ts) and Tesseract is a separate engine, so the orchestrator owns fallback, health
 * and circuit breaking for both. The `true` branch below is the previous arrangement, kept so the
 * switch can be reverted in one line:
 *
 * True while the Apple Vision adapter embeds its own Tesseract fallback (ocr/nativeEngines.ts):
 * Vision is registered as one engine, with Tesseract on standby for when Vision is not answering
 * (models preparing, busy): the orchestrator then passes Vision over and Tesseract reads at once,
 * instead of every request waiting for Vision's deadline first (QA D-17). Set to false once the adapter is used without a fallback:
 * Vision and Tesseract are then registered separately and the orchestrator does the fallback,
 * circuit breaking and statistics for both (DECISIONS.md D-13).
 */
export const VISION_EMBEDS_TESSERACT_FALLBACK = false;

/** Engine ids and what each can read (docs/progress/OCR_PROGRAM.md, Stage C2). */
export const ONNX_ENGINE_ID = "ppocr-v6-small";
/** PP-OCRv6 small has no Hangul (it drops it silently), so it is never selected for Korean. */
export const ONNX_LANGUAGES = ["en", "zh-Hans", "zh-Hant", "ja", "es", "fr", "de"];
export const VISION_DESKTOP_LANGUAGES = ["en", "zh-Hans", "zh-Hant", "ja", "ko", "es", "fr", "de"];

/**
 * Order by document type on the desktop and the Web (lower first):
 * statements, scanned PDFs and generic reads: ONNX (2), Vision (5), Tesseract (last resort);
 * receipts and account screenshots: Vision (0) for speed, ONNX (2), Tesseract (last resort).
 */
export const ENGINE_PRIORITY = { onnx: 2, vision: 5, visionForQuickReads: 0, tesseract: 10 } as const;

export const ENGINE_DEADLINES: Record<"visionWithFallback" | "vision" | "tesseract" | "mobile" | "onnx", OcrDeadlines> = {
  // Model load in a Web Worker, then detection + recognition per page (single-threaded WASM).
  onnx: { initMs: 60_000, recognizeBaseMs: 30_000, recognizePerPageMs: 60_000 },
  // Vision 20 s/page, then (inside the adapter) Tesseract 60 s load + 90 s/page.
  visionWithFallback: { initMs: 30_000, recognizeBaseMs: 120_000, recognizePerPageMs: 120_000 },
  vision: { initMs: 30_000, recognizeBaseMs: 30_000, recognizePerPageMs: 25_000 },
  // The Tesseract adapter loads its worker inside recognize() (60 s limit) and allows 90 s per page.
  tesseract: { initMs: 60_000, recognizeBaseMs: 60_000, recognizePerPageMs: 100_000 },
  // The plugin answers each page by its own native deadline (MOBILE_NATIVE_TIMEOUT_MS, 25 s) and the
  // adapter gives up 5 s after that; this sits above both.
  mobile: { initMs: 30_000, recognizeBaseMs: 60_000, recognizePerPageMs: 60_000 },
};

/** Mobile engines are the only engine on their platform: a busy plugin is passed over only briefly. */
export const MOBILE_UNAVAILABLE_HOLD_MS = 5_000;

export interface PlatformEngineDeps {
  platform: OcrPlatform;
  /** Capability controls for engine families. */
  allowed: (family: OcrEngineFamily) => boolean;
  /** A plain browser can run the Tesseract worker. */
  hasWorker: boolean;
  /** macOS: does the native side offer Apple Vision (`ocr_capabilities`)? */
  desktopVision: () => Promise<boolean>;
  nativeEngines: () => Promise<Pick<typeof import("../nativeEngines"), "appleVisionDesktopEngine" | "mobilePluginEngine">>;
  tesseract: () => Promise<OcrEngine>;
  /** macOS: cheap native status of Vision (`visionStatus()`), and the command that starts its model preparation. */
  visionStatus: () => Promise<VisionStatus>;
  prepareVision: () => Promise<void>;
  /**
   * The PP-OCRv6 ONNX adapter (services/ocr/onnx), when this build ships it: a v2 engine (its own
   * availability probe, health and cancellation) or a v1 engine. Loaded on first use. Desktop and Web only.
   */
  onnx?: () => Promise<OcrEngineV2 | OcrEngine>;
  /**
   * Overrides VISION_EMBEDS_TESSERACT_FALLBACK for this registration, so tests can exercise the dormant
   * arrangement (requested by F1). The app never passes it.
   */
  visionEmbedsTesseractFallback?: boolean;
}

const isV2 = (engine: OcrEngineV2 | OcrEngine): engine is OcrEngineV2 => "descriptor" in engine && typeof (engine as OcrEngineV2).initialize === "function";

/**
 * An engine whose module is imported only when the orchestrator first needs it (availability probe,
 * initialization or a read). A module that fails to load makes the engine unavailable, never an error.
 */
export function lazyEngine(load: () => Promise<OcrEngineV2 | OcrEngine>, descriptor: OcrEngineDescriptor): OcrEngineV2 {
  let engine: Promise<OcrEngineV2> | null = null;
  let loaded: OcrEngineV2 | null = null;
  const get = () => (engine ??= load().then((value) => (loaded = isV2(value) ? value : adaptLegacyEngine(value, descriptor))));
  return {
    descriptor,
    async available() {
      try {
        return await (await get()).available();
      } catch {
        return false;
      }
    },
    initialize: async (signal) => (await get()).initialize(signal),
    recognize: async (request) => (await get()).recognize(request),
    cancel: async () => { await loaded?.cancel?.(); },
    shutdown: async () => { await loaded?.shutdown(); },
    health: async () => (loaded ? loaded.health() : { status: "uninitialized" }),
  };
}

function descriptor(id: string, family: OcrEngineFamily, platforms: OcrPlatform[], languages: readonly string[] = OCR_LANGUAGES): OcrEngineDescriptor {
  return { id, version: "unknown", family, location: "device", platforms, languages: [...languages], documentTypes: [...OCR_DOCUMENT_TYPES], maxConcurrency: 1, readingOrder: "geometric" };
}

/**
 * The billie-ocr mobile plugin (../nativeEngines.ts mobilePluginEngine) as a v2 engine. The plugin answers
 * a native deadline as page code `recognition_failed` with `native` "ocr_timeout", and a full queue as
 * `engine_unavailable` / "ocr_busy": the first is a fault for the circuit breaker, the second a short hold.
 */
export function mobileEngine(load: () => Promise<OcrEngine>, engineDescriptor: OcrEngineDescriptor): OcrEngineV2 {
  const inner = adaptLegacyEngine(load, engineDescriptor);
  return {
    ...inner,
    async recognize(request) {
      const output = await inner.recognize(request);
      const health = visionOutputHealth(output);
      return health ? { ...output, health } : output;
    },
  };
}

/** Registers this platform's engines. Returns the ids registered, in priority order. */
export async function registerPlatformEngines(orchestrator: OcrOrchestrator, deps: PlatformEngineDeps): Promise<string[]> {
  const { platform, allowed } = deps;
  const registered: string[] = [];
  const add = (id: string, family: OcrEngineFamily, load: () => Promise<OcrEngine>, priority: number, deadlines: OcrDeadlines, options: OcrRegistrationOptions = {}) => {
    if (!allowed(family)) return;
    orchestrator.register(adaptLegacyEngine(load, descriptor(id, family, [platform])), { priority, deadlines, ...options });
    registered.push(id);
  };

  if (platform === "android" || platform === "ios") {
    // Android's ML Kit is its own family, off unless named (DECISIONS.md D-23); iOS Vision is "mobile".
    const id = platform === "android" ? "mlkit-text-v2" : "apple-vision";
    const family: OcrEngineFamily = platform === "android" ? "mlkit" : "mobile";
    if (!allowed(family)) return registered;
    orchestrator.register(mobileEngine(async () => (await deps.nativeEngines()).mobilePluginEngine(id), descriptor(id, family, [platform])),
      { priority: 0, deadlines: ENGINE_DEADLINES.mobile, unavailableHoldMs: MOBILE_UNAVAILABLE_HOLD_MS });
    registered.push(id);
    return registered;
  }
  // Tesseract.js: last resort only, and never for Japanese or Korean, which it cannot read.
  const tesseractOptions: OcrRegistrationOptions = { lastResort: true, notForLanguages: ["ja", "ko"] };
  const addOnnx = () => {
    const load = deps.onnx;
    if (!load || !deps.hasWorker || !allowed("onnx")) return;
    orchestrator.register(lazyEngine(load, descriptor(ONNX_ENGINE_ID, "onnx", [platform], ONNX_LANGUAGES)),
      { priority: ENGINE_PRIORITY.onnx, deadlines: ENGINE_DEADLINES.onnx, notForLanguages: ["ko"] });
    registered.push(ONNX_ENGINE_ID);
  };
  if (platform === "web") {
    addOnnx();
    if (deps.hasWorker) add("tesseract-js", "browser", deps.tesseract, ENGINE_PRIORITY.tesseract, ENGINE_DEADLINES.tesseract, tesseractOptions);
    return registered;
  }
  let vision = false;
  if (platform === "macos" && allowed("apple-vision")) {
    // A failing capability probe means no Vision, not no OCR: Tesseract still reads the document.
    vision = await deps.desktopVision().catch(() => false);
  }
  if (vision && (deps.visionEmbedsTesseractFallback ?? VISION_EMBEDS_TESSERACT_FALLBACK)) {
    const fallback = allowed("tesseract") ? deps.tesseract : undefined;
    add("apple-vision", "apple-vision", async () => (await deps.nativeEngines()).appleVisionDesktopEngine(fallback), 0, ENGINE_DEADLINES.visionWithFallback);
    add("tesseract-js", "tesseract", deps.tesseract, 10, ENGINE_DEADLINES.tesseract, { standbyFor: "apple-vision" });
    return registered;
  }
  if (vision && allowed("apple-vision")) {
    // Vision's own status decides whether a request is sent at all; the hold only covers the short
    // gap between a "not ready" answer and the status catching up.
    orchestrator.register(visionDesktopEngine({ load: async () => (await deps.nativeEngines()).appleVisionDesktopEngine(), status: deps.visionStatus, prepare: deps.prepareVision },
      descriptor("apple-vision", "apple-vision", [platform], VISION_DESKTOP_LANGUAGES)), {
      priority: ENGINE_PRIORITY.vision, priorityFor: { receipt: ENGINE_PRIORITY.visionForQuickReads, account_screenshot: ENGINE_PRIORITY.visionForQuickReads },
      deadlines: ENGINE_DEADLINES.vision, unavailableHoldMs: 10_000,
    });
    registered.push("apple-vision");
  }
  addOnnx();
  add("tesseract-js", "tesseract", deps.tesseract, ENGINE_PRIORITY.tesseract, ENGINE_DEADLINES.tesseract, tesseractOptions);
  return registered;
}
