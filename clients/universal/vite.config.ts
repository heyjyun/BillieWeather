/// <reference types="vitest/config" />
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { devServerSync, ignoreTauriExceptMigrations } from "./devServerSync";

import { ocrAssets } from "./ocrAssets";
export { OCR_ASSETS, needsTesseract } from "./ocrAssets";
const appRoot = fileURLToPath(new URL(".", import.meta.url));

const packages = fileURLToPath(new URL("../../packages", import.meta.url));
const host = process.env.TAURI_DEV_HOST;

// The shared packages are plain TypeScript source, resolved by alias (no build step).
export default defineConfig({
  plugins: [
    react(),
    ocrAssets(),
    devServerSync({
      root: appRoot,
      migrationsDir: `${appRoot}src-tauri/migrations`,
      importers: [`${appRoot}src/services/migrations.ts`],
      dependencyFiles: [`${appRoot}package.json`, `${appRoot}package-lock.json`],
      catalogFile: `${packages}/shared-types/schema/module-catalog.json`,
    }),
  ],
  resolve: {
    alias: {
      "@billie/shared-types": `${packages}/shared-types/src/index.ts`,
      "@billie/finance-core": `${packages}/finance-core/src/index.ts`,
      "@billie/reporting": `${packages}/reporting/src/index.ts`,
      "@billie/design-tokens": `${packages}/design-tokens/src/tokens.ts`,
      "@billie/commands": `${packages}/billie-commands/src/index.ts`,
      "@nlae/core": `${packages}/nl-action-engine/src/index.ts`,
      "@nlae/react/commandBar.css": `${packages}/nl-action-react/src/commandBar.css`,
      "@nlae/react": `${packages}/nl-action-react/src/index.ts`,
      // packages/reporting (Reports 2.0 export) imports these; they are installed only in this app.
      "pdf-lib": `${appRoot}node_modules/pdf-lib`,
      "@pdf-lib/fontkit": `${appRoot}node_modules/@pdf-lib/fontkit`,
    },
    // packages/nl-action-react and packages/billie-commands (and its tests) import React from outside
    // this folder; always use this app's copy.
    dedupe: ["react", "react-dom", "@testing-library/react"],
  },
  // No PostCSS plugins, given inline so Vite never searches for a config file. The search can climb
  // to the repository root, whose postcss.config.js belongs to the Rails site and runs
  // `bundle exec bin/theme`. That broke the Windows CI build, where the search does not stop here.
  css: { postcss: { plugins: [] } },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    fs: { allow: [".", packages, fileURLToPath(new URL("../../public", import.meta.url))] },
    // All of src-tauri except its migrations, which the browser preview builds its database from:
    // ignoring them too left a running server on an old migration list (devServerSync.ts).
    watch: { ignored: [ignoreTauriExceptMigrations] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari15",
    minify: process.env.TAURI_ENV_DEBUG ? false : "esbuild",
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
  },
  test: {
    globals: true,
    // Exercise the optional OCR paths; ocrDeferral covers the disabled experience.
    env: { VITE_BILLIE_OCR_ENABLED: "1" },
    // SQL/WASM and real OCR suites each allocate substantial memory. Unbounded workers cause
    // contention, spurious UI timeouts, and slower large-import tests on developer machines.
    maxWorkers: 2,
    setupFiles: ["./test/setup.ts"],
    // Whole-app jsdom tests (render(<App />): sign-in, a database, several pages) take 6-9 s on an idle machine.
    // With 10 s they failed whenever other jobs loaded the Mac (load 40 on 10 cores, 2026-12-05), and a timed-out
    // test kept running into the next one's shared state (manualMode). The limit only bounds a hang.
    testTimeout: 30_000,
    // The same reasoning for beforeAll/afterAll hooks (database, browser and server start and stop), which
    // otherwise keep Vitest's 10 s default and fail a file whose tests all passed.
    hookTimeout: 30_000,
    // Vitest's own defaults, then the list of skipped tests (test/skippedTestsReporter.ts, PWA-117).
    reporters: ["default", ...(process.env.GITHUB_ACTIONS === "true" ? ["github-actions"] : []), "./test/skippedTestsReporter.ts"],
    environment: "node",
    include: ["test/**/*.test.{ts,tsx}", "../../packages/*/test/**/*.test.{ts,tsx}"],
    root: fileURLToPath(new URL(".", import.meta.url)),
  },
});
