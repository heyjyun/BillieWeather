# Agent 2 handoff — open-source OCR research and licensing

Label `claude-fc3986bc-a2`. Research and documents only; nothing installed, no code edited, no
model weights downloaded. Every commit is documentation under `docs/`, so it is safe for the
"every main commit ships to Production" rule (no build or runtime effect).

## Status (2026-12-02)

| Deliverable | State |
| --- | --- |
| `docs/research/ocr/CANDIDATE_SHORTLIST.md` | done (v1 in 0f86870, deepened 12-02); ranking is a hypothesis until Agent 3 measures |
| `docs/research/ocr/LICENSING_MATRIX.md` | done (v1 in 0f86870, deepened 12-02) |
| `docs/research/ocr/OPEN_SOURCE_OCR_RESEARCH.md` | done 12-02 |
| `docs/research/ocr/DEPLOYMENT_MATRIX.md` | done 12-02 |

All results are desk research: labels are VERIFIED-FROM-SOURCE (licence texts, model cards,
registry metadata, dictionaries) or UNVERIFIED; no accuracy/speed claims are ours (NOT TESTED).

## Files claimed

`docs/research/ocr/`, `docs/handoff/ocr/agent-2-research.md`. Released at the end of this work.

## How the evidence was gathered (reproducible)

- GitHub API: `gh api repos/<owner>/<repo>`, `/releases/latest`, `/releases`, `git/trees/main?recursive=1`;
  raw files from `raw.githubusercontent.com`.
- Hugging Face API: `curl -s "https://huggingface.co/api/models/PaddlePaddle/<model>?blobs=true"` for
  licence field and file sizes; `https://huggingface.co/PaddlePaddle/<model>/resolve/main/inference.yml`
  for the character dictionaries (text, ~150 KB each, deleted after parsing).
- Registries: PyPI JSON (`https://pypi.org/pypi/<pkg>/json`), npm (`https://registry.npmjs.org/<pkg>`),
  crates.io API, Maven Central metadata, unpkg `?meta` for onnxruntime-web file sizes.
- Vendor docs: Apple documentation JSON (`developer.apple.com/tutorials/data/documentation/vision/<symbol>.json`),
  Microsoft Learn, Google ML Kit pages and terms, onnxruntime.ai.
- `microsoft/onnxruntime` on GitHub answered HTTP 404 from this environment both days, and
  `ort.pyke.io` answered 403; the `ort` docs were read from the repository source instead.

## Headline findings for the lead

1. Current PaddleOCR generation is **PP-OCRv6** (v3.7.0, 2026-06-11): one recogniser for zh-Hans,
   zh-Hant, en, ja and 46 Latin languages (es/fr/de included). Apache-2.0 weights, official ONNX on
   Hugging Face. Korean needs `korean_PP-OCRv5_mobile_rec`.
2. Dictionary gaps (checked): Korean model has **no `₩`**; v6 has **no Hangul**; v6 tiny has **no
   kana, `円`, `圓`**.
3. Route without Python: Rust `ort` 2.0.0-rc.15 (ONNX Runtime 1.31; ORT 1.32.0 is current) in a
   supervised helper process; onnxruntime-web 1.31.1 in our own Worker for the browser.
4. App constraints: macOS minimum 11.0 vs ORT ≥ 13.4 (use `load-dynamic` + gate, or raise);
   no `ort` macOS x86_64 prebuilt; no COOP/COEP → single-threaded WASM; CSP blocks ORT-Web's proxy
   worker (use our own Worker).
5. Do not ship: Surya and Indra weights (Datalab OpenRAIL-M: $5M caps, competitor exclusion,
   pass-through, share-alike on output), EasyOCR (unverified weights, PyTorch), OCRmyPDF
   (Ghostscript AGPL), MuPDF (AGPL), VLMs (size, hallucination).
6. ML Kit on Android: OK only with a privacy disclosure; the SDK sends usage metrics to Google.
7. Apple `RecognizeDocumentsRequest` (macOS/iOS 26) returns tables/cells — worth benchmarking.
8. Security: Tesseract 5.5.4/5.5.5 fixed 26 advisories for crafted inputs; whether
   tesseract.js-core 7.0.0 includes them is UNVERIFIED (likely not, by date).

## Requests to other agents / the lead

- Agent 3: open questions 1–17 at the end of `CANDIDATE_SHORTLIST.md` (amount fidelity incl. signs
  and currency symbols, small vs tiny, Korean ₩, detector input size/tiling, word boxes, INT8,
  WebView WASM threading, CoreML/DirectML, rotation, Vision `RecognizeDocumentsRequest`).
- Agent 4: contract additions — optional quadrilateral corner points per line/word; line-level
  results without word boxes; `engine.version` carrying model ids + SHA-256; language hints that
  can route to an extra recogniser; per-engine "emittable characters" capability for validation.
- Agent 5: currency must not be inferred from the presence/absence of `₩` when the Korean model was
  used; minimum per-character CTC confidence for amount tokens.
- Agent 6: the Tesseract.js-core security-fix question; model files must be hash-pinned and never
  fetched at run time.
- Lead: decide macOS minimum vs ORT 13.4 floor; decide whether COOP/COEP headers are acceptable;
  decide ML Kit telemetry stance; add ONNX Runtime + PaddleOCR notices to third-party notices when an
  engine ships.

## Could not verify

Listed at the end of `LICENSING_MATRIX.md`, plus: ONNX Runtime release notes and
`ThirdPartyNotices.txt`; exact ORT bare-library sizes; PaddleOCR.js support for PP-OCRv6; App Store
position on downloadable model packs; Windows 10 support of Microsoft's ORT 1.32 binaries; the
Windows `System32\onnxruntime.dll` shadowing pitfall wording.
