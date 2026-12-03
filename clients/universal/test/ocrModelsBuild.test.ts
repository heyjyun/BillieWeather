import { describe, expect, it, vi } from "vitest";
// @ts-expect-error plain JS build script
import { ensureOcrModels, ocrModelsNeeded } from "../scripts/tauri.mjs";

describe("ONNX OCR models in desktop builds", () => {
  it("are needed only when OCR is on and the engine list names onnx", () => {
    expect(ocrModelsNeeded({})).toBe(false);
    expect(ocrModelsNeeded({ BILLIE_OCR_ENABLED: "0", BILLIE_OCR_ENGINES: "onnx" })).toBe(false);
    expect(ocrModelsNeeded({ BILLIE_OCR_ENABLED: "1" })).toBe(false);
    expect(ocrModelsNeeded({ BILLIE_OCR_ENABLED: "1", BILLIE_OCR_ENGINES: "apple-vision,tesseract" })).toBe(false);
    expect(ocrModelsNeeded({ BILLIE_OCR_ENABLED: "1", BILLIE_OCR_ENGINES: "apple-vision, ONNX" })).toBe(true);
    expect(ocrModelsNeeded({ BILLIE_OCR_ENABLED: "1", BILLIE_OCR_ENGINES: "all" })).toBe(true);
  });

  it("does not run the fetch script when the models are not needed", () => {
    const run = vi.fn();
    ensureOcrModels({ BILLIE_OCR_ENABLED: "0" }, run);
    expect(run).not.toHaveBeenCalled();
  });

  it("runs the fetch script and fails the build when verification fails", () => {
    const env = { BILLIE_OCR_ENABLED: "1", BILLIE_OCR_ENGINES: "onnx" };
    const ok = vi.fn((_node: string, _args: string[]) => ({ status: 0 }));
    expect(() => ensureOcrModels(env, ok)).not.toThrow();
    expect(ok.mock.calls[0]?.[1][0]).toMatch(/src\/services\/ocr\/onnx\/models\/fetch-models\.mjs$/);
    expect(() => ensureOcrModels(env, () => ({ status: 1 }))).toThrow(/models are missing or fail verification/);
    expect(() => ensureOcrModels(env, () => ({ status: null }))).toThrow();
  });
});
