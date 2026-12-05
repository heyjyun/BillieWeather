import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { ocrAssets } from "./ocrAssets";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  base: "/finance-ocr/",
  publicDir: false,
  // The website's browser OCR is switched on at run time by Rails (Finance::LocalOcr.enabled?), so its bundle does
  // not read the app build's OCR switches. It always carries the Tesseract files (the fallback), and the PP-OCRv6
  // files plus the ONNX engine whenever every verified model is present (fetch-models.mjs); with a model missing
  // the build is Tesseract only, exactly as before (src/railsOcr.ts picks the engine from what shipped).
  plugins: [ocrAssets({ tesseract: "always", ppocr: "always" })],
  css: { postcss: { plugins: [] } },
  resolve: { alias: {
    "@billie/finance-core": path("../../packages/finance-core/src/index.ts"),
    "@billie/shared-types": path("../../packages/shared-types/src/index.ts"),
  } },
  build: {
    target: "safari15",
    emptyOutDir: true,
    outDir: path("../../public/finance-ocr"),
    rollupOptions: { input: path("./src/railsOcr.ts"), output: { entryFileNames: "reader.js" } },
  },
});
