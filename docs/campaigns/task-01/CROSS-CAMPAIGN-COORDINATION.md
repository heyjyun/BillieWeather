# Task 01: cross-campaign coordination ledger

Owner: `claude-eeacfe1b-coord` (coordination), lead `claude-eeacfe1b`. State read 2026-12-08 at `main` 0989b3fb.
Every fact is marked VERIFIED (with the command or file) or UNVERIFIED. Re-run the recheck procedure at the end at each
integration checkpoint. The older snapshot docs/handoff/task-01/CROSS-CAMPAIGN-DEPENDENCIES.md (main bb2fd343) is superseded by this file where they differ.

## 1. Campaign table

Base of all four FIE branches: `main` 2ca0ff16 (VERIFIED: `git merge-base main <branch>`). `main` is 114 commits ahead of that base.

| Campaign | Branch / worktree | Head | Ahead/behind main (main...branch) | Worktree | Merged | `git merge-tree --write-tree main <b>` | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| FIE V2 core (Tasks 02/03/08) | `fie-v2`, `../BillieWeather-fie-v2` | 97bac026 | 114 / 18 | clean | no | no conflicts | Active or paused, UNVERIFIED which. Tracker `git show fie-v2:docs/progress/FIE_V2_CAMPAIGN.md`: "Nothing merged to main, pushed or deployed" |
| FIE BAIE | `fie-v2-baie` | 2ec2a1c8 | 114 / 69 | clean | no | no conflicts | same |
| FIE evaluation | `fie-v2-eval` | 19be389a | 114 / 108 | clean | no | no conflicts | same; contains the other three (tracker M3) |
| FIE forecast | `fie-v2-forecast` | ad98de62 | 114 / 42 | clean | no | no conflicts | same |
| OCR H3-H10 | `ocr-h3-h10`, `../BillieWeather-ocr-h1` | d916cf68 | 39 / 0 | clean | yes, ancestor of main (merge cbb8d101) | no conflicts | Closed 2026-12-08 (MEMORY note; commit f2ddf009 final report) |
| OCR H1, H2 | `ocr-stage-h1` 54ff53db, `ocr-stage-h2` bf15a51a | | 107 / 0, 75 / 0 | no worktree | yes, ancestors of main | none | Closed. Branch refs remain |
| NLP V2 + Phase II | main, claims only (`claude-f4e13327`, `claude-fccdda19`) | | | | on main | | Phase II closed by 6745027f / 492d8bbc (final gates). Last NLP commit 2640ab1c, 13:02 |
| OCR continuous engineering | main, `claude-fccdda19` | | | | on main | | Tracker docs/progress/OCR_CONTINUOUS_ENGINEERING_CAMPAIGN.md; last OCR commit 6f8c1d00, 12:44 |
| NLP Phase III + OCR Product Integration | main, `claude-852f5f73` (+`-coord`) | | | | | | Registered in tasks.tsv 15:50. Its trackers NLP_V2_PHASE3_CAMPAIGN.md and OCR_PRODUCT_INTEGRATION_CAMPAIGN.md do NOT exist yet (`ls docs/progress`); only untracked docs/progress/NLP_OCR_PHASE3_OWNER_BRIEF.md. ACTIVE |
| Performance | main, `claude-ef484535`, `claude-2a86b28e-pool` | | | | on main | | Closed by 0989b3fb (blocked on Neon/gcloud sign-in for production measurements) |

Evidence: `git rev-list --left-right --count main...<b>`; `git merge-base --is-ancestor <b> main`; `git -C <worktree> status --short` (empty for all five worktrees); `git worktree list`; `git branch -a`; `git log --since="2026-12-08" main`; tasks.tsv; `ops/main-commit.sh claims` ("no active claims"). Only branches `fie-v2-*` and the two OCR tips are not on main. VERIFIED, 2026-12-08.
Whether the FIE lead `claude-b7d5a10d` is still running is UNVERIFIED (tasks.tsv has only the registration row, no completion row).

## 2. Files touched by unmerged branches (VERIFIED)

`git diff --name-only 2ca0ff16 <branch>` for all four FIE branches: no path in `db/migrate`, `db/schema.rb`, `clients/universal/src-tauri/migrations`, `app/services/finance/{account_facts,balance_sync,overview_data,ledger,import_plan,bulk_insert,snapshot,spending_breakdown,ledger_report,categorizer}.rb`, `app/services/finance/fx/**`, `app/models/finance/**`, `packages/finance-core/src/universal/**`, `test/consistency/**`, `test/performance/**`. They touch only docs/architecture/fie-v2, docs/progress, docs/qa/fie-v2, app/services/finance/{calc,forecasting}, app/services/finance (2 files), app/services/ai, tools/fie-v2, and matching tests. The OCR branches are merged, so the same check on them is moot (no diff against main).
No migration on any FIE branch. `fie-v2` tracker: "persistence of scenarios/runs/alerts (no migrations added)".

## 3. Answers to the questions Task 01 preparation asked

Source: section "2026-12-08 from Task 01 preparation" of docs/handoff/CROSS_CAMPAIGN_COORDINATION.md. That file says (line 201) none was answered. Answers below come from code and trackers, not from the owners, so they are READ-ONLY EVIDENCE, not replies.

1. Do FIE branches cache or persist any money figure keyed on ledger state? No persistence: no migration, no `create_table`, no `Rails.cache` in the `app`/`lib` diff of any FIE branch (VERIFIED: `git diff 2ca0ff16 <b> -U0 -- app lib | grep -E 'Rails\.cache|create_table'`, empty). FIE_V2_EXTERNAL.md on fie-v2 (line 22) says their new tables are derived records and nothing cached reads them, and assumes they stay outside the triggers (their own UNVERIFIED assumption; they have no tables yet). Reads: `Finance::Forecasting::Extractor` (fie-v2-eval `app/services/finance/forecasting/extractor.rb:77,241,244,297`) calls `Fx::LedgerValues.new(currency:, assumption_on:, snapshot:)`, `BalanceSync.summary(user:, currency:, accounts:)` and `Fx::Portfolio.new(user:, on:).value(to:, snapshot:)`; `Ai::FinancialReads:191` calls `Fx::Portfolio#value(to:, show_change: true)`. So these public signatures are a hard contract (section 4). The extractor says it never calls `BalanceSync.call` because that writes.
2. Do FIE baselines pin ledger-derived money values? No evidence they do. `docs/qa/fie-v2/baselines/*` are generated from synthetic worlds (`"synthetic":"synthetic/1"`, corpus `fie_eval/v1`) and mocked personas (VERIFIED: head of deterministic-dev.md, file list on fie-v2-eval). No reference to BalanceSync/LedgerValues/AccountFacts inside the baselines. The Rails tests that do use the ledger (`test/services/finance/forecasting/extractor_test.rb`, `test/services/ai/{multi_currency_reads,reconciliation_scope,...}_test.rb`) build their own rows and assert values; those would fail if default results changed. UNVERIFIED: whether the p2 baselines under `baselines/p2/` embed ledger values (names suggest synthetic: forecast-blind-families, grounding-blind, reasoning-blind).
3. Does any OCR/NLP flow now write finance rows or add a migration? No migration since 2ca0ff16 anywhere on main from OCR/NLP: latest Rails migration is `db/migrate/20261206010000_create_feedback_tables.rb`, latest SQLite `0037_budget_view.sql` (VERIFIED: `git ls-files db/migrate | tail`, `ls clients/universal/src-tauri/migrations`; `git log --since=2026-12-08 -- db/migrate db/schema.rb` empty). OCR safety rule: `ledgerWriteAuthorized` and `autoActionAuthorized` stay false (OCR_CONTINUOUS_ENGINEERING_CAMPAIGN.md line 13). NLP L4 adapter applies categories through `Finance::AiCategorizer.apply!` / `Ledger#apply_ai_categories`, off by default (`BILLIE_NLP_L4=1`), no controller wires it (coordination entry from `claude-fccdda19-l4`). `Ledger#apply_ai_categories` is an existing finance-transaction writer (category column). OPEN: OCR registry row B5 ("H7 learning persistence, local SQLite migration") is Deferred pending owner decision D-5; row I1 (receipt `ocr_text` protection plan) may touch `finance_receipts` rows. The Phase III campaign (`claude-852f5f73`) says "migrations only after claiming db/schema.rb or SQLite migrations dir"; its tracker is not written yet, so its plans are UNVERIFIED.

## 4. Shared interface contracts Task 01 must keep

Unchanged signatures and default results (callers verified above and in docs/handoff/task-01):
- `Finance::BalanceSync.summary(user:, currency:, accounts:)`, `BalanceSync.reconciliation_evidence(user)`, `BalanceSync.call(user:, ...)` (writer).
- `Finance::Fx::LedgerValues.new(currency:, assumption_on:, snapshot:)`; `Finance::Fx::Portfolio.new(user:, on:).value(to:, snapshot:, show_change:)`; `Amounts::NativeBalances`; `Finance::AccountFacts`.
- Materialized reads opt-in behind a flag, live computation as fallback, shadow mode first.
- No change to columns of existing tables. `db/schema.rb` stays (no structure.sql); trigger installer is idempotent and also runs after `db:schema:load` / `db:test:prepare`.
- Triggers only INSERT into the change log; they never lock existing rows nor reject a writer.
- `packages/finance-core/src/universal/schema.ts`: additive/optional fields only, announced to OCR/NLP owners first.
- Do not change inputs of `Finance::AiCategorizer` (NLP L4 and FIE call site 13 depend on them) and the categorize payload.

## 5. Migration ownership and sequence

- Rails (updated 2026-12-08 by the lead): Task 01 took `20261208160000` and `20261208170000` (both additive, on main in `0109fb66` and `c9a42b37`); announced in docs/handoff/CROSS_CAMPAIGN_COORDINATION.md. Before that: latest on main was `20261206010000`. Task 01 claims `db/schema.rb` and `db/migrate/<new file>` before writing; timestamp announced in docs/handoff/CROSS_CAMPAIGN_COORDINATION.md by the lead. Never edit or renumber a migration already on main.
- SQLite (`clients/universal/src-tauri/migrations`, latest 0037): Task 01 plans none. Local SQLite writes (OCR/Tauri) do not fire Rails triggers; flagged to OCR (entry 6).
- FIE has no migration. If FIE later persists scenarios/runs/alerts, its migration timestamps must be later than Task 01's and claimed first; its tables must be classified in the engine table map (mapped or explicitly excluded).
- Order of precedence on `db/schema.rb`: whoever holds the claim; others wait or work elsewhere. Check `ops/main-commit.sh claims`.

## 6. Overlap matrix (planned Task 01 paths vs campaigns)

| Task 01 path | FIE branches | OCR | NLP | Phase III (`claude-852f5f73`) | Performance |
| --- | --- | --- | --- | --- | --- |
| db/migrate, db/schema.rb | none now; future persistence possible | none | none | possible, after claim (UNVERIFIED) | `finance_data_versions` designed, not built (superseded by Task 01) |
| app/services/finance/engine/** (new) | none | none | none | none | none |
| BalanceSync, LedgerValues, Portfolio, AccountFacts internals | read only, via public signatures (extractor, FinancialReads) | none | none | none | recently edited; closed |
| app/services/finance/categorizer.rb, ai_categorizer.rb, ledger.rb | `ai_categorizer.rb` is an FIE call site (inventory) | none | NLP owns categorizer / nlp/** | likely | none |
| finance_receipts, statements writers | none | receipt flows (I1), statement import | none | likely (OCR product integration) | none |
| packages/finance-core/src/universal/** | none | OCR consumes | NLP exports | likely | none |
| test/consistency/**, test/performance/** | none | none | none | none | Performance owned test/performance; consistency tests were claimed by `claude-1aaecdfc-tinf` earlier (no active claim now) |

## 7. Dependency-and-conflict ledger

| # | Item | Status | Owner | Next check |
| --- | --- | --- | --- | --- |
| 1 | FIE branches textually conflict with Task 01 paths? None found (merge-tree clean, no overlapping files) | RESOLVED for now | coord | every checkpoint; re-run if FIE merges to main |
| 2 | FIE extractor and FinancialReads depend on `BalanceSync.summary`, `LedgerValues`, `Portfolio#value` defaults | OPEN (contract) | lead | before any engine read replaces live results; run extractor_test and AI reads tests when merged |
| 3 | FIE merge to main is pending; it will bring the extractor onto main | OPEN | FIE lead `claude-b7d5a10d` | `git branch --no-merged main` |
| 4 | New FIE tables (if ever persisted) need classification in the engine table map | OPEN | FIE | ask before FIE writes a migration |
| 5 | NLP L4 / `Ledger#apply_ai_categories` writes categories; triggers must capture it (raw SQL and bulk writers included) | OPEN, design item | lead | trigger tests on `finance_transactions` category updates |
| 6 | Local SQLite writes (Tauri/OCR) bypass Rails triggers; only server rows are covered | OPEN | lead, OCR owner | confirm sync path writes through Rails |
| 7 | Phase III + OCR Product Integration may write receipts/statements or add migrations; trackers not yet written | OPEN | `claude-852f5f73` | `ls docs/progress`; read its trackers when they appear |
| 8 | OCR registry B5 (SQLite migration for H7 learning) and I1 (`ocr_text` protection) | OPEN, owner-gated | OCR | recheck OCR tracker rows |
| 9 | Performance `finance_data_versions` design vs Task 01 change log: Performance closed at 0989b3fb without building it | RESOLVED (Task 01 owns the trigger work); announce in shared file | lead | confirm no one builds `finance_data_versions` |
| 10 | Earlier consistency test claims (`claude-1aaecdfc-tinf`, `-pag`) | RESOLVED: no active claims (`ops/main-commit.sh claims`) | coord | claims check before editing |
| 11 | Untracked `docs/progress/NLP_OCR_PHASE3_OWNER_BRIEF.md` in main checkout belongs to someone else | OPEN, informational | `claude-852f5f73` | never stage it |
| 12 | Whether `claude-b7d5a10d` and `claude-852f5f73` are still running | UNVERIFIED | coord | `python3 -I ops/agent-census.py` (not run here) |

## 8. Unanswered questions (from "2026-12-08 from Task 01 preparation", still open; no reply found in the shared file, FIE_V2_EXTERNAL.md, NLP/OCR trackers)

- FIE V2 (`claude-b7d5a10d`): will new tables be persisted and keyed on ledger state; keep the extractor dependency as is; is the `cash_flow_forecast` adapter still planned (answer from code: not built on any branch: no change to cash_flow_forecast.rb in the FIE diff, UNVERIFIED by owner).
- OCR (successor `claude-852f5f73`): any planned flow writing finance rows or migrations; any local SQLite that syncs into finance rows.
- BAIE (`fie-v2-baie`): which money figures `Ai::FinancialReads`/`FinancialContext` cache or store. Code shows no `Rails.cache` in the diff; owner answer not given.
- Evaluation (`fie-v2-eval`): baselines pin ledger values? Code suggests no (section 3, item 2).
- Performance: closed; question 9 resolved by closure, owner confirmation not recorded.
- New for all: please announce any new per-user finance table.

## 9. Recheck procedure (run from /Users/helloworld/Documents/Develop/BillieWeather)

```sh
git rev-parse --short main; git status --short; ops/main-commit.sh claims
git worktree list; git branch -a
for b in fie-v2 fie-v2-baie fie-v2-eval fie-v2-forecast ocr-h3-h10; do
  echo "$b $(git rev-parse --short $b) $(git rev-list --left-right --count main...$b) merged=$(git merge-base --is-ancestor $b main && echo yes || echo no)"
  git merge-tree --write-tree main $b | grep -i conflict
  git diff --name-only $(git merge-base main $b) $b | grep -E '^(db/migrate|db/schema.rb|clients/universal/src-tauri/migrations|app/services/finance/(account_facts|balance_sync|overview_data|ledger|import_plan|bulk_insert|snapshot|spending_breakdown|ledger_report|categorizer)\.rb|app/services/finance/fx/|app/models/finance/|packages/finance-core/src/universal/|test/consistency/|test/performance/)'
done
for w in fie-v2 fie-v2-baie fie-v2-eval fie-v2-forecast ocr-h1; do git -C ../BillieWeather-$w status --short; done
git log --since="1 day ago" --format='%h %s' -- db/migrate db/schema.rb clients/universal/src-tauri/migrations packages/finance-core/src/universal app/services/finance app/models/finance
tail -8 "$(git rev-parse --git-common-dir)/billie-coordination/tasks.tsv"
ls docs/progress | grep -iE 'phase3|product_int'
git show fie-v2:docs/progress/FIE_V2_EXTERNAL.md | grep -n -i 'task 01'
git diff 2ca0ff16 fie-v2-eval -U0 -- app lib | grep -E 'Rails\.cache|create_table'
tail -40 docs/handoff/CROSS_CAMPAIGN_COORDINATION.md
```
