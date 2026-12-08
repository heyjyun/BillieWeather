# OCR H3–H10 master campaign record

Durable state of the campaign the owner authorized on 2026-12-08 (stages H3–H10, one coordinated campaign). A new
session resumes from this file, not from conversation history. Session label: `claude-451006f0`.

Last updated: 2026-12-08, after the blind-2 run and the H5 core (branch `ocr-h3-h10`, commit `41ab218b`).

## State on 2026-12-08 (claude-fccdda19)

Recorded by session `claude-fccdda19-docs` on 2026-12-08. Earlier sections are kept as written; lines they make stale
are marked "superseded 2026-12-08". Git history was not rewritten.

- **Commits ahead:** `git rev-list --count origin/main..main` returns **99** on 2026-12-08. The "45 ahead" figure in
  section 4 is stale, and so is the "79" in the continuous registry header, which is also superseded by this count.
  The count changes with every commit; re-run the command rather than trusting this number later.
- **H9 is done as a benchmark only.** The native ONNX Runtime benchmarks and stage report are committed as `bf7d1772`
  (`docs/progress/OCR_STAGE_H9_REPORT_zh.md`). The commit states that product runtime is unchanged; the native path is a
  benchmark, not a shipped runtime. The H3–H10 merge into `main` is `cbb8d101`.
- **Branch and worktree:** the `ocr-h3-h10` branch is fully merged into `main`; `git log main..ocr-h3-h10` is empty.
  The worktree `../BillieWeather-ocr-h1` has no uncommitted changes (`git -C ../BillieWeather-ocr-h1 status --short`
  is empty). The worktree and branch are NOT deleted here; their removal remains owner decision D-18.
- **Follow-on work** continues in `docs/progress/OCR_CONTINUOUS_ENGINEERING_CAMPAIGN.md`. This file is the record of
  the H3–H10 campaign only.

---

## 1. Current stage

**Campaign closed out on 2026-12-08.** All eight stages have committed code or measurements and a Chinese stage report;
`ocr-h3-h10` is merged into local `main` at `cbb8d101` after a full regression under Node 24.15.0 (tsc clean, vitest
4274 passed / 0 failed / 16 skipped). The consolidated report and owner decision table (D-1 to D-22) are in
`docs/progress/OCR_H3_H10_FINAL_REPORT_zh.md`. Everything after `c47ca4fb` is **post-blind-2**; a blind-3 set is needed
before any new unseen-document claim.

Not done, and why: `main` is not pushed (D-1, Render Auto-Deploy cannot be verified from this Mac); nothing is deployed
to Development and no GUI check was made (this Mac has no Development runtime, D-22); no real documents (D-2); Rails
tests not run (no local test database, D-6). Later results not in the sections below: H5 on real engines and H9 are in
their stage reports; the term tables landed at `e47eb001` with the validated-script gate left unchanged.

## 2. Stage status

| Stage | Status | Commits | Notes |
| --- | --- | --- | --- |
| H1 | done, in local `main` (`06927d90`) | | |
| H2 | done, merged into local `main` (`9f4ba92a`) | | |
| H3 | first version frozen and blind-tested | `a456cd58` | order-free columns, stray numeric columns, totals rows, inherited dates, positional opening/closing, sections with per-section currency |
| H4 | first version frozen and blind-tested | `10c9ce84` | era/Minguo/Buddhist/compact dates, two-digit-group year position, asterisk fill, grouped whole units |
| H5 | core implemented (post-blind) | `41ab218b` | alternates as candidates, date-disagreement signal, selective second reading; real-engine evaluation pending (agent collecting engine output under `tools/ocr-bench/results/h5-engines/`) |
| H6 | first version frozen and blind-tested | `c47ca4fb` | arithmetic sale structure; total vs amount due / tendered / change |
| H7 | implemented | `5375cc2d` | in-memory store only; no persistent adapter, no UI |
| H8 | implemented | `e2baf62f` | suggestions only; not exported from `index.ts`; no UI |
| H9 | not started (superseded 2026-12-08, see below) | `bf7d1772` | wait for the engine agent to finish with `tools/ocr-bench` (shared `node_modules`) |
| H10 | review, plan, fuzz suite done; one fix applied | `84f9e5aa` | Rails log filter `:lines`/`text`; Rails tests could not run (no local test database) |
| Blind-2 | run once | corpus `be142d85`, bench `3785e0e3`, result `7a96bbcf` | strict: 487 verified, 0 wrong (ub95 0.61 %), coverage 13.6 %; +context 636 / 0 |

Agents still running when this was written (their output lands in the worktree uncommitted): engine harness
(`tools/ocr-bench/h5/`, `results/h5-engines/`), unit tests (`packages/finance-core/test/docintel/h3h6/`), Dev shadow
integration (`clients/universal/src/...`). Verify their tests before committing their files.

## 3. Dependency graph

```
H3 layout (sections, grid, inherited dates) ──► H4 semantics (per-section currency, era dates, direction)
        │                                              │
        ├──► H6 receipts/invoices (uses H3 rows, H4 amounts/terms)
        │                                              │
        └──► H2 safety re-evaluated on every stage ◄───┘
H5 fusion  : needs OcrResult from >= 2 engines; independent of H3/H4 code, consumes their constraints for candidate ranking
H7 feedback: needs stable IR field ids (H3/H4/H6 done first)
H8 matching: needs FinancialDocument (H3/H4/H6) and existing receipt/match.ts
H9 native ONNX: independent (src-tauri, tools/ocr-bench); can run any time (superseded 2026-12-08, H9 is done as a benchmark, see below)
H10 security: analysis can run any time; implementation after H7/H8 define what state is stored
Final: cross-stage integration + regression on the integrated commit
```

Module ownership inside this campaign (all under `packages/finance-core/src/docintel/` unless noted):

| Module | Stage | Owner |
| --- | --- | --- |
| `layout.ts`, `table.ts` (new), `statement.ts` | H3 | Fable |
| `lexical.ts`, `semantics/` (new) | H4 | Fable design, Sonnet tables/terms |
| `fusion/` (new) | H5 | Fable |
| `receipt.ts` | H6 | Fable design, Sonnet where routine |
| `feedback/` (new) | H7 | Fable design, Sonnet implementation |
| `matching/` (new) | H8 | Fable |
| `clients/universal/src-tauri` native ORT, `tools/ocr-bench` | H9 | Fable design, Sonnet bridge, Haiku runs |
| security tests, storage protections | H10 | Fable threat model, Sonnet tests |
| `safety/` | H2, kept | Fable; policy is not weakened to raise coverage |

## 4. Repository state (verified 2026-12-08 by a Haiku agent)

- Main checkout `/Users/helloworld/Documents/Develop/BillieWeather`, branch `main`, **45 ahead of `origin/main`** when last checked (H2 merged as `9f4ba92a`) (superseded 2026-12-08, see below: 99 ahead).
  Untracked `tools/nlp-bench/` there belongs to session `claude-f4e13327`: do not touch.
- Worktree `/Users/helloworld/Documents/Develop/BillieWeather-ocr-h1`, branch `ocr-h3-h10` (from `main` `9f4ba92a`). The campaign continues
  here (owner-authorized isolation); completed stages are merged into `main` through `ops/main-commit.sh lock`.
- `core.hooksPath` is not set on this Mac. Default Node is 26.13.1; the pinned one is 24.15.0
  (`mise exec node@24.15.0 -- ...`).
- Other sessions' claims (do not edit): `.mailmap`, `docs/handoff/task-01/*`, `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md`
  (claude-1aaecdfc); `tools/nlp-bench`, `packages/finance-core/{schema,src,test,fixtures}/nlp`, `app/services/finance/nlp`,
  `docs/architecture/nlp-v2` (claude-f4e13327).
- Open question to OCR in the coordination file (line 175): does any H-stage integration write finance rows, add a
  migration, or write local SQLite that syncs into finance rows? **Answer so far: no.** Tell them before adding either.
  FIE V2 reads `packages/finance-core/schema/currencies.json`; note any change to it there.

## 5. Blockers

| Blocker | State |
| --- | --- |
| Push of `main` | Policy (docs/dual-mac/GIT_SYNC.md, RELEASE_WORKFLOW.md) requires confirming in the **Render dashboard** that Auto-Deploy is Off before every push. No CLI/API check is documented; `render` and `gh` are not installed; no Render credential is on this Mac. `render.yaml` sets `autoDeployTrigger: "off"` but the docs say the dashboard setting is the one that counts. Not bypassed. Work stays local. |
| OCR model files | Resolved: fetched and hash-verified (git-ignored) in `clients/universal/ocr-models/` and `tools/ocr-bench/models/`. |
| Rails tests | No local test database on this Mac (`NoDatabaseError`); Rails-side tests of this campaign are written but not run. |
| Real documents | None authorized. All evaluation is synthetic unless the owner provides data. |

## 6. Existing capabilities to reuse (discovery, Sonnet agent, 2026-12-08)

- Engines: Apple Vision (Rust `src-tauri/src/ocr.rs` + Swift `src-tauri/ocr-apple`), PP-OCRv6 small via onnxruntime-web
  in a worker (`clients/universal/src/services/ocr/onnx/`), Tesseract.js disabled since Stage F1, Rails `local_ocr.rb`.
  Orchestrator `services/ocr/orchestrator/` is a fallback chain: no fusion today.
- The receipt path drops boxes (`receiptLinesFromPages`); the statement path (`universalImport.ts` → `createOcrDraft`)
  keeps the full `OcrResult`.
- Matching: `packages/finance-core/src/receipt/match.ts` (`matchReceipt`), Rails `receipt_reconciler.rb` (shared territory).
- Saved state: SQLite `import_templates`, `merchant_rules*`, `receipts.confirmed_fields`. No OCR-correction store.
- Native ONNX: Stage F lab measured x0.51 latency at 1 thread and x0.24 at 3 threads, +25 % RSS; deferred as OD-8
  (release-matrix task). `tools/ocr-bench/runners/onnx.ts` uses onnxruntime-node.
- Hardware: Apple M6, 12 cores, 16 GB, macOS 27.2.1; cargo 1.100.0.

## 7. Model assignments (measured subagent tokens; Fable's own use is not measurable in-session)

| Work | Model | Tokens |
| --- | --- | --- |
| Repository verification, push-policy reading | Haiku | 56,134 |
| Model fetch and environment | Haiku | 50,092 |
| Capability discovery for H5/H7/H8/H9/H10 | Sonnet | 64,457 |
| Merge of `main` into `ocr-stage-h2`, regression | Sonnet | 38,389 |
| Blind-2 corpus (independent author) | Sonnet | 346,202 |
| H7 learning module | Sonnet | 95,522 |
| H8 matching module | Sonnet | 111,084 |
| H10 review, plan, fuzz | Sonnet | 203,465 |
| H3/H4/H6 algorithms, H2 extensions, H5 fusion core, failure analysis | Fable | not measurable |
| Engine harness, unit tests, Dev integration | Sonnet | running |

## 8. Evaluation data discipline

`dev`, `heldout` and `blind-1` are all known regression data now. Every new claim about unseen documents needs a new
blind set written by an agent that has not read the implementation, run once on a frozen commit, result preserved.

## 9. Next executable tasks

1. Collect the three running agents; run their tests; commit their files by path.
2. H5: evaluate fusion on the real-engine outputs (`tools/ocr-bench/results/h5-engines/index.json`), write results.
3. H9: reproduce Stage F with onnxruntime-node vs wasm, session/thread/Core ML EP options, memory, cold/warm. (superseded 2026-12-08: done as a standalone benchmark in `bf7d1772`; see below)
4. Post-blind candidates (need a blind-3 before any unseen-data claim): card summary identity to solve section signs,
   pending/posted lists with the date under the row, receipt date disagreement between engines, families blind-2 showed
   at 0 % (date-last column, two-column landscape, date-group subtotals, carried-forward pages, newest-first, Thai).
5. Full regression on the integrated commit (pinned Node), merge `ocr-h3-h10` into `main` with
   `ops/main-commit.sh lock claude-451006f0 -- git merge --no-ff ocr-h3-h10`, then `ops/dev-update.sh status`.
6. Stage reports H3–H10 (Chinese) and `OCR_H3_H10_FINAL_REPORT_zh.md` with the owner decision table.

## 10. Recovery instructions

- Tests: `cd clients/universal && mise exec node@24.15.0 -- npx vitest run ../../packages/finance-core/test/docintel`.
- H2 evaluation: `H2_BENCH=known|blind|blind2 H2_BENCH_WRITE=1` on `.../test/docintel/safety/bench.test.ts`.
- Per-family probe on known data (scratch, uncommitted): `test/docintel/h3probe.test.ts` (`H3_SHOW`, `H3_REASONS`, `H3_WRONG`, `H3_RCPT`). It must print `WRONG=0` for dev, heldout and blind before any commit that touches `src/docintel`.
- Automatic resume after a usage limit has **not** been set up or tested on this Mac. Restart from this file.
- Rules that always hold: no ledger writes, no Production action, no force-push, no co-author trailers, synthetic data only.

## 11. Deferred owner decisions (running list; consolidated in the final report)

| ID | Stage | Decision | Recommendation |
| --- | --- | --- | --- |
| D-1 | all | Push `main` | Confirm Render Auto-Deploy Off in the dashboard, then `ops/git-sync.sh push main` |
| D-2 | all | Authorize real (redacted) documents for evaluation | Yes; the largest missing evidence |
| D-3 | H2 | Automatic ledger acceptance | Keep off |
| D-4 | H10 | Stop storing or encrypt `finance_receipts.ocr_text` in Production (plan steps 2–9) | Approve steps in order; no code in `app/` reads the column |
| D-5 | H7 | Persistent store for corrections (local SQLite migration) | Approve after coordination with the other campaigns |
| D-6 | H10 | Local Rails test database on this Mac, so tenant-isolation tests can run | Approve |
