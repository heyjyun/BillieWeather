# Agent F3: financial document recognition quality (Stage F)

Label `claude-fc3986bc-f3`, lead `claude-fc3986bc`. Status: DONE (2026-12-04). F2's leftover claims (workerCore.ts,
runners/product.ts, test/ocrOnnx/performance.test.ts, RESULTS.md) were handed to F3 and committed with this work.

## Root cause of the degraded statement rows (66.0 %)

From the bench's per-row output (`results/raw/product-wasm.jsonl`, grouped by `bench/metrics.py rows_of`), the
degraded tier has 9 statements with 144 rows. 95 were exact and 49 were lost:

| lost rows | document | cause | layer |
| ---: | --- | --- | --- |
| 16 | en-statement-rot90 | text read correctly, but in the sideways frame: whole columns became "rows" | missing page orientation |
| 16 | en-statement-rot180 | read correctly upside down; rows in reverse order, right to left | missing page orientation |
| 13 | en-statement-skew3 | 3° tilt: the date/description of one row grouped with the amounts of the next, and dates misread on tilted crops (`04/04` -> `0/0o`) | missing deskew (row grouping + recognition) |
| 3 | en-statement-blur | decimal point recognised as `-` (`82,525-38`, `-43-20`, `-483-30`) | recognition |
| 1 | en-statement-damage | one stained line (`07/09`) turned 180° by the line classifier and read as `60/L0` | 0/180 line classifier |

Detection was never the cause (all lines found), and neither column assignment nor the parser was.

## What was built

- `clients/universal/src/services/ocr/onnx/orientation.ts` (new, no model): it decides the page's quarter turn
  and skew from the geometry of the detected line boxes and the 0/180 classifier's votes.
  - Tall lines mean a sideways page. The vote on the quarter-turned crops then tells 90 from 270.
  - Most wide lines voted 180 means the page is upside down.
  - Skew is the median tilt of the long lines. It is corrected from 1° up to 20°.
  - `uncertain` is set when the votes split (agreement < 75 %), when the line directions are mixed, or when a
    turn has fewer than 3 clear votes.
- `pipeline.ts` (PIPELINE_VERSION 2):
  - Runs detection and the classifier, then decides the orientation.
  - If the page is confidently turned or tilted, it is resampled once and detected again. Only then is
    anything recognised, so the recogniser runs once.
  - A turned page that still does not look upright afterwards is reported uncertain.
  - An uncertain page is not turned. It is flagged instead of guessed.
  - Lines voted 180 are read both ways and the more confident reading is kept. Text is never edited.
  - Returns `{ width, height, rotation, skew, orientation: { confidence, uncertain } }`. Lines are in the
    upright frame.
- `workerCore.ts` forwards the frame. `onnxEngine.ts` then does the following:
  - Sets `OcrPage.rotation` and `OcrPage.skew`.
  - Drops `rotation_detection` from `unsupported`.
  - Uncertain page: sets `orientationUncertain`, puts the page in `reread` (so another engine reads it too) and
    adds the warning `orientation_uncertain`. The v1 face adds `unverified_reading`.
- `packages/finance-core/src/universal/ocr.ts`:
  - `OcrPage.skew?` and `OcrPage.orientationUncertain?` are kept by `parseOcrResult`, and malformed values are dropped.
  - `layoutToTable` caps every cell of an uncertain page at 0.5, which is below LOW_CONFIDENCE 0.9. Every row
    of that page is therefore `needs_review` / `low_confidence`, even when its balances reconcile.
- Bench:
  - `gen/generate.py --catalogue f3` produces a 25-document stress tier, written to `fixtures-f3/` (6.4 MB,
    deterministic). The main 121-document catalogue is byte-identical.
    - quarter turns, including 270, which the main set lacks;
    - skew of −4, −2, 5 and 8°;
    - low-contrast thermal receipts: `faded` keeps 22 % of the ink contrast, `fadedheavy` 12 %.
  - `runners/product.ts` reports the frame. `OCR_BENCH_ORIENT=0` gives the "before" pipeline.

Hard rule check: nothing corrects a value. A blurred `82,525-38` stays unreadable in finance-core and is not
re-parsed (test). An uncertain orientation goes to review. The both-ways reading only chooses between two
recogniser outputs.

## Measurements

Full tables: `tools/ocr-bench/RESULTS.md` §12; the data is in `tools/ocr-bench/results/f3-quality.json`. The
`product-wasm` configuration is the one that ships.

| Tier | amounts exact % | statement rows exact % | critical fields % |
| --- | --- | --- | --- |
| clean (18) | 100.0 → 100.0 | 100.0 → 100.0 | 100.0 → 100.0 |
| multilingual (35) | 99.8 → 100.0 | 98.2 → 100.0 | 90.5 → 90.5 |
| degraded (54) | 99.2 → 99.4 | 66.0 → 97.9 | 92.2 → 98.7 |
| complex (14) | 100.0 → 100.0 | 100.0 → 100.0 | 97.2 → 100.0 |
| stress (25, new) | 99.0 → 100.0 | 1.8 → 100.0 | 85.3 → 100.0 |

There were 0 per-document regressions. The only rows still lost are the 3 blurred ones (decimal point read as `-`); they
are flagged for review, not corrected.

## Tests

- `cd clients/universal && npx vitest run test/ocrOnnx ../../packages/finance-core/test/ocrQuality.test.ts ../../packages/finance-core/test/universal.test.ts --maxWorkers=2`
  - `test/ocrOnnx/orientation.test.ts` (new) covers the decision cases, exact turns, the scripted pipeline
    (sideways, upright, turn still not upright, split votes read both ways) and, on the real models, the
    synthetic statement turned 90 and 180 and tilted 4°: rotation decided, every date read, rows top to bottom.
  - `test/ocrOnnx/engine.test.ts` gains two tests: a sideways page comes back upright with width and height
    swapped, and a page with split evidence ends up with `orientationUncertain` + `reread` + warnings (v2) and
    `unverified_reading` (v1). The old assertion that `rotation_detection` is unsupported was replaced by the
    opposite assertion, because the capability now exists.
  - `packages/finance-core/test/ocrQuality.test.ts` (new) covers:
    - uncertain page -> every row is reviewed with the same values;
    - cap per page;
    - contract parsing;
    - decimal misreads are unreadable;
    - 0/2/3-decimal precision;
    - negative styles (minus, Unicode minus, parentheses, trailing minus, DR/CR, contradiction refused);
    - a misread row is held with no amount.
- `npm run -s typecheck`: no errors in OCR or finance-core files. One unrelated `src/App.tsx` error from another session's work in progress.

## Reproduce the bench

```sh
cd tools/ocr-bench && bench/build_runners.sh
OMP_NUM_THREADS=2 .venv/bin/python -I bench/run.py product-wasm --suffix f3after --cold 0
.venv/bin/python -I gen/generate.py --catalogue f3 --out fixtures-f3        # identical bytes (manifest.sha256.json)
OMP_NUM_THREADS=2 .venv/bin/python -I bench/run.py product-wasm --suffix f3stress-after --cold 0 --fixtures fixtures-f3 --tiers stress
OCR_BENCH_ORIENT=0 OMP_NUM_THREADS=2 .venv/bin/python -I bench/run.py product-wasm --suffix f3stress-before --cold 0 --fixtures fixtures-f3 --tiers stress
```
`bench/score.py` only knows the four main tiers. Score `@`-suffixed runs and the `stress` tier with
`score.score_doc` / `score.aggregate`, as RESULTS.md §12 describes.

## Open gaps

- Blur: the decimal point is read as `-`. It is caught (unreadable, so reviewed) but not recovered. A sharpening
  or super-resolution pass on blurred crops is NOT TESTED.
- Korean: not done (no download, per the lead).
  - `korean_PP-OCRv5_mobile_rec` is 13.49 MB ONNX + 47 KB dictionary, Apache-2.0. It is already in the lab
    (`tools/ocr-bench/models`), so the lab needs no download.
  - Measured earlier: CER 12.4 % in the TypeScript pipeline, amounts 98.7 %.
  - Its dictionary has no ₩ ￥ 円 元, so it needs a language hint and a review rule for `W` (never a silent
    W->₩ rewrite without a Korean hint).
  - PP-OCRv6 small has no Hangul.
- Document-orientation model `PP-LCNet_x1_0_doc_ori` (6.8 MB, Apache-2.0): not needed. The geometry heuristic
  decides every rotated fixture. Not downloaded.
- Not covered: perspective (camera keystone), curved receipts, a page that is mostly one huge table of rotated
  headers (it would be reported uncertain), and real documents.
