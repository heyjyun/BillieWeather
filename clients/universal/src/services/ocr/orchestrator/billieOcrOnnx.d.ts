// The ONNX build gate (ocrAssets.ts `ocrAssets()` plugin, DECISIONS.md D-22): in a build that ships the
// PP-OCRv6 engine, `modules.onnx` imports src/services/ocr/onnx/onnxEngine.ts; otherwise `modules` is empty.
declare module "virtual:billie-ocr-onnx" {
  export const modules: Record<string, () => Promise<unknown>>;
}
