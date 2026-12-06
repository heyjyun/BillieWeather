# Agent A2: OCR accuracy / performance follow-up (Stage F, A8 + C4)

Label `claude-e5a1502e-a2`, lead `claude-e5a1502e`. **Synthetic documents only** (tools/ocr-bench); no real-world accuracy claim.
Full tables: tools/ocr-bench/RESULTS.md §15. Summary JSON: tools/ocr-bench/results/a2-followup.json.

## Status

| Task | Status |
| --- | --- |
| A8 curled statements with description-only long lines | IMPLEMENTED + TESTED (PIPELINE_VERSION 5), commit a6a03ef6 |
| C4 recognition batch 2 | MEASURED, NOT SHIPPED (negative result, RESULTS §15) |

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

## C4 (done: negative result)

- Candidate: `REC_BATCH = 2` for recognition only (classifier batch stays 6), on top of the A8 pipeline.
- Accuracy (product-wasm): 0 regressions, 0 improvements on 37 / 121 / 25 (`@a2b2A`, `@a2b2main`, `@a2b2stress` vs
  `@a2A`, `@a2main`, `@a2stress`); small CER-only text changes.
- Paired perf (`perf@a2-c4-batch2`, 60 processes, load median 2.8): receipt x0.955 (32/48 faster), screenshot x0.993
  (20/40), statement x0.976 (21/34); peak RSS median 792 -> 836 MB. Only receipts beyond the +-3 % noise floor, so not
  shipped; `REC_BATCH` stays 6.
- Reproduce: copy `src/services/ocr/onnx` twice into `<dir>/{base,b2}/clients/universal/src/services/ocr/onnx` (symlink
  `clients/universal/node_modules`), set `REC_BATCH = 2` in the b2 copy, bundle `runners/perf.ts` with
  `--alias:@ocr-onnx=<copy>` into `<dir>/x/onnx/perf-{base,b2}.mjs` (x/models, x/node_modules symlinked), then
  `.venv/bin/python -I bench/perf.py --arm b6=<...>/perf-base.mjs --arm b2=<...>/perf-b2.mjs --rounds 2 --chunk 4 --suffix a2-c4-batch2`.
  Bundles were built directly with esbuild, not with build_runners.sh (which rewrites onnx/perf-runner.mjs).

## Claims (released at the end)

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
