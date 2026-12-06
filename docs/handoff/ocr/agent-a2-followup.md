# Agent A2: OCR accuracy / performance follow-up (Stage F, A8 + C4)

Label `claude-e5a1502e-a2`, lead `claude-e5a1502e`. **Synthetic documents only** (tools/ocr-bench); no real-world accuracy claim.
Full tables: tools/ocr-bench/RESULTS.md §15. Summary JSON: tools/ocr-bench/results/a2-followup.json.

## Status

| Task | Status |
| --- | --- |
| A8 curled statements with description-only long lines | IMPLEMENTED + TESTED (PIPELINE_VERSION 5) |
| C4 recognition batch 2 | IN PROGRESS |

## A8 (done)

- Cause: the long lines of `de-statement-curve` are all descriptions on the left; their median angle was taken as skew,
  so the page was deskewed by +1.4° and the bend then looked insignificant. Right-hand columns stayed displaced.
- Fix (`orientation.ts`): `rowPairSamples` pairs each box with its nearest right neighbour of the same row (similar
  thickness, ≥ 50 % vertical overlap, span ≥ 3 thicknesses, gap < 40 % width); `decideFlattening` adds these pair angles
  to the long-line fit only when the long lines alone do not decide; one outlier trim; > 25 % trimmed or residual > 0.6°
  = uncertain. Decisions the long lines already make are unchanged.
- Result (product-wasm): `de-statement-curve` 1/16 → 16/16 rows (flattened); `de-statement-curveheavy` 0/16, now
  flagged uncertain (was neither). 0 per-document regressions on stressA 37 / main 121 / stress 25; main and stress
  identical, nothing newly flattened or flagged.
- Tests: `test/ocrOnnx/orientation.test.ts` (curled statement measured from rows; flat statement untouched; rows that no
  bend lines up not flattened). The extrapolation test's right-hand boxes are now thicker so they form no row pairs
  (with row pairs a right-hand column of the same thickness is evidence, which is the point of A8).

### Request to the lead (lead-owned files, not edited)

`clients/universal/test/ocr-fixtures/curved-statements.json` is the engine output of pipeline 4. Pipeline 5 output for
the same two pages is in `tools/ocr-bench/results/a2-curved-statements.v5.json` (same rows, new `page`). With it,
`ocrCurvedStatement.test.ts`'s safety assertions pass (no wrong row valid, before and after the answers), but the first
assertion `expect(draft.needs.length).toBeGreaterThan(0)` fails for `de-statement-curve`: the page now reads correctly,
the draft asks nothing, and its 17 rows are all `rejected` (none valid). Suggested: assert
`draft.needs.length > 0 || draft.rows.every((row) => row.status !== "valid")` (or that wrong valid rows are []) and swap
in the v5 fixture. The current fixture still passes and still guards finance-core, so nothing is broken meanwhile.

## Claims

`clients/universal/src/services/ocr/onnx/{orientation.ts,pipeline.ts}`, `clients/universal/test/ocrOnnx/{orientation.test.ts,pipeline.test.ts}`,
`tools/ocr-bench/RESULTS.md`, `tools/ocr-bench/results/raw`, `tools/ocr-bench/results/a2-followup.json`,
`tools/ocr-bench/results/a2-curved-statements.v5.json`, this note.

## Reproduce

```sh
cd tools/ocr-bench
# a product runner bundle outside onnx/ (does not disturb other sessions' bundles): esbuild runners/product.ts ... --outfile=<dir>/onnx/product-runner.mjs
# with <dir>/models and <dir>/node_modules symlinked to tools/ocr-bench's
OCR_BENCH_PRODUCT_RUNNER=<dir>/onnx/product-runner.mjs .venv/bin/python -I bench/run.py product-wasm --suffix a2A --cold 0 --fixtures fixtures-a --tiers stressA
OCR_BENCH_PRODUCT_RUNNER=... .venv/bin/python -I bench/run.py product-wasm --suffix a2main --cold 0
OCR_BENCH_PRODUCT_RUNNER=... .venv/bin/python -I bench/run.py product-wasm --suffix a2stress --cold 0 --fixtures fixtures-f3 --tiers stress
.venv/bin/python -I bench/compare.py product-wasm@c240A product-wasm@a2A --fixtures fixtures-a
```

## Open gaps

- Heavy curl on statements (`de-/en-statement-curveheavy`, bow 3 % of the width): flagged, not recalled (0/16 rows).
  Nearest-overlap row pairs join neighbouring rows once the bow moves a column by more than half a row; a fix needs
  row matching that survives that (e.g. order-based matching of date and balance columns, or a vote over bend models
  anchored at the table edges). Not attempted: aliasing on periodic tables makes it risky.
- Real camera photos: NOT TESTED.
