// PP-OCRv6 small on ONNX Runtime Web as an on-device OCR engine: `ppocrV6SmallEngineV2()` implements
// the contract v2 `OcrEngineV2` (packages/finance-core/src/ocr/contract.ts) for the orchestrator;
// `ppocrV6SmallEngine()` is the same engine behind the v1 `OcrEngine` interface (for callers that
// wrap engines with adaptLegacyEngine). Both share one core and one Worker.
//
// The models, the dictionary and the WebAssembly runtime are shipped with the app and loaded from
// its own origin (ocrAssets.ts, ocr/onnx/); images and recognised text never leave the device.
// Recognition runs in one dedicated Web Worker (worker.ts), single-threaded WebAssembly, without
// ORT's proxy worker, so no cross-origin isolation is needed. Cancelling or timing out terminates
// that Worker: an ONNX Runtime inference cannot be interrupted any other way.
//
// Page orientation (Stage F3, orientation.ts): a sideways, upside-down or tilted page is turned upright
// before recognition; the page carries `rotation` (quarter turn) and `skew` (degrees removed), and its
// lines are in that upright frame. When the evidence for the orientation disagrees, the page is marked
// `orientationUncertain`, put in `reread` (another engine reads it too) and the result carries the
// warning `orientation_uncertain` (v1 face: `unverified_reading`), so every value on it is reviewed.
//
// Blurred decimal points (Stage F A4, amountRecovery.ts): a line read as `82,525-38` may come back as
// `82,525.38` when several sharpened re-reads agree. Such a line keeps a confidence below the review
// line (so its row is reviewed) and the result carries the warning `decimal_recovered`.
//
// What it does NOT do, reported in `unsupported`:
//   - word_boxes / word_confidence: the model reads whole lines; words are the line's text split at
//     spaces with boxes apportioned by character width and the line's confidence;
//   - language:<x> for any requested language the recogniser's dictionary cannot write (Korean has no
//     Hangul in PP-OCRv6: measured to fail silently with high confidence, so it is refused up front).
// The orchestrator registers this engine; nothing here enables OCR.
import {
  checkOcrImage, OCR_DOCUMENT_POLICY, OCR_DOCUMENT_TYPES, OcrEngineError, type OcrDocumentType, type OcrElement, type OcrEngine, type OcrEngineDescriptor, type OcrEngineHealth,
  type OcrEngineOutput, type OcrEngineV2, type OcrErrorCode, type OcrEvent, type OcrImage, type OcrLine, type OcrPage, type OcrPageError, type OcrPlatform, type OcrResult,
} from "@billie/finance-core";
import { ONNX_RUNTIME_VERSION, PPOCR_ASSET_NAMES } from "./assetNames";
import { PIPELINE_VERSION, type PipelineLine } from "./pipeline";
import type { OnnxWorkerRequest, OnnxWorkerResponse } from "./workerCore";

export const PPOCR_ENGINE_ID = "ppocr-v6-small";
export const PPOCR_ENGINE_FAMILY = "onnx";
export const PPOCR_ENGINE_VERSION = `PP-OCRv6 small FP32, onnxruntime-web ${ONNX_RUNTIME_VERSION} (wasm, 1 thread), pipeline ${PIPELINE_VERSION}`;
/** Languages whose script the PP-OCRv6 small dictionary covers and that the benchmark measured (tools/ocr-bench/RESULTS.md). */
export const PPOCR_LANGUAGES = ["en", "zh-Hans", "zh-Hant", "ja", "es", "fr", "de"] as const;
/** WebView and browser platforms (mobile uses its native engine). */
export const PPOCR_PLATFORMS: readonly OcrPlatform[] = ["macos", "windows", "linux", "web"];
/** Fetching and compiling the three models (about 32 MB, from the app itself). */
const LOAD_LIMIT_MS = 60_000;
/** One page on one WebAssembly thread: about 5 s for a receipt, 10 s for a statement page; a stuck Worker would otherwise wait forever. */
const PAGE_LIMIT_MS = 120_000;
/** The Worker holds several hundred MB once loaded; it is released after this long without work. */
const IDLE_RELEASE_MS = 30_000;
export const PPOCR_LIMITS = { load: LOAD_LIMIT_MS, page: PAGE_LIMIT_MS, idle: IDLE_RELEASE_MS };

/** The part of the Worker interface the adapter uses (a real `Worker`, or an in-process stand-in in tests). */
export interface OnnxWorkerLike {
  postMessage(message: OnnxWorkerRequest, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: { data: OnnxWorkerResponse }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export interface PpOcrOptions {
  /** URL prefix of the app's own assets, ending in "/", e.g. "/" or "./". The engine loads `${assetBase}ocr/onnx/...`. */
  assetBase: string;
  /** Default: the bundled module Worker. */
  createWorker?: () => OnnxWorkerLike;
  limits?: Partial<typeof PPOCR_LIMITS>;
  /** Base for resolving a relative `assetBase` into the absolute URL the Worker needs. Default: the page's location. */
  documentUrl?: string;
}

export interface PpOcrV2Options extends PpOcrOptions {
  platforms?: readonly OcrPlatform[];
  /**
   * Cheap check that this build ships the engine's assets (no model is loaded). Default: Worker and
   * WebAssembly exist, and the build's OCR asset manifest (ocr/manifest.json) lists every PP-OCR file.
   */
  assetsPresent?: () => Promise<boolean>;
}

type StopReason = "cancelled" | "timeout" | "crashed";
class Stopped extends Error {
  constructor(public reason: StopReason) { super(reason); }
}

const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u;

/** The core's result: the v1 result plus the pages whose orientation is uncertain (turned into reread/warnings by each face) and the pages with a recovered decimal point. */
type CoreResult = OcrResult & { uncertainPages: number[]; recoveredPages: number[] };

/** The page frame the Worker reported, validated: anything malformed means "upright, as decoded". */
export function pageFrame(answer: { rotation?: unknown; skew?: unknown; orientation?: unknown }): { rotation: OcrPage["rotation"]; skew: number; uncertain: boolean } {
  const rotation = [0, 90, 180, 270].includes(Number(answer.rotation)) ? (Number(answer.rotation) as OcrPage["rotation"]) : 0;
  const skew = typeof answer.skew === "number" && Number.isFinite(answer.skew) && Math.abs(answer.skew) <= 20 ? answer.skew : 0;
  const orientation = answer.orientation as { uncertain?: unknown } | undefined;
  return { rotation, skew, uncertain: orientation?.uncertain === true };
}

/** Words of a line the model read as a whole: split at spaces, boxes apportioned along the line by character width. */
export function estimateWords(text: string, box: { x: number; y: number; width: number; height: number }, confidence: number): OcrElement[] {
  const advance = (char: string) => (WIDE.test(char) ? 2 : 1);
  const chars = Array.from(text);
  const total = chars.reduce((sum, char) => sum + advance(char), 0);
  if (total === 0) return [];
  const words: OcrElement[] = [];
  let position = 0;
  let start = -1;
  let current = "";
  const flush = (end: number) => {
    if (current !== "") words.push({ text: current, confidence, x: box.x + (start / total) * box.width, y: box.y, width: ((end - start) / total) * box.width, height: box.height });
    current = "";
    start = -1;
  };
  for (const char of chars) {
    if (/\s/u.test(char)) flush(position);
    else {
      if (start < 0) start = position;
      current += char;
    }
    position += advance(char);
  }
  flush(position);
  return words;
}

export function toOcrLine(line: PipelineLine): OcrLine {
  const xs = line.polygon.map((point) => point[0]);
  const ys = line.polygon.map((point) => point[1]);
  const box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  return { text: line.text, confidence: line.confidence, ...box, words: estimateWords(line.text, box, line.confidence), polygon: line.polygon.map(([x, y]) => ({ x, y })) };
}

/** The Worker runs at the bundle's own URL, so a relative asset base must be made absolute before it is sent. */
export function absoluteAssetBase(assetBase: string, documentUrl?: string): string {
  const base = documentUrl ?? (typeof location !== "undefined" ? location.href : undefined);
  return base ? new URL(assetBase, base).href : assetBase;
}

function defaultWorker(): OnnxWorkerLike {
  return new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "billie-ppocr" }) as unknown as OnnxWorkerLike;
}

function assertLocalAssetBase(assetBase: string): void {
  // Like the Tesseract adapter: no silent fallback to anything that is not the app's own files.
  if (!assetBase || /^[a-z][a-z0-9+.-]*:\/\//i.test(assetBase) || assetBase.startsWith("//") || !assetBase.endsWith("/")) {
    throw new Error("PP-OCR assets must be a local path of this app ending in '/'; refusing any other origin.");
  }
}

interface RecognizeInput { images: OcrImage[]; languages: string[]; signal?: AbortSignal; onEvent?: (event: OcrEvent) => void }

/** Native codes of page failures that mean the engine itself misbehaved (hung or died), not the page. */
const FAULT_NATIVE = new Set(["onnx_timeout", "onnx_worker_stopped"]);

/** One Worker, its load, its idle release and the page loop, shared by the v1 and v2 faces. */
function createCore(options: PpOcrOptions) {
  assertLocalAssetBase(options.assetBase);
  const limits = { ...PPOCR_LIMITS, ...options.limits };
  const create = options.createWorker ?? defaultWorker;
  let worker: OnnxWorkerLike | null = null;
  let ready: Promise<void> | null = null;
  let loaded = false;
  let loadFailure: "load_failed" | "load_timeout" | null = null;
  let pending: { resolve: (message: OnnxWorkerResponse) => void; reject: (error: Error) => void } | null = null;
  let idle: ReturnType<typeof setTimeout> | null = null;
  let nextId = 1;
  /** One document at a time: a second recognize() waits for the first (the Worker handles one page at a time anyway). */
  let turn: Promise<unknown> = Promise.resolve();
  const running = new Set<AbortController>();

  function release(reason: StopReason = "crashed"): void {
    if (idle) clearTimeout(idle);
    idle = null;
    worker?.terminate();
    worker = null;
    ready = null;
    loaded = false;
    const waiting = pending;
    pending = null;
    waiting?.reject(new Stopped(reason));
  }

  /** Sends one request and waits for its answer, a timeout, the caller's abort or a Worker crash. Any of the last three ends the Worker. */
  function ask(request: OnnxWorkerRequest, transfer: Transferable[], milliseconds: number, signal?: AbortSignal): Promise<OnnxWorkerResponse> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(new Stopped("cancelled")); return; }
      const target = worker;
      if (!target) { reject(new Stopped("crashed")); return; }
      const finish = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); pending = null; };
      const stop = (reason: StopReason) => { finish(); release(reason); reject(new Stopped(reason)); };
      const abort = () => stop("cancelled");
      const timer = setTimeout(() => stop("timeout"), milliseconds);
      signal?.addEventListener("abort", abort, { once: true });
      pending = { resolve: (message) => { finish(); resolve(message); }, reject: (error) => { finish(); reject(error); } };
      target.postMessage(request, transfer);
    });
  }

  function start(signal?: AbortSignal): Promise<void> {
    if (worker && ready) return ready;
    const created = create();
    worker = created;
    created.onmessage = (event) => { if (worker === created) pending?.resolve(event.data); };
    created.onerror = () => { if (worker === created) release(); };
    const loading = (async () => {
      try {
        const message = await ask({ type: "load", base: absoluteAssetBase(options.assetBase, options.documentUrl) }, [], limits.load, signal);
        if (message.type !== "ready") { release(); throw new Stopped("crashed"); }
        loaded = true;
        loadFailure = null;
        // A load nobody went on to use (initialize() alone, or a document cancelled while the models loaded) must not keep
        // several hundred MB resident for ever: recognizeNow() cancels this timer and re-arms its own after the document.
        if (running.size === 0 && worker === created) { if (idle) clearTimeout(idle); idle = setTimeout(() => release(), limits.idle); }
      } catch (error) {
        const reason = error instanceof Stopped ? error.reason : "crashed";
        if (reason !== "cancelled") loadFailure = reason === "timeout" ? "load_timeout" : "load_failed";
        throw error;
      }
    })();
    ready = loading;
    loading.catch(() => { if (ready === loading) ready = null; });
    return loading;
  }

  async function recognizeNow(input: RecognizeInput, failOnLoad: boolean): Promise<CoreResult> {
    const { images, languages, signal } = input;
    const emit = (event: OcrEvent) => { try { input.onEvent?.(event); } catch { /* a throwing callback never affects recognition */ } };
    const supported = languages.filter((language) => (PPOCR_LANGUAGES as readonly string[]).includes(language));
    const uncertainPages: number[] = [];
    const recoveredPages: number[] = [];
    const result: CoreResult = { uncertainPages, recoveredPages,
      engine: { id: PPOCR_ENGINE_ID, version: PPOCR_ENGINE_VERSION }, languages: supported, pages: [], errors: [],
      unsupported: ["word_boxes", "word_confidence", ...languages.filter((language) => !supported.includes(language)).map((language) => `language:${language}`)],
    };
    const fail = (page: number, code: OcrErrorCode, native?: string) => {
      const messages: Partial<Record<OcrErrorCode, string>> = { cancelled: "Cancelled.", too_large: "The image is too large.", decode_failed: "The image could not be decoded.",
        engine_unavailable: "The text recognition engine could not start.", unsupported_format: "This image format cannot be decoded by this engine." };
      const error: OcrPageError = { page, code, message: messages[code] ?? "Text recognition failed." };
      if (native) error.native = native;
      result.errors.push(error);
    };
    if (idle) clearTimeout(idle);
    idle = null;
    let stopped: StopReason | "unavailable" | null = signal?.aborted ? "cancelled" : null;
    if (!stopped) {
      try {
        await start(signal);
      } catch (error) {
        const reason = error instanceof Stopped ? error.reason : "crashed";
        if (failOnLoad) {
          if (reason === "cancelled") throw new OcrEngineError("cancelled", { engine: PPOCR_ENGINE_ID });
          throw new OcrEngineError(reason === "timeout" ? "init_timeout" : "init_failed", { engine: PPOCR_ENGINE_ID });
        }
        stopped = reason === "crashed" ? "unavailable" : reason;
      }
    }
    if (!stopped) emit({ type: "engine", id: PPOCR_ENGINE_ID, version: PPOCR_ENGINE_VERSION });
    for (const [index, image] of images.entries()) {
      if (!stopped && signal?.aborted) stopped = "cancelled";
      if (stopped) {
        if (stopped === "cancelled") fail(image.page, "cancelled");
        else if (stopped === "unavailable") fail(image.page, "engine_unavailable", "onnx_load_failed");
        else fail(image.page, "recognition_failed", stopped === "timeout" ? "onnx_timeout" : "onnx_worker_stopped");
        continue;
      }
      if (checkOcrImage(image.bytes, OCR_DOCUMENT_POLICY) !== null) { fail(image.page, "too_large"); continue; }
      try {
        if (!worker) await start(signal); // released after an earlier page's failure
        const bytes = image.bytes.slice(); // the caller keeps its copy (another engine may need it); ours is transferred
        const answer = await ask({ type: "page", id: nextId++, bytes, maxPixels: OCR_DOCUMENT_POLICY.maxImagePixels }, [bytes.buffer], limits.page, signal);
        if (answer.type === "page") {
          const frame = pageFrame(answer);
          const page: OcrPage = { page: image.page, width: answer.width, height: answer.height, rotation: frame.rotation, lines: answer.lines.map(toOcrLine),
            ...(frame.skew !== 0 ? { skew: frame.skew } : {}), ...(frame.uncertain ? { orientationUncertain: true } : {}) };
          if (frame.uncertain) uncertainPages.push(image.page);
          if (answer.lines.some((line) => line.recovery !== undefined)) recoveredPages.push(image.page);
          result.pages.push(page);
        } else if (answer.type === "failed") {
          // HEIC/TIFF are not decodable by every WebView: reported as unsupported so another engine is tried.
          const undecodable = answer.code === "decode_failed" && (image.kind === "heic" || image.kind === "tiff");
          if (undecodable) result.unsupported.push(`format:${image.kind}`);
          fail(image.page, undecodable ? "unsupported_format" : answer.code, answer.native);
        } else {
          fail(image.page, "recognition_failed", "onnx_protocol");
        }
      } catch (error) {
        stopped = error instanceof Stopped ? error.reason : "crashed";
        if (stopped === "cancelled") fail(image.page, "cancelled");
        else fail(image.page, "recognition_failed", stopped === "timeout" ? "onnx_timeout" : "onnx_worker_stopped");
      }
      emit({ type: "page", page: index + 1, total: images.length });
    }
    result.unsupported = [...new Set(result.unsupported)];
    if (worker) idle = setTimeout(() => release(), limits.idle);
    return result;
  }

  /** Serialised, and cancellable as a whole through `cancelAll()` as well as through the caller's signal. */
  function recognize(input: RecognizeInput, failOnLoad: boolean): Promise<CoreResult> {
    const controller = new AbortController();
    const abort = () => controller.abort();
    const run = turn.then(async () => {
      if (input.signal?.aborted) controller.abort();
      input.signal?.addEventListener("abort", abort, { once: true });
      running.add(controller);
      try {
        return await recognizeNow({ ...input, signal: controller.signal }, failOnLoad);
      } finally {
        running.delete(controller);
        input.signal?.removeEventListener("abort", abort);
      }
    });
    turn = run.catch(() => undefined);
    return run;
  }

  return {
    start,
    recognize,
    cancelAll(): void { for (const controller of running) controller.abort(); },
    release,
    state: () => ({ loaded: loaded && worker !== null, loading: ready !== null && !loaded, loadFailure }),
  };
}

/** The engine behind the v1 `OcrEngine` interface: every problem, including a failed load, is a page error. */
export function ppocrV6SmallEngine(options: PpOcrOptions): OcrEngine {
  const core = createCore(options);
  return {
    info: { id: PPOCR_ENGINE_ID, location: "device", languages: [...PPOCR_LANGUAGES] },
    async recognize(input) {
      const { uncertainPages, recoveredPages, ...rest } = await core.recognize(input, false);
      const output: OcrResult & { warnings?: string[] } = rest;
      // No second engine behind the v1 face: the reading is kept and marked unverified, so the review checks every field.
      if (uncertainPages.length > 0) output.warnings = [...new Set([...(output.warnings ?? []), "orientation_uncertain", "unverified_reading"])];
      if (recoveredPages.length > 0) output.warnings = [...new Set([...(output.warnings ?? []), "decimal_recovered"])];
      return output;
    },
  };
}

export function ppocrDescriptor(platforms: readonly OcrPlatform[] = PPOCR_PLATFORMS): OcrEngineDescriptor {
  return {
    id: PPOCR_ENGINE_ID, version: PPOCR_ENGINE_VERSION, family: PPOCR_ENGINE_FAMILY, location: "device", platforms: [...platforms],
    languages: [...PPOCR_LANGUAGES], documentTypes: [...OCR_DOCUMENT_TYPES] as OcrDocumentType[], maxConcurrency: 1, readingOrder: "geometric",
  };
}

/** Default availability probe: Worker + WebAssembly, and the build's manifest lists every PP-OCR asset. Loads no model. */
export async function ppocrAssetsInManifest(assetBase: string, documentUrl?: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  if (typeof Worker === "undefined" || typeof WebAssembly !== "object") return false;
  try {
    const response = await fetcher(new URL("ocr/manifest.json", absoluteAssetBase(assetBase, documentUrl)).href, { cache: "no-store", credentials: "omit" });
    if (!response.ok) return false;
    const manifest = (await response.json()) as { files?: Record<string, unknown> };
    return PPOCR_ASSET_NAMES.every((name) => typeof manifest.files?.[name] === "string");
  } catch {
    return false;
  }
}

/**
 * The engine as an `OcrEngineV2`. A failed or timed-out load rejects recognize() with an
 * OcrEngineError (init_failed / init_timeout); page problems are page errors. A page whose Worker hung
 * or died marks the output `health: "fault"` (counts toward the circuit breaker; the page goes to the
 * next engine).
 */
export function ppocrV6SmallEngineV2(options: PpOcrV2Options): OcrEngineV2 {
  const core = createCore(options);
  const descriptor = ppocrDescriptor(options.platforms);
  const probe = options.assetsPresent ?? (() => ppocrAssetsInManifest(options.assetBase, options.documentUrl));
  let present: boolean | null = null;
  return {
    descriptor,
    async available() {
      present ??= await probe().catch(() => false);
      return present;
    },
    async initialize(signal) {
      try {
        await core.start(signal);
      } catch (error) {
        const reason = error instanceof Stopped ? error.reason : "crashed";
        if (reason === "cancelled") throw new OcrEngineError("cancelled", { engine: PPOCR_ENGINE_ID });
        throw new OcrEngineError(reason === "timeout" ? "init_timeout" : "init_failed", { engine: PPOCR_ENGINE_ID });
      }
    },
    async recognize(request): Promise<OcrEngineOutput> {
      const { uncertainPages, recoveredPages, ...output }: OcrEngineOutput & { uncertainPages: number[]; recoveredPages: number[] } = await core.recognize({ images: request.images, languages: request.languages, signal: request.signal, onEvent: request.onEvent }, true);
      if (uncertainPages.length > 0) {
        output.reread = [...new Set([...(output.reread ?? []), ...uncertainPages])];
        output.warnings = [...new Set([...(output.warnings ?? []), "orientation_uncertain"])];
      }
      if (recoveredPages.length > 0) output.warnings = [...new Set([...(output.warnings ?? []), "decimal_recovered"])];
      if (output.errors.some((error) => error.native !== undefined && FAULT_NATIVE.has(error.native))) output.health = "fault";
      return output;
    },
    async cancel() { core.cancelAll(); },
    async shutdown() { core.cancelAll(); core.release("cancelled"); },
    async health(): Promise<OcrEngineHealth> {
      const state = core.state();
      if (present === false) return { status: "unavailable", reason: "assets_missing" };
      if (state.loaded) return { status: "ready" };
      if (state.loadFailure) return { status: "degraded", reason: state.loadFailure };
      return { status: "uninitialized", ...(state.loading ? { reason: "models_loading" } : {}) };
    },
  };
}
