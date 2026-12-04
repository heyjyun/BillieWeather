// Which builds carry the Tesseract OCR assets (~10 MB in the installed app).
import { describe, expect, it } from "vitest";
import { needsTesseract } from "../vite.config";

describe("Tesseract assets per build target", () => {
  it("are left out of mobile builds, which only use the native engine", () => {
    for (const platform of ["ios", "android"]) expect(needsTesseract(platform)).toBe(false);
  });

  it("ship with macOS, where Tesseract is the fallback of Apple Vision", () => {
    for (const platform of ["darwin", "macos"]) expect(needsTesseract(platform)).toBe(true);
  });

  it("stay in browser, Windows and Linux builds, which have no native engine", () => {
    for (const platform of [undefined, "", "windows", "linux"]) expect(needsTesseract(platform)).toBe(true);
  });
});

// Stage F (F1): a build ships the Tesseract worker, WASM cores and models only when its engine list can
// start Tesseract ("tesseract" on desktop, "browser" on the Web). Same lists as src/services/ocrFeature.ts.
import { ocrAssetsFor, TESSERACT_ASSETS, tesseractAssetsWanted } from "../ocrAssets";
import { DEFAULT_OCR_ENGINES, resolveOcrCapabilities } from "../src/services/ocrFeature";

const TESSERACT_FILES = Object.keys(TESSERACT_ASSETS);

describe("Tesseract assets per engine list", () => {
  it("are the worker, three LSTM cores and three models", () => {
    expect(TESSERACT_FILES.sort()).toEqual([
      "ocr/core/tesseract-core-lstm.wasm.js", "ocr/core/tesseract-core-relaxedsimd-lstm.wasm.js", "ocr/core/tesseract-core-simd-lstm.wasm.js",
      "ocr/lang/chi_sim.traineddata.gz", "ocr/lang/chi_tra.traineddata.gz", "ocr/lang/eng.traineddata.gz", "ocr/worker.min.js",
    ]);
  });

  it("are left out when OCR is off (Production's default), whatever the engine list says", () => {
    for (const env of [{}, { VITE_BILLIE_OCR_ENABLED: "0" }, { VITE_BILLIE_OCR_ENABLED: "0", VITE_BILLIE_OCR_ENGINES: "tesseract" }]) {
      expect(tesseractAssetsWanted(env, undefined)).toBe(false);
      expect(Object.keys(ocrAssetsFor(env)).filter((name) => TESSERACT_FILES.includes(name))).toEqual([]);
    }
  });

  it("are left out of the Dev app's list (apple-vision,onnx) and any list without tesseract or browser", () => {
    for (const engines of ["apple-vision,onnx", "apple-vision", "onnx", "mobile", "none", "none,tesseract", "tesseractx"]) {
      const env = { VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: engines };
      for (const platform of [undefined, "macos", "windows", "linux"]) expect(tesseractAssetsWanted(env, platform)).toBe(false);
      expect(Object.keys(ocrAssetsFor(env)).filter((name) => TESSERACT_FILES.includes(name))).toEqual([]);
    }
    // The Dev app's settings file, read the same way ops/dev-update.sh passes it (BILLIE_* names).
    expect(tesseractAssetsWanted({ BILLIE_OCR_ENABLED: "1", BILLIE_OCR_ENGINES: "apple-vision,onnx" }, "macos")).toBe(false);
  });

  it("ship when the list names tesseract or browser, or is all, or is unset (the default list has both)", () => {
    expect(DEFAULT_OCR_ENGINES).toEqual(expect.arrayContaining(["tesseract", "browser"]));
    for (const engines of ["tesseract", "browser", "apple-vision,tesseract", " Browser ", "all", undefined]) {
      const env = { VITE_BILLIE_OCR_ENABLED: "1", ...(engines === undefined ? {} : { VITE_BILLIE_OCR_ENGINES: engines }) };
      for (const platform of [undefined, "macos", "windows", "linux"]) expect(tesseractAssetsWanted(env, platform)).toBe(true);
      for (const platform of ["ios", "android"]) expect(tesseractAssetsWanted(env, platform)).toBe(false);
      expect(Object.keys(ocrAssetsFor(env)).filter((name) => TESSERACT_FILES.includes(name)).sort()).toEqual([...TESSERACT_FILES].sort());
    }
  });

  it("agree with the run-time switches: assets ship exactly when the tesseract or browser family can be enabled", () => {
    for (const engines of ["apple-vision,onnx", "tesseract", "browser", "onnx,browser", "all", "none", "mobile", ""]) {
      for (const enabled of ["1", "0"]) {
        const caps = resolveOcrCapabilities({ VITE_BILLIE_OCR_ENABLED: enabled, VITE_BILLIE_OCR_ENGINES: engines });
        expect(tesseractAssetsWanted({ VITE_BILLIE_OCR_ENABLED: enabled, VITE_BILLIE_OCR_ENGINES: engines }, undefined)).toBe(caps.engines.tesseract || caps.engines.browser);
      }
    }
  });

  it("always ship in the Rails website bundle, whose only engine is Tesseract and which Rails switches at run time", () => {
    expect(Object.keys(ocrAssetsFor({}, { tesseract: "always" })).sort()).toEqual([...TESSERACT_FILES].sort());
  });
});
