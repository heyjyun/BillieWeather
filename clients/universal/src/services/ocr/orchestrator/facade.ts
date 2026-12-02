// The v1 `OcrEngine` face of the orchestrator, so the import pipeline, receipts and account
// capture keep calling `engine.recognize(...)` without knowing that several engines may answer.
import { OCR_LANGUAGES, OcrEngineError, OcrUnavailableError, type OcrDocumentType, type OcrEngine, type OcrEngineInfo } from "@billie/finance-core";

import type { OcrOrchestrator } from "./orchestrator";

const UNAVAILABLE = new Set(["disabled", "no_engine", "unavailable"]);

export function orchestratorFacade(orchestrator: OcrOrchestrator, documentType: OcrDocumentType): OcrEngine {
  return {
    /** The first engine the orchestrator would try (so "apple-vision" on a Mac with Vision). */
    get info(): OcrEngineInfo {
      const engines = orchestrator.engines();
      return {
        id: engines[0]?.id ?? "none",
        location: "device",
        languages: engines.length > 0 ? [...new Set(engines.flatMap((engine) => engine.languages))] : [...OCR_LANGUAGES],
      };
    },
    async recognize({ images, languages, signal, onEvent }) {
      try {
        return await orchestrator.recognize({ images, languages, documentType, signal, ...(onEvent ? { onEvent } : {}) });
      } catch (error) {
        // v1 consumers know "no OCR here" as OcrUnavailableError and cancellation as an AbortError
        // (OcrEngineError("cancelled") already is one); anything else is a failed read.
        if (error instanceof OcrEngineError && UNAVAILABLE.has(error.code)) throw new OcrUnavailableError();
        throw error;
      }
    },
  };
}
