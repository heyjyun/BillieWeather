// Deterministic time and scriptable fake engines for the OCR orchestrator tests. Synthetic data only.
import { OcrEngineError, type OcrDocumentType, type OcrEngineFamily, type OcrEngineOutput, type OcrEngineV2, type OcrImage, type OcrPage, type OcrPlatform, type OcrRecognizeRequest } from "@billie/finance-core";
import type { Clock } from "../../src/services/ocr/orchestrator/clock";

/** Lets every pending promise chain run (macrotask boundary, several times). */
export async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

export class ManualClock implements Clock {
  private time = 0;
  private sequence = 0;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();

  now(): number { return this.time; }
  setTimeout(callback: () => void, ms: number): number {
    const id = ++this.sequence;
    this.timers.set(id, { at: this.time + Math.max(0, ms), callback });
    return id;
  }
  clearTimeout(handle: unknown): void { this.timers.delete(handle as number); }
  get pendingTimers(): number { return this.timers.size; }

  /** Moves time forward, firing due timers in order and letting promises settle in between. */
  async advance(ms: number): Promise<void> {
    const target = this.time + ms;
    for (;;) {
      await flush();
      const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.time = due[1].at;
      due[1].callback();
    }
    this.time = target;
    await flush();
  }
}

export const SECRET_TEXT = "ZXQ MERCHANT 4521 TOTAL 1,234.56";

export function page(number: number, text = SECRET_TEXT): OcrPage {
  return { page: number, width: 600, height: 800, rotation: 0, lines: [{ text, x: 10, y: 10 + number, width: 300, height: 20, confidence: 0.9, words: [] }] };
}

export function images(pages: number[]): OcrImage[] {
  return pages.map((number) => ({ page: number, bytes: new Uint8Array([number]), kind: "png" as const }));
}

export function request(pages: number[], extra: Partial<OcrRecognizeRequest> = {}): OcrRecognizeRequest {
  return { images: images(pages), languages: ["en", "zh-Hans", "zh-Hant"], documentType: "receipt", ...extra };
}

export function output(id: string, pages: number[], errors: OcrEngineOutput["errors"] = []): OcrEngineOutput {
  return { engine: { id, version: "test-1" }, languages: ["en"], pages: pages.map((number) => page(number)), errors, unsupported: [] };
}

export interface FakeContext {
  clock: ManualClock;
  call: number;
  signal: AbortSignal | undefined;
}

export type Behaviour = (request: OcrRecognizeRequest, context: FakeContext) => Promise<OcrEngineOutput>;

/** Reads every page it is asked for. */
export const readsAll = (id: string): Behaviour => async ({ images: input }) => output(id, input.map((image) => image.page));
/** Never answers, but stops when its signal is aborted. */
export const hangsButStops: Behaviour = (_request, { signal }) => new Promise((_, reject) => {
  signal?.addEventListener("abort", () => reject(Object.assign(new Error("stopped"), { name: "AbortError" })), { once: true });
});
/** Never answers and ignores cancellation. */
export const hangsForever: Behaviour = () => new Promise(() => undefined);
export const crashes: Behaviour = async () => { throw new OcrEngineError("crashed"); };
/** Answers after `ms` of (manual) time. */
export const slow = (id: string, ms: number): Behaviour => ({ images: input }, { clock }) =>
  new Promise((resolve) => clock.setTimeout(() => resolve(output(id, input.map((image) => image.page))), ms));

export interface FakeOptions {
  family?: OcrEngineFamily;
  platforms?: OcrPlatform[];
  languages?: string[];
  documentTypes?: OcrDocumentType[];
  maxConcurrency?: number;
  available?: boolean;
  /** "ok" (default), "hang" (never resolves), "throw", or a delay in ms. */
  init?: "ok" | "hang" | "throw" | number;
  /** Per call (1-based): falls back to the last behaviour given. */
  recognize?: Behaviour | Behaviour[];
}

export function fakeEngine(id: string, clock: ManualClock, options: FakeOptions = {}) {
  const calls = { available: 0, init: 0, recognize: [] as number[][], cancel: 0, shutdown: 0, health: 0 };
  const state = { inflight: 0, maxInflight: 0 };
  const behaviours = Array.isArray(options.recognize) ? options.recognize : [options.recognize ?? readsAll(id)];
  const engine: OcrEngineV2 = {
    descriptor: {
      id, version: "test-1", family: options.family ?? "custom", location: "device",
      platforms: options.platforms ?? ["macos", "windows", "linux", "web", "ios", "android"],
      languages: options.languages ?? ["en", "zh-Hans", "zh-Hant"],
      documentTypes: options.documentTypes ?? ["receipt", "account_screenshot", "statement", "generic"],
      maxConcurrency: options.maxConcurrency ?? 1,
    },
    async available() { calls.available += 1; return options.available ?? true; },
    initialize() {
      calls.init += 1;
      const init = options.init ?? "ok";
      if (init === "hang") return new Promise(() => undefined);
      if (init === "throw") return Promise.reject(new Error("model file /Users/someone/models/x.onnx missing"));
      if (typeof init === "number") return new Promise((resolve) => clock.setTimeout(resolve, init));
      return Promise.resolve();
    },
    async recognize(input) {
      calls.recognize.push(input.images.map((image) => image.page));
      const behaviour = behaviours[Math.min(calls.recognize.length, behaviours.length) - 1];
      state.inflight += 1;
      state.maxInflight = Math.max(state.maxInflight, state.inflight);
      try {
        return await behaviour(input, { clock, call: calls.recognize.length, signal: input.signal });
      } finally {
        state.inflight -= 1;
      }
    },
    async cancel() { calls.cancel += 1; },
    async shutdown() { calls.shutdown += 1; },
    async health() { calls.health += 1; return { status: "ready" }; },
  };
  return { engine, calls, state };
}
