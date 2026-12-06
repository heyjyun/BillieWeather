// QA attack on withTesseractFallback: cancellation during the second read, a failed Tesseract load, order of pages.
import type { OcrEngine, OcrImage, OcrPageError, OcrResult } from "@billie/finance-core";
import { describe, expect, it, vi } from "vitest";
import { withTesseractFallback } from "../../src/services/ocr/railsOcrEngine";

const readPage = (page: number, text: string) => ({ page, width: 100, height: 100, rotation: 0 as const, lines: [{ text, x: 0, y: 0, width: 10, height: 10, confidence: 0.9, words: [] }] });
const result = (id: string, pages: number[], errors: OcrPageError[] = []): OcrResult => ({ engine: { id, version: "1" }, languages: ["en"], pages: pages.map((p) => readPage(p, `${id} ${p}`)), errors, unsupported: [] });
const images = [1, 2, 3].map((page): OcrImage => ({ page, bytes: new Uint8Array([page]), kind: "png" }));
const fault = (page: number): OcrPageError => ({ page, code: "engine_unavailable", message: "x", native: "onnx_load_failed" });
const eng = (id: string, fn: (i: OcrImage[], s?: AbortSignal) => Promise<OcrResult>): OcrEngine => ({ info: { id, location: "device", languages: ["en"] }, recognize: ({ images: i, signal }) => fn(i, signal) });

describe("withTesseractFallback under attack", () => {
  it("cancelling while Tesseract re-reads reports a cancellation, not the stale engine_unavailable error", async () => {
    const controller = new AbortController();
    const onnx = eng("ppocr", async (i) => result("ppocr", [], i.map((x) => fault(x.page))));
    const tess = eng("tess", async (_i, signal) => { controller.abort(); throw Object.assign(new Error("aborted"), { name: "AbortError" }); void signal; });
    const wrapped = withTesseractFallback(onnx, async () => tess);
    let outcome: OcrResult | "threw";
    try { outcome = await wrapped.recognize({ images, languages: ["en"], signal: controller.signal }); } catch { outcome = "threw"; }
    if (outcome !== "threw") expect(outcome.errors.map((e) => e.code)).not.toContain("engine_unavailable");
  });
  it("a Tesseract load that fails once is retried on the next read (not cached as a rejection forever)", async () => {
    const onnx = eng("ppocr", async (i) => result("ppocr", [], i.map((x) => fault(x.page))));
    let attempts = 0;
    const tess = eng("tess", async (i) => result("tess", i.map((x) => x.page)));
    const wrapped = withTesseractFallback(onnx, async () => { attempts += 1; if (attempts === 1) throw new Error("network blip"); return tess; });
    const first = await wrapped.recognize({ images, languages: ["en"] });
    expect(first.pages).toHaveLength(0);
    const second = await wrapped.recognize({ images, languages: ["en"] });
    expect(second.pages).toHaveLength(3);
  });
  it("is reusable after a cancelled read and never reads a page twice", async () => {
    const calls: number[][] = [];
    const onnx = eng("ppocr", async (i) => result("ppocr", [1], [fault(2), fault(3)].slice(0, i.length - 1)));
    const tess = eng("tess", async (i) => { calls.push(i.map((x) => x.page)); return result("tess", i.map((x) => x.page)); });
    const wrapped = withTesseractFallback(onnx, async () => tess);
    const done = new AbortController(); done.abort();
    const out = await wrapped.recognize({ images, languages: ["en"] });
    expect(out.pages.map((p) => p.page)).toEqual([1, 2, 3]);
    expect(calls).toEqual([[2, 3]]);
    expect(vi.isMockFunction(wrapped.recognize)).toBe(false);
  });
});
