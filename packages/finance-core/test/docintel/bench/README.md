# H1 before/after bench

Scores the shipped pipeline ("baseline": `createOcrDraft` for statements and screenshots, `parseReceiptText` + `validateReceiptExtraction` + `receiptProven` for receipts and invoices, routed by the truth's docType) against `analyzeFinancialDocument` ("h1", and "h1+repairs" with `acceptRepairs: true`) on the same `OcrResult`s. Inputs: the synthetic corpus (`../corpus`, `buildCorpus(split)`) and the "replay" set (ten statements read by the real PP-OCRv6 engine, transactions only). Nothing here recognizes text; it measures everything after the engine.

Exact metric definitions are in the header comment of `score.ts`. Counts are printed next to every rate.

## Run

```
cd clients/universal
npx vitest run ../../packages/finance-core/test/docintel/bench --reporter=verbose --silent=false          # table only
H1_BENCH_WRITE=1 npx vitest run ../../packages/finance-core/test/docintel/bench --silent=false           # + tools/ocr-bench/results/h1-dev.json and h1-perf.json
H1_BENCH_SPLIT=heldout H1_BENCH_WRITE=1 npx vitest run ../../packages/finance-core/test/docintel/bench   # held-out split (prints "0 cases" when empty)
H1_BENCH_PERF=1 ...                                                                                      # latency/memory without writing files
NODE_OPTIONS=--expose-gc ...                                                                             # lets the memory numbers use a forced GC
```

`selfcheck.test.ts` checks the scorer's arithmetic on a four-case hand-made fixture.

## Reading the output

- The headline is `SILENT INCORRECT`: accepted values that are wrong / accepted values, with the case ids (first 20). It is printed, never asserted; thresholds are the lead's decision.
- `auto-accept coverage` is what a person no longer has to touch; read it together with the silent rate.
- `FALSE reconciliation` counts documents where the system claims its arithmetic holds although a key value is wrong.
- `ambiguous protected` is the share of ambiguous/unrecoverable cases the system refused to accept silently.
- `regressions` / `improvements` compare cases where every key value was right (see `keyCorrect` in `score.ts`).
- Results JSON (`h1-<split>.json`) has stable key order and no timestamps or paths: reruns on the same corpus diff cleanly. Breakdowns are by docType, corruption (a case counts under each of its corruptions, or "clean"), family, language and engine id.
- `h1-perf.json` (latency per document, 5 timed passes after a warm-up; heap before/after; peak RSS) is single-process Node on whatever machine ran it. It varies run to run and is not a device measurement.
