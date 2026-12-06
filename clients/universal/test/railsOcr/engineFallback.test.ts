// The website reader's PP-OCRv6 engine falls back to Tesseract when PP-OCR itself fails after the manifest check
// (found by test/ocr/onnxBrowser.real.test.ts: a blocked model ended in the failure message). Stand-in engines only.
import type { OcrEngine, OcrImage, OcrPageError, OcrResult } from "@billie/finance-core";
import { describe, expect, it, vi } from "vitest";
import { selectRailsEngine, withTesseractFallback } from "../../src/services/ocr/railsOcrEngine";

const line = (text: string) => ({ text, x: 0, y: 0, width: 10, height: 10, confidence: 0.9, words: [] });
const readPage = (page: number, text: string) => ({ page, width: 100, height: 100, rotation: 0 as const, lines: [line(text)] });
const result = (id: string, pages: number[], errors: OcrPageError[] = [], text = id): OcrResult => ({ engine: { id, version: "1" }, languages: ["en"], pages: pages.map((p) => readPage(p, `${text} ${p}`)), errors, unsupported: [] });
const engine = (id: string, behave: (images: OcrImage[], signal?: AbortSignal) => Promise<OcrResult>): OcrEngine & { calls: number[][] } => {
  const calls: number[][] = [];
  return { info: { id, location: "device", languages: ["en"] }, calls, recognize: async ({ images, signal }) => { calls.push(images.map((i) => i.page)); return behave(images, signal); } };
};
const images = [1, 2, 3].map((page): OcrImage => ({ page, bytes: new Uint8Array([page]), kind: "png" }));
const input = { images, languages: ["en"] };
const fault = (page: number, native = "onnx_load_failed"): OcrPageError => ({ page, code: native === "onnx_load_failed" ? "engine_unavailable" : "recognition_failed", message: "x", native });

describe("PP-OCR with Tesseract behind it (website reader)", () => {
  it("a load failure on every page: Tesseract reads the whole document, loaded only then", async () => {
    const onnx = engine("ppocr-v6-small", async (i) => result("ppocr-v6-small", [], i.map((x) => fault(x.page))));
    const tesseract = engine("tesseract-js", async (i) => result("tesseract-js", i.map((x) => x.page)));
    const load = vi.fn(async () => tesseract);
    const wrapped = withTesseractFallback(onnx, load);
    expect(load).not.toHaveBeenCalled();
    const output = await wrapped.recognize(input);
    expect(output.errors).toEqual([]);
    expect(output.pages.map((p) => p.lines[0]!.text)).toEqual(["tesseract-js 1", "tesseract-js 2", "tesseract-js 3"]);
    expect(output.engine.id).toBe("tesseract-js");
    await wrapped.recognize(input);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("only the pages PP-OCR failed on are read again; the pages it read are kept, in order", async () => {
    const onnx = engine("ppocr-v6-small", async () => result("ppocr-v6-small", [1, 3], [fault(2, "onnx_timeout")]));
    const tesseract = engine("tesseract-js", async (i) => result("tesseract-js", i.map((x) => x.page)));
    const output = await withTesseractFallback(onnx, async () => tesseract).recognize(input);
    expect(tesseract.calls).toEqual([[2]]);
    expect(output.pages.map((p) => [p.page, p.lines[0]!.text]).sort()).toEqual([[1, "ppocr-v6-small 1"], [2, "tesseract-js 2"], [3, "ppocr-v6-small 3"]]);
    expect(output.errors).toEqual([]);
    expect(output.engine.id).toBe("ppocr-v6-small");
  });

  it("an engine that throws is the same as one that failed to start", async () => {
    const onnx = engine("ppocr-v6-small", async () => { throw new Error("worker exploded"); });
    const tesseract = engine("tesseract-js", async (i) => result("tesseract-js", i.map((x) => x.page)));
    const output = await withTesseractFallback(onnx, async () => tesseract).recognize(input);
    expect(output.pages).toHaveLength(3);
  });

  it("pages that are the problem (unreadable image, too large) or a cancellation are not retried", async () => {
    const errors: OcrPageError[] = [{ page: 1, code: "decode_failed", message: "x" }, { page: 2, code: "too_large", message: "x" }, { page: 3, code: "cancelled", message: "x" }];
    const onnx = engine("ppocr-v6-small", async () => result("ppocr-v6-small", [], errors));
    const tesseract = engine("tesseract-js", async (i) => result("tesseract-js", i.map((x) => x.page)));
    const load = vi.fn(async () => tesseract);
    const output = await withTesseractFallback(onnx, load).recognize(input);
    expect(output.errors.map((e) => e.code)).toEqual(["decode_failed", "too_large", "cancelled"]);
    expect(load).not.toHaveBeenCalled();
  });

  it("a signal aborted during the read is never followed by a second engine", async () => {
    const controller = new AbortController();
    const onnx = engine("ppocr-v6-small", async (i) => { controller.abort(); return result("ppocr-v6-small", [], i.map((x) => fault(x.page, "onnx_worker_stopped"))); });
    const load = vi.fn(async () => engine("tesseract-js", async () => result("tesseract-js", [1])));
    await withTesseractFallback(onnx, load).recognize({ ...input, signal: controller.signal });
    expect(load).not.toHaveBeenCalled();
    const throwing = engine("ppocr-v6-small", async () => { throw new Error("stopped"); });
    await expect(withTesseractFallback(throwing, load).recognize({ ...input, signal: controller.signal })).rejects.toThrow("stopped");
  });

  it("both engines failing reports PP-OCR's page errors, not a crash", async () => {
    const onnx = engine("ppocr-v6-small", async (i) => result("ppocr-v6-small", [], i.map((x) => fault(x.page))));
    const tesseract = engine("tesseract-js", async () => { throw new Error("no worker"); });
    const output = await withTesseractFallback(onnx, async () => tesseract).recognize(input);
    expect(output.pages).toEqual([]);
    expect(output.errors).toHaveLength(3);
  });

  it("selectRailsEngine hands out the wrapped engine for PP-OCR and the bare one for Tesseract", async () => {
    const onnx = engine("ppocr-v6-small", async (i) => result("ppocr-v6-small", [], i.map((x) => fault(x.page))));
    const tesseract = engine("tesseract-js", async (i) => result("tesseract-js", i.map((x) => x.page)));
    const chosen = await selectRailsEngine({ onnxModules: { m: async () => ({ ppocrAssetsInManifest: async () => true, ppocrV6SmallEngine: () => onnx }) }, assetBase: "/finance-ocr/", tesseract: async () => tesseract });
    expect(chosen.kind).toBe("onnx");
    expect((await chosen.engine.recognize(input)).errors).toEqual([]);
    expect(tesseract.calls).toEqual([[1, 2, 3]]);
    const only = await selectRailsEngine({ onnxModules: {}, assetBase: "/finance-ocr/", tesseract: async () => tesseract });
    expect(only.engine).toBe(tesseract);
  });
});
