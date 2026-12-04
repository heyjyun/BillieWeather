# Agent F1: Tesseract security remediation (Stage F)

Label `claude-fc3986bc-f1`, lead `claude-fc3986bc`. Started 2026-12-03, finished 2026-12-04. Commit: `4c98cfef`. Claims released.
Scope: D-15 (Tesseract 5.1.0 inside tesseract.js-core 7.0.0), D-24 (unverified IndexedDB model copy),
disabled engines left out of packages, no other way to start Tesseract.

## 1. What changed

| Area | Files | Effect |
| --- | --- | --- |
| Ship only enabled engines | `clients/universal/ocrAssets.ts`, `vite.rails-ocr.config.ts` | `tesseractAssetsWanted(env)` uses the same rule as `ocrFeature.ts`: OCR on, and the engine list (or the default list when unset) names `tesseract`, `browser` or `all`. Never on iOS/Android. Builds that fail that rule ship no `ocr/worker.min.js`, `ocr/core/*` or `ocr/lang/*`, and no manifest when nothing is shipped. The Rails website bundle passes `ocrAssets({ tesseract: "always" })` because its only engine is Tesseract and Rails switches it on at run time (`Finance::LocalOcr.enabled?`). **Side effect:** OCR-off builds (Production's default) also lose the 17 MB of Tesseract files they used to carry for nothing. |
| Entry-point guard | `src/services/ocrEngine.ts` | `tesseractForThisApp()` refuses before importing tesseract.js when neither Tesseract family is enabled (`tesseractAllowed()`). |
| D-24 | `src/services/ocr/tesseractEngine.ts`, `src/railsOcr.ts`, `src/services/ocr/legacyModelCache.ts` (new) | The engine accepts only `cacheMethod: "none"`, refuses anything else, and always starts the worker with `"none"`. The Rails page switched from `"write"` to `"none"`: models come from its own origin through the HTTP cache (one-year max-age). `purgeLegacyModelCache()` deletes the three old copies (`./eng|chi_sim|chi_tra.traineddata` in idb-keyval's `keyval-store`) and never creates the database. |
| Pixel-only input | `src/services/ocr/pixelInput.ts` (new), `tesseractEngine.ts`, `ocrEngine.ts`, `railsOcr.ts` | Apps and the website pass `pixels: platformPixelDecoder()`. Each page and each rotated copy is decoded by `createImageBitmap` plus a canvas. Tesseract receives an uncompressed 24-bit BMP that our code writes. The header and the shared policy are re-checked before decoding. The decoded pixel count must equal the header's. With no platform decoder (`null`) the page is refused; it is never sent encoded. Only Node tests and the benchmark leave `pixels` unset. Page width and height now come from the decoded image, which carries the EXIF orientation. |
| Rails server OCR | `test/services/finance/local_ocr_test.rb` | Test only: a `tesseract` on PATH is never run. |

Not changed: `vite.config.ts` (lead-owned) needs no change, because the plugin call `ocrAssets()` keeps its default.
`platformEngines.ts` (claimed by F4) is also unchanged.

## 2. Entry-point inventory (task 2)

| # | Path that can start Tesseract | Gate while `tesseract` and `browser` are off | Proof |
| --- | --- | --- | --- |
| 1 | `registerPlatformEngines` → `deps.tesseract` (desktop family `tesseract`, Web family `browser`) | `add()` checks `allowed(family)`; nothing is registered and the loader is never called | `tesseractEntryPoints` test 1 (macos/windows/linux/web × Dev list/OCR off), plus a control with the families on |
| 2 | Vision's embedded fallback (`VISION_EMBEDS_TESSERACT_FALLBACK`) | The constant is `false`. In the dormant `true` branch, `fallback = allowed("tesseract") ? … : undefined` | test 2: the constant is asserted, Vision is created without a fallback, and the guard line is checked in the source. The `true` branch was **NOT TESTED by run**; it cannot be switched without editing F4's file (request §6) |
| 3 | Any engine registered straight into an orchestrator | read-time `allowEngine` gives `disabled` | test 3 |
| 4 | `tesseractForThisApp()` (registration deps, `e2e/ocrHarness.ts`) | refuses before importing tesseract.js | test 4 (the module mock is never evaluated) |
| 5 | `registerOcrEngine()` facade | the orchestrator lists only allowed engines, so `ocrEngine()` is null and the engine is never called | test 5 (module re-imported with env `apple-vision,onnx`) |
| 6 | `src/railsOcr.ts` (website, separate bundle `/finance-ocr/reader.js`) | Loaded only by `finance/shared/_browser_ocr` when Rails `BILLIE_OCR_ENABLED=1`. It does not follow the app's engine list | test 6 pins the set of importers (`git grep`): only railsOcr, ocrEngine, tesseractEngine and the e2e harness |
| 7 | Rails `Finance::LocalOcr` (server) | Runs only `BILLIE_LOCAL_OCR_COMMAND` (documented as `billie-vision-cli`). There is **no** PATH lookup and no system-`tesseract` fallback | Rails test `a tesseract executable on PATH is never run…` |
| 8 | Test and bench code (`test/ocr/*.real`, `tools/ocr-bench/runners/tesseract.ts`) | Not in any build | — |
| 9 | Bundled JS | A Dev-list build still contains the small tesseract.js wrapper and the `tesseractEngine` chunk (JS only, about 20 KB). It has no worker, core or models, so it cannot run, and path 4 refuses first | full `vite build` (§4) |

## 3. Advisories after this work

| Advisory | Before | After |
| --- | --- | --- |
| CVE-2020-14153 (libjpeg 9a OOB read) | open, every JPEG | **mitigated by architecture**: in the apps and on the website, document JPEG bytes no longer reach the bundled libjpeg; they are decoded by the platform. Still in the binary, so it reopens if a caller drops `pixels` |
| CVE-2018-11212 (libjpeg 9a divide by zero) | open (possible) | **mitigated**, same reason |
| GHSA-jrf4 (UAF, multi-language), GHSA-fhxm (OOB write, wide images), GHSA-xwwv (hangs/crashes) | open | **still open wherever Tesseract runs**, because they are triggered by pixel content. **Not reachable** in builds without the Tesseract families (Dev app, Production OCR-off): neither the code nor the assets ship. Still reachable on the Rails website when `BILLIE_OCR_ENABLED=1`, and in any build that enables `tesseract`/`browser` |
| libpng/zlib advisories (already class ii) | mitigated by API use | additionally unreachable from documents: Leptonica only sees our BMP |
| D-24 | open | **fixed**, with a tamper test against the real tesseract.js loader |

Fixed outright: none of the 29 Tesseract advisories. That needs the rebuild in §5 or removal.

## 4. Evidence (2026-12-04, load average about 5)

| Check | Result |
| --- | --- |
| `vitest --maxWorkers=2 test/ocrSecurity test/ocrAssetsPlatform.test.ts test/tesseractLimits.test.ts test/ocrOnnx/ocrAssets.test.ts test/ocrOrchestrator/ocrAssetIntegrity.test.ts test/desktopOcr.test.ts test/privacy.test.ts` | PASS 122 / FAIL 1. The failure is `privacy.test > fetch(` on `src/pages/Reports.tsx`, someone else's uncommitted Reports work; it is not caused by these changes |
| `test/ocrSecurity/pixelInput.real.test.ts`: real tesseract.js WASM, decoded by Skia (`@napi-rs/canvas`) | PASS 5/5. Rows correct with pixels vs encoded: us-debit-credit 8/8 vs 8/8, us-signed-amount.jpg 6/6 vs 6/6, zh-cn 6/6 vs 6/6, zh-tw 4/6 vs 4/6, us-skew-3 8/8 vs 8/8; wrongButReady 0 |
| `modelCache.test.ts` tamper test (real `worker-script` loadLanguage, fake storage holding a tampered model) | PASS. `"write"` loads the tampered copy (baseline proves the defect). `"none"` never reads or writes the cache and loads the origin copy. The engine refuses `write`/`refresh` |
| `bin/rails test test/services/finance/local_ocr_test.rb` (Ruby 4.0.10, test env) | PASS 6/6 |
| `tsc --noEmit -p clients/universal` | No errors in F1 files. Exit 2 comes only from others' uncommitted `src/reports/*` and `test/reports/*` |
| Probe `vite build` (plugin plus a one-line entry, `--outDir $TMPDIR/…`, deleted) | `apple-vision,onnx`: no ocr/core, ocr/lang or worker (only ocr/onnx). `+tesseract`: all 7 Tesseract files. `browser`: 7 files (17 MB). OCR off: nothing. Rails config: 7 files. iOS `all`: nothing. PASS |
| Full app `vite build` with `VITE_BILLIE_OCR_ENABLED=1 VITE_BILLIE_OCR_ENGINES=apple-vision,onnx`, `--outDir $TMPDIR`, deleted | PASS: `ocr/` holds only THIRD_PARTY_NOTICES.txt, manifest.json and ocr/onnx/*; 61 MB total |
| Installed Dev.app contents | NOT TESTED (needs a Dev build of the commit; F6 can check it with `docs/qa/ocr/scripts/inspect-dev-app.sh` after deployment) |
| Real browser run of `platformPixelDecoder` (Chromium/WebKit) | NOT TESTED: the Node run uses Skia as a stand-in. `browser.real.test.ts` / `railsBrowser.real.test.ts` should be re-run by F6 |

## 5. Core rebuild plan (task 4): build BLOCKED(disk)

Upstream facts (read 2026-12-04, `npm view`, `gh api`):
- npm tesseract.js-core ends at **7.0.0** (2025-12-15); 6.1.2 is a backport published the same day. There is **no release with Tesseract 5.5.x**. tesseract.js ends at 7.0.0. Upstream's last commit is `acffef2b` "7.0.0".
- Recipe: `naptha/tesseract.js-core` `build.sh` → `build-scripts/build-{zlib,libtiff,openlibm,giflib,libpng,libjpeg,libwebp,leptonica,tesseract}.sh`. `build-with-docker.sh` uses `emscripten/emsdk:4.0.15`. Leptonica is built with `-DHAVE_LIBJP2K=0`. Tesseract is built with `-DWASM_BUILD=ON -DOPENMP_BUILD=OFF -DGRAPHICS_DISABLED=ON`, in 5 variants (plain/SIMD/relaxed-SIMD × LSTM-only/legacy).
- Tesseract comes from the **Balearica fork** at `2a9c1c49`. Compared with upstream 5.5.5 it is **31 commits ahead and 718 behind**, with merge base `fa4d4449` (2023-03-28). The 31 commits are the WASM build, embind exports, exif options, `SetImageFile`, JSON export, logging and SSE-for-WASM SIMD. A rebuild therefore means **porting those 31 patches onto 5.5.5**, not just bumping a submodule.
- Current upstreams: Tesseract 5.5.5 (2026-11-26), Leptonica 1.87.0 (2025-12-24; add `a0ca522b` if it is not in the tag).

Plan (reproducible; run from a scratch directory, never the checkout):
1. `git clone --depth 1 -b 4.0.15 https://github.com/emscripten-core/emsdk` → `./emsdk install 4.0.15 && ./emsdk activate 4.0.15`. This needs no Docker or global install. Size **≈1.6 GB**, about 5 min download.
2. Clone `naptha/tesseract.js-core@acffef2b` (no submodules). Add Tesseract `5.5.5` and rebase the 31 Balearica commits onto it. Expect conflicts in `CMakeLists.txt`, `baseapi.{h,cpp}` and `intsimdmatrixsse.cpp`; estimate 0.5–1 engineer-day. Publish the result as a pinned fork commit (our own GitHub fork, owner action).
3. **Because of the pixel-only boundary, build Leptonica 1.87 with no external image libraries**: `-DCMAKE_DISABLE_FIND_PACKAGE_{PNG,JPEG,TIFF,GIF,WebP,ZLIB,OpenJPEG}=ON` and `-DHAVE_LIBJP2K=0`. Leptonica's own BMP/PNM readers remain. This drops zlib, libpng, libjpeg, libtiff, giflib and libwebp from the core entirely, so their CVEs stop applying. tesseract.js gunzips models in JS, so nothing in the core needs zlib. Remove the matching `build-*.sh` steps and `-D*_LIBRARY` flags. (If encoded input must stay, use libjpeg-turbo 3.1.x, libpng 1.6.59+ and zlib 1.3.1/1.4 instead.)
4. Build only the 3 LSTM variants we ship (plain, SIMD, relaxed-SIMD), with `PROC=3` (replace the `/proc/cpuinfo` line, which does not exist on macOS) and OpenLibm kept.
5. Verify: `new TessBaseAPI().Version()` reports `5.5.5`; `strings` finds no `libpng`/`JFIF`/`WEBP`/`TIFF` in the wasm; `tesseract.real`, `pixelInput.real`, `browser.real`, `documentLimits.accept` and `TESSERACT_ADVISORY_REVIEW` §3a re-check. Hash the three `.wasm.js` files, vendor them under a gitignored path fetched by a pinned-hash script like `fetch-models.mjs` (they are build outputs, about 12 MB), and point `TESSERACT_ASSETS` at them. Update `THIRD_PARTY_NOTICES.txt`: remove libjpeg/libpng/zlib/libtiff/giflib/libwebp texts and set the Tesseract/Leptonica versions.

Disk peak: emsdk 1.6 GB + Emscripten sysroot cache 0.4 GB + sources 0.3 GB + Tesseract/Leptonica build trees about 1.0 GB (one variant at a time, `BUILD_CLEAN`) ≈ **3.3 GB, budget 4 GB**. Time: about 1.5 h machine time at `-j3` on this Mac (Tesseract about 15 min per variant × 3, plus libraries and emsdk), plus the patch port. With disk at 14–16 GiB and the 15 GiB floor, this is **BLOCKED(disk)**; it needs ≥ 19 GiB free to finish above the floor. Licensing for commercial redistribution: Tesseract Apache-2.0, Leptonica BSD-2, Emscripten MIT/NCSA, musl MIT, OpenLibm MIT/BSD. All are permissive, and attribution in THIRD_PARTY_NOTICES suffices. Removing the image libraries removes their notices.

Licensing of what ships now: no component was added. **Pre-existing gap** (for F5/lead): `ocr/worker.min.js` bundles tesseract.js's dependencies bmp-js 0.1.0 (MIT), idb-keyval 6.x (Apache-2.0), is-url (MIT), regenerator-runtime (MIT), wasm-feature-detect (Apache-2.0) and zlibjs (MIT). None is named in `public/ocr/THIRD_PARTY_NOTICES.txt`. The pixel boundary now relies on bmp-js's code path, so its MIT notice should be added.

## 6. Recommendation (task 5)

**Remove Tesseract from the app builds permanently (keep it disabled now; delete the code and dependency once ONNX is qualified on Windows/Linux/Web), and do not invest in the rebuild unless a no-ONNX platform appears.**

- Quality: PP-OCRv6 small beats Tesseract on every benchmark tier (`tools/ocr-bench/RESULTS.md`). Tesseract cannot read Japanese/Korean (CER 72–78 %), drops decimal points (`442.55` → `44255`), and takes 13–89 s on CJK pages.
- Fallback value: the ONNX engine runs on ONNX Runtime **WASM** in a Worker, so it covers the same targets Tesseract does (Windows/Linux WebView and the Web; `platformEngines.ts` already registers it on `web`). Apple Vision adds a second engine on macOS. Tesseract is only the last resort when ONNX's 47 MB of models are absent, which a correctly built OCR-on package never is.
- Size: −18.1 MB (10.7 MB gzip) per desktop/web package.
- Security and maintenance: 29 unfixed advisories in a 2022 fork that is 718 commits behind upstream. Upstream tesseract.js-core has no 5.5.x release. Keeping it means owning a WASM toolchain, a 31-patch fork and its CVE watch.
- Until removal, keep the controls in this note: Dev stays `apple-vision,onnx`; Tesseract files ship only with its families; pixel-only input; `cacheMethod: "none"`.
- The **Rails website** browser OCR is still Tesseract-only, with the three open content advisories, whenever Rails `BILLIE_OCR_ENABLED=1` (Production leaves it unset). Before turning website OCR on, move it to the ONNX WASM engine (F5 has web-parity scope) or accept the risk explicitly.

If a Tesseract fallback is ever required, take the rebuild in §5 (5.5.5, Leptonica without image libraries, pixel-only input). That closes all 29 advisories known today.

## 7. Requests

- **Lead**: no `vite.config.ts` diff is needed. Optionally make `ops/doctor.sh` stop running `tesseract.real`/`browser.real` for builds whose engine list has no Tesseract family.
- **F4** (`platformEngines.ts` owner): add an optional `visionEmbedsTesseractFallback?: boolean` in `PlatformEngineDeps`, defaulting to the constant, so that `tesseractEntryPoints` test 2 can run the dormant `true` branch with Tesseract disabled.
- **F6**: re-verify on the deployed Dev.app (no `ocr/core`, `ocr/lang` or `ocr/worker.min.js` in `Contents/Resources`), and re-run `browser.real` / `railsBrowser.real` with the pixel boundary.
- **F5**: add the bmp-js / idb-keyval / is-url / regenerator-runtime / wasm-feature-detect / zlibjs notices (§5).

## 8. Reproduce

```
cd clients/universal
npx vitest run --maxWorkers=2 test/ocrSecurity test/ocrAssetsPlatform.test.ts test/tesseractLimits.test.ts
PATH="$HOME/.local/share/mise/installs/ruby/4.0.10/bin:$PATH" RAILS_ENV=test bin/rails test test/services/finance/local_ocr_test.rb   # from the repo root
out=$(mktemp -d "$TMPDIR/f1-XXXX"); VITE_BILLIE_OCR_ENABLED=1 VITE_BILLIE_OCR_ENGINES=apple-vision,onnx node_modules/.bin/vite build --outDir "$out"; find "$out/ocr"; rm -rf "$out"
```
