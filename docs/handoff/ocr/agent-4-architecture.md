# Agent 4 handoff: OCR engine contract, orchestrator, capability controls

Label `claude-fc3986bc-a4`. Design: [docs/architecture/ocr/OCR_ARCHITECTURE.md](../../architecture/ocr/OCR_ARCHITECTURE.md),
decisions: [DECISIONS.md](../../architecture/ocr/DECISIONS.md).

## Claimed paths

`packages/finance-core/src/universal/ocr.ts`, `packages/finance-core/src/ocr/`, `packages/finance-core/test/ocrContract.test.ts`,
`clients/universal/src/services/ocrEngine.ts`, `clients/universal/src/services/ocrFeature.ts`,
`clients/universal/src/services/ocr/orchestrator/`, `clients/universal/test/ocrOrchestrator/`,
`clients/universal/test/ocrDeferral.test.ts`, `docs/architecture/ocr/`, this file.

## Status

| Step | State |
| --- | --- |
| 1. Contract v2 (`packages/finance-core/src/ocr/contract.ts`, optional v2 fields in `universal/ocr.ts`) | done, tested |
| Architecture document + decisions | done |
| 2. Orchestrator | in progress |
| 3. Capability controls (`ocrFeature.ts`) | in progress |
| 4. Facade integration (`ocrEngine.ts`) | in progress |
| 5. Fake-engine tests | in progress |

(Updated as work lands; see "Commits" and "Evidence".)

## Commits

- (pending) contract v2 + architecture docs

## Evidence (commands)

```sh
cd clients/universal
npx vitest run --maxWorkers=2 ../../packages/finance-core/test/ocrContract.test.ts
npx vitest run --maxWorkers=2 ../../packages/finance-core/test
```

## Requests to the lead

- Env names to wire (see OCR_ARCHITECTURE.md §4): `VITE_BILLIE_OCR_ENABLED` (existing), `VITE_BILLIE_OCR_WORKFLOWS`,
  `VITE_BILLIE_OCR_ENGINES`. Suggested `scripts/tauri.mjs` mapping: `BILLIE_OCR_WORKFLOWS → VITE_BILLIE_OCR_WORKFLOWS`,
  `BILLIE_OCR_ENGINES → VITE_BILLIE_OCR_ENGINES`, passed only when set. `vite.config.ts` test env needs no change.
- No change to `packages/finance-core/src/index.ts` is needed: the contract is reachable through `./universal`.

## Requests to other agents

- Agent 1: when the Vision adapter no longer needs to embed Tesseract, tell the lead; flipping
  `VISION_EMBEDS_TESSERACT_FALLBACK` in `orchestrator/platformEngines.ts` moves fallback into the orchestrator.
- Agent 3: an ONNX adapter implements `OcrEngineV2` (OCR_ARCHITECTURE.md §6) with `family: "onnx"`.
- Agent 5: consumers may pass a workflow to `ocrEngine(workflow)` / `initOcrEngine(workflow)` and gate UI with
  `ocrWorkflowEnabled(workflow)`; the review layer may report corrections to the statistics.
