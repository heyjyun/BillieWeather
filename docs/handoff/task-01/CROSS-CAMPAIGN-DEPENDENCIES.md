# Cross-campaign dependencies for Task 01 (Financial Data Consistency & Materialization Engine)

Status: DRAFT, not committed. The path docs/handoff/task-01/CROSS-CAMPAIGN-DEPENDENCIES.md is claimed by
`claude-1aaecdfc` (directory claim on docs/handoff/task-01), so `claude-1aaecdfc-xc` could not claim it.
Snapshot: main `bb2fd343`, 2026-12-08. All git reads were read-only (log, diff, diff --stat, merge-base,
rev-list, merge-tree --write-tree, status --short, grep/show on commits).
Legend: VERIFIED = read from git or a file at the cited command/commit. UNVERIFIED = stated by a document or
not checked.

## 1. Campaigns

| Campaign | Owner label | Location | Head | Status | Ahead / behind main | Migrations |
| --- | --- | --- | --- | --- | --- | --- |
| Performance | claude-ef484535 (CROSS_CAMPAIGN_COORDINATION.md) | primary checkout, main | main bb2fd343 | Landed on main (perf commits incl. 04663f49, 51f121d3, 8d308684) | n/a | None landed. finance_data_versions designed only (docs/operations/PERFORMANCE_2026-12-06.md 8.3), not built. VERIFIED |
| FIE V2 contracts (fie-v2) | claude-b7d5a10d (lead, FIE_V2_CAMPAIGN.md) | /Users/helloworld/Documents/Develop/BillieWeather-fie-v2 | bde9fda5 | Unmerged, clean worktree | 23 behind / 13 ahead | None in diff. VERIFIED |
| BAIE V2 (Task 02) (fie-v2-baie) | lead claude-b7d5a10d per FIE_V2_AGENTS.md; per-branch label UNVERIFIED | BillieWeather-fie-v2-baie | d42c5b48 | Unmerged, clean | 23 behind / 53 ahead; 70 files, +9168/-39 | None in diff. VERIFIED |
| Financial Forecasting (Task 03) (fie-v2-forecast) | lead claude-b7d5a10d; UNVERIFIED per label | BillieWeather-fie-v2-forecast | faeeebac | Unmerged, clean | 23 behind / 31 ahead; 41 files, +5896 | None in diff. VERIFIED |
| Financial AI Evaluation (Task 08) (fie-v2-eval) | lead claude-b7d5a10d; UNVERIFIED per label | BillieWeather-fie-v2-eval | 0ad95f60 | Unmerged, clean | 23 behind / 84 ahead; 130 files, +17970/-39 | None in diff. VERIFIED |
| OCR Stage H2 (ocr-stage-h2) | UNVERIFIED (H1 label was claude-451006f0 per FIE_V2_EXTERNAL.md) | BillieWeather-ocr-h1 (branch ocr-stage-h2) | 6828eddc | Unmerged; H1 merged into main (06927d90); H2 based on H1 head 54ff53db | 16 behind / 3 ahead; 38 files, +18553/-11 | None (no .rb, .sql or db/ path in diff). VERIFIED |
| OCR Stage H1 (ocr-stage-h1) | claude-451006f0 (per FIE docs) | local branch only | 54ff53db | Merged into main | 0 ahead (all in main) | n/a |

Worktree cleanliness: `git -C <wt> status --short` is empty for all five worktrees. VERIFIED.
Merge conflicts: `git merge-tree --write-tree main <branch>` exits 0 with a single tree OID (no conflicted
files) for fie-v2, fie-v2-baie, fie-v2-eval, fie-v2-forecast, ocr-stage-h2 against main bb2fd343. VERIFIED.
Caveat: this checks committed state only. Uncommitted edits in the primary checkout would not show.

Other live claims seen (`ops/main-commit.sh claims`): claude-1aaecdfc-pag (app/controllers/finance/statements_controller.rb,
statements views, forecast/show view, statement pagination locales and tests, docs/operations/PERFORMANCE_ARCHITECTURE.md);
claude-1aaecdfc-tinf (test/consistency); claude-1aaecdfc (docs/handoff/task-01, .mailmap); claude-1aaecdfc-xc
(docs/handoff/CROSS_CAMPAIGN_COORDINATION.md). VERIFIED. Purpose of -pag and -tinf: UNVERIFIED.
Note: statements_controller.rb is a Task 01 touch point, and it is claimed now by -pag.

Latest migrations on main: db/migrate/20261206010000_create_feedback_tables.rb. db/schema.rb last changed in d4266308
(2026-12-06). VERIFIED.

## 2. Task 01 touch points and who reads them

Shared interfaces (VERIFIED in the branch files that use them):

| Interface on main | Who uses it on a campaign branch | Where |
| --- | --- | --- |
| Finance::BalanceSync.summary(user:, currency:, accounts:) | fie-v2-forecast, fie-v2-baie, fie-v2-eval | app/services/finance/forecasting/extractor.rb (lines ~241, ~297) |
| Finance::BalanceSync.call (write) | Not called by the FIE extractor (its header says it never calls it). Also called by client_api finance_controller (fie-v2 copy, lines 113 and 166, unchanged on branches) | extractor.rb header |
| Fx::LedgerValues.new(currency:, assumption_on:, snapshot:).grouped / missing_ids | fie-v2-forecast, -baie, -eval | extractor.rb lines ~77, ~88 |
| Fx::Portfolio.new(user:, on:).value(to:, snapshot:) | fie-v2-forecast, -baie, -eval | extractor.rb lines ~244, ~289 |
| finance_bank_accounts, finance_transactions, finance_statements, Finance::Receipt, Finance::Ledger (reads) | fie-v2-baie, fie-v2-eval | app/services/ai/financial_reads.rb (lines ~300-348), ai/financial_context.rb (26-28), finance/ask_billie.rb (32) |
| Finance::Fx::* | fie-v2 (contracts), baie, eval, forecast | ai/evidence.rb, ai/financial_reads.rb, baie/tool_contracts.rb |

Performance already changed the files Task 01 would touch: balance_sync.rb and account_facts.rb (04663f49),
fx/ledger_values.rb (8d308684), fx/portfolio.rb and overview_data.rb (51f121d3). VERIFIED with `git log -1 main -- <file>`.
None of the campaign branches modifies these five files (not in `git diff --name-only main...<branch>`). VERIFIED.

Cache use: no Rails.cache, cache_key or memoize in the changed files of fie-v2-baie, fie-v2-forecast, fie-v2-eval,
ocr-stage-h2. VERIFIED by grep. fie-v2 (contracts) not grepped: UNVERIFIED. FIE_V2_EXTERNAL.md says "nothing cached
reads" the new FIE tables. That is the author's claim, UNVERIFIED by me.

## 3. Overlap matrix (Task 01 touch point x campaign)

| Task 01 touch point | Performance | FIE contracts | BAIE | Forecast | Eval | OCR H2 |
| --- | --- | --- | --- | --- | --- | --- |
| finance_transactions / Ledger writes | perf edits controllers and queries; no write path changed on branches | no | reads only | reads via extractor (no write) | reads (suites) | none (no write, ledgerWriteAuthorized false) |
| statements, statement importer | -pag claims statements controller now | no | reads | no | no | H2 compares legacy receipt parser; not a write |
| receipts, ReceiptReconciler | no | no | reads Finance::Receipt | no | no | H1 receipt parser exists in main; H2 compares it; no integration |
| bank accounts (BankAccount) | planned touch point in the coordination doc (not verified in code) | no | reads | reads | reads | no |
| AccountFacts, BalanceSync, LedgerValues, Fx::Portfolio, OverviewData | edited by perf, on main | calls none directly on branch | no | calls summary, LedgerValues, Portfolio | no | no |
| db/schema.rb and migrations | none landed | none | none | none | none | none |

## 4. Conflict risks

- Textual: none with current main (merge-tree VERIFIED). Re-run merge-tree before any Task 01 merge.
- Semantic: Forecast extractor depends on the default results of BalanceSync.summary, Fx::LedgerValues#grouped and
  Fx::Portfolio#value. Any Task 01 change in those must keep signatures and default results, or the forecast
  branch fails at runtime. Tests on the branch cover this (UNVERIFIED that they fail on drift; not run).
- Migration/schema: all FIE campaign migrations (new tables) are planned on campaign branches and touch db/schema.rb.
  Task 01 per-user version table and triggers also touch db/schema.rb. Serialize through the claim.
- Statement pagination (-pag) and statements controller: a live claim overlaps a Task 01 touch point.
- Triggers and raw writes: OCR and FIE write nothing today, so triggers would not miss them. This would change if
  any future flow writes via SQLite sync or raw SQL on a separate connection.

## 5. Sequencing

1. Task 01 changes that keep signatures can land on main independently of FIE (FIE is unmerged).
2. Whichever branch lands second must re-run merge-tree and the forecast/BAIE/eval suites against the new main.
3. Coordinate db/schema.rb: one migration at a time; announce timestamps in CROSS_CAMPAIGN_COORDINATION.md.
4. OCR H2 must merge main first (16 commits behind); no Rails dependency.

## 6. Open questions per campaign

- Performance (claude-ef484535): Is finance_data_versions to be built, and by whom? Does Task 01 take over its trigger work?
- FIE contracts / forecast (claude-b7d5a10d): Do scenarios, simulation runs, alerts or evaluation runs cache or persist a
  money figure keyed on ledger state? If yes, they need version coverage. Does the cash_flow_forecast adapter keep default results?
  Owner question O1 (BAIE 2.0 paused program) is still open in FIE_V2_CAMPAIGN.md.
- BAIE (fie-v2-baie): Which money figures does Ai::FinancialReads / Ai::FinancialContext or the knowledge base store (evidence rows, eval baselines)?
  Do grounding baselines pin ledger values that Task 01 may correct?
- Eval (fie-v2-eval): Do the committed baselines (docs/qa/fie-v2/baselines/*.json) depend on current ledger figures?
- OCR H2 (ocr-stage-h2): Does any planned H-stage integration write finance rows or add a migration? Which session label owns H2?
