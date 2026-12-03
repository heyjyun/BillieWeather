import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error plain JS build script
import { assertStableBuild, ensureOcrModels, ocrModelsNeeded } from "../scripts/tauri.mjs";

describe("OCR stays out of Stable builds", () => {
  const origins = { BILLIE_API_URL: "https://api.billieweather.com", BILLIE_IDENTITY_URL: "https://id.billieweather.com" };
  const release = { BILLIE_RELEASE_BUILD: "1" };

  it("refuses a Stable build with OCR on unless separately authorized", () => {
    expect(() => assertStableBuild("stable", "build", origins, release)).not.toThrow();
    expect(() => assertStableBuild("stable", "build", origins, { ...release, BILLIE_OCR_ENABLED: "0" })).not.toThrow();
    expect(() => assertStableBuild("stable", "build", origins, { ...release, BILLIE_OCR_ENABLED: "1" })).toThrow(/OCR is not authorized for Stable/);
    expect(() => assertStableBuild("stable", "build", origins, { ...release, BILLIE_OCR_ENABLED: "1", BILLIE_OCR_STABLE_AUTHORIZED: "1" })).not.toThrow();
    expect(() => assertStableBuild("dev", "build", origins, { BILLIE_OCR_ENABLED: "1" })).not.toThrow();
  });

  it("enables OCR for the Dev app only through ops/dev-ocr.env, with the three accepted keys", () => {
    const lines = readFileSync(join(__dirname, "../../../ops/dev-ocr.env"), "utf8").split("\n").filter((l) => l && !l.startsWith("#"));
    for (const line of lines) expect(line).toMatch(/^BILLIE_OCR_(ENABLED|WORKFLOWS|ENGINES)=[a-z0-9,_-]*$/);
    const release = readFileSync(join(__dirname, "../../../ops/release-build.sh"), "utf8");
    expect(release).not.toMatch(/dev-ocr\.env/);
    expect(readFileSync(join(__dirname, "../../../ops/dev-update.sh"), "utf8")).toMatch(/BILLIE_VARIANT=dev[^\n]*\n?[^\n]*tauri\.mjs build/);
  });
});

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
