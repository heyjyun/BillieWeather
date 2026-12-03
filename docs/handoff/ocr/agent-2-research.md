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

## Stage C task (2026-12-02): Rails hardening for Agent 6's D-02, D-03, D-11

| Defect | Change | Files |
| --- | --- | --- |
| D-03 LocalOcr deadlock above 64 KB | `run` uses `Open3.popen3(..., pgroup: true)`, drains stdout and stderr in reader threads, caps stdout at 8 MB (stderr kept to 64 KB, rest dropped), and on timeout kills the whole process group and reaps the child. If the command exits but something it started keeps stdout open, the group is killed after 1 s. `timeout:`/`max_output:` keywords for tests. | `app/services/finance/local_ocr.rb` |
| D-02 PDF inflate bomb | New `Finance::PdfInflateGuard.within_limit?`: inflates every non-image Flate stream in 4 KB chunks and stops once the total passes 32 MB, before pdf-reader sees the file (pdf-reader inflates whole streams, so a 10 MB upload could become ~10 GB). Receipt `pdf_text` now runs the guard plus an 8 s `Timeout` (pdf-reader's text extraction is Ruby code, measured: `Timeout` interrupts it). Statement extractor runs the guard before its existing 12 s timeout. | `app/services/finance/pdf_inflate_guard.rb` (new), `receipt_ingestion.rb`, `pdf_statement_extractor.rb` |
| D-11 receipt API body cap | `before_action :refuse_large_body` (first): `Content-Length` above `MAX_BASE64 + 1 MB` (≈ 14.3 MB) → 413 `{"error":"too_large"}` before parsing. | `app/controllers/client_api/v1/receipts_controller.rb` |

User-visible changes:
- Receipt PDF over the inflate limit or the 8 s limit: no new message; the receipt is stored with
  `text_unavailable` and the person types the details, as for any unreadable PDF.
- Statement PDF over the inflate limit: the existing "This PDF could not be read…" message
  (`billie.backend.pdf_unreadable`).
- Receipt API body above ≈ 14.3 MB: HTTP 413 `too_large` instead of a 422 `file_too_large` after
  parsing. Bodies below the cap behave as before.

Residual risk (not fixed, documented): streams that are not plain zlib before decryption (encrypted
PDFs with an empty user password) or that use another filter before Flate are skipped by the guard;
the time limits still bound CPU, but not memory, for those.

Tests: `test/services/finance/local_ocr_test.rb`, `test/services/finance/pdf_inflate_guard_test.rb`,
`test/integration/client_api_receipt_limits_test.rb`. They run from a `git archive HEAD` snapshot with
my files on top, against a separate local test database `untitled_application_test_a2ocr`
(`TEST_ENV_NUMBER=_a2ocr`), because the shared checkout holds other sessions' uncommitted migrations
(`db/migrate/20261202150000_unified_multi_currency_ledger.rb`, `20261201100300_…`, `db/schema.rb`), so
`bin/rails test` there stops with "Migrations are pending". Never Neon.

Disk: free space was 3.2–3.6 GB during this task, below the 4 GB stop line. This task downloads and
builds nothing; the snapshot (~70 MB) and the test database are removed at the end.

## Stage B task (2026-12-02): OCR third-party notices

Done (replacement session, same label). Before this, neither the app nor the website had any third-party
licence presentation (no About › licences screen, no NOTICE / THIRD_PARTY file, no Tauri bundle resource).

- `clients/universal/public/ocr/THIRD_PARTY_NOTICES.txt` (ships at `/ocr/THIRD_PARTY_NOTICES.txt` in every
  client build): components (PP-OCRv6 small det/rec + `ch_ppocr_mobile_v2.0_cls` + dictionary, onnxruntime-web
  1.31.1, tesseract.js 7.0.0, tesseract.js-core 7.0.0 and everything it compiles in, eng/chi_sim/chi_tra
  traineddata, pdf.js 4.10.38), the Apache-2.0 text once, the other licence texts at pinned commits, and ONNX
  Runtime 1.31.1 `ThirdPartyNotices.txt` in full, taken from the official PyPI wheel because the npm package
  has no copy and GitHub `microsoft/onnxruntime` answers 404 from here.
- `docs/legal/OCR_THIRD_PARTY_NOTICES.md`: summary, evidence, UNVERIFIED list, maintenance rule, and the
  suggested UI link.
- Not fetched: none. UNVERIFIED items are listed in the MD file.
- Lead request: add the "Open-source licences" link in `AboutSection.tsx` and `_about.html.erb` (wording in
  the MD file). Re-check the hashes of the model files when the ONNX assets are bundled.
- Finding for Agent 6: tesseract.js-core 7.0.0 embeds Tesseract `5.1.0-288-g2a9c1`, which predates the
  5.5.4 and 5.5.5 security fixes.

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
