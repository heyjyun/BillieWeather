// Engine registration per platform (OCR_ARCHITECTURE.md §5). The only place that knows which
// adapters exist; changing what runs where means changing this file, never a consumer.
import { adaptLegacyEngine, OCR_DOCUMENT_TYPES, OCR_LANGUAGES, type OcrEngine, type OcrEngineDescriptor, type OcrEngineFamily, type OcrPlatform } from "@billie/finance-core";

import type { OcrDeadlines, OcrOrchestrator, OcrRegistrationOptions } from "./orchestrator";

/**
 * True while the Apple Vision adapter embeds its own Tesseract fallback (ocr/nativeEngines.ts):
 * Vision is registered as one engine, with Tesseract on standby for when Vision is not answering
 * (models preparing, busy): the orchestrator then passes Vision over and Tesseract reads at once,
 * instead of every request waiting for Vision's deadline first (QA D-17). Set to false once the adapter is used without a fallback:
 * Vision and Tesseract are then registered separately and the orchestrator does the fallback,
 * circuit breaking and statistics for both (DECISIONS.md D-13).
 */
export const VISION_EMBEDS_TESSERACT_FALLBACK = true;

export const ENGINE_DEADLINES: Record<"visionWithFallback" | "vision" | "tesseract" | "mobile", OcrDeadlines> = {
  // Vision 20 s/page, then (inside the adapter) Tesseract 60 s load + 90 s/page.
  visionWithFallback: { initMs: 30_000, recognizeBaseMs: 120_000, recognizePerPageMs: 120_000 },
  vision: { initMs: 30_000, recognizeBaseMs: 30_000, recognizePerPageMs: 25_000 },
  // The Tesseract adapter loads its worker inside recognize() (60 s limit) and allows 90 s per page.
  tesseract: { initMs: 60_000, recognizeBaseMs: 60_000, recognizePerPageMs: 100_000 },
  mobile: { initMs: 30_000, recognizeBaseMs: 60_000, recognizePerPageMs: 60_000 },
};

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
}

function descriptor(id: string, family: OcrEngineFamily, platforms: OcrPlatform[]): OcrEngineDescriptor {
  return { id, version: "unknown", family, location: "device", platforms, languages: [...OCR_LANGUAGES], documentTypes: [...OCR_DOCUMENT_TYPES], maxConcurrency: 1, readingOrder: "geometric" };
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
    const id = platform === "android" ? "mlkit-text-v2" : "apple-vision";
    add(id, "mobile", async () => (await deps.nativeEngines()).mobilePluginEngine(id), 0, ENGINE_DEADLINES.mobile);
    return registered;
  }
  if (platform === "web") {
    if (deps.hasWorker) add("tesseract-js", "browser", deps.tesseract, 10, ENGINE_DEADLINES.tesseract);
    return registered;
  }
  let vision = false;
  if (platform === "macos" && allowed("apple-vision")) {
    // A failing capability probe means no Vision, not no OCR: Tesseract still reads the document.
    vision = await deps.desktopVision().catch(() => false);
  }
  if (vision && VISION_EMBEDS_TESSERACT_FALLBACK) {
    const fallback = allowed("tesseract") ? deps.tesseract : undefined;
    add("apple-vision", "apple-vision", async () => (await deps.nativeEngines()).appleVisionDesktopEngine(fallback), 0, ENGINE_DEADLINES.visionWithFallback);
    add("tesseract-js", "tesseract", deps.tesseract, 10, ENGINE_DEADLINES.tesseract, { standbyFor: "apple-vision" });
    return registered;
  }
  if (vision) add("apple-vision", "apple-vision", async () => (await deps.nativeEngines()).appleVisionDesktopEngine(), 0, ENGINE_DEADLINES.vision);
  add("tesseract-js", "tesseract", deps.tesseract, 10, ENGINE_DEADLINES.tesseract);
  return registered;
}
