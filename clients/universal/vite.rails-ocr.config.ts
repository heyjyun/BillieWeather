import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { ocrAssets } from "./ocrAssets";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  base: "/finance-ocr/",
  publicDir: false,
  // The website's browser OCR is Tesseract only, switched on at run time by Rails (Finance::LocalOcr.enabled?),
  // so its bundle always carries the Tesseract files, whatever the app build's engine list says.
  plugins: [ocrAssets({ tesseract: "always" })],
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
