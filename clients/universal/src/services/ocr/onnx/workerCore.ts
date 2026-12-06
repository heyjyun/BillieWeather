// The PP-OCRv6 Worker's message handling, separated from the browser APIs it needs so the same code
// runs in the real Web Worker (worker.ts) and in Node tests (with a file-system loader and a PNG decoder).
//
// Protocol (structured-clone messages; `bytes` is transferred):
//   -> { type: "load", base }                      <- { type: "ready", runtime } | { type: "failed", id: null, code, native }
//   -> { type: "page", id, bytes, maxPixels }      <- { type: "page", id, width, height, lines, timing } | { type: "failed", id, code, native }
// There is no cancel message: the owner cancels by terminating the Worker, which is the only way to
// stop an ONNX Runtime inference that is already running.
import { PPOCR_ASSET_DIR, PPOCR_MODEL_FILES } from "./assetNames";
import { ctcAlphabet, recognizePage, rgbaToBgr, type OrtSessionLike, type PipelineLine, type PipelineModels, type PipelineTiming, type TensorFactory } from "./pipeline";

export type OnnxWorkerRequest =
  | { type: "load"; base: string }
  | { type: "page"; id: number; bytes: Uint8Array; maxPixels: number };

export type OnnxWorkerFailure = "decode_failed" | "recognition_failed" | "too_large" | "engine_unavailable";

export type OnnxWorkerResponse =
  | { type: "ready"; runtime: string }
  | { type: "page"; id: number; width: number; height: number; rotation?: number; skew?: number; orientation?: { confidence: number; uncertain: boolean }; lines: PipelineLine[]; timing: PipelineTiming }
  | { type: "failed"; id: number | null; code: OnnxWorkerFailure; native: string };

export interface OnnxRuntime {
  version: string;
  createSession(model: Uint8Array): Promise<OrtSessionLike>;
  tensor: TensorFactory;
}

export interface OnnxWorkerDeps {
  /** Starts ONNX Runtime with its WebAssembly binary taken from `assetUrl`. */
  runtime(assetUrl: string): Promise<OnnxRuntime>;
  /** Bytes of one bundled asset (same origin). Must reject when it is missing. */
  fetchAsset(url: string): Promise<Uint8Array>;
  /**
   * Platform image decoding to RGBA; rejects when the bytes are not a decodable image. Must reject with
   * `OnnxDecodeTooLarge` before allocating pixels when the decoded frame exceeds `maxPixels` (E-1).
   */
  decode(bytes: Uint8Array, maxPixels: number): Promise<{ rgba: Uint8Array | Uint8ClampedArray; width: number; height: number }>;
  post(message: OnnxWorkerResponse): void;
}

/** Thrown by `decode` when the frame is larger than the page's pixel limit. */
export class OnnxDecodeTooLarge extends Error {
  constructor() { super("onnx_too_many_pixels"); }
}

export function createOnnxWorkerHandler(deps: OnnxWorkerDeps): (request: OnnxWorkerRequest) => Promise<void> {
  let loaded: { models: PipelineModels; runtime: OnnxRuntime } | null = null;
  let queue: Promise<void> = Promise.resolve();

  async function load(base: string): Promise<void> {
    if (loaded) { deps.post({ type: "ready", runtime: loaded.runtime.version }); return; }
    const root = `${base}${PPOCR_ASSET_DIR}`;
    try {
      const runtime = await deps.runtime(root);
      // One model at a time: the downloaded bytes of each are released before the next is fetched.
      const session = async (name: string) => runtime.createSession(await deps.fetchAsset(`${root}${name}`));
      const detector = await session(PPOCR_MODEL_FILES.detector);
      const classifier = await session(PPOCR_MODEL_FILES.classifier);
      const recognizer = await session(PPOCR_MODEL_FILES.recognizer);
      const dictionary = new TextDecoder("utf-8", { fatal: true }).decode(await deps.fetchAsset(`${root}${PPOCR_MODEL_FILES.dictionary}`));
      loaded = { runtime, models: { detector, classifier, recognizer, alphabet: ctcAlphabet(dictionary) } };
      deps.post({ type: "ready", runtime: runtime.version });
    } catch {
      // No detail is forwarded: an asset URL or a runtime message is not for the page to interpret.
      deps.post({ type: "failed", id: null, code: "engine_unavailable", native: "onnx_load_failed" });
    }
  }

  async function page(request: Extract<OnnxWorkerRequest, { type: "page" }>): Promise<void> {
    if (!loaded) { deps.post({ type: "failed", id: request.id, code: "engine_unavailable", native: "onnx_not_loaded" }); return; }
    let image;
    try {
      image = await deps.decode(request.bytes, request.maxPixels);
    } catch (error) {
      if (error instanceof OnnxDecodeTooLarge) deps.post({ type: "failed", id: request.id, code: "too_large", native: "onnx_too_many_pixels" });
      else deps.post({ type: "failed", id: request.id, code: "decode_failed", native: "onnx_decode_failed" });
      return;
    }
    if (image.width <= 0 || image.height <= 0 || image.width * image.height > request.maxPixels) {
      deps.post({ type: "failed", id: request.id, code: "too_large", native: "onnx_too_many_pixels" });
      return;
    }
    try {
      const result = await recognizePage(rgbaToBgr(image.rgba, image.width, image.height), loaded.models, loaded.runtime.tensor);
      // The pipeline reports the upright frame (width/height swap after a quarter turn) and how it got there.
      const message: OnnxWorkerResponse = { type: "page", id: request.id, width: result.width, height: result.height, rotation: result.rotation, skew: result.skew,
        orientation: { confidence: result.orientation.confidence, uncertain: result.orientation.uncertain }, lines: result.lines, timing: result.timing };
      deps.post(message);
    } catch {
      deps.post({ type: "failed", id: request.id, code: "recognition_failed", native: "onnx_inference_failed" });
    }
  }

  // Requests are handled strictly one after another (a page never overlaps the load or another page).
  return (request) => {
    queue = queue.then(() => (request.type === "load" ? load(request.base) : page(request)));
    return queue;
  };
}
