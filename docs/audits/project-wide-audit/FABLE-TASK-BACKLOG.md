# Fable task backlog: project-wide audit, Round 7

Written 2026-12-09 by the Round 7 Fable-packaging agent for audit Director `claude-3413dc26`. Read-only work. The only
files written are this one, `FABLE-PROMPTS/FT-*.md` and `FABLE-PROMPTS/evidence/*`.
Snapshot read: `main` at `081aab7d` (R5 audit fixes landed; none of them touch the findings below, which were
originally audited at `b2f4a7e9`/`5c532227` and re-read for this backlog at `081aab7d`).

Inputs: `raw/A*.json`, `raw/R3a.json`, `raw/R3b.json`, `raw/R3c.json`, `raw/V1|V2|V3-verification.json`, `FINDINGS-REGISTER.json`
(PWA ids below), `MIGRATION-COORDINATION.md`, `DEFERRED-CONFLICTS.md`, `OWNER-DECISIONS.md`, `docs/campaigns/task-01/*`
(CURRENCY-PRECISION F1-F16, ARCHITECTURE, CROSS-CAMPAIGN-COORDINATION), and the source code named in each section.
Verification probes cited below were copied from the verifiers' scratchpad, which is not durable, into
`FABLE-PROMPTS/evidence/`. They are synthetic and contain absolute paths of the original scratch location, so adapt those paths before you run them.

## How the model was chosen

- **Fable** (`claude-fable-5-2`): only where the hard part is reasoning, not volume. That means a merge or consistency policy whose invariants
  interact across two runtimes (Rails/PostgreSQL and the Tauri/SQLite device), several overlapping mechanisms, and campaigns
  that own adjacent code. In those cases a wrong decision silently misstates money or loses data.
- **Opus**: well-posed defects whose fix direction is already clear from the evidence but that need a design note, care
  and several files.
- **Sonnet**: L1 fixes with a known one-line or few-line remedy and an obvious test.
- No task was promoted to Fable for being large or tedious. FT-9 (client data layer) is a large refactor and stays Opus.

## Ranked backlog

Rank = expected value × readiness (a blocked task ranks lower even if it is valuable).

| Rank | ID | Title | Model | Expected value | Fable marginal advantage | Dependencies | Blocked by |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | FT-1 | Device sync merge semantics: web-owned rows vs device-local overlays and relations | **Fable** | High: a CONFIRMED permanent sync stall (poison pill), CONFIRMED silent loss of device annotations and links, and a CONFIRMED lost-update race | High: needs a field- and relation-level ownership model and invariant-preserving apply under SQLite triggers. Point fixes would each re-break another invariant | none (client-only; may add a new SQLite migration) | Commits wait while the cutover window is open |
| 2 | FT-2 | One valuation contract: holdings, rate staleness, missing, rounding, base currency (Rails + device) | **Fable** | High: CONFIRMED net-worth misstatement (Portfolio vs NativeBalances); totals reported complete on very stale sheets; native reports cannot value entries more than about 6 weeks old | Medium-high: the holdings definitions (pocket + tail + settlement lifecycle) must not double or drop money; Task 01 engine value-identity; many call sites | Task 01 (stale claims on `account_facts.rb`, `fx/ledger_values.rb`, `db/schema.rb`; CURRENCY-PRECISION D5) | Task 01 claims for two files (design can proceed; edits route around or wait) |
| 3 | FT-3 | Recurring occurrence lifecycle in the forecast (overdue re-subtraction, receivable double count, confirm stuck) | Opus | High: CONFIRMED forecast understates the balance by one payment per period per rule, and Ask Billie, Next Step and commands quote that figure | Low: the fix direction is clear (do not count overdue occurrences of non-posting rules; exclude linked receivable income) | FIE V2 branch `fie-v2-forecast` copies the logic | none |
| 4 | FT-4 | Entry evidence reconciliation: manual, receipt, statement and web copy are one economic event (no double or zero count) | **Fable** (design and phase 1), Opus for later phases | Medium-high: double count of same-currency manual entries vs statement rows; Rails and device dedupe eligibility differ; a receipt supersede can zero-count a purchase | High: three overlapping mechanisms (DuplicateDetector, Settlements, ReceiptMatcher/supersede) on two runtimes. The design must avoid silent auto-merges | FT-1 (device apply), FT-2 (currency of settled amounts) | Part of the receipt code was touched by the closed OCR product-integration campaign (no live claim) |
| 5 | FT-5 | Durable accounting-post outbox under inline jobs | Opus | Medium-high: under `:inline`, a deadlock gives a 500 for an already-committed write and an unposted journal (Director-verified against activejob source) | Low: transactional outbox plus sweep is a standard pattern | Migration campaign (schedules in `ops/local-production` and Cloud jobs) | **Hold** on `journal_source.rb` until the migration lead says the cutover window closed; schedule wiring belongs to the migration |
| 6 | FT-6 | Sync change feed and delta protocol (replaces the count + max(updated_at) fingerprint) | **Fable** | Medium now, high later: a fingerprint gap (CONFIRMED by reading); possible missed edits under clock skew during failover; O(ledger) re-download per change | High: multi-writer topology (Mac primary, Neon standby by logical sync, Cloud Run failover), tombstones, cursors that must survive failover and failback | Task 01 change log (`finance_change_log`, revisions; engine default off, D8), migration campaign topology, FT-1 merge policy | Task 01 owns `db/schema.rb`; migration campaign owns the failover design; do not implement before both are settled |
| 7 | FT-7 | Device vs web counting parity (cancelled/settled, unknown balances, budget float rounding) | Opus | Medium: the device dashboard and Reports disagree with each other and with the web | Low | FT-2 (settled currency semantics) | none |
| 8 | FT-8 | Budget rollover: one definition of "available" for page, Billie, notifications and envelopes | Opus | Medium: CONFIRMED that notifications and page/Billie disagree; envelope rollover is applied forever | Low-medium | none | none |
| 9 | FT-9 | Client data layer: full-ledger reloads and monolithic context | Opus | Medium (performance and UX at scale) | Low: large but conventional React/SQLite refactor | FT-6 (incremental refresh) helps later but is not needed | none |
| 10 | FT-10 | Merchant-rule identity (descriptor key collisions, scope without account type) | Opus | Low-medium | Medium for the rule-key design, but low severity and owned by NLP V2 | NLP V2 ADR-004 follow-ups; a Rails migration needs `db/schema.rb` | NLP V2 ownership (closed, defer fixes); Task 01 claim on `db/schema.rb` |
| 11 | FT-11 | Small sync/precision L1 fixes (version digest tags, 409 mapping, net-worth addition rounding) | Sonnet | Medium for its cost | None | none | none (A04b-06 overlaps the Task 01 stage-1 plan: mention it in the commit) |

Not packaged (considered): see the last section.

---

## Standard constraints (apply to every task; each section lists only additions)

- **C-MAIN**: AGENTS.md main-only. No branches, worktrees, detached HEAD, stash, reset, clean or checkout. Claim paths first
  (`ops/main-commit.sh claim <label> <path>...`); commit only through `ops/main-commit.sh commit <label> -m ... <paths>`; any
  other index-changing git command goes under `ops/main-commit.sh lock <label> -- git ...`. Never stage foreign uncommitted files.
  No AI co-author trailers (CLAUDE.md).
- **C-WINDOW**: before every commit, read `docs/campaigns/local-first-production/STATE.md` (and `state.json`) and run
  `python3 -I ops/agent-census.py`. No `main` commits while the cutover window C0-C9 is open or the migration lead has asked
  for a freeze. Every `main` commit triggers a Development rebuild on a 16 GB host shared with Production: batch your commits.
- **C-PROD**: never touch :5433, Neon, Cloud Run, Cloudflare, Secret Manager, `/Library/BillieWeather`, `ops/local-production/**`,
  `ops/cloudflare/**`, `ops/cloud-run/**`, `ops/release*.sh`. Do not touch the Development services :3000/:8100/:5434, the Dev or Stable app,
  or the owner's SQLite. Do not run `ops/dev-update.sh run` or `ops/install-dev.sh`. Production runs a pinned release
  (`0ba77f79` composition), so app fixes reach Development only until a later owner-approved release.
- **C-TEST**: synthetic fixtures only; local Rails test DB (:5432) or a scratch PostgreSQL; Vitest; `cargo test`; prefix with
  `nice -n 15`; targeted suites while the migration is in a resource-sensitive phase. No paid APIs.
- **C-MIG**: SQLite migrations (`clients/universal/src-tauri/migrations`, latest `0037_budget_view.sql` at this snapshot) are
  append-only: installed apps verify checksums. To change a trigger, add a new migration that drops and recreates it. A Rails migration needs a claim on
  `db/schema.rb`, which Task 01 (`claude-eeacfe1b`) holds (stale, but still a claim). Design around that, or stop and report.
- **C-T01**: Task 01 files are report-only: `app/services/finance/{materialization*,account_facts,data_deletion,flows,snapshot,
  spending_breakdown,insight_chat}.rb`, `app/services/finance/fx/ledger_values.rb`, `lib/billie_finance_signal.rb`, `db/schema.rb`,
  the two `20261208*` migrations. Keep the Task 01 interface contracts (docs/campaigns/task-01/CROSS-CAMPAIGN-COORDINATION.md §4).
- **C-HOLD**: no commits to `app/models/concerns/finance/journal_source.rb` or `lib/billie_job_guard.rb` until the migration lead
  says the window has closed (MIGRATION-COORDINATION.md log, 18:55).
- **C-OWNED**: FIE V2 branches and worktrees (`fie-v2*`, `../BillieWeather-fie-v2*`) are read-only (`git show <branch>:<path>`). NLP and OCR
  held-out or blind corpora are never read.

---

## FT-1: Device sync merge semantics (Fable)

1. **Problem.** Web→device sync (`syncFromWeb` → `FinanceStore.applyWebData` → `applyWebDimensions` →
   `applyWebTransactionDimensions` → `markWebChecked`) replicates the website's ledger one way into "web copy" rows
   (`remote_id IS NOT NULL`) on the device. The person can still annotate those copies on the device (category, kind, tags,
   merchant/project, notes, `excluded`) and hang device-only relations off them (refund links, transfer pairs, recurring
   matches, settlement links). The apply step has no explicit ownership model. It overwrites some fields unconditionally
   (`amount_cents`, `booked_on`, statement). It decides `keepLocal` from a stale read. It hard-deletes copies missing from the download,
   together with their links and tags. Everything is written in one SQLite transaction guarded by the refund triggers. The result is a
   permanent sync stall, silent loss of device-side work, half-linked partners and lost updates.
2. **Importance.** The Mac Dev app and the Stable app depend on this sync for every web-side change. A stalled device shows stale balances
   indefinitely with only a generic "failed". Lost annotations and orphaned transfer legs misstate device reports, and the
   person cannot undo any of it.
3. **Evidence.**
   - R3a-01 / PWA-191, V3 **E1 CONFIRMED high L3**: `ledger.ts:2061` refund candidates include web copies; `linkRefund`
     (`ledger.ts:~2080-2095`) marks only the refund row `locally_modified`; `store.ts:~1653-1668` writes web `amount_cents`
     always and `kind` unless the copy is locally modified; trigger `transactions_refund_expense_guard`
     (`src-tauri/migrations/0008_refund_integrity.sql:3-12`) raises `refund_too_large`; `src-tauri/src/transaction.rs` `execute_all`
     rolls back; `webSync.ts:385` `markWebChecked` is never reached; `useFinance.tsx:~207-223` shows `failed`. Executed Vitest
     probe: `FABLE-PROMPTS/evidence/V3-E1-E3-E4-sync-probe.test.ts`.
   - R3a-03 / PWA-193, V3 **E3 CONFIRMED medium L3**: `store.ts:~1709-1716` deletes links, tags and the row with no `locally_modified`
     or relation check; the device-only transfer partner stays `kind='transfer'` and unpaired; no trash and no history entry
     (`history/policy.ts:46`).
   - R3a-02 / PWA-192, V3 **E4 CONFIRMED low L2**: read-then-write race in `applyWebData`, and especially in
     `applyWebTransactionDimensions` (`webSync.ts:329-357`, one awaited SELECT per row, no `locally_modified` predicate in
     the write), which reverts a concurrent tag edit even when the website did not change the row.
   - R3a-08 / PWA-198 + A03-A15-09 / PWA-019 (confirmed by reading, not by a verifier): `webSync.ts:235-265` adopts a
     device-created dimension by case-insensitive name, then on website absence clears `project_id`/`merchant_id` on **all**
     transactions (device-only ones included), deletes tag assignments and `DELETE FROM budgets WHERE project_id`. `byName` is never
     consumed after a match, so two website rows differing only in case fight over one local row.
   - R3a-07 / PWA-197 (medium confidence): 3 statements per removed copy and 1 per update, against `MAX_STATEMENTS = 100_000`
     (`transaction.rs:23,62`). A large website deletion makes every later sync fail.
   - R3a-11 / PWA-201 (info): `webSync.ts:87-99` coerces unknown lifecycle enums to `posted`/`not_required`.
4. **Affected architecture.** `clients/universal/src/services/{store.ts (applyWebData), webSync.ts, ledger.ts (linkRefund,
   linkTransfer, refundCandidates), history/*, localSettlements.ts}`, `src/hooks/useFinance.tsx` (runSync status),
   `src-tauri/migrations/0008_refund_integrity.sql` (and 0009), `src-tauri/src/transaction.rs`. The server side is unchanged except
   possibly additive fields.
5. **Confirmed vs open.** Confirmed: E1, E3, E4 (executed probes). By reading: R3a-08, R3a-07, R3a-11. Open: (a) the three
   apply phases commit separately (data, dimensions, transaction dimensions), so is the intermediate state observable and
   harmful? (b) Which fields are "device overlays" by product intent, for example whether a device `kind` change should survive a web
   reclassification? (c) What should a person see when web-owned facts invalidate a device relation: an automatic unlink plus a notice,
   or a "needs review" state?
6. **Existing attempts.** Audit A-04/A-05 earlier made the download one transaction and added duplicate skipping. `locally_modified`
   and `user_locked_fields` exist. None of R3a-01/02/03/07/08/11 is fixed at `081aab7d`. The R3a and A03-A15-09 proposals are point fixes
   (mark the expense locally modified, add `AND locally_modified = 0`, soft delete).
7. **Constraints.** Standard constraints. Additions: a new SQLite migration is allowed (for example a sync-notice table, an `adopted_by_name`
   flag, trigger redefinition), but never edit 0008/0009. Keep older servers working (fields optional). No Rails migration.
8. **Cross-campaign dependencies.** None blocking. FT-6 (delta protocol) will later replace absence-based tombstones with
   explicit ones, so the merge policy must be transport-independent. FT-4 consumes the relation model.
9. **Candidate approaches.** (A) Per-field and per-relation ownership table (web-owned facts vs device overlays vs device-only
   relations). Before writing, apply a "relation repair" step inside the same transaction: demote device relations that the incoming
   web facts invalidate (refund link → `needs_review`, transfer pair → unpaired with the partner restored). Soft-delete with a website-labelled
   history group instead of hard delete. Row-level quarantine so that one bad row never aborts the batch (the version is still marked only when
   no row was quarantined, or quarantined rows are tracked). Optimistic write predicates (`AND locally_modified = 0`, or an
   `updated_at`/revision captured at read time) plus a single read of tags. Set-based batching. Strict enum refusal.
   (B) Minimal hardening: the point fixes from R3a. This is cheaper, but each point fix interacts with the triggers and undo history,
   and it leaves the policy implicit.
10. **Risks and trade-offs.** Too much device ownership hides genuine web corrections. Too little loses work. Partial apply breaks
    the "one download is atomic" guarantee that audit A-05 introduced. Trigger changes on installed apps. Undo entries for
    website changes may confuse people. Performance on large ledgers.
11. **Reasoning depth.** Deep: invariant reasoning over triggers, ordering, concurrency with live local edits, and failure containment.
12. **Why Fable.** The defects are symptoms of a missing merge model. A model that reasons well about the joint invariants
    (refund sums, transfer pairing, tags, history, atomicity vs progress) designs one policy instead of five patches that conflict
    (for example "mark expense locally_modified" freezes web amount corrections forever, which then breaks settlement facts).
13. **Value vs Opus/Sonnet.** Sonnet could ship the R3a point fixes. Opus could do approach B well. The marginal value of Fable is
    the policy that ends the bug class, plus the property tests that prove it.
14. **Acceptance criteria.** The E1/E3/E4 probe scenarios become permanent regression tests and pass. No reachable device-local state can make
    a download fail permanently: a randomized test of interleaved device operations and web states always converges, and any
    unappliable row is reported by row. Website deletion of an edited or linked copy leaves an undoable trace and no orphan
    (no `link_target_id`/`link_hint` without a link; no unpaired transfer). A concurrent device edit during download is never
    reverted. Name-adopted dimensions are unlinked, not deleted, and device budgets survive. A download with 150k changes
    applies. Unknown enums refuse. `npx tsc --noEmit`, `npx vitest run`, `cargo test` pass.
15. **Tests.** Vitest: `webSync.test.ts`, `store.test.ts`, `refundIntegrity.test.ts`, `ledger-store.test.ts`, history/undo
    tests, plus new property-style tests (seeded random, sql.js driver as in `test/helpers`). Cargo: `transaction.rs` batch limit.
    Migration checksum test for any new migration.
16. **Prompt.** `FABLE-PROMPTS/FT-1-device-sync-merge-semantics.md`.

## FT-2: One valuation contract (Fable)

1. **Problem.** "What is this worth in the base currency on date D" is answered by several readers with different holdings
   definitions, rate-sheet age rules, missing-rate semantics, rounding and base-currency sources, on Rails and on the device.
   Net worth disagrees with the sum of the Accounts page rows. A total valued at a 400-day-old sheet is reported `complete`.
   Native reports cannot value foreign entries older than about 6 weeks. Two settings can each be "the base currency".
2. **Importance.** Net worth, available funds, Report Studio net-worth series, Ask Billie and AI context all quote these numbers.
   They are a financial misstatement visible to every multi-currency user, and both FIE V2 and the Task 01 engine build on them.
3. **Evidence.**
   - A04a-01 / PWA-022, V1 **C1 CONFIRMED** (severity medium after review, L3): `fx/portfolio.rb:31-43` takes primary-currency
     balances from `OverviewData#balances` plus the latest Pocket row's raw amount; `amounts/native_balances.rb:43-52` adds
     `pocket + pocket_tail_sums` and, without a pocket, the posted foreign rows. Probe `evidence/V1-C1-portfolio-vs-native-probe_test.rb`:
     Portfolio 200.00 USD `complete=true` vs NativeBalances-consistent 210 USD. The auditor's own probe showed 13600 vs 13080 CNY (3.97%).
   - A04b-02 / PWA-036, V1 **C6 PARTIAL** (low): `fx/valuation.rb:91-97` accepts any sheet `<= on` with only a per-row
     `stale_reference`; `fx/ledger_values.rb:68` drops sheets older than 7 days. This is documented as intended in `docs/architecture/multi-currency-ledger.md`
     §4 table (lines ~102-103). What is missing: a stale total stays `complete: true`, and `reports/fact_provider.rb:149-157` drops the warning.
   - A04b-01 / PWA-035 (high confidence, read): `clients/universal/src/services/fxCache.ts:25,33` keeps 32 unpinned sheets,
     nothing pins any; `fx_controller.rb:11` sends 32; `fxLedger.ts:79-81` marks older entries missing.
   - A01A02-01 / PWA-001: `fx/preferences.rb:12` reads `Book.base_currency` (falls back to `Profile.currency`); `book.rb:23` seeds the
     Book from Profile once; around 10 services read `Profile.currency || "USD"` directly (list in the finding).
   - A01A02-02 / PWA-002: conversion wrappers with different missing and rounding semantics: `accounting/poster.rb:386`,
     `receivables/currency.rb:27`, `fixed_assets/converter.rb:15`, `market_data/valuation.rb:34`, `amounts/display.rb:10`,
     `fx/history.rb:10`, `fx/ledger_values.rb:62`.
   - A04b-06 / PWA-040 and CURRENCY-PRECISION F6: `fixed_assets/portfolio.rb:130`, `market_data/portfolio.rb:43` round half-up to
     2 places; `market_data/valuation.rb:35` leaves USD unrounded; `ledger_report.rb:87` changes the number format.
4. **Affected architecture.** Rails `Finance::Fx::{Store, Valuation, Portfolio, History, Registry, Preferences}`,
   `Finance::Amounts::{NativeBalances, Resolver, Display, Sql}`, `OverviewData`, `AccountTableData`, `LedgerReport`,
   `Reports::FactProvider`, `FixedAssets::*`, `MarketData::*`, `Receivables::Currency`, `Accounting::Poster`, `Book`/`Profile`;
   device `fxCache.ts`, `fxLedger.ts`, `useFx.ts`, `ledger.ts#netWorth`, `packages/finance-core/src/ledger/domain.ts`.
5. **Confirmed vs open.** Confirmed: C1. Behaviour confirmed but documented: C6. Read only: A04b-01, A01A02-01/02, A04b-06. Open: (a) how an
   unsettled foreign manual entry should enter holdings before and after settlement (V1 C1 notes that real manual foreign entries
   are created pending/unsettled); (b) whether Book and Profile currency ever diverge in practice (no sync callback was found);
   (c) the intended policy for current net worth with a stale sheet (keep it but flag it at total level, or mark it incomplete).
6. **Existing attempts.** Task 01 built `Finance::MoneyUnits`, characterization tests and the CURRENCY-PRECISION staged plan (D5
   pending); `Finance::Flows` unified income and expense readers; "merging the net-worth and cash-balance readers" is explicitly NOT DONE
   (task-01/PROGRESS.md). The multi-currency-ledger doc defines the rules but Portfolio does not follow §9 line ~235.
7. **Constraints.** Standard constraints, with C-T01 being critical: `account_facts.rb` and `fx/ledger_values.rb` cannot be edited while
   claimed. The signatures `Portfolio.new(user:, on:).value(to:, snapshot:, show_change:)`, `LedgerValues.new(...)`, `NativeBalances`
   and `AccountFacts` stay unchanged. Strict shadow mode of the materialization engine must stay green. Do not activate 3-decimal currencies (D5).
8. **Cross-campaign dependencies.** Task 01 (owner decisions D5, D8), FIE V2 extractor depends on `Portfolio#value` defaults
   (CROSS-CAMPAIGN-COORDINATION ledger item 2), FT-7 and FT-4 consume the settled-currency semantics.
9. **Candidate approaches.** (A) Write a valuation contract (holdings = NativeBalances as of D; rate policy objects
   `current_market` vs `historical_ledger` with an explicit max age; missing = nil plus counts, never 0; staleness promoted to
   total level; rounding via `MoneyUnits` at named boundaries; one `BaseCurrency.for(user)`), then a facade `Fx::Convert`
   with explicit policy, then migrate the call sites one family per commit behind characterization tests, and mirror it on the device with a
   shared fixture in `packages/finance-core/fixtures`. (B) Minimal: fix Portfolio to use NativeBalances, propagate stale to totals,
   stop pruning the device archive. That is enough for the confirmed defect but leaves the duplicated semantics.
10. **Risks and trade-offs.** Displayed figures change for real users (half-up to half-even, "complete" to "stale"). Value drift against
    the Task 01 engine. The FIE baselines (synthetic) may shift. Device archive growth (sheets are small, so this is acceptable). Base-currency
    consolidation could change which currency some screens use.
11. **Reasoning depth.** Deep financial semantics: pockets vs postings vs settlement lifecycle vs `settled_into`, with no double count
    and no drop across primary and foreign currencies and across dates.
12. **Why Fable.** The confirmed bug is easy. Making every reader agree without double-counting settled foreign entries, while
    keeping the engine value-identical and the contracts stable, is the high-leverage reasoning step. Fable's marginal value is concentrated
    in the contract and the phase-1 proof. Later mechanical call-site migrations can be handed to Opus.
13. **Value vs Opus/Sonnet.** Opus can do approach B safely. Sonnet only the A04b-06 rounding. Fable is worth it for the contract
    that closes the family.
14. **Acceptance criteria.** For the C1 scenario and the `multi_currency/lifecycle_test` subledger scenario, `Portfolio#value`
    net worth equals the sum of the AccountTableData consolidated rows. A stale sheet produces the same total-level status in Portfolio,
    LedgerReport/FactProvider series and the device. There is one base-currency resolver, and grep finds no finance-service `|| "USD"` base fallback
    outside it. The device values a 90-day-old EUR entry. Strict materialization shadow tests pass. CURRENCY-PRECISION characterization
    tests are updated deliberately, with the reason recorded.
15. **Tests.** Rails: `test/services/finance/multi_currency/*`, `fx/*`, `amounts/*`, `overview_data`, `account_table_data`,
    `ledger_report`, `reports/fact_provider`, `currency_precision_characterization_test.rb`, `money_units_test.rb`, and
    `BILLIE_FINANCE_MATERIALIZATION=shadow BILLIE_FINANCE_MATERIALIZATION_STRICT=1` runs of the touched suites. Vitest:
    fx cache/ledger tests and the finance-core ledger tests.
16. **Prompt.** `FABLE-PROMPTS/FT-2-valuation-contract.md`.

## FT-3: Recurring occurrence lifecycle in the forecast (Opus)

1. **Problem.** `CashFlowForecast#occurrence_dates` (`cash_flow_forecast.rb:~363-372`) adds every `due_date` since `next_on`.
   For `forecast_only` and `confirm_before_recording` rules (every loan rule is `forecast_only`, `loan_recurring_sync.rb:37`),
   `RecurringPoster` never advances `next_on` (`recurring_poster.rb:33` skips first). Past occurrences that already left the real balance
   are therefore subtracted again "today", one more per period. The canonical forecast also double-counts receivable income (A04c-02),
   and `recurring.confirm` can stick on an already-posted date (A04c-05).
2. **Importance.** The canonical forecast is quoted by Ask Billie, BillieCommand `forecast.run` and Next Step.
3. **Evidence.** A04c-01 / PWA-046, V1 **C3 CONFIRMED** (probe `evidence/V1-C3-forecast-overdue-probe_test.rb`: balance 1000 →
   556 = 1000 − 4×111). A04c-02 / PWA-047, V1 **C4 CONFIRMED (static)**: `forecast_controller.rb:4-6`, `cash_flow_forecast.rb:264`,
   `forecast_layer.rb:13`. A04c-05 / PWA-050 (L1 hypothesis): `recurring_confirm.rb:18-19`.
4. **Architecture.** `app/services/finance/cash_flow_forecast.rb`, `recurring_poster.rb`, `models/finance/recurring_rule.rb`,
   `financing/loan_recurring_sync.rb`, `forecast_controller.rb`, `billie_command/handlers/recurring_confirm.rb`.
5. **Confirmed vs open.** C3 and C4 confirmed. Open: whether `confirm_before_recording` overdue occurrences are intended (the code comment says
   "overdue-but-unposted"). The likely policy is one period of grace for confirm rules and none for forecast_only.
6. **Existing attempts.** None on main. FIE V2 `fie-v2-forecast:app/services/finance/forecasting/extractor.rb:~159-163` copies
   the same `occurrence_dates`.
7. **Constraints.** Standard. `app/services/finance/forecasting/**` lives only on the FIE branch (read-only).
8. **Cross-campaign.** FIE V2 must port the fix before its extractor replaces main's forecast. Record that in the FIE external notes if
   they exist on main, or in the commit message and the audit report.
9. **Approaches.** Count overdue only for rules that actually post (auto_record, smart_match not pending). For forecast_only use
   `date > today` only. Cap confirm-rule overdue at one period. Default `excluded_income_ids` to
   `ReceivablePayment.forecast_exclusions` when folding expected collections (and add it to the Prophet cache key). Make `recurring.confirm` pick the
   first unposted due date.
10. **Risks.** Forecast values change for users with loans (intended). Prophet cache invalidation.
11. **Depth.** Moderate.
12. **Why not Fable.** The semantics are local to one service, the expected behaviour is stated in code comments and docs, and a probe exists.
13. **Value.** Opus captures almost all of the value; Sonnet could miss the receivable cache-key detail.
14. **Acceptance.** The C3 probe yields 1000 (no overdue re-subtraction) for forecast_only rules. The receivable fold equals the
    layer path. Confirm moves to the next unposted date.
15. **Tests.** `test/services/finance/cash_flow_forecast*`, `recurring_poster*`, forecast controller and scenarios tests,
    BillieCommand recurring handlers.
16. **Prompt sketch (Opus).** "In /Users/helloworld/Documents/Develop/BillieWeather (main only, AGENTS.md rules, claim via
    ops/main-commit.sh, check docs/campaigns/local-first-production/STATE.md before committing), fix A04c-01, A04c-02 and A04c-05 from
    docs/audits/project-wide-audit/raw/A04c.json and V1 C3/C4. Turn `FABLE-PROMPTS/evidence/V1-C3-forecast-overdue-probe_test.rb`
    into a permanent test first (it must fail), then change `occurrence_dates` so only posting rules contribute overdue occurrences
    (forecast_only: future only; confirm_before_recording: at most one period), default receivable exclusions when
    `fold_expected_collections`, fix `RecurringConfirm#prepare`. Write a note for the FIE V2 owner that `fie-v2-forecast` extractor
    line ~160 needs the same change. Report IMPLEMENTED/TESTED/DEPLOYED/BLOCKED."

## FT-4: Entry evidence reconciliation (Fable for design and phase 1)

1. **Problem.** One real purchase can reach the ledger through several channels: a typed manual entry, a receipt entry, one
   or more statement rows (overlapping CSV/PDF exports), and on the device a web copy. Three mechanisms decide whether
   these are the same economic event: `DuplicateDetector` (exact date, amount and normalized description; or merchant key for review),
   `Settlements` (only for foreign-currency manual entries that wait for the bank), and `ReceiptMatcher`/`superseded_by`. They use
   different eligible row sets on Rails and on the device. The outcome is double counting (a same-currency manual entry plus a later
   statement row), silent swallowing (an unsettled device entry absorbing a bank row) or zero counting (a receipt supersede of an
   entry that already settled a bank row).
2. **Importance.** Spending, budgets and balances are wrong without the person knowing. These are core trust properties of a
   finance app ("every purchase counted exactly once").
3. **Evidence.**
   - A04a-07 / PWA-028 (medium-confidence hypothesis, auditor fable_candidate): `transaction.rb:176-188` default_lifecycle makes
     only foreign manual entries pending; `duplicate_detector.rb:59-76` needs an identical date; `import_plan.rb:29-40`.
   - A04a-04 / PWA-025 (read, high confidence): Rails stored-row set `duplicate_detector.rb:25-39` (excludes receipt, pending and
     not-settlement-free rows, includes manual) vs device `store.ts:942` and `store.ts:~1617` (excludes manual, includes
     pending/unsettled). `packages/finance-core/fixtures/dedupe-cases.json` covers the pure detector but not row selection.
   - R3a-05 / PWA-195, V3 **E2 PARTIAL**: mechanism confirmed by a Rails probe (`evidence/V3-E2-receipt-settlement-probe_test.rb`).
     Spending went from 110.6 to 12.0, so the purchase was counted zero times. Reachability through normal flows was refuted (receipt entries get
     `source_currency` = the account currency and posted/not_required), so the trigger requires a forced state today.
   - R3a-09 / PWA-199 (low hypothesis): settlement reversal does not restore the prior lifecycle (`settlements/recorder.rb:247-264`,
     `localSettlements.ts:305-318`).
4. **Architecture.** `app/models/finance/transaction.rb`, `app/services/finance/{duplicate_detector, import_plan, bulk_insert,
   receipt_reconciler, receipt_matcher, merchant_identity}.rb`, `settlements/{reconciler, device_review, recorder}.rb`; device
   `store.ts` (dedupeIndex, applyWebData duplicate pass), `localSettlements.ts`, `ledger.ts`; `packages/finance-core` dedupe.
5. **Confirmed vs open.** Confirmed mechanisms: E2 (forced state), A04a-04 (code reading). Open: how often A04a-07 happens in practice
   (no real-data measurement is allowed); the product intent for manual-vs-statement (a review suggestion seems preferred, per the finding); whether R3a-05 is
   reachable via the device settlement review on a mixed-currency account.
6. **Existing attempts.** The shared pure detector and dedupe fixtures (audit A-04), the multi-currency settlement design
   (multi-currency-ledger.md §5), and receipt reconciliation (OCR product integration, closed). No unified model.
7. **Constraints.** Standard. The receipt files were last owned by the closed OCR product-integration campaign (`claude-852f5f73`), which has no
   live claim: claim before you edit and note it in the design doc. No Rails migration (C-MIG). If one is needed (for example a
   `possible_duplicate_of` suggestion table), stop at design.
8. **Cross-campaign.** FT-1 (the device apply path uses the dedupe pass), FT-2 (settled currency), NLP V2 (merchant identity
   inputs), OCR (receipt matcher thresholds, A09-A10-08).
9. **Approaches.** (A) An "economic event" invariant with explicit evidence roles: a manual or receipt entry is a *claim*, a statement
   row is *evidence*. One shared eligibility definition (a schema section plus fixtures) used by Rails and the device. A matcher with a date
   window and merchant identity produces review suggestions, never silent merges. Supersede/settle operations release or refuse
   conflicting settlements (as `Ledger#delete` does via `release_for_removal!`). Lifecycle reversal restores stored prior state.
   (B) Point fixes: align the device dedupe set to Rails, add a settlement check in `link!`, and filter receipts in `DeviceReview#pending`.
10. **Risks.** False-positive suggestions annoy people. Auto-merge would hide real duplicate purchases (two coffees). Changing
    eligibility can resurface old duplicates on re-import (A04a-09).
11. **Depth.** Deep: multi-mechanism and two-runtime counting invariants.
12. **Why Fable.** The value is in a consistent rule set that guarantees "exactly once" across mechanisms without silent merges.
    Point fixes (B) are Opus-sized but would leave the double-count class open. Fable is recommended for the design doc and phase 1
    (shared eligibility and the E2 guard). Later phases (suggestion UI, device parity) can go to Opus.
13. **Value vs Opus.** Medium-high. If the owner wants only B, assign Opus.
14. **Acceptance.** A shared eligibility fixture is used by both runtimes' tests. The E2 scenario either refuses the supersede or releases the
    settlement, so the purchase is counted exactly once (the probe never ends at spending 12.0). A manual "Coffee" plus a bank "SQ *BLUE BOTTLE" one day
    later produces a review suggestion, not a silent second count and not a silent merge. Settlement reversal restores the prior lifecycle.
15. **Tests.** Rails: duplicate_detector, import_plan, receipt_reconciliation (24), settlements/*, multi_currency lifecycle. Vitest:
    store dedupe, localSettlements, finance-core dedupe fixtures.
16. **Prompt.** `FABLE-PROMPTS/FT-4-entry-evidence-reconciliation.md`.

## FT-5: Durable accounting-post outbox under inline jobs (Opus)

1. **Problem.** Production runs Active Job `:inline` (`config/environments/production.rb:170`). `Finance::AccountingPostJob`
   has `retry_on ActiveRecord::Deadlocked, wait: :polynomially_longer`. On a deadlock `enqueue_at` raises `NotImplementedError`
   (a ScriptError) out of `after_commit :schedule_accounting_post`, whose `rescue => error` cannot catch it
   (`journal_source.rb:24-29`). The user gets a 500 for a committed write and no journal post. Every other failure (or a job-lease refusal on
   local Production) is only logged. There is no durable repair marker except for MissingExchangeRate, and there is no periodic reconcile.
   `BillieCommand::RetentionJob` (`retry_on StandardError, wait: 10.minutes`) has the same flaw.
2. **Importance.** Business books silently drift from the ledger, and a client retry of the failed request can duplicate a manual record.
3. **Evidence.** A03-A15-01 / PWA-011 (high, L4; **Director-verified** against activejob 8.1.4.1, standalone script output in the
   finding); A03-A15-02 / PWA-012 (medium L2, read). MIGRATION-COORDINATION.md log 18:50/18:55.
4. **Architecture.** `app/models/concerns/finance/journal_source.rb`, `app/models/finance/statement.rb:4-9`,
   `app/jobs/{application_job.rb, finance/accounting_post_job.rb, billie_command/retention_job.rb}`, `Finance::PendingAccountingPost`,
   `Finance::Book` (`ReconcileBookJob`), `lib/billie_job_guard.rb` (lease; migration-owned).
5. **Confirmed vs open.** Confirmed: -01. Open: whether the web process should run inline jobs under the job lease at all (the migration
   lead's area), and where the periodic sweep runs (local `jobs.py` SCHEDULES and Cloud jobs are migration-owned).
6. **Existing attempts.** The `PendingAccountingPost` row for missing rates exists. The audit planned an L1 rescue of `NotImplementedError` after
   the window (the migration lead asked the audit to keep it).
7. **Constraints.** Standard plus **C-HOLD** (no commit to `journal_source.rb` or `billie_job_guard.rb` until the lead says the window
   closed). A new outbox column or table needs a Rails migration, so reuse `PendingAccountingPost` if its shape allows (check before
   designing). The fix ships to Production only in a later owner-approved release.
8. **Cross-campaign.** Migration campaign for scheduling and the lease. Task 01 for schema, if a migration is needed.
9. **Approaches.** Step 1 (L1): replace `retry_on ... wait:` with synchronous bounded retry in `perform` (or `wait: 0`-safe
   handling under inline), and rescue `NotImplementedError` alongside `StandardError` in `schedule_accounting_post`. Step 2: write a
   PendingAccountingPost inside the source transaction (outbox) and delete it on success. Add a sweep task (`rake`) that the migration
   campaign schedules.
10. **Risks.** Writing inside the source transaction adds a row per business-book write. Deadlock retries inside the request add latency.
11. **Depth.** Moderate.
12. **Why not Fable.** A standard outbox pattern, with the evidence and the remedy already precise.
13. **Value.** Opus captures it; Sonnet can do step 1 alone.
14. **Acceptance.** A test with the inline adapter and a forced `Deadlocked` returns success for the source write and leaves a durable
    pending row. The sweep posts it. `RetentionJob` under inline never raises `NotImplementedError`.
15. **Tests.** `test/jobs/finance/accounting_post_job_test.rb` (new), accounting/automatic_posting tests, retention job test, with
    `ActiveJob::Base.queue_adapter = :inline` in the test.
16. **Prompt sketch (Opus).** "After confirming in docs/audits/project-wide-audit/MIGRATION-COORDINATION.md (or with the migration lead)
    that the cutover window is closed and the hold on journal_source.rb is lifted, fix A03-A15-01 and -02 (raw/A03-A15.json). Write the
    inline-adapter Deadlocked test first. Use a bounded synchronous retry, rescue NotImplementedError, and an outbox via PendingAccountingPost written in the
    source transaction. Add a `finance:accounting:sweep` rake task and hand its scheduling to the migration lead in MIGRATION-COORDINATION.md (do
    not edit ops/local-production). No Rails migration unless db/schema.rb is unclaimed."

## FT-6: Sync change feed and delta protocol (Fable; blocked)

1. **Problem.** Devices decide whether to download by comparing a SHA-256 over counts and `max(updated_at)` of about 11 tables
   (`client_api/v1/finance_controller.rb:19-37`). It misses changes that touch no counted table (TransactionTag via
   `tag_apply.rb:54,62`, R3a-04). It can miss edits when two writers have skewed clocks (local Production vs Cloud Run during failover
   or failback, R3a-10), and it costs about 22 aggregate queries per check. Any change then re-downloads and re-diffs the whole ledger (A07-04).
2. **Importance.** Correctness (missed edits) and scale (O(ledger) per change per device). The failover topology the migration is
   introducing makes the clock-skew case real.
3. **Evidence.** R3a-04 / PWA-194 (L1, high confidence, read); R3a-10 / PWA-200 (low-confidence hypothesis, conflict:
   migration); A07-04 / PWA-077 (medium L3, read; auditor fable_candidate). Task 01 built `finance_change_log` (statement-level
   triggers on the covered tables, `finance_transaction_tags` included per `lib/billie_finance_signal.rb:48`) and
   `Finance::Materialization.revision(user_id, domain:)`, but the engine is default `off`, the triggers are not installed in
   Development, and the Task 01 migrations are excluded from the Production release.
4. **Architecture.** `ClientApi::V1::FinanceController#show/#transactions`, the Task 01 change log and revisions, `webSync.ts`
   (`syncFromWeb`, `fetchWebData`, `fetchWebTransactionDimensions`), `store.ts` apply, and the migration's standby sync (Mac → Neon logical
   replication, Cloud Run failover).
5. **Confirmed vs open.** R3a-04 confirmed by reading. R3a-10 is a hypothesis. Open: do sequence values or change-log ids survive the
   Mac→Neon logical sync? (Standard PostgreSQL logical replication does not replicate sequence state. Verify this for the campaign's
   applier and PG 18 by reading `ops/local-production` source only.) Can a revision counter regress across failover? What do tombstones look like for
   rows hard-deleted on the server?
6. **Existing attempts.** The Performance campaign designed `finance_data_versions` (not built, superseded by Task 01). Keyset
   pagination of `/transactions` exists and is sound.
7. **Constraints.** Standard. Implementation is blocked: a Rails migration needs `db/schema.rb` (Task 01). The failover design is the
   migration campaign's. Engine activation is Task 01 D8. The design doc and a short-term fix (FT-11 R3a-04) are allowed now.
8. **Cross-campaign.** Task 01 (change log, D8), local-first Production migration (topology, epochs; `billie_release.write_fence`
   epoch could make the cursor failover-safe), FT-1 (apply policy with explicit tombstones).
9. **Approaches.** (A) Cursor = (epoch, per-user change sequence) taken from the Task 01 change log or a dedicated per-user counter bumped in the
   same transaction as every finance write, with a delta endpoint returning upserts and explicit tombstones since the cursor, and a full
   resync when the epoch changes or the cursor is too old. (B) Keep the full download and replace the digest with `Profile.lock_version`
   bumped by every writer. This is simpler and fixes R3a-04/R3a-10, but not A07-04.
10. **Risks.** Every writer must bump the counter, including raw SQL and bulk writers (Task 01 found 212 trigger sites). Tombstone retention.
    Cursor regression on failback would make devices miss changes, so the cursor needs an epoch. Mixed fleets of old apps.
11. **Depth.** Deep distributed-systems reasoning.
12. **Why Fable.** Cursor semantics across a primary/standby/failover topology with logical replication, combined with tombstones and a client
    merge policy, is the kind of problem where subtle mistakes surface months later as missing data.
13. **Value.** High once unblocked. Until then, run only the design doc (a short Fable session) and FT-11's R3a-04 fix (Sonnet).
14. **Acceptance.** The design doc shows by case analysis that no committed change is missed across failover, failback and epoch bumps,
    and that a device converges to the full-download result (a differential test: delta apply == full apply on random histories).
15. **Tests.** Rails controller tests for the delta endpoint. Vitest differential tests. Failover simulation with two scratch PostgreSQL clusters and
    a forced epoch change. Never the real standby.
16. **Prompt.** `FABLE-PROMPTS/FT-6-sync-change-feed-delta-protocol.md`.

## FT-7: Device vs web counting parity (Opus)

1. **Problem.** The device Overview, NextStep, AI context and command readers (`overview/local.ts`, `finance-core snapshot.ts:11
   isCounted`) count cancelled entries and use recorded amounts and source currency instead of settled ones, while device Reports/Budgets
   (`ledgerEntries`, `ledger.ts:2166-2190`) and Rails do not (A04a-03). The device net worth treats unknown balances as 0 (A04a-06,
   `ledger.ts:2192`, `domain.ts:271`). The TS budget engine uses float `round2` (A01A02-03, `engine.ts:11`).
2. **Importance.** Two screens on the same device disagree, and the device disagrees with the web.
3. **Evidence.** PWA-024 (high confidence, read), PWA-027 (medium), PWA-003 (low hypothesis). No verifier run.
4. **Architecture.** `clients/universal/src/{overview/local.ts, services/store.ts TRANSACTIONS_SQL, services/ledger.ts,
   commands/handlers.ts, components/NextStep.tsx, components/ai/shared.tsx}`, `packages/finance-core/src/{snapshot.ts,
   ledger/domain.ts, budget/engine.ts}`.
5. **Open.** Whether to extend `toTransaction` or to feed readers from `ledgerEntries`. That is a performance trade-off with FT-9.
6. **Existing.** `budgetPlatformParity.test.ts` and the dedupe fixtures exist. No parity fixture covers the overview flow.
7. **Constraints.** Standard. `packages/finance-core/src/universal/schema.ts` changes are additive only (Task 01 contract).
8. **Cross-campaign.** FT-2 (settled currency), FT-9 (data layer).
9. **Approaches.** Shared parity fixture replayed by Rails `OverviewData#flow` and the device aggregate. `isCounted` honours
   `bank_posting_status` and the settled amount and currency. netWorth returns a missing count. Integer minor-unit rounding in the TS budget engine.
10. **Risks.** Device dashboard figures change (intended). Performance of the richer row shape.
11. **Depth.** Moderate.
12. **Why not Fable.** The target semantics already exist (Rails `included` scope, `ledgerEntries`). This is porting with fixtures.
13. **Value.** Opus. Sonnet for A04a-06 alone.
14. **Acceptance.** One fixture, equal totals on both runtimes. A cancelled entry is not counted. An unknown balance is reported missing.
15. **Tests.** finance-core vitest, `clients/universal` overview/NextStep tests, Rails `overview_data` test replaying the fixture.
16. **Prompt sketch (Opus).** "Fix A04a-03, A04a-06 and A01A02-03 (raw/A04a.json, raw/A01-A02.json) with a shared parity fixture in
    packages/finance-core/fixtures replayed by a Rails test and a Vitest. Make the device overview readers use settled
    amount/currency and exclude cancelled entries, report unknown balances as missing, and use integer minor units in budget/engine.ts. Main-only,
    claim first, check the cutover window before committing."

## FT-8: Budget rollover unification (Opus)

1. **Problem.** `Budget#status_on`/`method_status` (`budget.rb:180-223`) ignore rollover carry, while `BudgetHistory#current`
   (`budget_history.rb:88-99`) and `BudgetNotifications` use it (A04c-03). Envelope rollover is a static value applied to every
   period forever, and `BudgetMethods.next_envelope_rollover` has no caller (A04c-04).
2. **Importance.** The page and Billie say "over" while the notification says "within" (or the reverse).
3. **Evidence.** A04c-03 / PWA-048, V1 **C5 CONFIRMED** (probe `evidence/V1-C5-budget-rollover-probe_test.rb`); A04c-04 / PWA-049 (read).
4. **Architecture.** `app/models/finance/budget.rb`, `budget_history.rb`, `budget_notifications.rb`, `budget_methods.rb`,
   `budget_actions.rb`, `ai/financial_reads.rb:254`, `reports/fact_provider.rb:215`, and the TS mirror in `packages/finance-core/src/budget/*`
   (parity test).
5. **Open.** Whether envelope rollover should be keyed by period or derived per line from closed periods.
6. **Existing.** Spec §6.2/§7 cited in the BudgetRollover header.
7. **Constraints.** Standard. Rails and TS budget engines are mirrored on purpose (`docs/architecture/budget-engine.md:77`), so change both.
8. **Cross-campaign.** None.
9. **Approaches.** Route status through `BudgetHistory#current` (available with carry), and key `envelope_rollover` by period start, consumed at
   `close_due_periods`.
10. **Risks.** Existing users' envelope numbers change. Migrating stored `method_inputs` JSON in place is a data rewrite: prefer
    reading the old shape and writing the new one.
11. **Depth.** Moderate.
12. **Why not Fable.** Single domain, documented spec, confirmed probe.
13. **Value.** Opus.
14. **Acceptance.** The C5 probe shows a consistent level everywhere. A January rollover does not appear in March.
15. **Tests.** Budget model, history, notifications and actions tests, plus `budgetPlatformParity.test.ts`.
16. **Prompt sketch (Opus).** "Fix A04c-03 and A04c-04 (raw/A04c.json, V1 C5). Write the probe as a failing test first. Make the status readers use
    the carry-aware available amount, and key envelope rollover per period on both the Rails and TS engines, keeping parity tests green."

## FT-9: Client data layer (Opus)

1. **Problem.** The Accounts page reloads the whole ledger 3-5 times per refresh (A07-01). Every mutation reloads all transactions, and
   one context re-renders every consumer (A07-02). The business journal re-reads everything on each refresh (A07-08). Memoization is
   defeated (A07-03).
2. **Importance.** Scale and responsiveness on large ledgers. No correctness impact.
3. **Evidence.** PWA-074 (high, read), PWA-075 (medium L3, auditor fable_candidate), A07-08 (low confidence), A07-03. Not measured.
4. **Architecture.** `clients/universal/src/{hooks/useFinance.tsx, hooks/useFx.ts, pages/Accounts.tsx, pages/Transactions.tsx,
   components/FxPosition.tsx, services/store.ts, services/ledger.ts, services/localBusinessJournal.ts}`.
5. **Open.** Actual cost on a large synthetic ledger. Measure first.
6. **Existing.** None.
7. **Constraints.** Standard. Measure with synthetic ledgers in Vitest or the Vite client only (never an extra app bundle).
8. **Cross-campaign.** FT-6 later enables incremental refresh. FT-7 touches the same readers.
9. **Approaches.** Split the context (status/sync vs data), keep `accounts`/`transactions` identity-stable, use one memoized `ledgerEntries` per data
   revision, page the transaction list in SQL with a keyset, debounce search, reconcile the journal only after relevant writes.
10. **Risks.** Stale UI after a refactor, draft-state regressions, owner/database switching.
11. **Depth.** Moderate. The difficulty is volume.
12. **Why not Fable.** A large but conventional refactor. The auditor flagged it as a Fable candidate for its breadth, not for hard reasoning.
13. **Value.** Opus.
14. **Acceptance.** A measured reduction in full-ledger reads per refresh (counted through an instrumented driver) from 3-5 to at most 1, and all
    page tests green.
15. **Tests.** Full `npx vitest run`, `tsc`, a new driver-counting test.
16. **Prompt sketch (Opus).** "Measure, then fix, A07-01/02/03/08 (raw/A07.json). Instrument the SqlDriver in a Vitest to count full-ledger
    selects per refresh and per mutation on a 20k-row synthetic ledger. Split FinanceContext, stabilise identities, share one
    ledgerEntries per revision, and page Transactions in SQL. Report before and after counts."

## FT-10: Merchant-rule identity (Opus; owned area)

1. **Problem.** Learned `MerchantRule` keys are the first two non-noise words (`categorizer.rb:118-123`), so distinct descriptors share
   a rule (A09-A10-07). `line_only?` classifies without the account type, so a card-payment correction can save a rule that outranks
   transfers (A09-A10-04).
2. **Importance.** Low-medium. The sweep touches only Uncategorized, unlocked rows, and undo exists.
3. **Evidence.** PWA-103 (low L3), PWA-100 / V1 **C8 PARTIAL** (refuted for correctly signed card payments; reproduces only with
   inverted signs).
4. **Architecture.** `app/models/finance/merchant_rule.rb`, `app/services/finance/categorizer.rb`, `app/services/finance/nlp/**`
   (NLP V2), the rule-sync path to devices (`webSync` rules, `merchant_rules` SQLite table).
5. **Open.** Entity-keyed vs counterparty-keyed rules (ADR-004 follow-ups).
6. **Existing.** NLP V2 ADR-004 documents transaction-scope feedback and lists counterparty rules as a follow-up.
7. **Constraints.** NLP V2 owns `app/services/finance/nlp` (defer fixes). A key column needs a Rails migration (Task 01 claim) and a
   SQLite migration. Never read `tools/nlp-bench/corpus/heldout.jsonl`.
8. **Cross-campaign.** NLP V2, Task 01, FT-1 (rules sync).
9. **Approaches.** Pass account type and context to `line_only?` now (small). Later, key rules by NLP merchant entity, falling back to the descriptor.
10. **Risks.** Existing rules must keep matching; device and web rule tables must stay in sync.
11. **Depth.** Moderate.
12. **Why not Fable.** Low severity, an owned area, and the design is already sketched by the NLP V2 ADR.
13. **Value.** Opus, when NLP V2 or the owner reopens the area.
14. **Acceptance.** A liability-account test. Distinct Apple descriptors do not share a rule once entity keys exist.
15. **Tests.** categorizer, merchant_rule and NLP classify tests, plus the rule sync Vitest.
16. **Prompt sketch (Opus).** "With NLP V2 owner agreement, pass account_type into MerchantRule.line_only?/preview/remember (A09-A10-04).
    Design (do not migrate) entity-keyed rules per ADR-004 follow-ups (A09-A10-07)."

## FT-11: Small sync and precision L1 fixes (Sonnet)

1. **Problem.** (a) R3a-04: the version digest ignores `finance_transaction_tags`, so `tag.apply`/undo never reach devices.
   (b) R3a-06 / E5: `cloudUpload.ts:44` maps every 409 (including `all_duplicates`) to `currency_mismatch` and aborts the
   local-to-cloud transfer. (c) A04b-06: net-worth additions are rounded half-up to 2 places, and USD market values are unrounded.
2. **Importance.** (a) Silent staleness. (b) A transfer that can never complete. (c) Precision drift for 3-decimal currencies and format churn.
3. **Evidence.** PWA-194 (read); PWA-196 / V3 **E5 CONFIRMED** (executed Vitest); PWA-040 (read) and CURRENCY-PRECISION F6.
4. **Architecture.** `client_api/v1/finance_controller.rb:19-37` (or `billie_command/handlers/tag_apply.rb` touching Profile);
   `clients/universal/src/services/{cloudUpload.ts, transfer.ts}`; `fixed_assets/portfolio.rb:130`, `market_data/{portfolio.rb:43,
   valuation.rb:35}`, `ledger_report.rb:87`.
5. **Open.** None material.
6. **Existing.** The `MoneyUnits` module (Task 01) is the intended rounding helper.
7. **Constraints.** Standard. (c) overlaps Task 01 stage 1: the files are not claimed, but cite CURRENCY-PRECISION F6 in the commit.
8. **Cross-campaign.** FT-6 will supersede (a). FT-2 covers (c) more broadly. Doing (c) here is fine.
9. **Approaches.** As proposed in each finding.
10. **Risks.** (a) One extra aggregate per check (or a Profile touch). (c) Visible rounding changes on exact halves.
11. **Depth.** Shallow.
12. **Why not Fable.** Known one-line remedies.
13. **Value.** Sonnet.
14. **Acceptance.** Each change has a test that fails first.
15. **Tests.** Finance controller `show` test after `tag.apply`; Vitest for 409 `all_duplicates` → skipped; Rails tests for KWD half-even
    additions and USD rounding.
16. **Prompt sketch (Sonnet).** "Fix R3a-04, R3a-06 and A04b-06 (raw/R3a.json, raw/A04b.json, V3 E5) with failing-first tests. Use main-only with claims,
    and check the cutover window before committing."

---

## Considered and not packaged

| Finding | Why not here | Suggested model |
| --- | --- | --- |
| A16-03 / A16-06 (failover break-glass, single-point-of-failure table; auditor fable_candidate) | Owned by the local-first Production migration (`claude-582ff47d`), which accepted A16-03 as a document fix. A break-glass promotion design is Fable-class, but only the migration lead can commission it after C11 | Fable, if the migration lead requests it |
| A03-A15-04 (job fence at BEGIN only; fable_candidate) | Fixed by the migration lead in `cdb4af9f` (fail-closed job guard) | none |
| A04a-02 / OD-A2 (OfficialAccountSync drops lifecycle; V1 C2 CONFIRMED) | Developer-only path, owner decision pending (disable vs fix) | Opus (L2) or Sonnet (guard) |
| A08-03 (grounding accepts invented figures, L3) | An AI-quality problem with its own evaluation harness (FIE V2 eval is unmerged) | Opus with the FIE eval owner |
| A08-02 (Ask Billie idempotency, V2 D4 CONFIRMED) | A per-request lock plus a disconnect wrapper: standard | Opus |
| A14-03 (no machine-readable client API contract) | Large but routine | Sonnet/Opus |
| R3a-05 alone | Folded into FT-4 (reachability refuted for normal flows) | n/a |
