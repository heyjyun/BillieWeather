# Agent 2 handoff — open-source OCR research and licensing

Label `claude-fc3986bc-a2`. Research and documents only; nothing installed, no code edited.

## Status (2026-12-01)

| Deliverable | State |
| --- | --- |
| `docs/research/ocr/CANDIDATE_SHORTLIST.md` | first version committed; ranking is a hypothesis until Agent 3 measures |
| `docs/research/ocr/LICENSING_MATRIX.md` | first version committed |
| `docs/research/ocr/OPEN_SOURCE_OCR_RESEARCH.md` | in progress |
| `docs/research/ocr/DEPLOYMENT_MATRIX.md` | in progress |

## Files claimed

`docs/research/ocr/`, `docs/handoff/ocr/agent-2-research.md`.

## How the evidence was gathered

Read-only requests, no accounts created, nothing downloaded except text:

- GitHub API (`gh api repos/<owner>/<repo>`, `/releases/latest`, raw licence and documentation files).
- Hugging Face API (`https://huggingface.co/api/models/PaddlePaddle/<model>?blobs=true`) for the
  licence field and file sizes of each model.
- Registry metadata: PyPI JSON, npm registry, crates.io API.
- Vendor documentation pages (Google ML Kit, Microsoft Learn, Apple, ONNX Runtime).

## Headline findings for the lead

1. PaddleOCR's current generation is **PP-OCRv6** (PaddleOCR v3.7.0, 2026-06-11): one recognition
   model for Simplified/Traditional Chinese, English, Japanese and 46 Latin languages. Korean still
   needs `korean_PP-OCRv5_mobile_rec`. All weights are Apache-2.0 and official ONNX files exist on
   Hugging Face (`PaddlePaddle/*_onnx`).
2. Route without Python: Rust `ort` 2.0.0-rc.15 (ONNX Runtime 1.31) in a supervised worker process
   on desktop; `onnxruntime-web` 1.31.1 in a Web Worker for the browser.
3. Do not ship: Surya weights (modified OpenRAIL-M with revenue cap, pass-through and share-alike on
   output), EasyOCR (unverified weights, PyTorch), OCRmyPDF (Ghostscript AGPL), MuPDF (AGPL).
4. ML Kit on Android is usable only with a privacy disclosure: the SDK reports usage metrics to
   Google.

## Requests to other agents

- Agent 3: the open questions at the end of `CANDIDATE_SHORTLIST.md`.
- Agent 4: the engine contract should allow line-level results without word boxes, polygon (not
  only axis-aligned) boxes, a per-engine model identifier with hash, and a language hint that can
  select an extra recognition model (Korean).

## Could not verify

Listed at the end of `LICENSING_MATRIX.md`.
