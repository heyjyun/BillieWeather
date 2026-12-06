// E-1 (Stage F security review): the Worker bounds a decoded frame before allocating its pixels, and a
// frame refused that way is reported as too_large, not as a decode failure.
import { describe, expect, it } from "vitest";
import { createOnnxWorkerHandler, OnnxDecodeTooLarge, type OnnxWorkerResponse } from "../../src/services/ocr/onnx/workerCore";

function harness(decode: (bytes: Uint8Array, maxPixels: number) => Promise<{ rgba: Uint8Array; width: number; height: number }>) {
  const posted: OnnxWorkerResponse[] = [];
  const session = { inputNames: ["x"], outputNames: ["y"], run: async () => ({}) };
  const handle = createOnnxWorkerHandler({
    runtime: async () => ({ version: "fake", createSession: async () => session as never, tensor: (() => ({})) as never }),
    fetchAsset: async () => new TextEncoder().encode("a\nb\n"),
    decode,
    post: (message) => posted.push(message),
  });
  return { posted, handle };
}

describe("ONNX worker decode limit (E-1)", () => {
  it("passes the page's pixel limit to decode and reports a refused frame as too_large", async () => {
    const seen: number[] = [];
    const { posted, handle } = harness(async (_bytes, maxPixels) => { seen.push(maxPixels); throw new OnnxDecodeTooLarge(); });
    await handle({ type: "load", base: "/" });
    await handle({ type: "page", id: 7, bytes: new Uint8Array([1]), maxPixels: 1234 });
    expect(seen).toEqual([1234]);
    expect(posted.at(-1)).toEqual({ type: "failed", id: 7, code: "too_large", native: "onnx_too_many_pixels" });
  });

  it("still reports other decode errors as decode_failed", async () => {
    const { posted, handle } = harness(async () => { throw new Error("not an image"); });
    await handle({ type: "load", base: "/" });
    await handle({ type: "page", id: 8, bytes: new Uint8Array([1]), maxPixels: 10 });
    expect(posted.at(-1)).toEqual({ type: "failed", id: 8, code: "decode_failed", native: "onnx_decode_failed" });
  });

  it("the shipped Worker checks the bitmap size before creating a canvas", async () => {
    const { readFile } = await import("node:fs/promises");
    const source = await readFile(new URL("../../src/services/ocr/onnx/worker.ts", import.meta.url), "utf8");
    const check = source.indexOf("throw new OnnxDecodeTooLarge()");
    expect(check).toBeGreaterThan(source.indexOf("createImageBitmap("));
    expect(check).toBeLessThan(source.indexOf("new OffscreenCanvas("));
  });
});
