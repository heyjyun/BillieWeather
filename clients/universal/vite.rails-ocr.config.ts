import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { ocrAssets } from "./ocrAssets";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  base: "/finance-ocr/",
  publicDir: false,
  plugins: [ocrAssets()],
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
