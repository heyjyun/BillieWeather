// The OCR orchestrator (docs/architecture/ocr/OCR_ARCHITECTURE.md §3).
//
// Registers OcrEngineV2 engines, picks the ones that fit the platform, document type and
// languages, runs one document at a time through a bounded queue, enforces separate
// initialisation and recognition deadlines, falls back page by page, keeps a circuit breaker
// per engine, acknowledges cancellation at once, and records local statistics. It enforces the
// document-size policy before any engine sees a page, and holds back an engine that is not
// answering (Apple Vision preparing its models) without touching its circuit breaker.
// It never looks at recognised text: only page numbers, error codes, timings and descriptors.
import {
  checkOcrImage, checkOcrPageCount, OCR_DOCUMENT_POLICY, OCR_ENGINE_ID, OCR_FALLBACK_PAGE_CODES, OcrEngineError, parseOcrResult, toOcrEngineError, unifyOcrResults,
  type OcrDocumentPolicy,
  type OcrAttemptOutcome, type OcrDocumentType, type OcrEvent, type OcrEngineAttempt, type OcrEngineContribution, type OcrEngineDescriptor, type OcrEngineErrorCode,
  type OcrEngineHealth, type OcrEngineOutput, type OcrEngineV2, type OcrImage, type OcrPageError, type OcrPlatform, type OcrRecognizeRequest, type UnifiedOcrResult,
} from "@billie/finance-core";

import { CircuitBreaker, DEFAULT_BREAKER, type BreakerOptions, type BreakerState } from "./breaker";
import { systemClock, type Clock } from "./clock";
import { Gate } from "./gate";
import type { OcrStats } from "./stats";

export interface OcrDeadlines {
  initMs: number;
  /** Recognition deadline = recognizeBaseMs + recognizePerPageMs × pages. */
  recognizeBaseMs: number;
  recognizePerPageMs: number;
}

export const DEFAULT_DEADLINES: OcrDeadlines = { initMs: 30_000, recognizeBaseMs: 60_000, recognizePerPageMs: 60_000 };

export interface OcrRegistrationOptions {
  /** Lower runs first. Default 100; equal priorities keep registration order. */
  priority?: number;
  deadlines?: Partial<OcrDeadlines>;
  /**
   * How long the engine is passed over after it was seen not answering (models still preparing,
   * busy, unavailable). Doubles while it persists, up to 10 minutes; reset by a normal answer.
   * Default 60 s. Holding is not a fault: the circuit breaker is not touched.
   */
  unavailableHoldMs?: number;
  /**
   * Standby for another engine id: used only when that engine did not answer in this request
   * (held, skipped, failed or timed out), never as a page fallback after it answered. For
   * Tesseract next to a Vision adapter that already embeds Tesseract as its page fallback.
   */
  standbyFor?: string;
  /** Priority for particular document types (e.g. Vision first for receipts, ONNX first for statements). */
  priorityFor?: Partial<Record<OcrDocumentType, number>>;
  /** Tried only after every other engine, whatever the language coverage (Tesseract). */
  lastResort?: boolean;
  /** Never selected when the request includes one of these languages (prefix match: "ja" covers "ja-JP"). */
  notForLanguages?: readonly string[];
}

export interface OcrOrchestratorOptions {
  platform: OcrPlatform;
  clock?: Clock;
  /** Recognitions running at once. Default 1. */
  concurrency?: number;
  /** Jobs allowed to wait. Default 8; more are refused with queue_full. */
  queueLimit?: number;
  /** How long a cancelled or timed-out engine may take to stop before it is shut down. Default 2 s. */
  cancelGraceMs?: number;
  breaker?: Partial<BreakerOptions>;
  stats?: OcrStats | null;
  /** Capability controls: is this engine family switched on? Default: all. */
  allowEngine?: (descriptor: OcrEngineDescriptor) => boolean;
  /** Capability controls: is the workflow for this document type switched on? Default: all. */
  allowDocumentType?: (documentType: OcrDocumentType) => boolean;
  /** Size policy enforced before any engine sees a page. Default OCR_DOCUMENT_POLICY. */
  policy?: OcrDocumentPolicy;
  /** Upper bound on an engine's health() answer before an attempt. Default 250 ms. */
  healthTimeoutMs?: number;
}

export type OcrEngineLifecycle = "idle" | "initializing" | "ready";

export interface OcrEngineStatus {
  descriptor: OcrEngineDescriptor;
  priority: number;
  lifecycle: OcrEngineLifecycle;
  breaker: BreakerState;
  retryAfterMs: number;
  consecutiveFailures: number;
  available: boolean | null;
  lastError: OcrEngineErrorCode | null;
  running: number;
  /** Milliseconds the engine is still passed over because it was not answering (0 when it is not held). */
  heldForMs: number;
}

interface Entry {
  engine: OcrEngineV2;
  descriptor: OcrEngineDescriptor;
  priority: number;
  order: number;
  deadlines: OcrDeadlines;
  breaker: CircuitBreaker;
  gate: Gate;
  lifecycle: OcrEngineLifecycle;
  init: Promise<void> | null;
  available: boolean | null;
  lastError: OcrEngineErrorCode | null;
  /** Bumped by every forced shutdown, so a late initialisation result is ignored. */
  generation: number;
  holdMs: number;
  nextHoldMs: number;
  heldUntil: number;
  standbyFor: string | null;
  priorityFor: Partial<Record<OcrDocumentType, number>>;
  lastResort: boolean;
  notForLanguages: readonly string[];
}

const MAX_HOLD_MS = 600_000;

type Raced<T> = { kind: "value"; value: T } | { kind: "error"; error: unknown } | { kind: "timeout" } | { kind: "aborted" };

interface AttemptRun {
  output?: OcrEngineOutput;
  error?: OcrEngineError;
  /** The engine did not stop within the grace period after a cancel or deadline. */
  stuck?: boolean;
  initMs: number;
  initRan: boolean;
  recognizeMs: number;
}

const WARNING = /^[a-z0-9_.:+-]{1,64}$/;
/** Engine versions are code-defined strings such as "tesseract.js 7.0.0 (tesseract-core 7.0.0, 4.0.0_best_int models)". */
const VERSION = /^[A-Za-z0-9 ._()+,:-]{1,100}$/;

/**
 * Delivers progress events built here from ids and numbers only (never anything an engine returned
 * as text), stops after the caller has gone, and never lets a throwing callback affect recognition.
 */
function eventSink(onEvent: OcrRecognizeRequest["onEvent"], signal: AbortSignal): (event: OcrEvent) => void {
  return (event) => {
    if (!onEvent || signal.aborted) return;
    try {
      onEvent(event);
    } catch {
      // The UI's problem, not the recognition's.
    }
  };
}

export class OcrOrchestrator {
  readonly platform: OcrPlatform;
  private readonly clock: Clock;
  private readonly queue: Gate;
  private readonly cancelGraceMs: number;
  private readonly breakerOptions: BreakerOptions;
  private readonly stats: OcrStats | null;
  private readonly allowEngine: (descriptor: OcrEngineDescriptor) => boolean;
  private readonly allowDocumentType: (documentType: OcrDocumentType) => boolean;
  private readonly policy: OcrDocumentPolicy;
  private readonly healthTimeoutMs: number;
  private readonly entries: Entry[] = [];
  private readonly jobs = new Set<AbortController>();
  private registrations = 0;
  private closed = false;

  constructor(options: OcrOrchestratorOptions) {
    this.platform = options.platform;
    this.clock = options.clock ?? systemClock;
    this.queue = new Gate(Math.max(1, options.concurrency ?? 1), Math.max(0, options.queueLimit ?? 8));
    this.cancelGraceMs = options.cancelGraceMs ?? 2_000;
    this.breakerOptions = { ...DEFAULT_BREAKER, ...options.breaker };
    this.stats = options.stats ?? null;
    this.allowEngine = options.allowEngine ?? (() => true);
    this.allowDocumentType = options.allowDocumentType ?? (() => true);
    this.policy = options.policy ?? OCR_DOCUMENT_POLICY;
    this.healthTimeoutMs = options.healthTimeoutMs ?? 250;
  }

  // ----------------------------------------------------------------------------- registry

  register(engine: OcrEngineV2, options: OcrRegistrationOptions = {}): void {
    const descriptor = engine.descriptor;
    if (this.closed) throw new Error("The OCR orchestrator is shut down.");
    if (descriptor.location !== "device") throw new Error("Only on-device OCR engines can be registered.");
    if (!OCR_ENGINE_ID.test(descriptor.id)) throw new Error("OCR engine ids are short lowercase names.");
    if (this.entries.some((entry) => entry.descriptor.id === descriptor.id)) throw new Error(`OCR engine ${descriptor.id} is already registered.`);
    this.entries.push({
      engine, descriptor, priority: options.priority ?? 100, order: this.registrations++,
      deadlines: { ...DEFAULT_DEADLINES, ...options.deadlines },
      breaker: new CircuitBreaker(this.clock, this.breakerOptions),
      gate: new Gate(Math.max(1, descriptor.maxConcurrency ?? 1), Number.POSITIVE_INFINITY, descriptor.id),
      lifecycle: "idle", init: null, available: null, lastError: null, generation: 0,
      holdMs: options.unavailableHoldMs ?? 60_000, nextHoldMs: options.unavailableHoldMs ?? 60_000, heldUntil: 0, standbyFor: options.standbyFor ?? null,
      priorityFor: options.priorityFor ?? {}, lastResort: options.lastResort ?? false, notForLanguages: options.notForLanguages ?? [],
    });
    this.entries.sort((a, b) => a.priority - b.priority || a.order - b.order);
  }

  async unregister(id: string): Promise<void> {
    const index = this.entries.findIndex((entry) => entry.descriptor.id === id);
    if (index < 0) return;
    const [entry] = this.entries.splice(index, 1);
    entry.gate.close();
    await this.forceShutdown(entry);
  }

  /** Engines that could serve some request on this platform under the capability controls, in priority order. */
  engines(): OcrEngineDescriptor[] {
    return this.entries.filter((entry) => this.usable(entry.descriptor)).map((entry) => entry.descriptor);
  }

  status(): OcrEngineStatus[] {
    return this.entries.map((entry) => ({
      descriptor: entry.descriptor, priority: entry.priority, lifecycle: entry.lifecycle, breaker: entry.breaker.state,
      retryAfterMs: entry.breaker.retryAfterMs, consecutiveFailures: entry.breaker.consecutiveFailures,
      available: entry.available, lastError: entry.lastError, running: entry.gate.running, heldForMs: Math.max(0, entry.heldUntil - this.clock.now()),
    }));
  }

  /** Each engine's own health report, bounded by the cancel grace so a hung engine cannot block it. */
  async health(): Promise<Record<string, OcrEngineHealth>> {
    const reports = await Promise.all(this.entries.map(async (entry) => {
      const raced = await this.race(Promise.resolve().then(() => entry.engine.health()), this.cancelGraceMs);
      const report: OcrEngineHealth = raced.kind === "value" ? raced.value : { status: "unavailable", reason: raced.kind === "timeout" ? "health_timeout" : "health_failed" };
      return [entry.descriptor.id, report] as const;
    }));
    return Object.fromEntries(reports);
  }

  get queueDepth(): { running: number; waiting: number } {
    return { running: this.queue.running, waiting: this.queue.queued };
  }

  // ----------------------------------------------------------------------------- recognition

  /**
   * Reads a document. Resolves with a (possibly partial) unified result when at least one engine
   * answered; rejects with an OcrEngineError otherwise. Cancelling the request's signal rejects at
   * once with an AbortError while the engine is stopped in the background.
   */
  recognize(request: OcrRecognizeRequest): Promise<UnifiedOcrResult> {
    const caller = request.signal;
    if (caller?.aborted) return Promise.reject(new OcrEngineError("cancelled"));
    const controller = new AbortController();
    this.jobs.add(controller);
    const forward = () => controller.abort();
    caller?.addEventListener("abort", forward, { once: true });
    const job = this.run(request, controller.signal).finally(() => {
      this.jobs.delete(controller);
      caller?.removeEventListener("abort", forward);
    });
    if (!caller) return job;
    return new Promise<UnifiedOcrResult>((resolve, reject) => {
      const acknowledge = () => reject(new OcrEngineError("cancelled"));
      caller.addEventListener("abort", acknowledge, { once: true });
      job.then(
        (value) => { caller.removeEventListener("abort", acknowledge); resolve(value); },
        (error: unknown) => { caller.removeEventListener("abort", acknowledge); reject(error); },
      );
    });
  }

  /** Refuses new work, stops running work and shuts every engine down. */
  async shutdown(): Promise<void> {
    this.closed = true;
    this.queue.close();
    for (const job of this.jobs) job.abort();
    await Promise.all(this.entries.map((entry) => this.forceShutdown(entry)));
  }

  private usable(descriptor: OcrEngineDescriptor): boolean {
    return this.allowEngine(descriptor) && descriptor.platforms.includes(this.platform);
  }

  private stopped(): OcrEngineError {
    return new OcrEngineError(this.closed ? "shutdown" : "cancelled");
  }

  private async run(request: OcrRecognizeRequest, signal: AbortSignal): Promise<UnifiedOcrResult> {
    const started = this.clock.now();
    const pages = request.images.map((image) => image.page);
    if (pages.length === 0 || pages.some((page) => !Number.isInteger(page) || page < 0) || new Set(pages).size !== pages.length) throw new OcrEngineError("invalid_input");
    if (this.closed) throw new OcrEngineError("shutdown");
    if (!this.allowDocumentType(request.documentType)) throw new OcrEngineError("disabled");
    // Size policy, before anything is decoded: too many pages refuses the document; an oversized
    // image is reported as that page's error and never reaches an engine.
    if (checkOcrPageCount(pages.length, request.documentType, this.policy)) throw new OcrEngineError("too_large");
    const refused: OcrPageError[] = request.images.filter((image) => checkOcrImage(image.bytes, this.policy) !== null)
      .map((image) => ({ page: image.page, code: "too_large", message: "The image is too large to read." }));

    const release = await this.queue.acquire(signal).catch((error: OcrEngineError) => { throw error.code === "cancelled" ? this.stopped() : error; });
    const queuedMs = this.clock.now() - started;
    try {
      return await this.read(request, pages, refused, signal, started, queuedMs);
    } finally {
      release();
    }
  }

  private async select(request: OcrRecognizeRequest, attempts: OcrEngineAttempt[], pages: number[]): Promise<Array<{ entry: Entry; missing: string[] }>> {
    const candidates: Array<{ entry: Entry; missing: string[] }> = [];
    let blockedByFlags = 0;
    for (const entry of this.entries) {
      const { descriptor } = entry;
      if (!descriptor.platforms.includes(this.platform)) continue;
      if (!this.allowEngine(descriptor)) { blockedByFlags += 1; continue; }
      if (request.documentType !== "generic" && !descriptor.documentTypes.includes(request.documentType) && !descriptor.documentTypes.includes("generic")) continue;
      const missing = request.languages.filter((language) => !descriptor.languages.includes(language));
      if (request.languages.length > 0 && missing.length === request.languages.length) continue;
      if (request.languages.some((language) => entry.notForLanguages.some((excluded) => language === excluded || language.startsWith(`${excluded}-`)))) continue;
      if (!(await this.isAvailable(entry))) {
        attempts.push(this.attemptRecord(entry, "skipped", pages, [], 0, 0, "unavailable"));
        continue;
      }
      candidates.push({ entry, missing });
    }
    // Last-resort engines last; then full language coverage first; then the priority for this document type.
    const priority = (entry: Entry) => entry.priorityFor[request.documentType] ?? entry.priority;
    candidates.sort((a, b) => Number(a.entry.lastResort) - Number(b.entry.lastResort) || Number(a.missing.length > 0) - Number(b.missing.length > 0)
      || priority(a.entry) - priority(b.entry) || a.entry.order - b.entry.order);
    if (candidates.length === 0 && !attempts.length) throw new OcrEngineError(blockedByFlags > 0 ? "disabled" : "no_engine");
    return candidates;
  }

  private async read(request: OcrRecognizeRequest, requested: number[], refused: OcrPageError[], signal: AbortSignal, started: number, queuedMs: number): Promise<UnifiedOcrResult> {
    const attempts: OcrEngineAttempt[] = [];
    const fail = (error: OcrEngineError): never => {
      error.attempts = attempts;
      throw error;
    };
    let candidates: Array<{ entry: Entry; missing: string[] }>;
    try {
      candidates = await this.select(request, attempts, requested);
    } catch (error) {
      return fail(error as OcrEngineError);
    }
    const warnings = new Set<string>();
    const contributions: OcrEngineContribution[] = [];
    const retryable = new Map<number, OcrPageError>(); // pages another engine may still read
    const final: OcrPageError[] = [...refused]; // pages whose problem is the input itself
    let pending = requested.filter((page) => !refused.some((error) => error.page === page));
    if (pending.length === 0) {
      // Nothing an engine may read: report the pages, as an engine would have.
      return unifyOcrResults([], { requestedPages: requested, attempts, durationMs: this.clock.now() - started, queuedMs, errors: final });
    }
    const answeredBy = new Set<string>(); // engines that answered normally in this request
    const provisional = new Map<number, OcrEngineContribution>(); // readings the engine itself does not trust, kept unless another engine reads the page
    let ran = 0;
    let answered = false;
    let lastError: OcrEngineError | null = null;
    let soonestRetry = Number.POSITIVE_INFINITY;
    let usedFallback = false;
    let passedOver = false; // a preferred engine was held, unhealthy or cooling down: what runs next is a fallback
    const emit = eventSink(request.onEvent, signal);

    for (const { entry, missing } of candidates) {
      if (pending.length === 0) break;
      if (signal.aborted) return fail(this.stopped());
      if (entry.standbyFor && answeredBy.has(entry.standbyFor)) continue; // its primary answered; it is not a page fallback
      if (this.clock.now() < entry.heldUntil || !(await this.healthy(entry))) {
        passedOver = true;
        attempts.push(this.attemptRecord(entry, "skipped", pending, [], 0, 0, "unavailable"));
        continue;
      }
      if (!entry.breaker.tryAcquire()) {
        soonestRetry = Math.min(soonestRetry, entry.breaker.retryAfterMs);
        passedOver = true;
        attempts.push(this.attemptRecord(entry, "skipped", pending, [], 0, 0, "circuit_open"));
        continue;
      }
      ran += 1;
      if (ran > 1 || passedOver) {
        emit({ type: "fallback" });
        usedFallback = true;
      }
      passedOver = false;
      const version = entry.descriptor.version;
      emit({ type: "engine", id: entry.descriptor.id, ...(version !== "unknown" && VERSION.test(version) ? { version } : {}) });
      if (missing.length > 0) for (const language of missing) warnings.add(`language_unsupported:${language}`);
      const images = request.images.filter((image) => pending.includes(image.page));
      const run = await this.attempt(entry, images, request, signal, emit, requested.length);
      const key = { engine: entry.descriptor.id, documentType: request.documentType, languages: request.languages };

      if (run.error) {
        const error = run.error;
        entry.lastError = error.code;
        if (error.code === "unavailable") {
          // Not a fault: the engine says it cannot answer now (e.g. models still preparing). Pass it over for a while.
          this.hold(entry);
          entry.breaker.neutral();
          attempts.push(this.attemptRecord(entry, "skipped", pending, [], run.initMs, run.recognizeMs, "unavailable"));
          if (signal.aborted) return fail(this.stopped());
          lastError = error;
          continue;
        }
        const outcome: OcrAttemptOutcome = error.code === "cancelled" || error.code === "shutdown" ? "cancelled"
          : error.code === "init_timeout" || error.code === "recognize_timeout" ? "timeout"
          : error.code === "invalid_input" ? "input_rejected" : "failed";
        if (run.stuck) entry.breaker.failure();
        else if (outcome === "cancelled" || outcome === "input_rejected") entry.breaker.neutral();
        else entry.breaker.failure();
        this.stats?.record(key, run.stuck && outcome !== "timeout" ? "failed" : outcome, { latencyMs: run.recognizeMs, ...(run.initRan ? { initMs: run.initMs } : {}), pages: 0 });
        attempts.push(this.attemptRecord(entry, outcome, pending, [], run.initMs, run.recognizeMs, run.stuck && outcome === "cancelled" ? "cancel_timeout" : error.code, error.phase));
        if (outcome === "cancelled" || signal.aborted) return fail(this.stopped());
        lastError = error;
        continue;
      }

      answered = true;
      entry.lastError = null;
      const output = parseOcrResult(run.output);
      const asked = new Set(images.map((image) => image.page));
      const seen = new Set<number>();
      const readPages = output.pages.filter((page) => {
        if (!asked.has(page.page) || seen.has(page.page)) return false; // pages nobody asked for, or duplicates
        seen.add(page.page);
        return true;
      });
      const next: number[] = [];
      const distrusted = new Set((Array.isArray(run.output?.reread) ? run.output.reread : []).filter((page) => seen.has(page)));
      for (const page of pending) {
        if (distrusted.has(page)) {
          // Read, but the engine asks for a second reading: keep this one in reserve and let the next engine try.
          retryable.delete(page);
          if (!provisional.has(page)) provisional.set(page, { result: { ...output, pages: readPages.filter((item) => item.page === page) }, readingOrder: entry.descriptor.readingOrder ?? "geometric" });
          next.push(page);
          continue;
        }
        if (seen.has(page)) { retryable.delete(page); provisional.delete(page); continue; }
        const reported = output.errors.find((error) => error.page === page) ?? output.errors.find((error) => error.page === null);
        const error: OcrPageError = reported ? { page, code: reported.code, message: reported.message } : { page, code: "recognition_failed", message: "Text recognition failed." };
        if (OCR_FALLBACK_PAGE_CODES.includes(error.code)) {
          retryable.set(page, error);
          next.push(page);
        } else {
          retryable.delete(page);
          final.push(error);
        }
      }
      // Not answering, though it returned: every page refused as engine_unavailable, or (an adapter with an
      // embedded fallback) the whole document was read by another engine. Neither is a fault.
      const reader = output.engine.id;
      const switched = reader !== entry.descriptor.id && OCR_ENGINE_ID.test(reader) && readPages.length === images.length;
      const refusedAll = readPages.length === 0 && images.every((image) => output.errors.some((error) => (error.page === image.page || error.page === null) && error.code === "engine_unavailable"));
      const verdict = run.output?.health;
      if (verdict === "fault") {
        // The engine hung or crashed inside a result: a fault for the breaker; its failed pages still go on.
        entry.lastError = "recognize_failed";
        entry.breaker.failure();
      } else if (switched || refusedAll || verdict === "unavailable") {
        this.hold(entry);
        entry.breaker.neutral();
      } else {
        entry.breaker.success();
        entry.nextHoldMs = entry.holdMs;
        answeredBy.add(entry.descriptor.id);
      }
      if (switched) {
        // Say so: the person sees the engine change instead of a silent downgrade (QA D-07).
        emit({ type: "fallback" });
        emit({ type: "engine", id: reader });
      }
      pending = next;
      contributions.push({ result: { ...output, pages: readPages.filter((item) => !distrusted.has(item.page)) }, readingOrder: entry.descriptor.readingOrder ?? "geometric" });
      for (const warning of run.output?.warnings ?? []) if (typeof warning === "string" && WARNING.test(warning)) warnings.add(warning);
      const outcome: OcrAttemptOutcome = readPages.length === images.length ? "success" : readPages.length > 0 ? "partial" : "failed";
      this.stats?.record(key, outcome, { latencyMs: run.recognizeMs, ...(run.initRan ? { initMs: run.initMs } : {}), pages: readPages.length });
      attempts.push({ ...this.attemptRecord(entry, outcome, images.map((image) => image.page), readPages.map((page) => page.page), run.initMs, run.recognizeMs),
        engine: { id: entry.descriptor.id, version: output.engine.version !== "unknown" ? output.engine.version : entry.descriptor.version } });
    }

    if (signal.aborted) return fail(this.stopped());
    if (!answered) {
      if (!lastError && Number.isFinite(soonestRetry)) return fail(new OcrEngineError("circuit_open", { retryAfterMs: soonestRetry }));
      return fail(lastError ?? new OcrEngineError(attempts.some((attempt) => attempt.code === "unavailable") ? "unavailable" : "no_engine"));
    }
    if (usedFallback) warnings.add("fallback_used");
    // No other engine read a distrusted page: its first reading is better than none, and is marked.
    for (const [page, contribution] of provisional) {
      if (!pending.includes(page)) continue;
      contributions.push(contribution);
      retryable.delete(page);
      warnings.add("unverified_reading");
    }
    const errors = [...final, ...retryable.values()].sort((a, b) => (a.page ?? 0) - (b.page ?? 0));
    return unifyOcrResults(contributions, { requestedPages: requested, attempts, durationMs: this.clock.now() - started, queuedMs, warnings: [...warnings], errors });
  }

  private attemptRecord(entry: Entry, outcome: OcrAttemptOutcome, requested: number[], read: number[], initMs: number, recognizeMs: number,
    code?: OcrEngineErrorCode, phase?: OcrEngineAttempt["phase"]): OcrEngineAttempt {
    return {
      engine: { id: entry.descriptor.id, version: entry.descriptor.version }, outcome, ...(code ? { code, phase: phase ?? new OcrEngineError(code).phase } : {}),
      pagesRequested: [...requested], pagesRead: read, initMs: Math.round(initMs), recognizeMs: Math.round(recognizeMs),
    };
  }

  /** Passes the engine over for its current hold, then doubles the hold for next time (up to 10 min). */
  private hold(entry: Entry): void {
    entry.heldUntil = this.clock.now() + entry.nextHoldMs;
    entry.nextHoldMs = Math.min(entry.nextHoldMs * 2, MAX_HOLD_MS);
  }

  /** The engine's own health report, bounded; only an explicit "unavailable" passes it over. */
  private async healthy(entry: Entry): Promise<boolean> {
    const raced = await this.race(Promise.resolve().then(() => entry.engine.health()), this.healthTimeoutMs);
    return !(raced.kind === "value" && raced.value?.status === "unavailable");
  }

  private async isAvailable(entry: Entry): Promise<boolean> {
    if (entry.available !== null) return entry.available;
    const raced = await this.race(Promise.resolve().then(() => entry.engine.available()), entry.deadlines.initMs);
    entry.available = raced.kind === "value" && raced.value === true;
    return entry.available;
  }

  // ----------------------------------------------------------------------------- one engine

  private async attempt(entry: Entry, images: OcrImage[], request: OcrRecognizeRequest, signal: AbortSignal, emit: (event: OcrEvent) => void, total: number): Promise<AttemptRun> {
    const id = entry.descriptor.id;
    let release: () => void;
    try {
      release = await entry.gate.acquire(signal);
    } catch (error) {
      return { error: error as OcrEngineError, initMs: 0, initRan: false, recognizeMs: 0 };
    }
    try {
      const initStarted = this.clock.now();
      const initRan = entry.lifecycle !== "ready";
      try {
        await this.ensureReady(entry, signal);
      } catch (error) {
        return { error: toOcrEngineError(error, id, "init"), initMs: this.clock.now() - initStarted, initRan, recognizeMs: 0 };
      }
      const initMs = this.clock.now() - initStarted;

      const controller = new AbortController();
      const started = this.clock.now();
      // Engines may report page progress; only a well-formed "page" event for a page of this request is passed on, rebuilt here.
      const pages = new Set(images.map((image) => image.page));
      const onEvent = (event: unknown) => {
        if (controller.signal.aborted || !event || typeof event !== "object") return;
        const { type, page } = event as { type?: unknown; page?: unknown };
        if (type === "page" && typeof page === "number" && pages.has(page)) emit({ type: "page", page, total });
      };
      const running = Promise.resolve().then(() => entry.engine.recognize({ images, languages: request.languages, documentType: request.documentType, signal: controller.signal, onEvent }));
      const deadline = entry.deadlines.recognizeBaseMs + entry.deadlines.recognizePerPageMs * images.length;
      const raced = await this.race(running, deadline, signal);
      const recognizeMs = this.clock.now() - started;
      if (raced.kind === "value") {
        if (!raced.value || typeof raced.value !== "object") return { error: new OcrEngineError("invalid_result", { engine: id }), initMs, initRan, recognizeMs };
        return { output: raced.value, initMs, initRan, recognizeMs };
      }
      if (raced.kind === "error") {
        if (signal.aborted) return { error: new OcrEngineError("cancelled", { engine: id }), initMs, initRan, recognizeMs };
        return { error: toOcrEngineError(raced.error, id, "recognize"), initMs, initRan, recognizeMs };
      }
      // Deadline or cancellation: stop the engine before the slot is given to anyone else.
      controller.abort();
      const stuck = !(await this.stop(entry, running));
      return { error: new OcrEngineError(raced.kind === "timeout" ? "recognize_timeout" : "cancelled", { engine: id }), stuck, initMs, initRan, recognizeMs };
    } finally {
      release();
    }
  }

  private async ensureReady(entry: Entry, signal: AbortSignal): Promise<void> {
    if (entry.lifecycle === "ready") return;
    if (!entry.init) {
      const id = entry.descriptor.id;
      const generation = entry.generation;
      const controller = new AbortController();
      entry.lifecycle = "initializing";
      const running = Promise.resolve().then(() => entry.engine.initialize(controller.signal));
      entry.init = (async () => {
        const raced = await this.race(running, entry.deadlines.initMs);
        if (generation !== entry.generation) throw new OcrEngineError("shutdown", { engine: id });
        entry.init = null;
        if (raced.kind === "value") {
          entry.lifecycle = "ready";
          return;
        }
        entry.lifecycle = "idle";
        if (raced.kind === "timeout") {
          controller.abort();
          void this.forceShutdown(entry);
          throw new OcrEngineError("init_timeout", { engine: id });
        }
        const error = toOcrEngineError(raced.kind === "error" ? raced.error : null, id, "init");
        throw error.code === "cancelled" ? new OcrEngineError("init_failed", { engine: id }) : error;
      })();
      entry.init.catch(() => undefined);
    }
    // A caller that gives up stops waiting; the shared initialisation continues under its own deadline.
    const raced = await this.race(entry.init, null, signal);
    if (raced.kind === "aborted") throw new OcrEngineError("cancelled", { engine: entry.descriptor.id });
    if (raced.kind === "error") throw raced.error;
  }

  /** Asks the engine to stop and waits for the grace period. False: it did not stop and was shut down. */
  private async stop(entry: Entry, running: Promise<unknown>): Promise<boolean> {
    if (entry.engine.cancel) void Promise.resolve().then(() => entry.engine.cancel!()).catch(() => undefined);
    const raced = await this.race(running, this.cancelGraceMs);
    if (raced.kind !== "timeout") return true;
    await this.forceShutdown(entry);
    return false;
  }

  private async forceShutdown(entry: Entry): Promise<void> {
    entry.generation += 1;
    entry.lifecycle = "idle";
    entry.init = null;
    await this.race(Promise.resolve().then(() => entry.engine.shutdown()), this.cancelGraceMs);
  }

  private race<T>(promise: Promise<T>, ms: number | null, signal?: AbortSignal): Promise<Raced<T>> {
    return new Promise((resolve) => {
      let done = false;
      let timer: unknown;
      const finish = (result: Raced<T>) => {
        if (done) return;
        done = true;
        if (timer !== undefined) this.clock.clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        resolve(result);
      };
      const abort = () => finish({ kind: "aborted" });
      if (ms !== null) timer = this.clock.setTimeout(() => finish({ kind: "timeout" }), ms);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      promise.then((value) => finish({ kind: "value", value }), (error: unknown) => finish({ kind: "error", error }));
    });
  }
}
