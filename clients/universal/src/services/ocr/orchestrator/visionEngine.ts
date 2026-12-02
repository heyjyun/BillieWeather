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
import { adaptLegacyEngine, type OcrEngine, type OcrEngineDescriptor, type OcrEngineHealth, type OcrEngineOutput, type OcrEngineV2 } from "@billie/finance-core";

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
 * The adapter keeps the native code in the page message, e.g. "Text recognition failed (ocr_crashed).".
 * A failed page without any code was thrown by the adapter itself (its 20 s deadline, a broken IPC call).
 */
const NATIVE_CODE = /\(([a-z_]{1,40})\)\.$/;
const FAULT_CODES = new Set(["ocr_timeout", "ocr_crashed"]);

/** Whether Vision itself misbehaved in this result ("fault"), was not ready ("unavailable"), or neither. */
export function visionOutputHealth(output: Pick<OcrEngineOutput, "errors">): "fault" | "unavailable" | undefined {
  let unavailable = false;
  for (const error of output.errors) {
    if (error.code === "engine_unavailable") unavailable = true;
    if (error.code !== "recognition_failed") continue;
    const native = NATIVE_CODE.exec(error.message)?.[1];
    if (native === undefined || FAULT_CODES.has(native)) return "fault";
  }
  return unavailable ? "unavailable" : undefined;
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
      const output = await inner.recognize(request);
      const health = visionOutputHealth(output);
      return health ? { ...output, health } : output;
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
