# Agent W: website browser OCR moves to PP-OCRv6 (ONNX)

Label `claude-fc3986bc-w`. Stage F, owner's gradual Tesseract retirement. Status: code done and tested; the Production image change is a patch below, NOT applied (decision queue D2).

## What changed

- `clients/universal/ocrAssets.ts`: new options `ppocr: "always"` (ship the PP-OCR files whenever every model verifies against `models.lock.json`, whatever the app build's OCR switches say) and `modelDir` (tests). The plugin's `virtual:billie-ocr-onnx` module now follows the plugin's own asset list (it used the app build's global list before, which would have stayed empty for the website).
- `clients/universal/vite.rails-ocr.config.ts`: `ocrAssets({ tesseract: "always", ppocr: "always" })`. Models present: PP-OCR models, dictionary, ort wasm and glue, the ONNX engine chunk and its Worker, plus manifest entries. Models absent or one wrong: output identical to before (Tesseract only).
- `clients/universal/src/services/ocr/railsOcrEngine.ts` (new; moved there by the lead so the Production source archive, which lists `src/services/ocr`, includes it): `selectRailsEngine`. ONNX when the bundle has the module and `ppocrAssetsInManifest` is true (needs Worker and WebAssembly); otherwise Tesseract.
- `clients/universal/src/railsOcr.ts`: uses `selectRailsEngine`. Everything Rails sees is unchanged (the `_browser_ocr` partial, data attributes, `[data-ocr-*]` hooks, status messages, cancel, `pagehide`/Turbo cleanup). Pixel-only input is kept: the ONNX Worker decodes with `createImageBitmap`; Tesseract still uses `platformPixelDecoder`. No IndexedDB model cache for either (D-24); `purgeLegacyModelCache` stays.
- Tests: `test/railsOcr/engineSelection.test.ts`, `test/railsOcr/bundleManifest.test.ts`.

## Evidence

- Vitest (`--maxWorkers=2`): `test/railsOcr`, `test/ocrOnnx/ocrAssets.test.ts`, `test/ocrAssetsPlatform.test.ts`: 27 passed, 0 skipped (verified models are in `clients/universal/ocr-models`). PASS.
- Production-style build to `$TMPDIR` (`vite build --config vite.rails-ocr.config.ts --outDir $TMPDIR/... --emptyOutDir`, deleted afterwards): PASS. 64 MB total; `ocr/onnx/` holds 6 files (det 9.9 MB, rec 21.2 MB, cls 0.6 MB, dict 75 kB, ort wasm 14.8 MB, glue 25 kB), manifest lists them. Tesseract-only was about 18 MB, so the image grows by about 46-47 MB.
- Headless Chromium (playwright-core with chromium_headless_shell-1255, static server, partial's form markup, synthetic canvas receipt "SYNTHETIC COFFEE ... TOTAL $10.25"): PASS. ONNX path: status ready in about 4.5 s, 7 onnx requests, 0 Tesseract requests, 0 off-site requests, no IndexedDB databases, review text exact, preview total 10.25 USD, Save enabled. Fallback (manifest without onnx entries): Tesseract path, same text, 0 off-site. Harness: scratchpad `harness.mjs` (not committed; throwaway).
- Rails: `RAILS_ENV=test bin/rails test test/services/finance/local_ocr_test.rb test/integration/ocr_notices_test.rb` against the local test DB: 8 tests, 0 failures. PASS. These do not exercise the bundle.
- `test/ocr/railsBrowser.real.test.ts` (needs a disposable Rails test server and the built bundle in public/finance-ocr): NOT TESTED. Equivalent browser behaviour was covered by the harness above, not by that file.
- Not changed or touched: `public/finance-ocr/` (still the old Tesseract-only local build, not in git), Docker, `ops/cloud-run/*`.

## Production Docker patch (NOT applied; needs owner approval D2 together with the pipeline owner)

`ops/cloud-run/rails.Dockerfile`, stage `browser_ocr`. The build context must let `fetch-models.mjs` run: it needs network access to the lock-file URLs (hash-verified), or a verified model cache copied in. Option A (download, verified, fails the build on mismatch):

```diff
 FROM assets AS browser_ocr
 WORKDIR /src
 COPY clients/universal/package*.json clients/universal/
 RUN cd clients/universal && npm ci --no-audit --no-fund
 COPY packages packages
 COPY clients/universal clients/universal
 COPY bin/build-web-ocr bin/build-web-ocr
+# PP-OCRv6 models: fetched and verified against models.lock.json (exit 1 on any mismatch). Never in git.
+RUN cd clients/universal && node src/services/ocr/onnx/models/fetch-models.mjs \
+ && node src/services/ocr/onnx/models/fetch-models.mjs --check
 RUN bin/build-web-ocr
```
(plain `node .../fetch-models.mjs` downloads what is missing and verifies.) Option B (no network at build time): `COPY ocr-models-verified/ clients/universal/ocr-models/` from a CI-prepared directory, then the same `--check` line. `.dockerignore` must not exclude `clients/universal/ocr-models` in B. If the models are missing, `vite build` silently ships Tesseract only, so keep the `--check` step to make a missing model a build failure rather than a silent downgrade.

Also required, in the same release:

1. `bin/build-web-ocr` PREBUILT check (`BILLIE_WEB_OCR_PREBUILT=1`): add `public/finance-ocr/ocr/onnx/PP-OCRv6_{det,rec}_small.onnx` to the asset list, so a prebuilt bundle without models fails.
2. `ops/cloud-run/source.sh` line 9 `ocr_inputs`: no longer needed for the engine file (moved under `src/services/ocr`); for Option A, `clients/universal/src/services/ocr/onnx` (already covered by `src/services/ocr`) plus the lock file (inside it). Without this the source fingerprint ignores the new file. `ops/cloud-run/*` is held by codex-release-integration, so I did not edit it.

Image size impact: about +46-47 MB uncompressed in `public/finance-ocr` (gzip transfer to a browser is far less for wasm; models are about 31 MB, fetched only on first read and cached by the HTTP cache). OCR stays off in Production (`Finance::LocalOcr.enabled?`), so nobody downloads them until it is turned on.

## Can Tesseract leave the website once D2 ships?

Technically yes: after D2, Production's bundle contains PP-OCR and `railsOcr.ts` prefers it. Remaining reasons to keep Tesseract for now: (a) browsers without Worker or WebAssembly SIMD fall back to it, (b) a PP-OCR load or runtime failure after the manifest check has no fallback (the v1 engine reports page errors, the reader shows the failure message). Removing it later means: drop `tesseract: "always"` and the `tesseractEngine` branch in `selectRailsEngine`, and update `bin/build-web-ocr` and the notices. Suggest one release with both, then remove.
