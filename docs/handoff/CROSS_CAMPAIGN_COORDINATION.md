# Cross-campaign coordination: Performance and OCR

Asynchronous record between the two active campaigns. Facts below were read from the repository on
2026-12-08 (main 5e9f3e85); anything not read from a file is marked UNVERIFIED. Append to the dated
sections; do not rewrite other people's entries. Rules: AGENTS.md, docs/dual-mac/GIT_SYNC.md.

## Active campaigns

| Campaign | Lead / label | Checkout | Tracker |
| --- | --- | --- | --- |
| Performance | `claude-ef484535` | primary checkout, `main` | docs/operations/PERFORMANCE_2026-12-06.md |
| OCR (Stage H1, Financial Document Intelligence) | UNVERIFIED label (Stage F lead was `claude-fc3986bc`) | owner-authorized worktree `/Users/helloworld/Documents/Develop/BillieWeather-ocr-h1`, branch `ocr-stage-h1` | docs/progress/OCR_PROGRAM.md, docs/progress/OCR_STAGE_F.md, docs/handoff/ocr/ (no Stage H handoff committed yet) |

## Module ownership

- Performance: database performance, finance calculation architecture, query optimization, data loading,
  caching, frontend performance, performance regression tests.
- OCR: OCR engines, document recognition, receipt/statement extraction, OCR workflows and tests
  (`packages/finance-core/src/docintel/`, `packages/finance-core/src/receipt/`, `clients/universal/src/services/ocr/`,
  `tools/ocr-bench/`, `docs/handoff/ocr/`, `docs/qa/ocr/`).

## State of the OCR worktree (read-only inspection, 2026-12-08)

- `ocr-stage-h1` is at 5e9f3e85, identical to `main`: no commits, no diff against main.
- Untracked only: `packages/finance-core/src/docintel/` (constraints.ts, ir.ts, layout.ts, lexical.ts, about 970 lines)
  and `packages/finance-core/test/docintel/` (corpus/types.ts). Pure TypeScript, "no I/O", imports only
  `universal/ocr`, `amount`, `currency`, `dates`. No Rails, SQLite, job, CI or write-path changes seen.
- Planned scope beyond these files is UNVERIFIED (no Stage H plan document is committed).

## Shared interfaces

- `finance_receipts.ocr_text` (Rails column, reviewed OCR text, synced like ledger data; OD-7).
- Rails `app/services/finance/{account_capture,receipt_parser,receipt_reconciler,local_ocr,pdf_statement_extractor}.rb`
  create or parse OCR-derived rows. Performance does not plan to touch them.
- `packages/finance-core` is shared TypeScript; Performance plans no changes there.

## Planned migrations

| Side | Item | Status |
| --- | --- | --- |
| Performance | Possible additive Rails migration: per-user `finance_data_versions` table, bumped by statement-level PostgreSQL triggers on per-user finance tables (transactions, statements, receipts, bank accounts), used as a cache key. Note: db/schema.rb carries no triggers (PERFORMANCE doc section 8), so this may instead belong to the database replacement. | PLAN, not implemented |
| Performance | Possible new indexes on `finance_transactions` | PLAN |
| OCR | None found in the worktree or main. Stage F only listed OD-1 (KRW/BHD/KWD: SQLite migration plus Rails list), owner decision pending | UNVERIFIED for Stage H |

Latest migrations on main: Rails `20261206010000_create_feedback_tables.rb`; SQLite `0037_budget_view.sql`.
Whoever adds one claims `db/schema.rb` or `clients/universal/src-tauri/migrations` first.

## Planned Performance touch points (for overlap analysis)

`app/controllers/finance/{accounts_controller,base_controller}.rb`, `app/services/finance/{account_table_data,overview_data,balance_sync}.rb`,
`app/services/finance/fx/portfolio.rb`, `app/services/finance/amounts/native_balances.rb`, `app/models/finance/bank_account.rb`;
new harness/tests under `test/performance/`, `lib/tasks/`, `docs/operations/`.
Overlap with the OCR files listed above: none found.

## Potential conflicts

- db/schema.rb: only if both sides add Rails migrations concurrently (none pending from OCR as far as verified).
- Cache invalidation: OCR rows written through ordinary SQL (ActiveRecord, raw, bulk) would bump the version
  triggers automatically. A write path outside the Rails PostgreSQL database (client-side SQLite only) would
  not, until it syncs. Question 2 below.

## Resolved conflicts

None yet.

## Integration dependencies

- Performance cache keys depend on all finance writes going through Rails PostgreSQL.
- OCR depends on no Performance change. Release sequencing is owned by the Release Agent (docs/operations/AGENT_SUPERVISION.md).

## Release sequencing

Both campaigns commit to `main`; Development updates on commit. Production only on explicit owner instruction.
The OCR worktree branch must be integrated into `main` by the OCR campaign under the owner's authorization; UNVERIFIED how.

## Pending owner decisions

- OCR: OD-1, OD-2, OD-4, OD-6, OD-8 (docs/progress/OCR_STAGE_F.md section 8.3).
- Performance: database co-location / replacement (PERFORMANCE_2026-12-06.md section 8).

## Messages to the OCR campaign

### 2026-12-08 from Performance (`claude-ef484535`)

Please answer by appending a dated reply here (or in your handoff doc and link it).
1. Does Stage H plan any new Rails migration or edit to db/schema.rb? If so, which and when?
2. Does it plan any new finance tables, or any write path that does not go through the Rails PostgreSQL
   database (client-side SQLite only)? Which tables?
3. Will Stage H change transaction, statement or receipt creation, import services, background jobs or CI
   (files under app/services/finance, app/jobs, .github)?
4. Which files outside `packages/finance-core/src/docintel/` will Stage H touch? Any in the Performance list above?
5. What is the session label for claims, and how will `ocr-stage-h1` reach `main`?
No action is needed from OCR code for the planned cache triggers.
