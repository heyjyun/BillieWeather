// Shared QA harness: the real PP-OCRv6 engine and Worker message handling with scripted networks (as test/ocrOnnx/engine.test.ts),
// plus a live-timer ledger so tests can prove nothing is left running.
import type { OcrImage } from "@billie/finance-core";
import { PPOCR_MODEL_FILES } from "../../src/services/ocr/onnx/assetNames";
import { ppocrV6SmallEngineV2, type PpOcrV2Options } from "../../src/services/ocr/onnx/onnxEngine";
import type { OrtSessionLike } from "../../src/services/ocr/onnx/pipeline";
import type { OnnxWorkerDeps } from "../../src/services/ocr/onnx/workerCore";
import { inProcessWorker, type TestWorker } from "../ocrOnnx/inProcessWorker";

const DICTIONARY = "4\n2\n.";
const CLASSES = 1 + 3 + 1;

function session(kind: "det" | "cls" | "rec"): OrtSessionLike {
  return {
    inputNames: ["x"], outputNames: ["y"],
    run: async (feeds) => {
      const dims = (feeds.x as { dims: number[] }).dims;
      if (kind === "det") {
        const [h, w] = [dims[2], dims[3]];
        const map = new Float32Array(w * h);
        for (let y = Math.round(h * 0.3); y < Math.round(h * 0.3) + 24; y += 1) for (let x = Math.round(w * 0.1); x < Math.round(w * 0.7); x += 1) map[y * w + x] = 0.9;
        return { y: { data: map, dims: [1, 1, h, w] } };
      }
      if (kind === "cls") return { y: { data: new Float32Array(dims[0] * 2).map((_, i) => (i % 2 === 0 ? 0.99 : 0.01)), dims: [dims[0], 2] } };
      const steps = 4;
      const data = new Float32Array(dims[0] * steps * CLASSES);
      for (let k = 0; k < dims[0]; k += 1) [1, 2, 3, 1].forEach((best, step) => { data[(k * steps + step) * CLASSES + best] = 0.95; });
      return { y: { data, dims: [dims[0], steps, CLASSES] } };
    },
  };
}

export const white = { rgba: new Uint8Array(640 * 800 * 4).fill(255), width: 640, height: 800 };

export function workerDeps(overrides: Partial<Omit<OnnxWorkerDeps, "post">> = {}): Omit<OnnxWorkerDeps, "post"> {
  return {
    runtime: async () => ({
      version: "test",
      createSession: async (model) => session(new TextDecoder().decode(model) as "det" | "cls" | "rec"),
      tensor: (data, dims) => ({ data, dims }),
    }),
    fetchAsset: async (url) => {
      const name = url.slice(url.lastIndexOf("/") + 1);
      const bytes = { [PPOCR_MODEL_FILES.detector]: "det", [PPOCR_MODEL_FILES.classifier]: "cls", [PPOCR_MODEL_FILES.recognizer]: "rec", [PPOCR_MODEL_FILES.dictionary]: DICTIONARY }[name];
      if (bytes === undefined) throw new Error("missing");
      return new TextEncoder().encode(bytes);
    },
    decode: async () => white,
    ...overrides,
  };
}

export const png = (page: number): OcrImage => ({ page, bytes: new Uint8Array([1, 2, 3, page]), kind: "png" });

export function makeEngine(workers: TestWorker[], deps: Omit<OnnxWorkerDeps, "post"> = workerDeps(), options: Partial<PpOcrV2Options> = {}) {
  return ppocrV6SmallEngineV2({
    assetBase: "./", documentUrl: "https://app.example.test/index.html", assetsPresent: async () => true,
    createWorker: () => { const worker = inProcessWorker(deps); workers.push(worker); return worker; },
    ...options,
  });
}

/** A promise settled from outside. */
export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

/** Records every timer created while installed that has neither fired nor been cleared. */
export function timerLedger() {
  const live = new Map<unknown, string>();
  const original = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  return {
    unhandled,
    install() {
      process.on("unhandledRejection", onUnhandled);
      globalThis.setTimeout = ((callback: (...args: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
        const handle = original.set(((...args: unknown[]) => { live.delete(handle); callback(...args); }) as never, ms, ...rest);
        live.set(handle, (new Error().stack ?? "").split("\n").slice(2, 4).join(" | "));
        return handle;
      }) as typeof setTimeout;
      globalThis.clearTimeout = ((handle: never) => { live.delete(handle); original.clear(handle); }) as typeof clearTimeout;
    },
    restore() {
      globalThis.setTimeout = original.set;
      globalThis.clearTimeout = original.clear;
      process.off("unhandledRejection", onUnhandled);
    },
    get live() { return [...live.values()]; },
  };
}
