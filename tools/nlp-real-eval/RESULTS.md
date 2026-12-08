# Extended evaluation framework: results (all SYNTHETIC)

Every figure below is **synthetic**: the bench dev/validation corpora (never the sealed split), the OCR fixtures
(`tools/ocr-bench/fixtures/truth.json`, undegraded) and the receipt-match fixture. Mocked L4 systems are labelled
`mocked-model` in the reports and are never combined with the others. There are no real-data results yet.
Provenance rules: `provenance.ts` (synthetic | public | mocked-model | real); mixing labels in one aggregate throws.

Run: `tools/nlp-real-eval/synth.sh [--out f.json]` (NLP), `tools/ocr-bench/eval/run.sh [--out f.json]` (OCR).
Tests: `vitest run --root . tools/nlp-real-eval tools/ocr-bench/eval`. Lexicon 2026.12.10.

## NLP, system `v2` (shipped arrangement), synthetic

| | dev (603) | validation (360) |
| --- | --- | --- |
| accuracy / wrong-auto | 99.7% / 0.2% | 96.1% / 2.5% |
| ECE / Brier | 0.084 / 0.012 | 0.086 / 0.037 |
| high-confidence (>= apply) wrong | 1 / 574 | 9 / 305 |
| merchant hit rate | 97.5% | 93.8% |
| kind accuracy | 98.8% | 99.7% |
| latency p50 / RSS peak | 0.014 ms / 92 MB | 0.018 ms / 113 MB |

Validation error causes: 6 false positive on unknown, 3 missed with merchant known, 2 missed no merchant,
2 wrong same parent, 1 wrong cross parent. Baseline (legacy keywords) accuracy: 34.8% dev, 38.6% validation.
Region breakdown here is a language proxy only (synthetic cases carry no currency).

## OCR on synthetic fixtures (text = the fixtures' own ground truth, so this measures docintel, not an OCR engine)

| | perfect text | 3% digit corruption |
| --- | --- | --- |
| receipts (21): total exact | 100% | 76.2% |
| receipts: all four fields exact | 52.4% (currency often not printed) | 42.9% |
| statements (13): balance chain proven | 84.6% | 0% |
| statements: rows exact / false proof | 84.6% / 0 | 12.5% / 0 |
| analyze latency p95 | ~11 ms | ~10 ms |

Findings: two statement fixtures (en-statement-minus, en-statement-mono) are misread even on perfect text and are
correctly left unproven. Matching (ReceiptMatcher port, 22 fixture cases): level accuracy 100%, exact precision 100%, 0 wrong exact.
