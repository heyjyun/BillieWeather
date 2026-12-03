// ONNX Runtime Web as the PP-OCRv6 Worker runs it, shared with the real-model test so both use one
// configuration: WebAssembly backend, ONE thread (multi-threading needs cross-origin isolation, i.e.
// COOP/COEP, which the app does not have), no proxy worker (the app's CSP has no blob: worker source,
// and this already is a dedicated Worker), FP32 models as shipped.
//
// The import is ORT's "extern wasm" build (dist/ort.wasm.min.mjs: what the package's
// `onnxruntime-web-use-extern-wasm` export condition selects). Its default "bundle" build names its
// 14.8 MB .wasm through `new URL(..., import.meta.url)`, which makes Vite copy the binary into EVERY
// build that contains this Worker, whether OCR is on or not. The extern build loads its glue
// (ort-wasm-simd-threaded.mjs) and binary (ort-wasm-simd-threaded.wasm) only at run time from
// `wasmPaths`, i.e. from the app's own ocr/onnx/ assets, which ocrAssets.ts ships only in builds that
// turn the onnx engine on.
// @ts-expect-error the dist file has no declaration of its own; it is typed through onnxruntime-web/wasm below
import * as ortExtern from "../../../../node_modules/onnxruntime-web/dist/ort.wasm.min.mjs";
import type * as OrtTypes from "onnxruntime-web/wasm";
import { ONNX_RUNTIME_VERSION } from "./assetNames";
import type { OrtSessionLike } from "./pipeline";
import type { OnnxRuntime } from "./workerCore";

const ort = ortExtern as typeof OrtTypes;

/** `wasmPaths`: URL (or, in Node tests, directory path) prefix ending in "/" that holds ort-wasm-simd-threaded.{mjs,wasm}. */
export async function createOrtRuntime(wasmPaths: string): Promise<OnnxRuntime> {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = wasmPaths;
  ort.env.logLevel = "error";
  return {
    version: ONNX_RUNTIME_VERSION,
    createSession: (model) => ort.InferenceSession.create(model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" }) as unknown as Promise<OrtSessionLike>,
    tensor: (data, dims) => new ort.Tensor("float32", data, dims),
  };
}

/** The settings above, for tests that check them. */
export function ortSettings(): { numThreads: number | undefined; proxy: boolean | undefined; wasmPaths: unknown } {
  return { numThreads: ort.env.wasm.numThreads, proxy: ort.env.wasm.proxy, wasmPaths: ort.env.wasm.wasmPaths };
}
