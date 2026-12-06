// Which engine the Rails website's browser reader (railsOcr.ts) uses. PP-OCRv6 on ONNX Runtime Web when this
// bundle shipped it (vite.rails-ocr.config.ts, verified models present) and the browser can run it; Tesseract
// only when the bundle did not ship the PP-OCR files or the browser has no Worker/WebAssembly. Kept apart from
// railsOcr.ts so the choice is unit-testable without a DOM or the build's virtual module.
import { mergeOcrResults, type OcrEngine, type OcrResult } from "@billie/finance-core";

/** The part of services/ocr/onnx/onnxEngine.ts the reader uses. */
export interface OnnxEngineModule {
  ppocrV6SmallEngine: (options: { assetBase: string }) => OcrEngine;
  ppocrAssetsInManifest: (assetBase: string) => Promise<boolean>;
}

export interface RailsEngineSources {
  /** `modules` of virtual:billie-ocr-onnx: empty unless the build shipped every PP-OCR asset. */
  onnxModules: Record<string, () => Promise<OnnxEngineModule>>;
  assetBase: string;
  tesseract: () => Promise<OcrEngine>;
}

/** Page errors by which the PP-OCR engine says it (its model load, Worker or runtime) failed, as opposed to the page being unreadable. */
const ONNX_FAULTS = new Set(["onnx_load_failed", "onnx_timeout", "onnx_worker_stopped", "onnx_protocol"]);

/**
 * PP-OCRv6 with Tesseract behind it. The bundle's manifest check only proves the files are listed; a model that
 * then fails to download or compile, a Worker that dies or a stuck inference would otherwise end the read with a
 * failure message even though Tesseract is in the same bundle. Pages the engine could not read because it
 * itself failed are read again by Tesseract (lazily loaded, only then); pages it read are kept. Cancellation,
 * unreadable images and size refusals are not engine faults and are not retried.
 */
export function withTesseractFallback(primary: OcrEngine, tesseract: () => Promise<OcrEngine>): OcrEngine {
  let fallback: Promise<OcrEngine> | null = null;
  return {
    info: primary.info,
    async recognize(input) {
      let result: OcrResult;
      try {
        result = await primary.recognize(input);
      } catch (error) {
        if (input.signal?.aborted) throw error;
        result = { engine: primary.info as unknown as OcrResult["engine"], languages: [], unsupported: [], pages: [],
          errors: input.images.map((image) => ({ page: image.page, code: "engine_unavailable" as const, message: "The text recognition engine could not start.", native: "onnx_load_failed" })) };
      }
      const failed = new Set(result.errors.filter((error) => error.code === "engine_unavailable" || (error.native !== undefined && ONNX_FAULTS.has(error.native))).map((error) => error.page));
      if (failed.size === 0 || input.signal?.aborted) return result;
      let rest: OcrResult;
      try {
        const load = (fallback ??= tesseract());
        // A failed load is not remembered: the next read tries again (a network blip must not disable the fallback for the session).
        load.catch(() => { if (fallback === load) fallback = null; });
        // The lazy load (Worker, core, models) cannot be interrupted, but the person's cancel must not wait for it: stop
        // waiting at once. The load keeps going and is reused by the next read.
        const loaded = await new Promise<OcrEngine>((resolve, reject) => {
          const signal = input.signal;
          const abort = () => reject(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
          if (signal?.aborted) { abort(); return; }
          signal?.addEventListener("abort", abort, { once: true });
          load.then(resolve, reject).finally(() => signal?.removeEventListener("abort", abort));
        });
        rest = await loaded.recognize({ ...input, images: input.images.filter((image) => failed.has(image.page)) });
      } catch (error) {
        if (input.signal?.aborted) throw error; // cancelled while the second engine read: a cancellation, not the stale engine fault
        return result; // Tesseract failed too: the original page errors are reported
      }
      const merged = mergeOcrResults([{ ...result, errors: result.errors.filter((error) => !failed.has(error.page)) }, rest]);
      return { ...merged, engine: result.pages.length > 0 ? result.engine : rest.engine };
    },
  };
}

export async function selectRailsEngine({ onnxModules, assetBase, tesseract }: RailsEngineSources): Promise<{ engine: OcrEngine; kind: "onnx" | "tesseract" }> {
  const load = Object.values(onnxModules)[0];
  if (load) {
    try {
      const onnx = await load();
      // The manifest check also needs Worker and WebAssembly; nothing is fetched except the manifest.
      if (await onnx.ppocrAssetsInManifest(assetBase)) return { engine: withTesseractFallback(onnx.ppocrV6SmallEngine({ assetBase }), tesseract), kind: "onnx" };
    } catch {
      // A module that cannot load is the same as one that did not ship.
    }
  }
  return { engine: await tesseract(), kind: "tesseract" };
}
