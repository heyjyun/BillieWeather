# OCR licensing matrix

Agent 2 (`claude-fc3986bc-a2`), reviewed 2026-12-01.

**This is an engineering review of published licence texts, not legal advice.** It records what the
licence files and model cards say on the review date and what that implies for shipping inside a
commercial application whose repository is public. Anything marked UNVERIFIED was not confirmed
from a primary source and must not be relied on. Licences of model weights are reviewed separately
from licences of code, because several projects publish permissive code with restricted weights.

Verdicts: **OK** (ship with the usual notices), **CONDITIONS** (ship only if the stated conditions
are met), **NO** (do not ship in the app).

## Summary of verdicts

| Item | What we would ship | Verdict |
| --- | --- | --- |
| PP-OCRv6 / PP-OCRv5 model weights (official PaddlePaddle ONNX repositories) | `.onnx` files and dictionaries | **OK** — Apache-2.0 |
| RapidOCR-converted PaddleOCR models | `.onnx` files from RapidOCR's registry | **OK** — Apache-2.0, add the conversion notice |
| PaddleOCR source code | nothing (reference only) | OK — Apache-2.0 |
| RapidOCR source code | nothing at runtime (benchmark tool) | OK — Apache-2.0 |
| ONNX Runtime (native, mobile, web) | shared library or WASM | **OK** — MIT; include its third-party notices |
| `ort` Rust crate | compiled in | **OK** — MIT OR Apache-2.0 |
| Tesseract engine, Tesseract.js, tesseract.js-core | WASM + JS | **OK** — Apache-2.0 |
| Tesseract traineddata (`tessdata`, `tessdata_fast`, `tessdata_best`, `@tesseract.js-data/*`) | `.traineddata` | **OK** — Apache-2.0 (npm wrappers declare MIT) |
| Apple Vision | system framework | **OK** — platform API, nothing redistributed |
| `Windows.Media.Ocr` | system API | **OK** — platform API, nothing redistributed |
| Google ML Kit Text Recognition v2 | closed SDK + bundled models | **CONDITIONS** — ML Kit Terms; SDK sends usage metrics to Google; must be disclosed |
| OpenCV / OpenCV.js | not needed; optional | OK — Apache-2.0 (4.5.0 and later) |
| pdf.js (`pdfjs-dist`) | already shipped | OK — Apache-2.0 |
| PDFium (via `pdfium-render`) | optional native PDF text/raster | OK — BSD-3-Clause/Apache-2.0 library, wrapper MIT OR Apache-2.0 |
| docTR / OnnxTR code and models | nothing (rejected on capability) | OK in principle — Apache-2.0 |
| MNN, ncnn | nothing now | OK in principle — Apache-2.0 / BSD-3-Clause |
| EasyOCR code | nothing | OK for code; **weights UNVERIFIED** → NO until verified |
| Surya code | nothing | Code Apache-2.0; **weights NO** |
| OCRmyPDF | nothing | Code MPL-2.0 (CONDITIONS); **requires Ghostscript, AGPL-3.0 → NO** |
| MuPDF (`mupdf` crate) | nothing | **NO** — AGPL-3.0 |
| PaddleOCR-VL 1.6 weights | nothing (too heavy) | Licence OK (Apache-2.0); rejected on size |
| Datalab Indra OCR 1.2.0 weights | nothing | **NO** — `datalab-openrail-m`, same $5M threshold model as Surya |
| GOT-OCR 2.0 weights | nothing | Model card says Apache-2.0 (HF `stepfun-ai/GOT-OCR2_0`); rejected on size (≈1.4 GB) |
| TrOCR weights | nothing | Model cards carry **no licence field** (HF `microsoft/trocr-*-printed`) → UNVERIFIED; rejected on size |
| `ocrs` models | nothing | HF `robertknight/ocrs` declares CC-BY-SA-4.0 (trained on HierText CC-BY-SA-4.0): share-alike on the model; rejected on capability |

## Detail per item

Column meaning: **Code** = licence of the source; **Weights** = licence of each model file we might
ship; **Data** = known training-data restrictions; **Runtime** = dependencies that end up in the
package; **Redistribution** = what must accompany the app.

### PaddleOCR and PP-OCR models

| Aspect | Finding | Source |
| --- | --- | --- |
| Code | Apache-2.0 | <https://github.com/PaddlePaddle/PaddleOCR/blob/main/LICENSE> (GitHub API reports `Apache-2.0`; latest release v3.7.0, 2026-06-11) |
| Weights | Apache-2.0 on every model card checked: `PP-OCRv6_{tiny,small,medium}_{det,rec}`, `PP-OCRv5_{mobile,server}_{det,rec}`, `korean_PP-OCRv5_mobile_rec`, `latin_PP-OCRv5_mobile_rec`, `PP-LCNet_x0_25_textline_ori`, `PP-LCNet_x1_0_doc_ori`, and the matching `*_onnx` repositories | Hugging Face API field `cardData.license: apache-2.0`, e.g. <https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx>, <https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx>, <https://huggingface.co/PaddlePaddle/korean_PP-OCRv5_mobile_rec_onnx>, <https://huggingface.co/PaddlePaddle/PP-LCNet_x0_25_textline_ori_onnx> |
| Data | The model cards and the PP-OCRv6 document describe an "in-house multi-scenario benchmark"; the training corpus is not itemised and no data licence is published. No restriction is stated on the weights beyond Apache-2.0. Provenance of training data: **UNVERIFIED** (not published). | <https://github.com/PaddlePaddle/PaddleOCR/blob/main/docs/version3.x/algorithm/PP-OCRv6/PP-OCRv6.en.md> |
| Runtime | None from Paddle if we only take ONNX files. | — |
| Redistribution | Apache-2.0 section 4: include the licence text, keep copyright/attribution notices, state changes if we modify (quantising or re-exporting a model is a modification). No `NOTICE` file was found for the models. | Apache-2.0 text; RapidOCR `python/MODEL_LICENSES.md` section 7 reaches the same conclusion |
| Commercial use | Permitted. | Apache-2.0 |
| Verdict | **OK.** Add PaddleOCR / Baidu attribution and the Apache-2.0 text to the app's third-party notices. Do not use the PaddleOCR or Baidu names in a way that suggests endorsement (Apache-2.0 section 6). | |

### RapidOCR

| Aspect | Finding | Source |
| --- | --- | --- |
| Code | Apache-2.0 (v3.10.0, 2026-10-08) | <https://github.com/RapidAI/RapidOCR/blob/main/LICENSE> |
| Weights | RapidOCR publishes its own statement: "All models registered in `rapidocr/default_models.yaml` are licensed under the Apache License, Version 2.0 (`Apache-2.0`), without exception." and "Copyright in the upstream model weights is held by Baidu and/or the applicable PaddleOCR rights holders. RapidOCR does not claim ownership of the upstream model weights." | <https://github.com/RapidAI/RapidOCR/blob/main/python/MODEL_LICENSES.md> |
| Excluded from that statement | "The `dict_url` and `fonts` entries in the registry are resources, not models, and are excluded from this declaration." Dictionaries come from PaddleOCR (Apache-2.0 repository); fonts are only used for visualisation and must not be shipped without checking each font's licence. | same file, section 6 |
| Converted artefacts | "A RapidOCR-converted artifact may not be byte-for-byte identical to an ONNX or other representation hosted by PaddlePaddle." The registry records a SHA-256 per file. Suggested modification notice is quoted in section 7 of that file. | same file, sections 5 and 7 |
| Runtime | Python package (`pyclipper`, `opencv-python-headless`, `Shapely`, `numpy`, …). Not shipped. | PyPI metadata for `rapidocr` 3.10.0 |
| Hosting | Models are served from ModelScope (`modelscope.cn`). The app must not download from there at run time; copy the files into our own release assets and pin hashes. | `python/rapidocr/default_models.yaml` |
| Verdict | **OK** for the model files, with the conversion notice. Prefer the official `PaddlePaddle/*_onnx` files where they exist, because the publisher of the weights and of the ONNX file is then the same party. |

### ONNX Runtime and `ort`

| Aspect | Finding | Source |
| --- | --- | --- |
| ONNX Runtime code | MIT. Current: PyPI `onnxruntime` 1.32.0 (2026-11-13); npm `onnxruntime-web` 1.31.1 (2026-10-26, MIT). | <https://pypi.org/project/onnxruntime/>, <https://www.npmjs.com/package/onnxruntime-web>. The GitHub repository `microsoft/onnxruntime` returned HTTP 404 from this environment on the review date, so the `LICENSE` and `ThirdPartyNotices.txt` files themselves were **not read (UNVERIFIED)**; the MIT statement is from the registry metadata. |
| Third-party notices | ONNX Runtime bundles protobuf, flatbuffers, abseil, Eigen (MPL-2.0, header-only), and others. Its `ThirdPartyNotices.txt` must be shipped with the binary. | UNVERIFIED on the review date for the reason above; confirm when the build is assembled |
| `ort` crate | `MIT OR Apache-2.0`, 2.0.0-rc.15 (2026-10-19), binds ONNX Runtime 1.31 (`ort-sys` description). Still a release candidate; there is no 2.0.0 stable. | <https://crates.io/crates/ort>, <https://crates.io/crates/ort-sys> |
| Execution providers | CPU, CoreML, DirectML, NNAPI, XNNPACK are part of ONNX Runtime (MIT). DirectML redistributable has its own Microsoft licence if `DirectML.dll` is bundled: **UNVERIFIED**, and not needed for the first version. | — |
| Verdict | **OK.** Ship ONNX Runtime's licence and third-party notices. |

### Tesseract, Tesseract.js and traineddata

| Aspect | Finding | Source |
| --- | --- | --- |
| Engine code | Apache-2.0 (5.5.5, 2026-11-26) | <https://github.com/tesseract-ocr/tesseract/blob/main/LICENSE> |
| Tesseract.js | Apache-2.0 (7.0.0, 2025-12-15); `tesseract.js-core` Apache-2.0 | <https://github.com/naptha/tesseract.js>, <https://github.com/naptha/tesseract.js-core> |
| Traineddata | `tessdata_best` README: "All data in the repository are licensed under the Apache-2.0 License, see file LICENSE." `tessdata_fast` and `tessdata` carry the same Apache-2.0 `LICENSE` file. | <https://github.com/tesseract-ocr/tessdata_best>, <https://github.com/tesseract-ocr/tessdata_fast/blob/main/LICENSE> |
| `@tesseract.js-data/*` npm packages | `package.json` declares `MIT` for the wrapper; the payload is Tesseract traineddata (Apache-2.0). Treat the data as Apache-2.0. | npm registry metadata for `@tesseract.js-data/eng` 1.0.0 |
| Dependencies | Leptonica (BSD-2-Clause) is compiled into the WASM core. **UNVERIFIED** from its licence file in this review; it is long-established and unchanged. | — |
| Security note (not licensing) | Tesseract 5.5.4 (2026-10-28) and 5.5.5 (2026-11-26) fix 17 and 9 security advisories for crafted images/models. Whether `tesseract.js-core` 7.0.0 (2025-12) contains them is **UNVERIFIED**; probably not, given the dates. Raised as an open question for Agents 3 and 6. | Tesseract releases API |
| Verdict | **OK.** Already shipped; make sure Apache-2.0 text and the Tesseract/Leptonica notices are in the third-party notices. |

### Platform OCR APIs

| Item | Finding | Verdict |
| --- | --- | --- |
| Apple Vision (`VNRecognizeTextRequest`, `RecognizeTextRequest`, `RecognizeDocumentsRequest`) | System framework governed by the Apple Developer Program licence; nothing is redistributed; runs on device. | **OK** |
| `Windows.Media.Ocr` | WinRT system API available since Windows 10 build 10240; nothing is redistributed. | **OK** |
| ML Kit Text Recognition v2 (Android) | Closed-source SDK under the ML Kit Terms, which incorporate the Google APIs Terms of Service. Input stays on the device ("ML Kit does not send that data and the resultant outputs to Google servers"), but "The ML Kit APIs also send metrics about the performance and utilization of the APIs in your app to Google" and "You are responsible for informing users of your app about Google's processing of ML Kit metrics data". Models count as "related software" that may not be reverse engineered. | **CONDITIONS**: disclose the metrics in the privacy policy and Play data-safety form; decide whether any third-party telemetry is compatible with the product's privacy promise. Source: <https://developers.google.com/ml-kit/terms> |

### Surya

| Aspect | Finding | Source |
| --- | --- | --- |
| Code | Apache-2.0 (0.24.0, 2026-11-13). Earlier versions were GPL-3.0; the current `LICENSE` is Apache-2.0. | <https://github.com/datalab-to/surya/blob/master/LICENSE> |
| Weights | "AI PUBS OPEN RAIL-M LICENSE (MODIFIED)". Attachment A, "2. Commercial": no use "(a) for any purpose if You (your employer, or the entity you are affiliated with) generated more than five million US Dollars ($5,000,000) in gross revenue in the prior year, except where Your Use is limited to personal use or research purposes; (b) … has raised more than five million US dollars ($5,000,000) in total equity or debt funding …; or (c) for any purpose if You … provides or otherwise makes available any product or service that competes with any product or service offered by or made available by Licensor or any of its affiliates." | <https://github.com/datalab-to/surya/blob/master/MODEL_LICENSE> |
| Pass-through | Section 4(a): the use restrictions "MUST be included as an enforceable provision by You in any type of legal agreement … governing the use and/or distribution of the Model", and section 5: "You shall require all of Your users who use the Model or a Derivative of the Model to comply". Shipping the weights would put these terms into our end-user licence. | same file |
| Output | Section 8 "Share-a-Like": "You agree to apply this License (to the exclusion of all others) to any and all copies of the Model, Derivatives of the Model, … and to the Output and any derivatives, changes or improvements to or of the Output." The output here is the user's own financial text. Section 9 reserves a right to "restrict (remotely or otherwise) usage of the Model". | same file |
| Verdict | **NO.** Even under the revenue threshold, the pass-through, share-alike-on-output and competition clauses are incompatible with a personal-finance product. A paid licence from Datalab would be a purchase, which is outside this program. |
| Indra OCR | Datalab's CPU-first ONNX reader (`datalab-to/indra-ocr` 1.2.0, updated 2026-11-24). Model card: `license: other`, `license_name: datalab-openrail-m`; "Code is Apache-2.0; model terms are in LICENSE. The model license is free for research, personal use, and qualifying startups below the $5M threshold". Full LICENSE text not read (**UNVERIFIED** whether identical to Surya's). Verdict **NO** for the same reasons. Note: `oar-ocr` can load Indra by name; that path must never be enabled. |

### EasyOCR

| Aspect | Finding | Source |
| --- | --- | --- |
| Code | Apache-2.0 (1.7.2, 2024-09-24; no release since) | <https://github.com/JaidedAI/EasyOCR/blob/master/LICENSE> |
| Detection weights | README: "Detection execution uses the CRAFT algorithm from this official repository … We also use their pretrained model." The CRAFT repository's `LICENSE` is MIT (Copyright NAVER Corp.). Whether that MIT file is meant to cover the pretrained weights, and the terms of the datasets CRAFT was trained on (SynthText, ICDAR sets), are **UNVERIFIED**. | <https://github.com/JaidedAI/EasyOCR/blob/master/README.md>, <https://github.com/clovaai/CRAFT-pytorch/blob/master/LICENSE> |
| Recognition weights | No per-model licence statement was found in the repository or on the model hub page. **UNVERIFIED.** | <https://www.jaided.ai/easyocr/modelhub/> |
| Runtime | PyTorch, torchvision, scikit-image, OpenCV. Not deployable without Python. | PyPI metadata |
| Verdict | **NO** (unverified weight terms and no deployment route). |

### OCRmyPDF

| Aspect | Finding | Source |
| --- | --- | --- |
| Code | MPL-2.0 (17.14.2, 2026-11-16). README: "This license permits integration of OCRmyPDF with other code, included commercial and closed source, but asks you to publish source-level modifications you make to OCRmyPDF." | <https://github.com/ocrmypdf/OCRmyPDF/blob/main/README.md> |
| Runtime | README: "OCRmyPDF requires external program installations of Ghostscript and Tesseract OCR." Ghostscript is distributed by Artifex under AGPL-3.0 or a commercial licence. Python dependencies include `pikepdf` (MPL-2.0), `pypdfium2`, `pdfminer.six`. | same README; PyPI metadata; Ghostscript licence <https://ghostscript.com/licensing/> (**not fetched in this review, UNVERIFIED wording**) |
| Verdict | **NO** as a shipped component (Python application + AGPL Ghostscript). Its design patterns are free to reuse. |

### docTR and OnnxTR

| Aspect | Finding | Source |
| --- | --- | --- |
| Code | Apache-2.0 (python-doctr 1.2.0, 2026-11-24; OnnxTR 0.10.0, 2026-11-23) | <https://github.com/mindee/doctr/blob/main/LICENSE>, <https://github.com/felixdittrich92/OnnxTR> |
| Weights | Published by Mindee under the same repository licence; per-model cards **not individually checked (UNVERIFIED)**. | — |
| Verdict | OK in principle; not shipped because there is no pretrained CJK recognition model. |

### PDF components

| Item | Licence | Verdict |
| --- | --- | --- |
| `pdfjs-dist` (already used for text layer and rasterisation) | Apache-2.0 (6.5.438 current; the app pins ^4.10.38) | OK |
| PDFium through `pdfium-render` 0.9.6 | Wrapper MIT OR Apache-2.0; PDFium BSD-3-Clause / Apache-2.0 (as packaged by `pypdfium2`: "BSD-3-Clause, Apache-2.0, dependency licenses") | OK; ship PDFium's notices |
| `hayro` 0.9.0 (pure-Rust PDF rasteriser) | Apache-2.0 OR MIT | OK; maturity NOT TESTED |
| `mupdf` crate / MuPDF | AGPL-3.0 | **NO** |
| Ghostscript | AGPL-3.0 or commercial | **NO** |

### Other runtimes and helpers

| Item | Licence | Source | Verdict |
| --- | --- | --- | --- |
| OpenCV 5.1.0 (2026-11-06) | Apache-2.0 | <https://github.com/opencv/opencv/blob/5.x/LICENSE> (GitHub API: `Apache-2.0`) | OK, but not needed |
| `@techstark/opencv-js` 5.0.0-release.1 | Apache-2.0 | npm registry | OK, but 14.7 MB unpacked; avoid |
| `clipper-lib` 6.4.2 (polygon offset used by DB post-processing in JS) | Boost Software License 1.0 (`BSL` in npm metadata) | npm registry | OK |
| MNN 3.6.2 | Apache-2.0 | GitHub API | OK |
| ncnn 20261020 | BSD-3-Clause plus zlib-licensed parts | <https://github.com/Tencent/ncnn/blob/master/LICENSE.txt> | OK |
| `oar-ocr` 0.11.1 (Rust PP-OCR pipeline on `ort`) | Apache-2.0 | crates.io | OK; keep `auto-download` off (it fetches from ModelScope) and do not enable its Datalab/VLM model paths |
| `@paddleocr/paddleocr-js` 0.4.2 | Apache-2.0 | npm | OK as code; its dependencies `@techstark/opencv-js` (Apache-2.0), `clipper-lib` (BSL-1.0), `js-yaml` (MIT), `onnxruntime-web` (MIT) are all permissive |
| `ocr-rs` 2.4.1 (Rust PP-OCR on MNN) | Apache-2.0 | crates.io | OK |
| `ocrs` 0.14.0 / `rten` 0.28.0 | MIT OR Apache-2.0; models trained on HierText (CC-BY-SA 4.0) | <https://github.com/robertknight/ocrs-models> | Code OK; model licence **UNVERIFIED**; rejected on capability |
| `tract-onnx` 0.23.11 | MIT OR Apache-2.0 | crates.io | OK |

## Notices the app must carry if the recommended set ships

1. Apache License 2.0 text (covers PaddleOCR models, Tesseract, Tesseract.js, traineddata, pdf.js).
2. Attribution line for the PP-OCR models: upstream project PaddleOCR, copyright Baidu / PaddlePaddle
   authors, licence Apache-2.0, with a statement of any modification (for example "quantised to
   INT8 by BillieWeather" or "converted to ONNX by RapidOCR").
3. ONNX Runtime MIT licence and its `ThirdPartyNotices.txt`.
4. `ort` crate licence (MIT or Apache-2.0) through the normal Rust dependency notice generation.
5. Existing Tesseract and Leptonica notices.
6. If ML Kit ships on Android: privacy-policy disclosure of ML Kit usage metrics.

## Not verified in this review

- ONNX Runtime `LICENSE` and `ThirdPartyNotices.txt` file contents (repository unreachable from this
  environment; registry metadata says MIT).
- Training-data provenance for PP-OCR models (not published).
- EasyOCR pretrained weight terms and CRAFT weight/dataset terms.
- docTR per-model licence cards.
- Exact Ghostscript licence wording (well known to be AGPL-3.0; page not fetched).
- DirectML redistributable terms.
- TrOCR weight licence (no licence field on the model cards); GOT-OCR 2.0 only from its card.
- Indra OCR full licence text.
- Whether PaddlePaddle's `*_onnx` repositories carry their own `LICENSE` file (the API licence field
  is Apache-2.0; the file list shows only `inference.json`, `inference.onnx`, `inference.yml`).
  Ship the Apache-2.0 text ourselves either way.
