// Which builds ship the PP-OCRv6 assets (ocrAssets.ts): only a build that turns the onnx engine on,
// and only when every model file is present with the SHA-256 in models.lock.json. All or nothing.
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OCR_ASSETS, ocrAssetManifest, PPOCR_MODEL_DIR, ppocrAssets, ppocrAssetsWanted } from "../../ocrAssets";
import { PPOCR_ASSET_NAMES, PPOCR_MODEL_FILES } from "../../src/services/ocr/onnx/assetNames";
import { verifiedModelDir } from "./realModels";

const ON = { VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: "apple-vision,onnx,tesseract" };
const scratch: string[] = [];
afterEach(() => { for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function dir(): string {
  const path = mkdtempSync(join(tmpdir(), "billie-ppocr-assets-"));
  scratch.push(path);
  return path;
}

describe("PP-OCR assets in the build", () => {
  it("are wanted only when OCR is on and the engine list names onnx (same rule as scripts/tauri.mjs)", () => {
    expect(ppocrAssetsWanted({})).toBe(false);
    expect(ppocrAssetsWanted({ VITE_BILLIE_OCR_ENABLED: "1" })).toBe(false); // default engine list leaves onnx out
    expect(ppocrAssetsWanted({ VITE_BILLIE_OCR_ENABLED: "0", VITE_BILLIE_OCR_ENGINES: "onnx" })).toBe(false);
    expect(ppocrAssetsWanted({ VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: "apple-vision,tesseract" })).toBe(false);
    expect(ppocrAssetsWanted({ VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: "none,onnx" })).toBe(false);
    expect(ppocrAssetsWanted(ON)).toBe(true);
    expect(ppocrAssetsWanted({ VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: " ONNX " })).toBe(true);
    expect(ppocrAssetsWanted({ VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: "all" })).toBe(true);
    expect(ppocrAssetsWanted({ BILLIE_OCR_ENABLED: "1", BILLIE_OCR_ENGINES: "onnx" })).toBe(true);
  });

  it("this test run's build (OCR on, default engines) ships none of them", () => {
    expect(Object.keys(OCR_ASSETS).filter((name) => name.startsWith("ocr/onnx/"))).toEqual([]);
  });

  it("an empty model directory ships nothing, even with the engine on", () => {
    expect(ppocrAssets(dir(), ON)).toEqual({});
  });

  it("a model file with the wrong bytes ships nothing at all (not the other, good files)", () => {
    const models = dir();
    for (const name of Object.values(PPOCR_MODEL_FILES)) writeFileSync(join(models, name), "not the model");
    expect(ppocrAssets(models, ON)).toEqual({});
  });

  const real = verifiedModelDir();
  it.skipIf(!real)(`verified models: all five assets with the engine on, none with it off${real ? "" : " (SKIPPED: no verified PP-OCR models in ocr-models/ or the cache; run fetch-models.mjs)"}`, () => {
    const assets = ppocrAssets(real!, ON);
    expect(Object.keys(assets).sort()).toEqual([...PPOCR_ASSET_NAMES].sort());
    expect(ppocrAssets(real!, {})).toEqual({});
    expect(ppocrAssets(real!, { VITE_BILLIE_OCR_ENABLED: "1" })).toEqual({});
    const manifest = ocrAssetManifest(assets);
    for (const name of PPOCR_ASSET_NAMES) expect(manifest.files[name]).toMatch(/^sha256-[A-Za-z0-9+/]{43}=$/);
  });

  it.skipIf(!real)(`verified models with one file missing: nothing${real ? "" : " (SKIPPED: no verified models)"}`, () => {
    const partial = dir();
    for (const name of [PPOCR_MODEL_FILES.classifier, PPOCR_MODEL_FILES.dictionary]) copyFileSync(join(real!, name), join(partial, name));
    expect(ppocrAssets(partial, ON)).toEqual({});
  });

  it("the default model directory is the gitignored clients/universal/ocr-models", () => {
    expect(PPOCR_MODEL_DIR.replace(/\\/g, "/")).toMatch(/clients\/universal\/ocr-models$/);
  });
});
