# Agent A: OCR recognition accuracy (Stage F, continuous cycle)

Label `claude-e5a1502e-a`, lead `claude-e5a1502e`. Tasks A3–A6 of docs/progress/OCR_STAGE_F.md §8.2.
Every number here was measured on **synthetic documents** (tools/ocr-bench). These are not real-world accuracy figures.
Full tables: tools/ocr-bench/RESULTS.md §13. Summary JSON: tools/ocr-bench/results/a-accuracy.json.

## Status

| Task | Status |
| --- | --- |
| A3 reproduce F3 bench | TESTED: reproduced exactly (numbers below) |
| A4 blurred decimal point | IMPLEMENTED + TESTED (`amountRecovery.ts`, PIPELINE_VERSION 3) |
| A5 perspective / curl | IMPLEMENTED + TESTED (fixtures-a, `decideFlattening`/`flattenImage` in orientation.ts) |
| A6 Korean | lab measurement only, NOT shipped (OD-4); design note below |

Commits: see the end of this file.

## A3: reproduction (current main, before any A change)

`product-wasm@a3repro` (121 docs) and `product-wasm@a3stress` (25 docs, `OCR_BENCH_RECOVER=0`, identical to HEAD).

| Tier | RESULTS §12 after | reproduced |
| --- | --- | --- |
| clean / multilingual / degraded / complex amounts | 100.0 / 100.0 / 99.4 / 100.0 | identical |
| statement rows (degraded) | 97.9 | 97.9 |
| CER clean / multi / degraded / complex | 0.12 / 3.80 / 5.64 / 0.15 | identical |
| critical fields | 100.0 / 90.5 / 98.7 / 100.0 | identical |
| stress (25): rows / amounts / CER / critical | 100 / 100 / 8.82 / 100 | identical |

Per-document comparison against the §11 "before" run: 0 regressions, the same 16 improvements as F3 reported.
Wall time 1,289 s for 121 docs (wasm, 1 thread), load average 5.1 → 7.2 (1 min; 5-min 5.3 → 18.2), peak RSS 1,059 MB.

## A4: blurred decimal point

Root cause: PP-OCRv6 reads the blurred decimal point of 4 amounts on `en-statement-blur` as `-`
(`82,525-38`, `-43-20`, `-483-30`, `83,543-29`). finance-core already refuses them (unreadable → review).

What was built (`clients/universal/src/services/ocr/onnx/amountRecovery.ts`, wired in `pipeline.ts`):
- Candidate lines only: an amount-shaped token with a hyphen where the decimal mark belongs (grouped digits,
  3+ digits, or a sign before `-d{1,3}` at the end of the token). Dates (`08-02`, `2026-03-01`, `2026-03`),
  codes (`INV-2026-01`) and well-formed amounts are not candidates, so other pages pay nothing.
- The candidate's crop is re-read by the same recogniser on 5 views (contrast stretch + unsharp mask at two
  strengths, the same with white padding, gamma 2, a wide unsharp mask).
- A re-read is accepted only if it equals the first reading except that each suspicious hyphen became `.` or
  `,` (not the token's own grouping mark), at confidence ≥ 0.9; at least 2 views must agree on the same text and
  no view may accept a different one.
- An accepted recovery is never a confident value: the line's confidence is capped at 0.85 (< LOW_CONFIDENCE
  0.9, so finance-core marks the row `needs_review`/`low_confidence`), the pipeline line carries
  `recovery: { original, method: "decimal_reread" }`, and both engine faces add the warning `decimal_recovered`.
- Option `recover: false` turns it off (bench: `OCR_BENCH_RECOVER=0`).

Measured (product-wasm, before = a3repro, after = a4after):

| | before | after |
| --- | --- | --- |
| degraded statement rows | 97.9 % | 99.3 % |
| degraded amounts | 99.4 % | 99.9 % |
| blur sub-tier rows / amounts | 81.2 / 95.2 % | 93.8 / 98.8 % |
| other tiers, stress (25), stressA blur 1.8/2.6 | unchanged | unchanged |
| per-document regressions | | 0 (121 + 25 + 37 docs) |

3 of the 4 hyphen readings were recovered, all to the true value; `83,543-29` stays unreadable (only one view
agreed) and is reviewed. No recovery happened on any other document.

Latency: only pages with a candidate pay. `en-statement-blur`: recovery 3.4 s of a 22.3 s page (recognition
14.9 s), wasm 1 thread, load ≈ 20 (20 extra crops: 4 lines × 5 views). Every other page: a regex per line.

Not recovered, by design: a decimal comma read as the grouping point on `de-statement-blur2.6` (`164.95`,
`60.143.53` for 164,95 / 60.143,53, 6 amounts). The pipeline does not know the locale, the views did not change
the reading (tested), and finance-core already refuses all of them with a `,` decimal (new test).

## A5: perspective and curled pages

Fixtures: `gen/generate.py --catalogue a --out fixtures-a` (tier `stressA`, 37 docs: blur 1.8/2.6 × 6, and
keystone / keystone-side / keystone-combo / curve / curveheavy × 5). Deterministic; the main and f3 catalogues
are byte-identical (manifest and truth compared).

Before the fix every geometric page read its amounts exactly (100 %); what failed was row grouping:
keystone-side (camera turned sideways, line direction changes ~10° from top to bottom) and curled pages.

Fix (`orientation.ts` `decideFlattening` / `flattenImage`, wired in `pipeline.ts` after the quarter turn/deskew):
- Fit angle = c0 + cy·v + cx·u over the long lines (weighted by length).
- Act only when the variation is ≥ 2° and ≥ 4 standard errors from zero (clean pages: t < 3) and the fit
  explains the lines (residual ≤ 0.6°).
- Columns are shifted vertically, out(x, y) = in(x, y + d(x, y)), so the lines become horizontal; the page is
  detected again; one refinement round; a rest ≥ 2° afterwards makes the page uncertain.
- A bow measured only from long lines covering < 70 % of the text width (a statement whose long lines are all
  descriptions) is NOT flattened (measured: it lost rows) and the page is reported uncertain (review).
- Option `flatten: false` (bench `OCR_BENCH_FLATTEN=0`).

Measured (product-wasm, before = `@aA-before` = the pipeline before Agent A, after = `@a5A`):

| stressA sub-tier (docs) | rows | CER | critical fields |
| --- | --- | --- | --- |
| keystone-side (5) | 75.0 → **100.0** | 14.39 → 0.29 | 80.0 → 100.0 |
| curve (5) | 53.1 → 53.1 | 8.31 → 6.13 | 86.7 → 93.3 |
| curveheavy (5) | 3.1 → 3.1 | 22.44 → 18.42 | 73.3 → 86.7 |
| keystone, keystone-combo, blur 1.8/2.6 | unchanged | unchanged | unchanged |
| all 37 | 79.2 → 81.9 | 5.87 → 3.36 | 91.9 → 97.3 |

Amounts were 99.2 % before and after. There were 0 per-document regressions on stressA, on the main 121 (`@a3repro` → `@a5after`) and on the f3 stress 25 (`@a3stress` → `@a5stress`).

Which pages were acted on:
- 12 stressA pages were flattened.
- `en-statement-curveheavy` was reported uncertain.
- No page of the 121 or of the 25 was flattened or newly flagged.

Cost: only flattened pages pay one or two extra detection + classification passes, plus a warp of 16–311 ms. Their
detection time went from 1.1–5.5 s to 1.5–10.1 s. The median flattened page went from 6.2 to 7.0 s, but the two runs
had different loads (76 → 12 and 13 → 6). Other pages pay arithmetic only.

## A6: Korean (lab only; not shipped, OD-4)

`OCR_BENCH_REC=korean_PP-OCRv5_rec_mobile` swaps the recogniser in the bench's product runner (lab only; the app,
models.lock.json and clients/universal/ocr-models are untouched). Product pipeline, node backend, 1 thread, the 5
`ko-*` documents:

| | PP-OCRv6 small (shipped) | korean_PP-OCRv5 mobile |
| --- | --- | --- |
| CER | 30.7 % | 2.8 % |
| amounts exact | 100 % (digits survive) | 98.7 % (1 miss: a receipt total) |
| critical fields | 33.3 % | 60.0 % |
| statement rows | 100 % | 100 % |

Every remaining critical-field miss is the currency: the Korean dictionary has no `₩` (nor `￥ 円 元`; it has
`원`), so `₩336,000` is read `W336,000` (once `#33,600`).

Design note (for OD-4, not implemented):
- Route by language hint: Korean only when the person or the document metadata says `ko`; never by guessing
  from a first read (PP-OCRv6 fails silently with high confidence on Hangul, which is why `language:ko` is
  refused today).
- `₩` review rule: with a Korean hint, a token `W` + digits/grouping in an amount position may be offered as KRW
  **in review only** (capped confidence, warning `currency_from_w`), with the printed text kept. Without a
  Korean hint, `W` is never treated as ₩. Never a silent W→₩ rewrite.
- `#` before digits on a Korean page: unreadable, review.
- Prerequisite: OD-1 (KRW in the ledger currency list); ship the 13.5 MB model on demand, not in every bundle.

## Files

Changed: `clients/universal/src/services/ocr/onnx/{amountRecovery.ts (new), pipeline.ts, orientation.ts,
onnxEngine.ts}`, tests `clients/universal/test/ocrOnnx/{amountRecovery.test.ts (new), orientation.test.ts,
engine.test.ts}`, `packages/finance-core/test/ocrQuality.test.ts`, `tools/ocr-bench/{gen/generate.py,
bench/compare.py (new), bench/run.py, runners/product.ts, fixtures-a/ (new), RESULTS.md, results/a-accuracy.json}`.
Not touched: workerCore.ts, ortRuntime.ts, worker.ts, the orchestrator and its tests.

Note for the performance agent: `PipelineLine.recovery`, `PipelinePage.flatten` and `PipelineTiming.flatten /
recover` are new optional fields; workerCore forwards `lines` as they are (the trace reaches onnxEngine), but
`flatten` is not forwarded to OcrPage (no contract field; lines are in the flattened frame, as with skew).

## Reproduce

```sh
cd tools/ocr-bench && bench/build_runners.sh
OMP_NUM_THREADS=2 .venv/bin/python -I bench/run.py product-wasm --suffix a5after --cold 0
OMP_NUM_THREADS=2 .venv/bin/python -I bench/run.py product-wasm --suffix a5stress --cold 0 --fixtures fixtures-f3 --tiers stress
OMP_NUM_THREADS=2 .venv/bin/python -I bench/run.py product-wasm --suffix a5A --cold 0 --fixtures fixtures-a --tiers stressA
# before: OCR_BENCH_RECOVER=0 OCR_BENCH_FLATTEN=0 with the same build (= the pipeline before Agent A)
.venv/bin/python -I bench/compare.py product-wasm@<before> product-wasm@<after> [--fixtures fixtures-a]
.venv/bin/python -I gen/generate.py --catalogue a --out fixtures-a   # identical bytes (manifest.sha256.json)
OCR_BENCH_REC=korean_PP-OCRv5_rec_mobile .venv/bin/python -I bench/run.py product-node-t1 --suffix ko --cold 0 --langs ko
```
Tests: `cd clients/universal && npx vitest run --maxWorkers=2 test/ocrOnnx test/ocrOrchestrator test/ocrPlatforms ../../packages/finance-core/test/ocrQuality.test.ts ../../packages/finance-core/test/ocrContract.test.ts`

## Open gaps

- Curled statements whose long lines are only descriptions: `de-statement-curve` and `de-statement-curveheavy` lose
  15/16 rows and are neither flattened nor flagged, because their bend is not significant.
  - Amounts are exact; the rows pair the wrong cells.
  - Whether finance-core's balance reconciliation catches this is NOT TESTED. That check is the next step.
  - A possible fix is a field estimated from short amount boxes or from row pairs.
- `83,543-29` (one of 4 blurred hyphens) is not recovered: only one view agreed. It stays in review.
- Decimal comma read as a grouping point (`164.95` on a German page): not recoverable without a locale in the
  pipeline. finance-core refuses it (review).
- The recovery trace is per pipeline line and as a result-level warning. `OcrLine` has no field for it (contract
  change: lead decision). The flatten field is not in `OcrPage`; boxes are in the flattened frame.
- All results are synthetic. Real camera photos, real blur and real curl: NOT TESTED.
- Korean: lab only (OD-4, OD-1).

## Commits

- `4ba133f0`: bench, fixtures-a (37 docs), compare.py, run.py.
- `7024a89e`: A4 recovery + A5 flattening, tests, product runner switches.
- `6a1afc89`: RESULTS.md §13 and results/a-accuracy.json. This handoff file is left uncommitted for the lead (docs/handoff/ocr is lead-claimed).
