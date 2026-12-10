# FT-4: Entry evidence reconciliation, counting every purchase exactly once (prompt for a fresh Claude Code session, recommended model: Fable)

Copy everything below the line into a new Claude Code conversation started in the repository.

---

You are a senior engineer on BillieWeather, a personal-finance app: a Rails/PostgreSQL website plus a Tauri desktop app
(React + SQLite, `clients/universal`) sharing `packages/finance-core`. Repository: `/Users/helloworld/Documents/Develop/BillieWeather`.
A single real purchase can reach the ledger as a typed manual entry, a receipt entry, one or more statement rows (overlapping
exports), and on the device a web copy. Three mechanisms decide whether two rows are the same economic event, and they disagree. The
result is double counting, silent swallowing, or (in one confirmed mechanism) a purchase counted zero times. Design one consistent
rule set, then implement phase 1.

## 1. Required reading

1. `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` (they override this prompt if they conflict).
2. `docs/audits/project-wide-audit/FABLE-TASK-BACKLOG.md` section FT-4.
3. Findings: `docs/audits/project-wide-audit/raw/A04a.json` (A04a-04, A04a-07, A04a-09), `raw/R3a.json` (R3a-05, R3a-09),
   `raw/V3-verification.json` (E2 PARTIAL), `raw/A09-A10.json` (A09-A10-08, merchant similarity). Probe:
   `docs/audits/project-wide-audit/FABLE-PROMPTS/evidence/V3-E2-receipt-settlement-probe_test.rb`.
4. Design docs: `docs/architecture/multi-currency-ledger.md` (§3 lifecycle, §5 settlements and reconciliation),
   `docs/architecture/import-runs.md`, `docs/architecture/finance-domain-spec.md` (search for duplicate/dedupe), any
   `docs/architecture/ocr/*` page about receipt matching.
5. Rails: `app/models/finance/transaction.rb` (`default_lifecycle` ~176-188, `live`/`included` scopes), `app/services/finance/{duplicate_detector,
   import_plan,bulk_insert,ledger,receipt_reconciler,receipt_matcher,merchant_identity}.rb`,
   `app/services/finance/settlements/{reconciler,device_review,recorder}.rb`, `app/services/finance/amounts/resolver.rb`.
6. Device: `clients/universal/src/services/store.ts` (`dedupeIndex` ~941-947, the duplicate pass in `applyWebData` ~1610-1625),
   `localSettlements.ts`, `ledger.ts` (entry creation and deletion, settlement links), `packages/finance-core` dedupe
   (`detectDuplicates`) and `packages/finance-core/fixtures/dedupe-cases.json`.
7. Tests: `test/services/finance/duplicate_detector*`, `import_plan*`, `receipt_reconcil*`, `settlements/*`,
   `multi_currency/lifecycle_test.rb`, and the client dedupe and settlement tests.

## 2. Rules (non-negotiable)

- Main only (no branches, worktrees, stash, reset, clean or checkout). Never revert, reformat or stage changes you did not make.
- Session label `claude-<first 8 chars of your session id>`. Check `ops/main-commit.sh claims`, then
  `ops/main-commit.sh claim <label> <path>...` before editing. A path claimed by another session, even a stale-looking claim,
  stays untouched. Never `admin-release`.
- Commit only with `ops/main-commit.sh commit <label> -m "<msg>" <paths>`. Other index-changing git commands go under
  `ops/main-commit.sh lock <label> -- git ...`. No AI co-author trailers. Release claims at the end.
- Before each commit, read `docs/campaigns/local-first-production/STATE.md` and `state.json` and run
  `python3 -I ops/agent-census.py`. Do not commit while the migration cutover window C0-C9 is open or a freeze was requested. Batch your
  commits (each one triggers a Development rebuild on a shared machine).
- Task 01 files are read-only (`app/services/finance/{materialization*,account_facts,data_deletion,flows,snapshot,spending_breakdown,
  insight_chat}.rb`, `fx/ledger_values.rb`, `lib/billie_finance_signal.rb`, `db/schema.rb`). **No Rails migration.** If the design needs
  a table (for example persisted duplicate suggestions), stop at the design and list it as BLOCKED.
- SQLite migrations are append-only (new number only, claim `clients/universal/src-tauri/migrations` first; never edit existing ones).
- The receipt files (`receipt_*.rb`) were last changed by the closed OCR product-integration campaign. There is no live claim, so claim and
  proceed, and note it in the design doc. Do not touch `packages/finance-core/src/{receipt,docintel,nlp}`, `clients/universal/src/services/ocr`,
  `app/services/finance/nlp`. Never read OCR/NLP held-out or blind corpora (for example `tools/nlp-bench/corpus/heldout.jsonl`).
- Never touch Production or shared runtime: :5433, Neon, Cloud Run, Cloudflare, Secret Manager, `/Library/BillieWeather`,
  `ops/local-production/**`, `ops/cloudflare/**`, `ops/cloud-run/**`, `ops/release*.sh`, the Development services :3000/:8100/:5434, the Dev or Stable apps,
  owner SQLite files. Do not run `ops/dev-update.sh run` or `ops/install-dev.sh`.
- Tests are synthetic only: `RAILS_ENV=test nice -n 15 bin/rails test <files>` (local test database on 5432), `cd clients/universal &&
  nice -n 15 npx vitest run <files>`, `npx tsc --noEmit`. No paid APIs.

## 3. The problem, with evidence

- **Different eligible sets (A04a-04).** Rails `DuplicateDetector` compares new rows with every non-deleted, non-superseded row except
  receipt entries and except rows that are pending or not settlement-free (manual entries included). The device compares with every non-deleted row
  except `entry_origin='manual'` (pending and unsettled rows included). The pure detector is shared (`dedupe-cases.json`), but row selection is not.
  Consequences: a typed manual "Rent" makes Rails skip the bank "RENT" row while the device imports it (double count on the device), and an
  unsettled device entry can swallow the bank row that should settle it.
- **Manual vs statement (A04a-07, hypothesis).** Only foreign-currency manual entries wait for the bank (`default_lifecycle`). A
  same-currency manual entry posts at once. When the statement arrives, the only protection is the exact-date, exact-description detector, so
  "Coffee" vs "SQ *BLUE BOTTLE 1234", or a one-day posting delay, is counted twice.
- **Zero count (R3a-05, verifier E2 PARTIAL).** Mechanism reproduced with a forced state: a receipt entry E that settled bank row S
  (`S.settled_into_id = E`) is later matched to another bank row B. `ReceiptReconciler#link!` sets `E.superseded_by_id = B` without
  releasing the settlement (unlike `Ledger#delete`, which calls `Settlements::Recorder.release_for_removal!`). E and S both leave `live`,
  and spending went from 110.6 to 12.0 in the probe. Reachability through normal flows was refuted (receipt entries get the account currency and
  posted/not_required), but `DeviceReview#pending` does not exclude receipt entries while `Settlements::Reconciler` does.
- **Lifecycle reversal (R3a-09, hypothesis).** `Settlements::Recorder#reverse!` (~247-264) and `localSettlements.ts` (~305-318) restore
  `pending`/`unreconciled` regardless of the prior state, and can downgrade a remaining `final` allocation.
- **Weak merchant identity (A09-A10-08).** First-word similarity of 0.85 counts as "strong" for receipt auto-linking.

## 4. Deliverables

**Phase 0: design** `docs/architecture/entry-evidence-reconciliation.md` (commit first):
- Vocabulary: economic event; claim rows (manual, receipt, recurring) vs evidence rows (statement and bank rows, web copies on the device).
  For each mechanism (dedupe, settlement, receipt match/supersede, recurring match), state what it decides and on which rows.
- The invariant "each economic event contributes exactly once to included/live totals", the operations that can break it, and how
  each operation preserves it (refuse, release or suggest).
- **One eligibility definition** for duplicate comparison, used by Rails and the device, expressed as a fixture
  (extend `packages/finance-core/fixtures/dedupe-cases.json` or add a sibling with `entry_origin` and lifecycle variants).
- Matching policy for claims vs later evidence: date window, amount tolerance (fees, FX), merchant identity, receipts. The output
  is a **review suggestion, never a silent merge**. State how a suggestion is stored without a new Rails table (for example existing
  reconciliation or settlement suggestion states). If that is impossible, mark it BLOCKED and design the minimal table.
- Supersede and settle guards (release or refuse), and exact lifecycle restore on reversal.
- Re-import behaviour (A04a-09: rows the person trashed must not come back).
- Rejected alternatives, user-visible changes, and an assessment of false-positive and false-negative risk.

**Phase 1** (implement):
1. Shared eligibility: Rails and device row selection follow the fixture (tests in both runtimes replay it).
2. The E2 guard: `ReceiptReconciler#link!` releases or refuses an entry with a confirmed settlement; `DeviceReview#pending` excludes
   receipt entries (or the design states why not). Regression test from the probe.
3. Settlement reversal restores the stored prior lifecycle (Rails and device), with tests.

**Phase 2** (implement if phase 1 lands cleanly, otherwise leave a plan): claim-vs-evidence review suggestions for same-currency manual
entries on statement-fed accounts (A04a-07), on both runtimes.

## 5. Acceptance criteria

- One eligibility fixture, replayed by a Rails test and a Vitest, both green.
- E2 scenario: the purchase is counted exactly once after the receipt match (no drop to 12.0), or the match is refused with a clear error code.
- Reversal returns exactly the prior lifecycle in both runtimes.
- (Phase 2) A manual "Coffee" plus a bank "SQ *BLUE BOTTLE 1234" for the same amount one day later yields one review suggestion, no silent
  second count and no silent merge. Two genuinely identical coffees on the same day stay two.
- The existing duplicate, import, receipt and settlement suites pass. tsc and Vitest pass. No Rails migration. No Task 01 file edited.

## 6. Report

Sections: IMPLEMENTED (commits), TESTED (commands and results), DEPLOYED (Development only, `ops/dev-update.sh status`), LIVE
VERIFIED (none), BLOCKED BY OWNER ACTION (product choices: suggestion vs auto-link thresholds, whether manual entries may ever absorb bank
rows, any needed Rails table). List every user-visible change in counting.
