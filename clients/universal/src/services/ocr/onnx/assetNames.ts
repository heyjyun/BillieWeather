// Published names of the PP-OCRv6 engine's assets, relative to the app's asset base. One list for the
// build (ocrAssets.ts), the Worker (worker.ts) and availability checks. All are bundled with the app
// and served from its own origin; none is ever fetched from a CDN.
export const PPOCR_ASSET_DIR = "ocr/onnx/";
export const PPOCR_MODEL_FILES = {
  detector: "PP-OCRv6_det_small.onnx",
  recognizer: "PP-OCRv6_rec_small.onnx",
  classifier: "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
  dictionary: "PP-OCRv6_rec_small.dict.txt",
} as const;
/**
 * ONNX Runtime Web's WebAssembly binary and its JavaScript glue (SIMD build; run single-threaded, so no
 * cross-origin isolation is needed). Loaded at run time from these assets, never bundled (ortRuntime.ts).
 */
export const PPOCR_RUNTIME_FILES = ["ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"] as const;
export const PPOCR_ASSET_NAMES: readonly string[] = [...Object.values(PPOCR_MODEL_FILES), ...PPOCR_RUNTIME_FILES].map((name) => `${PPOCR_ASSET_DIR}${name}`);
export const ONNX_RUNTIME_VERSION = "1.31.1";
