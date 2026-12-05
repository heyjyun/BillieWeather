// Which engine the Rails website's browser reader (railsOcr.ts) uses. PP-OCRv6 on ONNX Runtime Web when this
// bundle shipped it (vite.rails-ocr.config.ts, verified models present) and the browser can run it; Tesseract
// only when the bundle did not ship the PP-OCR files or the browser has no Worker/WebAssembly. Kept apart from
// railsOcr.ts so the choice is unit-testable without a DOM or the build's virtual module.
import type { OcrEngine } from "@billie/finance-core";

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

export async function selectRailsEngine({ onnxModules, assetBase, tesseract }: RailsEngineSources): Promise<{ engine: OcrEngine; kind: "onnx" | "tesseract" }> {
  const load = Object.values(onnxModules)[0];
  if (load) {
    try {
      const onnx = await load();
      // The manifest check also needs Worker and WebAssembly; nothing is fetched except the manifest.
      if (await onnx.ppocrAssetsInManifest(assetBase)) return { engine: onnx.ppocrV6SmallEngine({ assetBase }), kind: "onnx" };
    } catch {
      // A module that cannot load is the same as one that did not ship.
    }
  }
  return { engine: await tesseract(), kind: "tesseract" };
}
