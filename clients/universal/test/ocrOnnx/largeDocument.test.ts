// Large documents and Worker reuse (Stage F, Agent C): a 50-page statement (the policy's maximum) read by
// the PP-OCRv6 engine with the real Worker message handling in-process and scripted networks. The models
// are loaded once per Worker and reused across pages and documents; a cancellation in the middle of a
// document ends that Worker at once and the next document starts a fresh one; nothing is kept per page.
// Real-model memory over 50 pages is measured by tools/ocr-bench/bench/perf.py --soak (RESULTS.md §14).
import { OCR_DOCUMENT_POLICY, type OcrImage } from "@billie/finance-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PPOCR_MODEL_FILES } from "../../src/services/ocr/onnx/assetNames";
import { ppocrV6SmallEngineV2 } from "../../src/services/ocr/onnx/onnxEngine";
import type { OrtSessionLike } from "../../src/services/ocr/onnx/pipeline";
import type { OnnxWorkerDeps } from "../../src/services/ocr/onnx/workerCore";
import { inProcessWorker, type TestWorker } from "./inProcessWorker";

const CLASSES = 1 + 3 + 1;
const PAGES = OCR_DOCUMENT_POLICY.maxPages.statement;

function session(kind: string): OrtSessionLike {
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

const page = { rgba: new Uint8Array(400 * 560 * 4).fill(255), width: 400, height: 560 };
const workers: TestWorker[] = [];
const sessions: string[] = [];
const decoded: number[] = [];

function engine(decode: OnnxWorkerDeps["decode"] = async (bytes) => { decoded.push(bytes[3]); return page; }) {
  const deps: Omit<OnnxWorkerDeps, "post"> = {
    runtime: async () => ({ version: "test", tensor: (data, dims) => ({ data, dims }), createSession: async (model) => { const kind = new TextDecoder().decode(model); sessions.push(kind); return session(kind); } }),
    fetchAsset: async (url) => {
      const name = url.slice(url.lastIndexOf("/") + 1);
      const bytes = { [PPOCR_MODEL_FILES.detector]: "det", [PPOCR_MODEL_FILES.classifier]: "cls", [PPOCR_MODEL_FILES.recognizer]: "rec", [PPOCR_MODEL_FILES.dictionary]: "4\n2\n." }[name];
      if (bytes === undefined) throw new Error("missing");
      return new TextEncoder().encode(bytes);
    },
    decode,
  };
  return ppocrV6SmallEngineV2({
    assetBase: "./", documentUrl: "https://app.example.test/index.html", assetsPresent: async () => true,
    createWorker: () => { const worker = inProcessWorker(deps); workers.push(worker); return worker; },
  });
}
const statement = (): OcrImage[] => Array.from({ length: PAGES }, (_, i) => ({ page: i + 1, bytes: new Uint8Array([1, 2, 3, i + 1]), kind: "png" }));

afterEach(() => { workers.length = 0; sessions.length = 0; decoded.length = 0; });

describe("PP-OCRv6 engine: a 50-page statement and Worker reuse", () => {
  it("reads all 50 pages in one Worker that loads the models once, and keeps that Worker for the next document", async () => {
    const ocr = engine();
    const first = await ocr.recognize({ images: statement(), languages: ["en"], documentType: "statement" });
    expect(first.pages).toHaveLength(PAGES);
    expect(first.errors).toEqual([]);
    const second = await ocr.recognize({ images: statement().slice(0, 3), languages: ["en"], documentType: "statement" });
    expect(second.pages).toHaveLength(3);
    expect(workers).toHaveLength(1);
    expect(sessions).toEqual(["det", "cls", "rec"]);
    // Each page's bytes were transferred once and nothing else was posted: no page is kept in the Worker's queue.
    expect(workers[0].received.filter((m) => m.type === "page")).toHaveLength(PAGES + 3);
    await ocr.shutdown!();
    expect(workers[0].terminated).toBe(true);
  });

  it("a cancellation on page 20 ends the Worker at once, cancels pages 20-50, and the next document starts a fresh Worker", async () => {
    let ocr: ReturnType<typeof engine> | null = null;
    ocr = engine(async (bytes) => {
      decoded.push(bytes[3]);
      if (bytes[3] === 20) { void ocr!.cancel!(); await new Promise(() => undefined); } // page 20 never finishes: only terminate() stops it
      return page;
    });
    const output = await ocr.recognize({ images: statement(), languages: ["en"], documentType: "statement" });
    expect(output.pages.map((p) => p.page)).toEqual(Array.from({ length: 19 }, (_, i) => i + 1));
    expect(output.errors.map((e) => e.code)).toEqual(Array(PAGES - 19).fill("cancelled"));
    expect(workers[0].terminated).toBe(true);
    expect(decoded.at(-1)).toBe(20); // nothing after the cancelled page reached the Worker
    const next = await ocr.recognize({ images: statement().slice(20, 25), languages: ["en"], documentType: "statement" });
    expect(next.pages).toHaveLength(5);
    expect(workers).toHaveLength(2);
    expect(workers[1].terminated).toBe(false);
    expect(sessions).toEqual(["det", "cls", "rec", "det", "cls", "rec"]);
    await ocr.shutdown!();
  });

  it("an idle Worker is released after the idle limit and the next document loads again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const ocr = engine();
      const reading = ocr.recognize({ images: statement().slice(0, 2), languages: ["en"], documentType: "statement" });
      await vi.runAllTimersAsync();
      expect((await reading).pages).toHaveLength(2);
      expect(workers[0].terminated).toBe(true); // runAllTimers ran the 30 s idle release
      const again = ocr.recognize({ images: statement().slice(0, 1), languages: ["en"], documentType: "statement" });
      await vi.runAllTimersAsync();
      expect((await again).pages).toHaveLength(1);
      expect(workers).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
