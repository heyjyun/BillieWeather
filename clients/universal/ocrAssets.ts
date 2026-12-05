import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { PPOCR_ASSET_DIR, PPOCR_ASSET_NAMES, PPOCR_MODEL_FILES, PPOCR_RUNTIME_FILES } from "./src/services/ocr/onnx/assetNames";

const modules = fileURLToPath(new URL("./node_modules", import.meta.url));

/**
 * Tesseract: the tesseract.js worker, the LSTM WASM cores (one is picked by SIMD support; the WASM
 * is embedded, so nothing else is fetched) and the eng / chi_sim / chi_tra models. All Apache-2.0
 * (tesseract.js, tesseract.js-core) / MIT (@tesseract.js-data packaging of Apache-2.0 tessdata).
 */
export const TESSERACT_ASSETS: Record<string, string> = {
  "ocr/worker.min.js": `${modules}/tesseract.js/dist/worker.min.js`,
  ...Object.fromEntries(["lstm", "simd-lstm", "relaxedsimd-lstm"].map((variant) => [`ocr/core/tesseract-core-${variant}.wasm.js`, `${modules}/tesseract.js-core/tesseract-core-${variant}.wasm.js`])),
  ...Object.fromEntries(["eng", "chi_sim", "chi_tra"].map((lang) => [`ocr/lang/${lang}.traineddata.gz`, `${modules}/@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`])),
};

const here = fileURLToPath(new URL(".", import.meta.url));
/** Where src/services/ocr/onnx/models/fetch-models.mjs puts the verified PP-OCRv6 model files (gitignored). */
export const PPOCR_MODEL_DIR = `${here}ocr-models`;
const PPOCR_LOCK = `${here}src/services/ocr/onnx/models/models.lock.json`;

/**
 * Same rule as scripts/tauri.mjs ocrModelsNeeded() and src/services/ocrFeature.ts: OCR on
 * (VITE_BILLIE_OCR_ENABLED=1, set by tauri.mjs from BILLIE_OCR_ENABLED) and the engine list names
 * onnx or "all". The default list leaves onnx out.
 */
export function ppocrAssetsWanted(env: Record<string, string | undefined>): boolean {
  if ((env.VITE_BILLIE_OCR_ENABLED ?? env.BILLIE_OCR_ENABLED) !== "1") return false;
  const engines = (env.VITE_BILLIE_OCR_ENGINES ?? env.BILLIE_OCR_ENGINES ?? "").split(",").map((part) => part.trim().toLowerCase());
  return !engines.includes("none") && (engines.includes("onnx") || engines.includes("all"));
}

/**
 * PP-OCRv6 small on ONNX Runtime Web (src/services/ocr/onnx): the three models and the dictionary
 * (Apache-2.0 PaddleOCR weights) plus onnxruntime-web's WebAssembly binary (MIT), about 47 MB.
 * The weights are not in the repository; fetch-models.mjs downloads and verifies them. They are
 * shipped only when this build turns the onnx engine on (ppocrAssetsWanted) AND EVERY file is present
 * with the SHA-256 in models.lock.json: otherwise none of them is, the manifest does not list them and
 * the engine reports itself unavailable. So a build with OCR off (Production's default) never grows
 * by these 47 MB, even on a machine that has the models.
 */
export function ppocrAssets(modelDir: string = PPOCR_MODEL_DIR, env: Record<string, string | undefined> = process.env): Record<string, string> {
  if (!ppocrAssetsWanted(env)) return {};
  try {
    const lock = JSON.parse(readFileSync(PPOCR_LOCK, "utf8")) as { files: Record<string, { sha256: string }> };
    const wanted = Object.values(PPOCR_MODEL_FILES);
    const assets: Record<string, string> = {};
    for (const name of wanted) {
      const path = `${modelDir}/${name}`;
      if (!lock.files[name] || !existsSync(path) || createHash("sha256").update(readFileSync(path)).digest("hex") !== lock.files[name].sha256) return {};
      assets[`${PPOCR_ASSET_DIR}${name}`] = path;
    }
    for (const name of PPOCR_RUNTIME_FILES) {
      const path = `${modules}/onnxruntime-web/dist/${name}`;
      if (!existsSync(path)) return {};
      assets[`${PPOCR_ASSET_DIR}${name}`] = path;
    }
    return assets;
  } catch {
    return {};
  }
}

/**
 * Same rule as src/services/ocrFeature.ts resolveOcrCapabilities() for the two families that run Tesseract
 * ("tesseract" on desktop, "browser" on the Web): OCR on (VITE_BILLIE_OCR_ENABLED=1) and the engine list,
 * or the default list when it is unset, names one of them ("all" included, "none" excluded). Never on iOS
 * or Android. A build that cannot start Tesseract does not ship its worker, WASM cores or models
 * (~18 MB, and the 2022 native code in TESSERACT_ADVISORY_REVIEW.md): the Dev app (apple-vision,onnx) and
 * every OCR-off build, Production included.
 */
export function tesseractAssetsWanted(env: Record<string, string | undefined>, tauriPlatform: string | undefined = env.TAURI_ENV_PLATFORM): boolean {
  if (!needsTesseract(tauriPlatform)) return false;
  if ((env.VITE_BILLIE_OCR_ENABLED ?? env.BILLIE_OCR_ENABLED) !== "1") return false;
  const raw = (env.VITE_BILLIE_OCR_ENGINES ?? env.BILLIE_OCR_ENGINES ?? "").trim();
  // DEFAULT_OCR_ENGINES in ocrFeature.ts includes tesseract and browser.
  if (raw === "") return true;
  const engines = raw.split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
  if (engines.includes("none")) return false;
  return engines.includes("all") || engines.includes("tesseract") || engines.includes("browser");
}

export interface OcrAssetOptions {
  /**
   * "engines" (default): Tesseract files only when tesseractAssetsWanted(). "always": the Rails website's
   * browser OCR bundle (vite.rails-ocr.config.ts), whose only engine is Tesseract and which Rails turns on
   * or off at run time (Finance::LocalOcr.enabled?), not at build time.
   */
  tesseract?: "engines" | "always";
  /**
   * "engines" (default): the PP-OCR files only when ppocrAssetsWanted(). "always": the Rails website bundle ships
   * them whenever every verified model is present (Rails decides at run time whether OCR is on at all), and
   * ships nothing of them when one is missing, so the site then reads with Tesseract only.
   */
  ppocr?: "engines" | "always";
  /** Where the verified PP-OCR models are looked for (default PPOCR_MODEL_DIR; tests point it elsewhere). */
  modelDir?: string;
}

/** The environment that makes ppocrAssets() ship: what `ppocr: "always"` stands for. */
export const PPOCR_ALWAYS_ENV = { VITE_BILLIE_OCR_ENABLED: "1", VITE_BILLIE_OCR_ENGINES: "onnx" } as const;

/** The OCR assets one build ships, from its environment. */
export function ocrAssetsFor(env: Record<string, string | undefined> = process.env, options: OcrAssetOptions = {}): Record<string, string> {
  const tesseract = options.tesseract === "always" || tesseractAssetsWanted(env);
  return { ...(tesseract ? TESSERACT_ASSETS : {}), ...ppocrAssets(options.modelDir ?? PPOCR_MODEL_DIR, options.ppocr === "always" ? PPOCR_ALWAYS_ENV : env) };
}

/** On-device OCR assets of this build, served from the app's own origin under /ocr/ (dev server) and copied into the build. */
export const OCR_ASSETS: Record<string, string> = ocrAssetsFor();

/**
 * The ONNX build gate (docs/handoff/ocr/agent-4-architecture.md, "ONNX build gate"; DECISIONS.md D-22).
 * App code reaches the PP-OCRv6 engine ONLY through this virtual module. Any static or dynamic import of
 * src/services/ocr/onnx/onnxEngine.ts from app code makes Vite build its Worker chunk into every build,
 * whatever the OCR switches say, so the decision is taken here, at build time:
 *   - the build ships the engine (onnx on, every verified model present, not a mobile build):
 *     `export const modules = { onnx: () => import("<onnxEngine.ts>") }` (exports ppocrV6SmallEngineV2);
 *   - otherwise `export const modules = {}`: no onnxruntime code, no Worker, no WebAssembly in the build.
 */
export const OCR_ONNX_MODULE = "virtual:billie-ocr-onnx";
const OCR_ONNX_MODULE_ID = `\0${OCR_ONNX_MODULE}`;
export const PPOCR_ENGINE_MODULE = `${here}src/services/ocr/onnx/onnxEngine.ts`;

export function ppocrEngineShipped(assets: Record<string, string> = OCR_ASSETS, tauriPlatform: string | undefined = process.env.TAURI_ENV_PLATFORM): boolean {
  return needsTesseract(tauriPlatform) && PPOCR_ASSET_NAMES.every((name) => name in assets);
}

export function ocrOnnxModuleSource(assets: Record<string, string> = OCR_ASSETS, tauriPlatform: string | undefined = process.env.TAURI_ENV_PLATFORM): string {
  return ppocrEngineShipped(assets, tauriPlatform)
    ? `export const modules = { onnx: () => import(${JSON.stringify(PPOCR_ENGINE_MODULE)}) };\n`
    : "export const modules = {};\n";
}

/**
 * iOS and Android always use the native engine (Apple Vision, ML Kit; see src/services/ocrEngine.ts),
 * so Tesseract is never loaded there and its ~10 MB is left out. macOS keeps it: it reads the
 * document when Apple Vision is not ready or stops responding (src/services/ocr/nativeEngines.ts).
 */
export function needsTesseract(tauriPlatform: string | undefined): boolean {
  return !["ios", "android"].includes(tauriPlatform ?? "");
}

export function ocrAssets(options: OcrAssetOptions = {}): Plugin {
  const custom = options.tesseract === "always" || options.ppocr === "always";
  const assets = custom ? ocrAssetsFor(process.env, options) : OCR_ASSETS;
  return {
    name: "billie-ocr-assets",
    resolveId(id) {
      return id === OCR_ONNX_MODULE ? OCR_ONNX_MODULE_ID : null;
    },
    load(id) {
      return id === OCR_ONNX_MODULE_ID ? ocrOnnxModuleSource(assets) : null;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const name = (request.url ?? "").split("?")[0].replace(/^\//, "");
        if (name === OCR_MANIFEST) {
          response.setHeader("Content-Type", "application/json");
          response.setHeader("Cache-Control", "no-store");
          response.end(JSON.stringify(ocrAssetManifest(assets)));
          return;
        }
        const path = assets[name];
        if (!path) return next();
        response.setHeader("Content-Type", /\.m?js$/.test(path) ? "text/javascript" : path.endsWith(".wasm") ? "application/wasm" : "application/octet-stream");
        response.end(readFileSync(path));
      });
    },
    generateBundle() {
      // Mobile builds use only the native engine; a build without any OCR asset needs no manifest either.
      if (!needsTesseract(process.env.TAURI_ENV_PLATFORM) || Object.keys(assets).length === 0) return;
      for (const [fileName, path] of Object.entries(assets)) this.emitFile({ type: "asset", fileName, source: readFileSync(path) });
      this.emitFile({ type: "asset", fileName: OCR_MANIFEST, source: JSON.stringify(ocrAssetManifest(assets)) });
    },
  };
}

/** Published next to the assets; the browser OCR service worker (public/ocr-sw.js) verifies every asset against it. */
export const OCR_MANIFEST = "ocr/manifest.json";

export interface OcrAssetManifest {
  /** Changes whenever any asset changes: names the service worker's cache, so a new build never serves old files. */
  version: string;
  /** Published path -> "sha256-<base64>" (Subresource Integrity format). */
  files: Record<string, string>;
}

/** SHA-256 of every OCR asset (QA D-04, D-13). Computed from the files that are shipped. */
export function ocrAssetManifest(assets: Record<string, string> = OCR_ASSETS): OcrAssetManifest {
  const files = Object.fromEntries(Object.entries(assets).sort(([a], [b]) => a.localeCompare(b))
    .map(([name, path]) => [name, `sha256-${createHash("sha256").update(readFileSync(path)).digest("base64")}`]));
  const version = createHash("sha256").update(Object.entries(files).map(([name, hash]) => `${name} ${hash}`).join("\n")).digest("hex").slice(0, 16);
  return { version, files };
}
