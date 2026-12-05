# OCR third-party notices

Prepared 2026-12-02 by Agent 2 (`claude-fc3986bc-a2`) as an engineering compliance step. **This is not
legal advice and has not been reviewed by a lawyer.**

The notices that ship with the app are in
[`clients/universal/public/ocr/THIRD_PARTY_NOTICES.txt`](../../clients/universal/public/ocr/THIRD_PARTY_NOTICES.txt).
Vite copies `public/` into every client build, so the file is served at `/ocr/THIRD_PARTY_NOTICES.txt` in the
WebApp and bundled inside the Tauri apps. That file is the authoritative copy: it holds the full licence texts
(Apache-2.0 once, then MIT, BSD, zlib, libpng, IJG, libtiff, giflib, libwebp, OpenLibm, Emscripten, musl) and
ONNX Runtime's own `ThirdPartyNotices.txt`, text unmodified. This page summarises it and records how it was built.

Before this file, neither the universal client nor the website showed any third-party licences. There was no
About › licences screen, no `NOTICE` or `THIRD_PARTY*` file, and no Tauri bundle resource for them.
`AboutSection.tsx`, `about.rs`, `_about.html.erb` and `public/home/about.html.erb` show only build information.

## What ships

| Component | Version | Licence | Copyright | Shipped files | Modifications |
| --- | --- | --- | --- | --- | --- |
| PaddleOCR PP-OCRv6 small detector and recogniser, `ch_ppocr_mobile_v2.0_cls` orientation classifier, PP-OCRv6 small dictionary | RapidOCR 3.10.0 ONNX export | Apache-2.0 | PaddlePaddle Authors (Baidu); ONNX conversion by RapidAI | `PP-OCRv6_det_small.onnx`, `PP-OCRv6_rec_small.onnx`, `ch_ppocr_mobile_v2.0_cls_mobile.onnx` (SHA-256 in `tools/ocr-bench/models.lock.json`), dictionary text | RapidAI converted the weights to ONNX. BillieWeather did no retraining, fine-tuning or quantisation. The dictionary was extracted unchanged from the ONNX `character` metadata. RapidOCR's conversion notice is quoted in the TXT file. |
| ONNX Runtime Web, including onnxruntime-common | 1.31.1 | MIT | Microsoft Corporation | `ort.wasm*.min.mjs`, `ort-wasm-simd-threaded.{mjs,wasm}` | none |
| Tesseract.js | 7.0.0 | Apache-2.0 (contains MIT code © 2011 Jon Leighton) | Tesseract.js contributors | `ocr/worker.min.js` | none |
| tesseract.js-core | 7.0.0 | Apache-2.0 | tesseract.js-core contributors | `ocr/core/tesseract-core-{lstm,simd-lstm,relaxedsimd-lstm}.wasm.js` | none by us. Its Tesseract fork was modified upstream; changes are listed in the TXT file. |
| — compiled in: Tesseract (Balearica fork 2a9c1c49), Leptonica, libjpeg (IJG), libpng, zlib, libtiff, giflib, libwebp, OpenLibm, Emscripten runtime and musl | pinned submodule commits | Apache-2.0, BSD-2, IJG, libpng-2, zlib, libtiff, MIT, BSD-3 with patent grant, MIT/BSD/ISC, MIT or NCSA, MIT | see the TXT file | inside the WASM | none by us |
| Tesseract trained data eng, chi_sim, chi_tra | `@tesseract.js-data/*` 1.0.0, `4.0.0_best_int` | Apache-2.0 (the npm wrapper declares MIT) | Tesseract OCR authors | `ocr/lang/*.traineddata.gz` (SHA-256 in the TXT file) | none by us. The packagers converted the data to integer form and gzipped it. |
| — bundled into `ocr/worker.min.js` with Tesseract.js: bmp-js, idb-keyval, is-url, regenerator-runtime, wasm-feature-detect, zlibjs | 0.1.0, 6.3.0, 1.2.4, 0.13.11, 1.10.0, 0.3.1 (lockfile) | MIT, Apache-2.0, MIT, MIT, Apache-2.0, MIT | © 2014 @丝刀口; © 2016 Jake Archibald; is-url authors (no copyright line); © 2014-present Facebook, Inc.; © 2017 Google Inc.; © 2012 imaya | `ocr/worker.min.js` | none by us (TXT §1.7; MIT texts §3.13–3.16, taken unmodified from each package in `node_modules`). Added 2026-12-03 (F5) after F1 found them in the worker bundle. |
| PDF.js (`pdfjs-dist`) | 4.10.38, legacy build | Apache-2.0 | Mozilla Foundation | `pdf.mjs` and `pdf.worker.mjs`, bundled into the app's JavaScript. CMaps and standard fonts are not shipped. | none |

Not covered because nothing is redistributed: Apple Vision (an OS framework), and the Rails server's
command-line Tesseract (it runs on our server and is not given to users).

## Sources and evidence

- **ONNX Runtime licence and notices.** The `onnxruntime-web` npm package contains neither `LICENSE` nor
  `ThirdPartyNotices.txt`, and `github.com/microsoft/onnxruntime` returns HTTP 404 from this environment. Both
  files were therefore taken from Microsoft's official PyPI release `onnxruntime-1.31.1-cp312-cp312-win_arm64.whl`
  (wheel SHA-256 `fe8b9ac1…80d0bf1`). Only those two files were extracted, and the wheel was deleted afterwards.
- **Which notices apply to the WASM build.** Microsoft publishes one notices file for every ONNX Runtime build,
  so it is reproduced in full rather than cut down. Searching the shipped `.wasm` for identifying strings finds
  onnx, protobuf, abseil, Eigen, flatbuffers, nlohmann/json, SafeInt, re2, GSL and the Emscripten runtime.
- **ONNX Runtime JavaScript dependencies.** `flatbuffers`, `guid-typescript`, `long`, `platform` and
  `protobufjs` were not found in `ort.wasm.min.mjs` or `ort.wasm.bundle.min.mjs`, so they are not shipped. They
  belong to the WebGL back end.
- **What tesseract.js-core compiles in.** The component list comes from `.gitmodules` and `build-scripts/` at
  tag v7.0.0. Each licence file was fetched at the pinned submodule commit (libtiff `COPYRIGHT` through the
  GitLab API). The shipped WASM contains libjpeg, libtiff, WebP and GIF strings.
- **Model licences.** These are as recorded in `docs/research/ocr/LICENSING_MATRIX.md`: PaddleOCR `LICENSE`,
  Hugging Face `cardData.license`, and RapidOCR `python/MODEL_LICENSES.md` sections 5–8.

## UNVERIFIED

1. **ONNX Runtime files.** That the PyPI copies of `LICENSE` and `ThirdPartyNotices.txt` are byte-identical
   to the files at GitHub tag v1.31.1. Both are the same release of the same repository.
2. **WASM component list.** That this is the exact set of ONNX Runtime components in the WASM build. It is
   inferred from strings, and the full file is shipped anyway.
3. **OpenLibm.** Whether OpenLibm is actually linked into tesseract.js-core. It is built, so its notice is
   included.
4. **Emscripten and musl licence texts.** These were read from the emscripten `main` branch. The Emscripten
   version used to build each component is not published.
5. **Trained data.** Exact provenance of `@tesseract.js-data` `4.0.0_best_int`: which tessdata_best commit it
   came from and how it was converted.
6. **Model files the app will bundle.** That they are byte-identical to the hashes above. The ONNX engine's
   bundled assets were not in the tree when this was written. Re-check the hashes when they land. If a model
   is quantised or re-exported, the modification statement must be updated.

## Security note (not licensing)

The tesseract.js-core 7.0.0 binary reports Tesseract `5.1.0-288-g2a9c1` (fork VERSION file 5.3.0). It
therefore predates the Tesseract 5.5.4 and 5.5.5 security fixes for crafted inputs. This confirms the open
question raised for Agent 6.

## Maintenance

Update both files whenever an OCR component, model or version changes: `package.json` versions, `ocrAssets.ts`,
the ONNX asset list, or `models.lock.json`. If a model is quantised or re-exported, change its modification
statement.

## Where the link is (2026-12-03, Agent F5)

- Apps and client web build: Settings › Account › About BillieWeather shows "Open-source licences"
  (`ABOUT_LABELS.fields.licences`, six locales) linking to `/ocr/THIRD_PARTY_NOTICES.txt`. Vite copies `public/`
  into every client build. In the Tauri apps a link would navigate the whole window away and the opener plugin
  only opens `https://` URLs, so `AboutSection.tsx` reads the bundled file from the app's own origin and shows it
  inline; browsers open the file in a new tab.
- Website: `_about.html.erb` links the same path. `public/ocr/THIRD_PARTY_NOTICES.txt` is a tracked symlink to
  this client file (the Rails image contains `clients/universal`), so there is one copy of the text. The website's
  browser reader (`/finance-ocr/`, built by `vite.rails-ocr.config.ts` with `publicDir: false`) ships Tesseract.js,
  its worker libraries and PDF.js, which is why the website needs the link too.
