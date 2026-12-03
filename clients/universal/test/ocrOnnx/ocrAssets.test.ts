// Which builds ship the PP-OCRv6 assets (ocrAssets.ts): only a build that turns the onnx engine on,
// and only when every model file is present with the SHA-256 in models.lock.json. All or nothing.
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OCR_ASSETS, ocrAssetManifest, ocrOnnxModuleSource, PPOCR_ENGINE_MODULE, PPOCR_MODEL_DIR, ppocrAssets, ppocrAssetsWanted } from "../../ocrAssets";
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

  it("build gate: virtual:billie-ocr-onnx exports the engine module only when the build ships every PP-OCR asset, never on mobile", () => {
    const shipped = Object.fromEntries(PPOCR_ASSET_NAMES.map((name) => [name, `/x/${name}`]));
    const { [PPOCR_ASSET_NAMES[0]]: _missing, ...partial } = shipped;
    expect(ocrOnnxModuleSource({}, undefined)).toBe("export const modules = {};\n");
    expect(ocrOnnxModuleSource(partial, undefined)).toBe("export const modules = {};\n");
    for (const platform of ["ios", "android"]) expect(ocrOnnxModuleSource(shipped, platform)).toBe("export const modules = {};\n");
    for (const platform of [undefined, "macos", "windows", "linux"]) {
      expect(ocrOnnxModuleSource(shipped, platform)).toBe(`export const modules = { onnx: () => import(${JSON.stringify(PPOCR_ENGINE_MODULE)}) };\n`);
    }
    expect(PPOCR_ENGINE_MODULE.replace(/\\/g, "/")).toMatch(/clients\/universal\/src\/services\/ocr\/onnx\/onnxEngine\.ts$/);
    // This test run's build has no onnx engine, so the virtual module is empty.
    expect(ocrOnnxModuleSource()).toBe("export const modules = {};\n");
  });

  it("build gate: the engine module exports the factory the app's loader calls (ocrEngine.ts onnxEngineLoader)", async () => {
    const engineModule = await import("../../src/services/ocr/onnx/onnxEngine");
    expect(typeof engineModule.ppocrV6SmallEngineV2).toBe("function");
    expect(engineModule.ppocrV6SmallEngineV2({ assetBase: "/" }).descriptor.id).toBe("ppocr-v6-small");
  });

  it("the default model directory is the gitignored clients/universal/ocr-models", () => {
    expect(PPOCR_MODEL_DIR.replace(/\\/g, "/")).toMatch(/clients\/universal\/ocr-models$/);
  });
});
