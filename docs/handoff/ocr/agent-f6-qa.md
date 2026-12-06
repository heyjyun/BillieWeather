# Agent F6 — independent QA, security and release acceptance (Stage F handoff)

Label `claude-fc3986bc-f6`. Lead `claude-fc3986bc`. Claims: `docs/qa/ocr`, `clients/universal/test/ocr-acceptance`,
this file. Implementation code is read-only for me; defects go to [DEFECTS.md](../../qa/ocr/DEFECTS.md) (D-25 on)
with an owning agent (F1 security, F2 performance, F3 quality, F4 platforms, F5 UX).

## State

- Phase 1 started 2026-12-03 14:13 CST at `main` 40006998 (load average 200 → 90, free disk 8.1 GiB).
- Results go to DEFECTS.md (Stage F section) and ACCEPTANCE_MATRIX.md (Stage F table).

## Reproduce

```sh
cd clients/universal
npx vitest run --maxWorkers=2 --reporter=json --outputFile=$TMPDIR/f6/full.json      # full client suite
npx vitest run --maxWorkers=2 test/ocr/appleVision.real.test.ts test/ocr/chain.real.test.ts \
  test/ocr/tesseract.real.test.ts test/ocr/browser.real.test.ts --reporter=json --outputFile=$R  # doctor.sh gate
BILLIE_OCR_REAL_ORCHESTRATOR=1 npx vitest run --maxWorkers=2 test/ocrOrchestrator
npx vitest run --maxWorkers=2 test/ocrOnnx
BILLIE_QA_APP_BINARY=$TMPDIR/billie-a1-qa/billieweather npx vitest run --config test/ocr-acceptance/vitest.config.ts --maxWorkers=2
docs/qa/ocr/scripts/inspect-dev-app.sh
```
