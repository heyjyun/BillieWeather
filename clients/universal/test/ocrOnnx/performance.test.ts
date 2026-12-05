// Worker-side behaviour that the performance work relies on (docs/handoff/ocr/agent-f2-performance.md):
// the page frame the Worker reports, and that models are loaded once per Worker and reused for every page.
import { describe, expect, it } from "vitest";
import { PPOCR_MODEL_FILES } from "../../src/services/ocr/onnx/assetNames";
import type { OrtSessionLike } from "../../src/services/ocr/onnx/pipeline";
import { createOnnxWorkerHandler, type OnnxWorkerDeps, type OnnxWorkerResponse } from "../../src/services/ocr/onnx/workerCore";

const CLASSES = 1 + 3 + 1;
function session(kind: string, runs: string[]): OrtSessionLike {
  return {
    inputNames: ["x"], outputNames: ["y"],
    run: async (feeds) => {
      runs.push(kind);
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

function harness() {
  const posted: OnnxWorkerResponse[] = [];
  const created: string[] = [];
  const runs: string[] = [];
  let runtimes = 0;
  const deps: OnnxWorkerDeps = {
    runtime: async () => {
      runtimes += 1;
      return { version: "test", createSession: async (model) => { const kind = new TextDecoder().decode(model); created.push(kind); return session(kind, runs); }, tensor: (data, dims) => ({ data, dims }) };
    },
    fetchAsset: async (url) => {
      const name = url.slice(url.lastIndexOf("/") + 1);
      const bytes = { [PPOCR_MODEL_FILES.detector]: "det", [PPOCR_MODEL_FILES.classifier]: "cls", [PPOCR_MODEL_FILES.recognizer]: "rec", [PPOCR_MODEL_FILES.dictionary]: "4\n2\n." }[name];
      if (bytes === undefined) throw new Error("missing");
      return new TextEncoder().encode(bytes);
    },
    decode: async () => ({ rgba: new Uint8Array(640 * 400 * 4).fill(255), width: 640, height: 400 }),
    post: (message) => { posted.push(message); },
  };
  return { handle: createOnnxWorkerHandler(deps), posted, created, runs, runtimes: () => runtimes };
}

describe("PP-OCRv6 Worker: sessions and page frame", () => {
  it("creates the runtime and the three sessions once and reuses them for every page and every later load request", async () => {
    const h = harness();
    await h.handle({ type: "load", base: "https://app.example.test/" });
    for (let id = 1; id <= 3; id += 1) await h.handle({ type: "page", id, bytes: new Uint8Array([id]), maxPixels: 10_000_000 });
    await h.handle({ type: "load", base: "https://app.example.test/" });
    await h.handle({ type: "page", id: 4, bytes: new Uint8Array([4]), maxPixels: 10_000_000 });
    expect(h.runtimes()).toBe(1);
    expect(h.created).toEqual(["det", "cls", "rec"]);
    expect(h.posted.filter((m) => m.type === "ready")).toHaveLength(2);
    expect(h.posted.filter((m) => m.type === "page")).toHaveLength(4);
    expect(h.runs.filter((kind) => kind === "det")).toHaveLength(4);
  });

  it("reports the decoded image size and rotation 0 when the pipeline does not turn the page", async () => {
    const h = harness();
    await h.handle({ type: "load", base: "https://app.example.test/" });
    await h.handle({ type: "page", id: 1, bytes: new Uint8Array([1]), maxPixels: 10_000_000 });
    const page = h.posted.find((m) => m.type === "page");
    expect(page).toMatchObject({ type: "page", id: 1, width: 640, height: 400, rotation: 0 });
    expect(page?.type === "page" && page.lines.map((line) => line.text)).toEqual(["42.4"]);
  });
});
