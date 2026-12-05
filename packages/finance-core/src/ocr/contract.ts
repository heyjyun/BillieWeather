// OCR engine contract v2: engine identity and lifecycle, structured errors, and the unified result.
//
// Layers (docs/architecture/ocr/OCR_ARCHITECTURE.md):
//   Document Input -> Preprocessing -> Orchestrator -> Engine Registry and Capability Detection
//   -> Platform Engine Adapters -> Unified OCR Result -> financial extraction, review, persistence.
//
// Nothing here recognizes text and nothing here knows about money. An engine adapter implements
// `OcrEngineV2`; the orchestrator (clients/universal/src/services/ocr/orchestrator) selects engines,
// enforces deadlines and fallback, and returns a `UnifiedOcrResult`. `UnifiedOcrResult` is a superset
// of the v1 `OcrResult`, so everything after recognition keeps consuming the v1 shape and never
// depends on which engine ran.
//
// This file is pure: no I/O, no timers, no platform APIs. Types from ../universal/ocr are imported as
// types only (that module re-exports this one).
import type { OcrBox, OcrEngine, OcrEngineInfo, OcrErrorCode, OcrImage, OcrLine, OcrPage, OcrPageError, OcrResult } from "../universal/ocr";

export const OCR_CONTRACT_VERSION = 2;

export const OCR_PLATFORMS = ["macos", "windows", "linux", "web", "ios", "android"] as const;
export type OcrPlatform = (typeof OCR_PLATFORMS)[number];

/**
 * What kind of document is being read. It routes engine selection and buckets the local statistics;
 * it carries no content. "statement" covers scanned statement PDFs and statement photos.
 */
export const OCR_DOCUMENT_TYPES = ["receipt", "account_screenshot", "statement", "generic"] as const;
export type OcrDocumentType = (typeof OCR_DOCUMENT_TYPES)[number];

/**
 * Engine families, the unit of the per-engine capability switches:
 * - "apple-vision": Apple Vision on macOS (native, supervised child process).
 * - "onnx": an ONNX Runtime engine such as RapidOCR / PP-OCR, in the WebView or in Rust.
 * - "tesseract": Tesseract WebAssembly inside the installed desktop app.
 * - "browser": any engine running in a plain browser tab (the WebApp).
 * - "mobile": the billie-ocr mobile plugin with Apple Vision on iOS.
 * - "mlkit": the billie-ocr mobile plugin with Google ML Kit on Android. Its own family because ML Kit
 *   sends usage metrics to Google (no documented opt-out), so it is never on by default and must be
 *   named explicitly (docs/architecture/ocr/DECISIONS.md D-23).
 * - "custom": engines registered by tests or experiments; governed by the overall switch only.
 */
export const OCR_ENGINE_FAMILIES = ["apple-vision", "onnx", "tesseract", "browser", "mobile", "mlkit", "custom"] as const;
export type OcrEngineFamily = (typeof OCR_ENGINE_FAMILIES)[number];

/** Engine ids are short technical names; this also keeps them safe to use as statistics keys. */
export const OCR_ENGINE_ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;

export interface OcrEngineDescriptor {
  /** Stable id, e.g. "apple-vision", "tesseract-js", "onnx-ppocr-v5". Must match OCR_ENGINE_ID. */
  id: string;
  /** Engine and model version, "unknown" when it is only known after the first recognition. */
  version: string;
  family: OcrEngineFamily;
  /** "device": runs locally. "cloud" engines are refused by the registry. */
  location: "device" | "cloud";
  platforms: readonly OcrPlatform[];
  /** Languages the engine can read, as in OCR_LANGUAGES ("en", "zh-Hans", "zh-Hant", ...). */
  languages: readonly string[];
  /** Document types the engine is suited to. "generic" requests are served by every engine. */
  documentTypes: readonly OcrDocumentType[];
  /** How many recognitions the engine can run at once. Default 1. */
  maxConcurrency?: number;
  /** "engine": lines arrive in reading order. "geometric" (default): order is derived from positions. */
  readingOrder?: "engine" | "geometric";
}

export type OcrEnginePhase = "init" | "recognize" | "cancel";

export const OCR_ENGINE_ERROR_CODES = [
  "disabled", // switched off by the capability controls (overall, workflow or every eligible engine)
  "no_engine", // no registered engine matches this platform, document type and languages
  "unavailable", // the engine reports it cannot run on this device
  "init_failed",
  "init_timeout",
  "recognize_failed",
  "recognize_timeout",
  "crashed", // the engine process or worker died
  "cancelled",
  "cancel_timeout", // the engine did not stop within the grace period and was shut down
  "queue_full",
  "circuit_open", // the engine is cooling down after repeated failures
  "invalid_input",
  "too_large", // the document breaks the size policy (bytes, decoded pixels or pages; ./policy.ts)
  "invalid_result", // the engine returned something that is not an OCR result
  "shutdown",
] as const;
export type OcrEngineErrorCode = (typeof OCR_ENGINE_ERROR_CODES)[number];

const RETRYABLE: Record<OcrEngineErrorCode, boolean> = {
  disabled: false, no_engine: false, unavailable: false, init_failed: false, init_timeout: true, recognize_failed: true, recognize_timeout: true,
  crashed: true, cancelled: false, cancel_timeout: true, queue_full: true, circuit_open: true, invalid_input: false, too_large: false, invalid_result: false, shutdown: false,
};

const PHASE: Record<OcrEngineErrorCode, OcrEnginePhase> = {
  disabled: "init", no_engine: "init", unavailable: "init", init_failed: "init", init_timeout: "init", recognize_failed: "recognize", recognize_timeout: "recognize",
  crashed: "recognize", cancelled: "cancel", cancel_timeout: "cancel", queue_full: "recognize", circuit_open: "init", invalid_input: "recognize", too_large: "recognize", invalid_result: "recognize", shutdown: "init",
};

/**
 * The only error type that crosses the engine boundary. `name` is "OcrEngineError", except for
 * "cancelled", which is an "AbortError". The message is the code: it never carries
 * engine output, file names or paths, so it is safe to log.
 */
export class OcrEngineError extends Error {
  readonly code: OcrEngineErrorCode;
  /** True when the same request may succeed later or on another engine. */
  readonly retryable: boolean;
  /** Engine id, or null when no engine was involved (queue, flags, selection). */
  readonly engine: string | null;
  readonly phase: OcrEnginePhase;
  /** For "circuit_open" and "queue_full": when a retry is worthwhile, if known. */
  readonly retryAfterMs?: number;
  /** What was tried before giving up (orchestrator errors only). */
  attempts: OcrEngineAttempt[] = [];

  constructor(code: OcrEngineErrorCode, options: { engine?: string | null; phase?: OcrEnginePhase; retryable?: boolean; retryAfterMs?: number } = {}) {
    super(`ocr_${code}`);
    // Cancellation keeps the platform convention (fetch, streams): consumers that test
    // `error.name === "AbortError"` classify it as cancelled without knowing this type.
    this.name = code === "cancelled" ? "AbortError" : "OcrEngineError";
    this.code = code;
    this.engine = options.engine ?? null;
    this.phase = options.phase ?? PHASE[code];
    this.retryable = options.retryable ?? RETRYABLE[code];
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
  }
}

/** Anything thrown by an engine becomes an OcrEngineError; an engine's own OcrEngineError keeps its code. */
export function toOcrEngineError(error: unknown, engine: string, phase: OcrEnginePhase): OcrEngineError {
  if (error instanceof OcrEngineError) return error.engine === engine ? error : new OcrEngineError(error.code, { engine, phase: error.phase, retryable: error.retryable, retryAfterMs: error.retryAfterMs });
  if ((error as { name?: string } | null)?.name === "AbortError") return new OcrEngineError("cancelled", { engine });
  return new OcrEngineError(phase === "init" ? "init_failed" : "recognize_failed", { engine, phase });
}

export interface OcrEngineHealth {
  /** "uninitialized": not started yet (normal). "degraded": works with reduced capability. */
  status: "uninitialized" | "ready" | "degraded" | "unavailable";
  /** A code such as "models_preparing"; never free text from a document. */
  reason?: string;
}

/**
 * Progress events for the UI. They carry ids and numbers only, never document text:
 * - "engine": an engine starts reading (id matches OCR_ENGINE_ID; meant for technical details only),
 * - "fallback": the request switches to another engine (once per switch),
 * - "page": page progress (`page` of `total`), when the engine reports it.
 */
export type OcrEvent =
  | { type: "engine"; id: string; version?: string }
  | { type: "fallback" }
  | { type: "page"; page: number; total: number };

export interface OcrRecognizeRequest {
  /** Page images in document order (after Document Input and Preprocessing). */
  images: OcrImage[];
  /** Requested languages, most likely first. */
  languages: string[];
  documentType: OcrDocumentType;
  signal?: AbortSignal;
  /** Optional progress events (see OcrEvent). A throwing callback never affects recognition. */
  onEvent?: (event: OcrEvent) => void;
}

/** What an engine returns: the v1 result; lines and pages may carry the optional v2 fields. */
export type OcrEngineOutput = OcrResult & {
  warnings?: string[];
  /**
   * The engine's own verdict on this request, for engines that report trouble inside a result:
   * "fault": the engine misbehaved (hung, crashed) although it returned; counts toward its circuit breaker.
   * "unavailable": it was not ready for some pages; it is passed over for a while, not counted as a fault.
   */
  health?: "fault" | "unavailable";
  /**
   * Pages the engine read but does not trust (e.g. a garbled number): the next engine reads them too
   * and its reading wins; if no other engine can, this reading is kept with a warning. Not a fault.
   */
  reread?: number[];
};

export interface OcrEngineV2 {
  readonly descriptor: OcrEngineDescriptor;
  /** Cheap capability probe (OS version, native command present, WebAssembly or WebGPU support). Must not load models. */
  available(): Promise<boolean>;
  /** Loads models, starts workers or child processes. Idempotent; honours the signal. */
  initialize(signal?: AbortSignal): Promise<void>;
  /**
   * Reads the pages. Page-level problems are reported in `errors` (the result may be partial);
   * the promise rejects with an OcrEngineError only when the engine as a whole failed.
   */
  recognize(request: OcrRecognizeRequest): Promise<OcrEngineOutput>;
  /** Stops running recognitions as fast as possible. The request signal is aborted as well. */
  cancel?(): Promise<void>;
  /** Releases workers, processes and model memory. `initialize()` may be called again afterwards. */
  shutdown(): Promise<void>;
  health(): Promise<OcrEngineHealth>;
}

export type OcrAttemptOutcome = "success" | "partial" | "failed" | "timeout" | "cancelled" | "input_rejected" | "skipped";

/** One engine's part in a recognition. Numbers and codes only. */
export interface OcrEngineAttempt {
  engine: { id: string; version: string };
  outcome: OcrAttemptOutcome;
  code?: OcrEngineErrorCode;
  phase?: OcrEnginePhase;
  /** Pages this engine was asked to read, and the ones it returned. */
  pagesRequested: number[];
  pagesRead: number[];
  initMs: number;
  recognizeMs: number;
}

export interface OcrLineV2 extends OcrLine {
  /** Position in the page's reading order, from 0. The `lines` array keeps the engine's own order. */
  order: number;
  /** Index into the page's `blocks`. */
  block: number;
}

export interface OcrBlock extends OcrBox {
  index: number;
  /** `order` values of the block's lines. */
  lines: number[];
  text: string;
}

export interface OcrPageV2 extends OcrPage {
  lines: OcrLineV2[];
  blocks: OcrBlock[];
  /** The page's text in reading order, blocks separated by an empty line. */
  text: string;
  /** Id of the engine that read this page (pages of one document may come from different engines after fallback). */
  engine: string;
}

export const OCR_CONFIDENCE_NOTE =
  "Confidences are engine-specific and uncalibrated: compare them only within one engine and version, never across engines.";

/**
 * The unified result every consumer receives. It is a superset of the v1 `OcrResult`:
 * `engine` is the engine that read the first page that was read, `pages`/`errors`/`unsupported` keep their v1 meaning.
 */
export interface UnifiedOcrResult extends OcrResult {
  contract: typeof OCR_CONTRACT_VERSION;
  pages: OcrPageV2[];
  /** All pages in page order, separated by a form feed. */
  text: string;
  /** Languages the engines detected, when they report any. Empty means unknown, not "none". */
  detectedLanguages: string[];
  /** Every engine that took part, in the order tried, including skipped and failed ones. */
  attempts: OcrEngineAttempt[];
  /** Wall time inside the orchestrator, queueing included. */
  durationMs: number;
  queuedMs: number;
  /** Codes such as "fallback_used", "language_unsupported:zh-Hant", "script_variants_dropped". */
  warnings: string[];
  /** True when some requested pages are missing; they are listed in `missingPages` and explained in `errors`. */
  partial: boolean;
  missingPages: number[];
  confidence: { calibrated: false; note: string };
}

/** Page error codes that another engine may be able to fix; the others describe the input itself. */
export const OCR_FALLBACK_PAGE_CODES: readonly OcrErrorCode[] = ["recognition_failed", "engine_unavailable", "unsupported_format"];

function readingOrder(lines: readonly OcrLine[], mode: "engine" | "geometric"): number[] {
  const indexes = lines.map((_, index) => index);
  if (mode === "engine") return indexes;
  // Rows first (a line belongs to the row whose vertical centre is within half a line height), then left to right.
  const centre = (index: number) => lines[index].y + lines[index].height / 2;
  indexes.sort((a, b) => centre(a) - centre(b) || lines[a].x - lines[b].x);
  const rows: number[][] = [];
  for (const index of indexes) {
    const row = rows[rows.length - 1];
    const first = row?.[0];
    if (row && first !== undefined && Math.abs(centre(first) - centre(index)) <= Math.max(2, Math.min(lines[first].height, lines[index].height) / 2)) row.push(index);
    else rows.push([index]);
  }
  return rows.flatMap((row) => row.sort((a, b) => lines[a].x - lines[b].x));
}

/** Adds reading order, blocks and text to one page. Lines keep their array position and every v1 field. */
export function unifyOcrPage(page: OcrPage, engine: string, mode: "engine" | "geometric" = "geometric"): OcrPageV2 {
  const ordered = readingOrder(page.lines, mode);
  const heights = page.lines.map((line) => line.height).filter((height) => height > 0).sort((a, b) => a - b);
  const typical = heights.length > 0 ? heights[Math.floor(heights.length / 2)] : 0;
  const lines: OcrLineV2[] = page.lines.map((line) => ({ ...line, order: 0, block: 0 }));
  const blocks: OcrBlock[] = [];
  let previous: OcrLine | null = null;
  ordered.forEach((index, order) => {
    const line = page.lines[index];
    // A new block starts where the engine says so, or after a vertical gap larger than a typical line.
    const split = previous === null
      || (line.block !== undefined && previous.block !== undefined ? line.block !== previous.block : line.y - (previous.y + previous.height) > typical);
    if (split) blocks.push({ index: blocks.length, lines: [], text: "", x: line.x, y: line.y, width: line.width, height: line.height });
    const block = blocks[blocks.length - 1];
    const [right, bottom] = [Math.max(block.x + block.width, line.x + line.width), Math.max(block.y + block.height, line.y + line.height)];
    block.x = Math.min(block.x, line.x);
    block.y = Math.min(block.y, line.y);
    block.width = right - block.x;
    block.height = bottom - block.y;
    block.lines.push(order);
    block.text = block.text ? `${block.text}\n${line.text}` : line.text;
    lines[index] = { ...line, order, block: block.index };
    previous = line;
  });
  return { ...page, lines, blocks, text: blocks.map((block) => block.text).join("\n\n"), engine };
}

export interface OcrEngineContribution {
  result: OcrResult;
  readingOrder?: "engine" | "geometric";
}

/**
 * Builds the unified result from what each engine contributed (already limited to the pages it is
 * credited with). Pure: the orchestrator supplies attempts and timings.
 */
export function unifyOcrResults(contributions: readonly OcrEngineContribution[], meta: {
  requestedPages: readonly number[]; attempts: OcrEngineAttempt[]; durationMs: number; queuedMs?: number; warnings?: readonly string[]; errors?: readonly OcrPageError[];
}): UnifiedOcrResult {
  const seen = new Set<number>();
  const pages: OcrPageV2[] = [];
  for (const { result, readingOrder: mode } of contributions) {
    for (const page of result.pages) {
      if (seen.has(page.page)) continue; // the first engine that read a page keeps it
      seen.add(page.page);
      pages.push(unifyOcrPage(page, result.engine.id, mode));
    }
  }
  pages.sort((a, b) => a.page - b.page);
  const contributors = contributions.filter(({ result }) => result.pages.some((page) => pages.some((kept) => kept.page === page.page && kept.engine === result.engine.id)));
  const primary = contributors.find(({ result }) => result.pages.some((page) => page.page === pages[0]?.page)) ?? contributors[0] ?? contributions[0];
  const missingPages = meta.requestedPages.filter((page) => !seen.has(page));
  const warnings = new Set<string>(meta.warnings ?? []);
  // Tesseract's two Chinese readings only make sense when one engine read the whole document.
  const variants = contributors.length === 1 && missingPages.length === 0 ? contributors[0].result.scriptVariants : undefined;
  if (!variants && contributions.some(({ result }) => result.scriptVariants)) warnings.add("script_variants_dropped");
  const detected = new Set<string>();
  for (const page of pages) {
    if (page.language) detected.add(page.language);
    for (const line of page.lines) if (line.language) detected.add(line.language);
  }
  return {
    contract: OCR_CONTRACT_VERSION,
    engine: primary?.result.engine ?? { id: "unknown", version: "unknown" },
    languages: [...new Set(contributors.flatMap(({ result }) => result.languages))],
    pages,
    errors: [...(meta.errors ?? [])],
    unsupported: [...new Set(contributors.flatMap(({ result }) => result.unsupported))],
    ...(variants ? { scriptVariants: variants } : {}),
    text: pages.map((page) => page.text).join("\f"),
    detectedLanguages: [...detected],
    attempts: meta.attempts,
    durationMs: meta.durationMs,
    queuedMs: meta.queuedMs ?? 0,
    warnings: [...warnings],
    partial: missingPages.length > 0,
    missingPages,
    confidence: { calibrated: false, note: OCR_CONFIDENCE_NOTE },
  };
}

/** Guesses the family of a v1 engine from its id; anything unknown is "custom". */
export function ocrFamilyForId(id: string, platform?: OcrPlatform): OcrEngineFamily {
  if (/^mlkit/.test(id)) return "mlkit";
  if (platform === "ios" || platform === "android") return id === "apple-vision" ? "mobile" : "custom";
  if (id === "apple-vision") return "apple-vision";
  if (/^tesseract/.test(id)) return platform === "web" ? "browser" : "tesseract";
  if (/onnx|rapidocr|ppocr|paddle/.test(id)) return "onnx";
  return "custom";
}

/** A v2 descriptor for a v1 engine. Everything not known from `info` is permissive and can be overridden. */
export function describeLegacyEngine(info: OcrEngineInfo, overrides: Partial<OcrEngineDescriptor> = {}): OcrEngineDescriptor {
  return {
    id: info.id, version: "unknown", family: ocrFamilyForId(info.id), location: info.location, platforms: OCR_PLATFORMS,
    languages: info.languages, documentTypes: OCR_DOCUMENT_TYPES, maxConcurrency: 1, readingOrder: "geometric", ...overrides,
  };
}

/**
 * Wraps a v1 `OcrEngine` (or a function that loads one) as an `OcrEngineV2`, so existing adapters keep
 * working unchanged. With a loader, the engine module is only loaded in `initialize()`.
 * Cancellation aborts the signal handed to the v1 engine; v1 engines have nothing else to release.
 */
export function adaptLegacyEngine(source: OcrEngine | (() => Promise<OcrEngine>), descriptor: OcrEngineDescriptor): OcrEngineV2 {
  let engine: OcrEngine | null = typeof source === "function" ? null : source;
  let loading: Promise<OcrEngine> | null = null;
  const running = new Set<AbortController>();
  const load = async (): Promise<OcrEngine> => {
    if (engine) return engine;
    if (typeof source !== "function") return source;
    loading ??= source().then((loaded) => {
      if (loaded.info.location !== "device") throw new OcrEngineError("unavailable", { engine: descriptor.id });
      engine = loaded;
      return loaded;
    }).finally(() => { loading = null; });
    return loading;
  };
  return {
    descriptor,
    available: async () => descriptor.location === "device",
    initialize: async () => { await load(); },
    async recognize(request) {
      const loaded = await load();
      const controller = new AbortController();
      const abort = () => controller.abort();
      request.signal?.addEventListener("abort", abort, { once: true });
      if (request.signal?.aborted) controller.abort();
      running.add(controller);
      try {
        return await loaded.recognize({ images: request.images, languages: request.languages, signal: controller.signal, ...(request.onEvent ? { onEvent: request.onEvent } : {}) });
      } finally {
        running.delete(controller);
        request.signal?.removeEventListener("abort", abort);
      }
    },
    cancel: async () => { for (const controller of running) controller.abort(); },
    shutdown: async () => {
      for (const controller of running) controller.abort();
      if (typeof source === "function") engine = null;
    },
    health: async () => ({ status: engine ? "ready" : "uninitialized" }),
  };
}
