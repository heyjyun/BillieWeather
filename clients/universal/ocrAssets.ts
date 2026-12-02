import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const modules = fileURLToPath(new URL("./node_modules", import.meta.url));

/**
 * On-device OCR assets, served from the app's own origin under /ocr/ (dev server) and copied into
 * the build: the tesseract.js worker, the LSTM WASM cores (one is picked by SIMD support; the WASM
 * is embedded, so nothing else is fetched) and the eng / chi_sim / chi_tra models. All Apache-2.0
 * (tesseract.js, tesseract.js-core) / MIT (@tesseract.js-data packaging of Apache-2.0 tessdata).
 */
export const OCR_ASSETS: Record<string, string> = {
  "ocr/worker.min.js": `${modules}/tesseract.js/dist/worker.min.js`,
  ...Object.fromEntries(["lstm", "simd-lstm", "relaxedsimd-lstm"].map((variant) => [`ocr/core/tesseract-core-${variant}.wasm.js`, `${modules}/tesseract.js-core/tesseract-core-${variant}.wasm.js`])),
  ...Object.fromEntries(["eng", "chi_sim", "chi_tra"].map((lang) => [`ocr/lang/${lang}.traineddata.gz`, `${modules}/@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`])),
};

/**
 * iOS and Android always use the native engine (Apple Vision, ML Kit; see src/services/ocrEngine.ts),
 * so Tesseract is never loaded there and its ~10 MB is left out. macOS keeps it: it reads the
 * document when Apple Vision is not ready or stops responding (src/services/ocr/nativeEngines.ts).
 */
export function needsTesseract(tauriPlatform: string | undefined): boolean {
  return !["ios", "android"].includes(tauriPlatform ?? "");
}

export function ocrAssets(): Plugin {
  return {
    name: "billie-ocr-assets",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const name = (request.url ?? "").split("?")[0].replace(/^\//, "");
        if (name === OCR_MANIFEST) {
          response.setHeader("Content-Type", "application/json");
          response.setHeader("Cache-Control", "no-store");
          response.end(JSON.stringify(ocrAssetManifest()));
          return;
        }
        const path = OCR_ASSETS[name];
        if (!path) return next();
        response.setHeader("Content-Type", path.endsWith(".js") ? "text/javascript" : "application/octet-stream");
        response.end(readFileSync(path));
      });
    },
    generateBundle() {
      if (!needsTesseract(process.env.TAURI_ENV_PLATFORM)) return;
      for (const [fileName, path] of Object.entries(OCR_ASSETS)) this.emitFile({ type: "asset", fileName, source: readFileSync(path) });
      this.emitFile({ type: "asset", fileName: OCR_MANIFEST, source: JSON.stringify(ocrAssetManifest()) });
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
