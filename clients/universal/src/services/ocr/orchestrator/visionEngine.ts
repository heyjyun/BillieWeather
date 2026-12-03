// Apple Vision on the Mac as an OcrEngineV2 for the orchestrator (Stage C): the fallback-free
// adapter from ../nativeEngines.ts plus the native status probe, so the orchestrator owns fallback,
// health and the circuit breaker.
//
// How Vision's native codes reach the orchestrator (src-tauri/src/ocr/vision_process.rs):
// - `ocr_preparing`, `ocr_busy`, `engine_unavailable`: the adapter reports the pages as
//   `engine_unavailable`. Not a fault: the orchestrator holds Vision and another engine reads.
// - `ocr_timeout` (Vision itself hung, compiler idle), the adapter's own 20 s deadline, `ocr_crashed`:
//   pages are `recognition_failed`; this wrapper marks the output `health: "fault"`, which counts
//   toward the circuit breaker while the failed pages still go to the next engine.
// - anything else (`recognition_failed`, `too_large`, ...) is about the page, not the engine.
import { adaptLegacyEngine, hasGarbledNumericToken, type OcrEngine, type OcrEngineDescriptor, type OcrEngineHealth, type OcrEngineOutput, type OcrEngineV2 } from "@billie/finance-core";

import type { VisionStatus } from "../nativeEngines";

export interface VisionEngineDeps {
  /** `appleVisionDesktopEngine()` without a fallback argument. */
  load: () => Promise<OcrEngine>;
  /** `visionStatus()`: cheap, starts nothing. */
  status: () => Promise<VisionStatus>;
  /** `ocr_prepare`: starts the one-time model preparation and returns at once. */
  prepare: () => Promise<void>;
}

/**
 * The adapter reports what happened in each page error's `native` field: Vision's own code, "ocr_timeout"
 * also for the adapter's 20 s deadline, "call_failed" when the native call itself broke.
 */
const FAULT_CODES = new Set(["ocr_timeout", "ocr_crashed", "call_failed"]);

/** Whether Vision itself misbehaved in this result ("fault"), was not ready ("unavailable"), or neither. */
export function visionOutputHealth(output: Pick<OcrEngineOutput, "errors">): "fault" | "unavailable" | undefined {
  let unavailable = false;
  for (const error of output.errors) {
    if (error.code === "engine_unavailable") unavailable = true;
    if (error.code === "recognition_failed" && error.native !== undefined && FAULT_CODES.has(error.native)) return "fault";
  }
  return unavailable ? "unavailable" : undefined;
}

/**
 * The languages Vision is given: only the request's, narrowed to the script of its first (most likely)
 * language. Vision breaks Chinese when it is paired with other scripts' languages (bench: all 8 languages
 * together), so Chinese goes with English only, Japanese with English only, Korean alone, and Latin-script
 * languages with each other (English alone keeps the request's Chinese: the default en, zh-Hans, zh-Hant).
 */
export function visionRequestLanguages(requested: readonly string[]): string[] {
  const unique = [...new Set(requested)];
  const group = (language: string) => (language.startsWith("zh") ? "zh" : language.startsWith("ja") ? "ja" : language.startsWith("ko") ? "ko" : "latin");
  const first = unique[0];
  if (first === undefined) return ["en"];
  const script = group(first);
  if (script === "ko") return unique.filter((language) => group(language) === "ko");
  if (script === "latin") {
    const latin = unique.filter((language) => group(language) === "latin");
    // English with Chinese is the long-standing default request (en, zh-Hans, zh-Hant) and reads well;
    // Chinese is dropped only when other Latin-script languages come with it.
    return latin.length === 1 && latin[0] === "en" ? [...latin, ...unique.filter((language) => group(language) === "zh")] : latin;
  }
  return [...unique.filter((language) => group(language) === script), ...unique.filter((language) => language === "en")];
}

/** Pages on which Vision returned a garbled numeric token (digits replaced by letters): to be read again by the next engine. */
export function visionPagesToReread(output: Pick<OcrEngineOutput, "pages">): number[] {
  return output.pages.filter((page) => page.lines.some((line) => hasGarbledNumericToken(line.text) || line.words.some((word) => hasGarbledNumericToken(word.text)))).map((page) => page.page);
}

export function visionHealth(status: VisionStatus): OcrEngineHealth {
  if (status.phase === "unavailable") return { status: "unavailable", reason: "no_native_engine" };
  if (status.compilerBusy) return { status: "unavailable", reason: "compiler_busy" };
  if (status.phase === "preparing") return { status: "unavailable", reason: "models_preparing" };
  if (status.phase === "failed") return { status: "unavailable", reason: "preparation_failed" };
  return { status: status.phase === "ready" ? "ready" : "uninitialized" };
}

export function visionDesktopEngine(deps: VisionEngineDeps, descriptor: OcrEngineDescriptor): OcrEngineV2 {
  const inner = adaptLegacyEngine(deps.load, descriptor);
  return {
    descriptor,
    available: async () => {
      try {
        return (await deps.status()).phase !== "unavailable";
      } catch {
        return true; // no status command: recognition itself will tell
      }
    },
    async initialize(signal) {
      await inner.initialize(signal);
      void deps.prepare().catch(() => undefined); // returns at once; readiness is reported by health()
    },
    async recognize(request) {
      const output = await inner.recognize({ ...request, languages: visionRequestLanguages(request.languages) });
      const health = visionOutputHealth(output);
      const reread = visionPagesToReread(output);
      return { ...output, ...(health ? { health } : {}), ...(reread.length > 0 ? { reread } : {}) };
    },
    cancel: () => inner.cancel?.() ?? Promise.resolve(),
    shutdown: () => inner.shutdown(),
    async health() {
      try {
        const status = await deps.status();
        // Not started yet: start preparing now, so the models are ready for this or the next document.
        if (status.phase === "idle" && !status.compilerBusy) void deps.prepare().catch(() => undefined);
        return visionHealth(status);
      } catch {
        return { status: "degraded", reason: "status_unknown" };
      }
    },
  };
}
