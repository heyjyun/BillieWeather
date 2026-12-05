// What the Rails website bundle (vite.rails-ocr.config.ts) ships: Tesseract always, PP-OCRv6 only when every
// verified model is present, all or nothing, whatever the app build's OCR switches say.
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ocrAssetManifest, ocrAssetsFor, ocrOnnxModuleSource, PPOCR_ENGINE_MODULE, TESSERACT_ASSETS } from "../../ocrAssets";
import { PPOCR_ASSET_NAMES, PPOCR_MODEL_FILES } from "../../src/services/ocr/onnx/assetNames";
import { verifiedModelDir } from "../ocrOnnx/realModels";

const scratch: string[] = [];
afterEach(() => { for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const dir = () => { const path = mkdtempSync(join(tmpdir(), "billie-rails-ocr-")); scratch.push(path); return path; };
const RAILS = { tesseract: "always", ppocr: "always" } as const;

describe("website bundle assets", () => {
  it("models absent: Tesseract only, no PP-OCR file, no manifest entry, empty engine module", () => {
    const assets = ocrAssetsFor({}, { ...RAILS, modelDir: dir() });
    expect(Object.keys(assets).sort()).toEqual(Object.keys(TESSERACT_ASSETS).sort());
    expect(Object.keys(ocrAssetManifest(assets).files).some(name => name.startsWith("ocr/onnx/"))).toBe(false);
    expect(ocrOnnxModuleSource(assets, undefined)).toBe("export const modules = {};\n");
  });

  it("a corrupt model file: still Tesseract only (all or nothing)", () => {
    const models = dir();
    for (const name of Object.values(PPOCR_MODEL_FILES)) writeFileSync(join(models, name), "not the model");
    const assets = ocrAssetsFor({}, { ...RAILS, modelDir: models });
    expect(Object.keys(assets).sort()).toEqual(Object.keys(TESSERACT_ASSETS).sort());
  });

  it("the default Rails-less build options do not ship PP-OCR when OCR is off", () => {
    expect(Object.keys(ocrAssetsFor({}, { tesseract: "always", modelDir: dir() })).some(name => name.startsWith("ocr/onnx/"))).toBe(false);
  });

  const real = verifiedModelDir();
  it.skipIf(!real)(`models present: Tesseract plus all PP-OCR files, listed in the manifest with SRI hashes, engine module non-empty${real ? "" : " (SKIPPED: no verified models)"}`, () => {
    const assets = ocrAssetsFor({}, { ...RAILS, modelDir: real! });
    expect(Object.keys(assets).sort()).toEqual([...Object.keys(TESSERACT_ASSETS), ...PPOCR_ASSET_NAMES].sort());
    const manifest = ocrAssetManifest(assets);
    for (const name of PPOCR_ASSET_NAMES) expect(manifest.files[name]).toMatch(/^sha256-[A-Za-z0-9+/]{43}=$/);
    expect(ocrOnnxModuleSource(assets, undefined)).toBe(`export const modules = { onnx: () => import(${JSON.stringify(PPOCR_ENGINE_MODULE)}) };\n`);
  });

  it.skipIf(!real)(`models present but one missing: Tesseract only${real ? "" : " (SKIPPED: no verified models)"}`, () => {
    const partial = dir();
    copyFileSync(join(real!, PPOCR_MODEL_FILES.dictionary), join(partial, PPOCR_MODEL_FILES.dictionary));
    expect(Object.keys(ocrAssetsFor({}, { ...RAILS, modelDir: partial })).sort()).toEqual(Object.keys(TESSERACT_ASSETS).sort());
  });
});
