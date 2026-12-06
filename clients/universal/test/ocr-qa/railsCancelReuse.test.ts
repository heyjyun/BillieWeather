// QA (D2): the website reader's engine (PP-OCR behind withTesseractFallback) really aborted, then reused. No double, the real v1 engine + Worker handling.
import type { OcrEngine, OcrImage, OcrResult } from "@billie/finance-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ppocrV6SmallEngine } from "../../src/services/ocr/onnx/onnxEngine";
import { withTesseractFallback } from "../../src/services/ocr/railsOcrEngine";
import { readLocalDocument } from "../../src/services/ocr/readLocalDocument";
import { inProcessWorker, type TestWorker } from "../ocrOnnx/inProcessWorker";
import { deferred, png, timerLedger, white, workerDeps } from "./ppocrHarness";

const workers: TestWorker[] = [];
const ledger = timerLedger();
beforeEach(() => { workers.length = 0; ledger.install(); });
afterEach(() => { ledger.restore(); });

const onnx = (deps = workerDeps(), limits = {}) => ppocrV6SmallEngine({ assetBase: "/", documentUrl: "https://a.test/", limits, createWorker: () => { const w = inProcessWorker(deps); workers.push(w); return w; } });
const tessResult = (images: OcrImage[]): OcrResult => ({ engine: { id: "tesseract-js", version: "1" }, languages: ["en"], unsupported: [], errors: [],
  pages: images.map((i) => ({ page: i.page, width: 10, height: 10, rotation: 0 as const, lines: [{ text: `TESS ${i.page}`, x: 0, y: 0, width: 5, height: 1, confidence: 0.8, words: [] }] })) });
const tesseract = (): OcrEngine => ({ info: { id: "tesseract-js", location: "device", languages: ["en"] }, recognize: async ({ images }) => tessResult(images) });
const timed = <T,>(promise: Promise<T>, ms = 3_000) => Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("HANG")), ms))]);
const input = (pages: number[], extra: object = {}) => ({ images: pages.map(png), languages: ["en"], ...extra });

describe("website reader: really abort, then read again", () => {
  it("abort mid-page: every page cancelled (not an engine fault, Tesseract never loaded), then the next read succeeds on a new Worker", async () => {
    const started = deferred();
    let decodes = 0;
    const load = vi.fn(async () => tesseract());
    const reader = withTesseractFallback(onnx(workerDeps({ decode: async () => { decodes += 1; if (decodes === 1) { started.resolve(); return new Promise(() => undefined); } return white; } })), load);
    const controller = new AbortController();
    const running = reader.recognize(input([1, 2], { signal: controller.signal }));
    await started.promise;
    controller.abort();
    const result = await timed(running);
    expect(result.pages).toEqual([]);
    expect(result.errors.map((e) => [e.page, e.code])).toEqual([[1, "cancelled"], [2, "cancelled"]]);
    expect(load).not.toHaveBeenCalled();
    expect(workers[0].terminated).toBe(true);
    const next = await timed(reader.recognize(input([1, 2])));
    expect(next.errors).toEqual([]);
    expect(next.pages.map((p) => p.page)).toEqual([1, 2]);
    expect(load).not.toHaveBeenCalled();
    expect(workers).toHaveLength(2);
  });

  it("abort during the model load: cancelled pages, no Tesseract fallback, next read works", async () => {
    const hold = deferred();
    let runtimes = 0;
    const load = vi.fn(async () => tesseract());
    const reader = withTesseractFallback(onnx(workerDeps({ runtime: async () => { runtimes += 1; if (runtimes === 1) await hold.promise; return workerDeps().runtime(""); } })), load);
    const controller = new AbortController();
    const running = reader.recognize(input([1], { signal: controller.signal }));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    controller.abort();
    const result = await timed(running);
    expect(result.errors.map((e) => e.code)).toEqual(["cancelled"]);
    expect(load).not.toHaveBeenCalled();
    const next = await timed(reader.recognize(input([1])));
    expect(next.pages).toHaveLength(1);
    hold.resolve();
  });

  it("through readLocalDocument: an aborted image read is `cancelled`, then the next file reads", async () => {
    const started = deferred();
    let decodes = 0;
    const reader = withTesseractFallback(onnx(workerDeps({ decode: async () => { decodes += 1; if (decodes === 1) { started.resolve(); return new Promise(() => undefined); } return white; } })), async () => tesseract());
    const controller = new AbortController();
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0, 0, 0, 1, 0, 8, 6, 0, 0, 0]);
    const first = readLocalDocument(bytes, "a.png", async () => reader, 5, controller.signal);
    await started.promise;
    controller.abort();
    await expect(timed(first)).rejects.toMatchObject({ code: "cancelled" });
    const second = await timed(readLocalDocument(bytes, "b.png", async () => reader, 5));
    expect(second.lines.length).toBeGreaterThan(0);
    expect(second.engine).toBe("ppocr-v6-small");
  });

  it("the primary failed and Tesseract is still loading when the person cancels: the read ends at once instead of waiting for the load", async () => {
    const neverLoads = new Promise<OcrEngine>(() => undefined);
    const broken = workerDeps({ fetchAsset: async () => { throw new Error("404"); } });
    const reader = withTesseractFallback(onnx(broken), () => neverLoads);
    const controller = new AbortController();
    const running = reader.recognize(input([1], { signal: controller.signal })).then(() => "returned", () => "threw");
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 30)); // the failed primary has handed over to the (stuck) Tesseract load
    controller.abort();
    expect(await timed(running, 500)).toMatch(/^(returned|threw)$/);
  });

  it("a Tesseract load that a cancel stopped waiting for is kept: the next read reuses it (one load), and a load that fails after the cancel is retried", async () => {
    let loads = 0;
    const slow = deferred<OcrEngine>();
    const broken = workerDeps({ fetchAsset: async () => { throw new Error("404"); } });
    const reader = withTesseractFallback(onnx(broken), () => { loads += 1; return loads === 1 ? slow.promise : Promise.resolve(tesseract()); });
    const controller = new AbortController();
    const first = reader.recognize(input([1], { signal: controller.signal })).then(() => "returned", () => "threw");
    await new Promise((resolve) => setTimeout(resolve, 30));
    controller.abort();
    await timed(first, 500);
    slow.resolve(tesseract());
    const second = await timed(reader.recognize(input([1])), 1000);
    expect(second.pages.map((p) => p.page)).toEqual([1]);
    expect(loads).toBe(1);

    let attempts = 0;
    const slowFail = deferred<OcrEngine>();
    const retry = withTesseractFallback(onnx(broken), () => { attempts += 1; return attempts === 1 ? slowFail.promise : Promise.resolve(tesseract()); });
    const c2 = new AbortController();
    const abandoned = retry.recognize(input([1], { signal: c2.signal })).then(() => "returned", () => "threw");
    await new Promise((resolve) => setTimeout(resolve, 30));
    c2.abort();
    await timed(abandoned, 500);
    slowFail.reject(new Error("network"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await timed(retry.recognize(input([1])), 1000)).pages).toHaveLength(1);
    expect(attempts).toBe(2);
  });
});
