// QA (D2): two documents at once on the same engine / orchestrator: no cross-talk, clean refusal or queueing, independent cancellation.
import { OcrEngineError } from "@billie/finance-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OcrOrchestrator } from "../../src/services/ocr/orchestrator/orchestrator";
import type { TestWorker } from "../ocrOnnx/inProcessWorker";
import { deferred, makeEngine, png, timerLedger, workerDeps } from "./ppocrHarness";

const workers: TestWorker[] = [];
const ledger = timerLedger();
beforeEach(() => { workers.length = 0; ledger.install(); });
afterEach(() => { ledger.restore(); });

/** The decoded frame's width encodes the page (600 + marker), so a page result that lands in the wrong document is visible. */
const sizedDecode = (log: number[] = [], gate?: (marker: number) => Promise<void> | undefined) => async (bytes: Uint8Array) => {
  const marker = bytes[3];
  log.push(marker);
  await gate?.(marker);
  return { rgba: new Uint8Array((600 + marker) * 400 * 4).fill(255), width: 600 + marker, height: 400 };
};
const doc = (pages: number[], extra: object = {}) => ({ images: pages.map(png), languages: ["en"], documentType: "statement" as const, ...extra });

describe("two documents at once on one PP-OCR engine", () => {
  it("both complete, in order, with their own pages only", async () => {
    const log: number[] = [];
    const engine = makeEngine(workers, workerDeps({ decode: sizedDecode(log) }));
    const [a, b] = await Promise.all([engine.recognize(doc([11, 12, 13])), engine.recognize(doc([21, 22]))]);
    expect(a.pages.map((p) => [p.page, p.width])).toEqual([[11, 611], [12, 612], [13, 613]]);
    expect(b.pages.map((p) => [p.page, p.width])).toEqual([[21, 621], [22, 622]]);
    expect(log).toEqual([11, 12, 13, 21, 22]); // never interleaved in the Worker
    expect(workers).toHaveLength(1);
    await engine.shutdown();
  });

  it("cancelling the running document does not cancel the queued one, and the late page of the first never reaches the second", async () => {
    const hold = deferred();
    const engine = makeEngine(workers, workerDeps({ decode: sizedDecode([], (m) => (m === 11 ? hold.promise : undefined)) }));
    const first = new AbortController();
    const a = engine.recognize(doc([11, 12], { signal: first.signal }));
    const b = engine.recognize(doc([21, 22]));
    await vi.waitFor(() => expect(workers[0]?.received.some((m) => m.type === "page")).toBe(true));
    first.abort();
    hold.resolve(); // the first page "finishes" after the Worker was terminated
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.pages).toEqual([]);
    expect(ra.errors.map((e) => [e.page, e.code])).toEqual([[11, "cancelled"], [12, "cancelled"]]);
    expect(rb.errors).toEqual([]);
    expect(rb.pages.map((p) => [p.page, p.width])).toEqual([[21, 621], [22, 622]]);
    expect(workers).toHaveLength(2);
    await engine.shutdown();
  });

  it("cancelling the queued document leaves the running one alone", async () => {
    const hold = deferred();
    const engine = makeEngine(workers, workerDeps({ decode: sizedDecode([], (m) => (m === 11 ? hold.promise : undefined)) }));
    const second = new AbortController();
    const a = engine.recognize(doc([11, 12]));
    const sent = vi.fn();
    const b = engine.recognize(doc([21, 22], { signal: second.signal, onEvent: sent }));
    await vi.waitFor(() => expect(workers[0]?.received.some((m) => m.type === "page")).toBe(true));
    second.abort();
    hold.resolve();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.errors).toEqual([]);
    expect(ra.pages.map((p) => p.page)).toEqual([11, 12]);
    expect(rb.pages).toEqual([]);
    expect(rb.errors.every((e) => e.code === "cancelled")).toBe(true);
    expect(workers[0].received.filter((m) => m.type === "page")).toHaveLength(2); // nothing of the cancelled document was sent
    expect(workers[0].terminated).toBe(false);
    await engine.shutdown();
  });

  it("engine.cancel() stops the running document; a document queued behind it still runs", async () => {
    const hold = deferred();
    const engine = makeEngine(workers, workerDeps({ decode: sizedDecode([], (m) => (m === 11 ? hold.promise : undefined)) }));
    const a = engine.recognize(doc([11]));
    const b = engine.recognize(doc([21]));
    await vi.waitFor(() => expect(workers[0]?.received.some((m) => m.type === "page")).toBe(true));
    await engine.cancel!();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.errors.map((e) => e.code)).toEqual(["cancelled"]);
    expect(rb.errors).toEqual([]);
    expect(rb.pages[0].width).toBe(621);
    hold.resolve();
    await engine.shutdown();
  });
});

describe("two documents at once on one orchestrator", () => {
  it("concurrency 2 on a one-at-a-time engine: both complete with their own pages", async () => {
    const log: number[] = [];
    const engine = makeEngine(workers, workerDeps({ decode: sizedDecode(log) }));
    const orchestrator = new OcrOrchestrator({ platform: "web", concurrency: 2 });
    orchestrator.register(engine);
    const [a, b] = await Promise.all([orchestrator.recognize(doc([11, 12])), orchestrator.recognize(doc([21, 22, 23]))]);
    expect(a.pages.map((p) => [p.page, p.width])).toEqual([[11, 611], [12, 612]]);
    expect(b.pages.map((p) => [p.page, p.width])).toEqual([[21, 621], [22, 622], [23, 623]]);
    expect(log.slice(0, 2)).toEqual([11, 12]);
    await orchestrator.shutdown();
  });

  it("concurrency 2: cancelling A mid-page does not cancel B, which is waiting for the engine", async () => {
    const hold = deferred();
    const engine = makeEngine(workers, workerDeps({ decode: sizedDecode([], (m) => (m === 11 ? hold.promise : undefined)) }));
    const orchestrator = new OcrOrchestrator({ platform: "web", concurrency: 2, cancelGraceMs: 200 });
    orchestrator.register(engine);
    const first = new AbortController();
    const a = orchestrator.recognize(doc([11, 12], { signal: first.signal })).catch((e: unknown) => e);
    const b = orchestrator.recognize(doc([21, 22]));
    await vi.waitFor(() => expect(workers[0]?.received.some((m) => m.type === "page")).toBe(true));
    first.abort();
    const ea = await a;
    expect((ea as OcrEngineError).code).toBe("cancelled");
    const rb = await b;
    expect(rb.errors).toEqual([]);
    expect(rb.pages.map((p) => [p.page, p.width])).toEqual([[21, 621], [22, 622]]);
    hold.resolve();
    await orchestrator.shutdown();
  });

  it("concurrency 2: cancelling B while it waits for the engine does not cancel A", async () => {
    const hold = deferred();
    const engine = makeEngine(workers, workerDeps({ decode: sizedDecode([], (m) => (m === 11 ? hold.promise : undefined)) }));
    const orchestrator = new OcrOrchestrator({ platform: "web", concurrency: 2, cancelGraceMs: 200 });
    orchestrator.register(engine);
    const second = new AbortController();
    const a = orchestrator.recognize(doc([11, 12]));
    const b = orchestrator.recognize(doc([21], { signal: second.signal })).catch((e: unknown) => e);
    await vi.waitFor(() => expect(workers[0]?.received.some((m) => m.type === "page")).toBe(true));
    second.abort();
    expect(((await b) as OcrEngineError).code).toBe("cancelled");
    hold.resolve();
    const ra = await a;
    expect(ra.errors).toEqual([]);
    expect(ra.pages.map((p) => p.page)).toEqual([11, 12]);
    expect(workers[0].terminated).toBe(false);
    await orchestrator.shutdown();
  });

  it("a full queue refuses the extra document with queue_full and leaves the running one alone", async () => {
    const hold = deferred();
    const engine = makeEngine(workers, workerDeps({ decode: sizedDecode([], (m) => (m === 11 ? hold.promise : undefined)) }));
    const orchestrator = new OcrOrchestrator({ platform: "web", concurrency: 1, queueLimit: 1 });
    orchestrator.register(engine);
    const a = orchestrator.recognize(doc([11]));
    await vi.waitFor(() => expect(orchestrator.queueDepth.running).toBe(1));
    const b = orchestrator.recognize(doc([21]));
    const c = await orchestrator.recognize(doc([31])).catch((e: unknown) => e);
    expect((c as OcrEngineError).code).toBe("queue_full");
    hold.resolve();
    expect((await a).pages[0].width).toBe(611);
    expect((await b).pages[0].width).toBe(621);
    await orchestrator.shutdown();
  });

  it("same request object twice at once: independent results, input bytes untouched", async () => {
    const engine = makeEngine(workers, workerDeps({ decode: sizedDecode() }));
    const orchestrator = new OcrOrchestrator({ platform: "web", concurrency: 2 });
    orchestrator.register(engine);
    const request = doc([11, 12]);
    const before = request.images.map((i) => [...i.bytes]);
    const [a, b] = await Promise.all([orchestrator.recognize(request), orchestrator.recognize(request)]);
    expect(a.pages.map((p) => p.width)).toEqual([611, 612]);
    expect(b.pages.map((p) => p.width)).toEqual([611, 612]);
    expect(request.images.map((i) => [...i.bytes])).toEqual(before);
    expect(request.images.every((i) => i.bytes.buffer.byteLength > 0)).toBe(true);
    await orchestrator.shutdown();
  });
});
