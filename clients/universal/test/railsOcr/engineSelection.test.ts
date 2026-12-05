// The Rails website reader's engine choice (src/services/ocr/railsOcrEngine.ts): PP-OCRv6 when the bundle shipped it and the
// browser can run it, Tesseract otherwise. Stand-in engines only; no model is loaded.
import type { OcrEngine } from "@billie/finance-core";
import { describe, expect, it, vi } from "vitest";
import { selectRailsEngine, type OnnxEngineModule } from "../../src/services/ocr/railsOcrEngine";

const fake = (id: string): OcrEngine => ({ info: { id, location: "device", languages: ["en"] }, recognize: async () => ({ pages: [], errors: [] }) as never });

function onnxModule(present: boolean | Error) {
  const ppocrAssetsInManifest = vi.fn(async () => { if (present instanceof Error) throw present; return present; });
  const ppocrV6SmallEngine = vi.fn((_options: { assetBase: string }) => fake("ppocr-v6-small"));
  return { module: { ppocrAssetsInManifest, ppocrV6SmallEngine } satisfies OnnxEngineModule, ppocrAssetsInManifest, ppocrV6SmallEngine };
}

describe("website reader engine selection", () => {
  it("uses PP-OCRv6 when the bundle shipped it and its manifest lists the files", async () => {
    const onnx = onnxModule(true);
    const tesseract = vi.fn(async () => fake("tesseract"));
    const chosen = await selectRailsEngine({ onnxModules: { onnx: async () => onnx.module }, assetBase: "/finance-ocr/", tesseract });
    expect(chosen.kind).toBe("onnx");
    expect(chosen.engine.info.id).toBe("ppocr-v6-small");
    expect(onnx.ppocrAssetsInManifest).toHaveBeenCalledWith("/finance-ocr/");
    expect(onnx.ppocrV6SmallEngine).toHaveBeenCalledWith({ assetBase: "/finance-ocr/" });
    expect(tesseract).not.toHaveBeenCalled(); // Tesseract is not even loaded
  });

  it("uses Tesseract only when the bundle did not ship the PP-OCR files (no onnx module)", async () => {
    const tesseract = vi.fn(async () => fake("tesseract"));
    const chosen = await selectRailsEngine({ onnxModules: {}, assetBase: "/finance-ocr/", tesseract });
    expect(chosen.kind).toBe("tesseract");
    expect(tesseract).toHaveBeenCalledTimes(1);
  });

  it("falls back to Tesseract when the browser cannot run PP-OCR or the manifest lacks a file", async () => {
    for (const present of [false, new Error("offline")]) {
      const onnx = onnxModule(present);
      const chosen = await selectRailsEngine({ onnxModules: { onnx: async () => onnx.module }, assetBase: "/finance-ocr/", tesseract: async () => fake("tesseract") });
      expect(chosen.kind).toBe("tesseract");
      expect(onnx.ppocrV6SmallEngine).not.toHaveBeenCalled();
    }
  });

  it("falls back to Tesseract when the onnx module cannot load", async () => {
    const chosen = await selectRailsEngine({ onnxModules: { onnx: async () => { throw new Error("chunk failed"); } }, assetBase: "/finance-ocr/", tesseract: async () => fake("tesseract") });
    expect(chosen.kind).toBe("tesseract");
  });
});
