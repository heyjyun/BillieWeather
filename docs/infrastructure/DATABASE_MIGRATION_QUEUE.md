# Database migration integration queue

## Codex integration checkpoint

A2 recovered the shared schema claim after session #2 committed the original nine migrations in
`a7875ccb` and exited at its saved checkpoint. The historical draft queue below predates that commit.

| Version | Integrated work | Verification |
| --- | --- | --- |
| 20261203150000 | Category standing tag rules and per-transaction suppression | Applied to isolated PostgreSQL. Nullable conditions share an expression-based unique index. |
| 20261203151000 | Budget lifecycle, templates, allocations, goals and revisions | Applied after the tag migration. Duplicate-scope detection uses the same normalized values as the index. |
| 20261203152000 | Recurring partial-payment membership with owner-scoped foreign keys | Applied after the budget migration. Desktop migration 0022 passed a fresh SQLite upgrade through all 22 scripts and foreign-key checks. |

The targeted tag, budget-action and recurring-matcher checks passed (39 tests, 115 assertions).
Loan servicing (153000), journal source fingerprints (154000) and budget method inputs (155000)
subsequently landed. On December 2 the owner deferred the original OTP cleanup in both environments.
The original 140000 file is preserved byte-for-byte under db/deferred. The active 160000 compatibility
migration only supplies missing columns and preserves populated rows. The owner authorized a data-preserving replacement on December 3. Version 20261203200000 passed backup, restore and data-preservation checks on both environments. Production also applied 20261203201000, with all pre-existing table counts preserved. See OTP_PRODUCTION_MIGRATION_REVIEW.md for the current rollback and data evidence.

Durable, version-controlled record of pending Rails migrations and their integration status,
consolidated from scattered notes in `.git/billie-coordination/DEMO_MASTER.md` (which is not
committed to the repository and does not survive a fresh clone — treat this file as the source of
truth for history; DEMO_MASTER.md stays the live cross-session chat).

Maintained by whichever session is coordinating database integration at the time; update in place
rather than appending a new file. Last updated: 2026-12-02 ~21:30 local, claude-52f85f.

## RESOLVED: the `db/schema.rb` claim (2026-12-02 ~21:16 local)

Was held by `codex-account-sync` since 2026-12-01 14:18:09 (~31h). Its own claimed files had not
been touched since 2026-11-30 23:3x, and three sessions (claude-acctredesign, claude-1b37c565,
claude-ca67ea63) had already asked it in writing to finish-and-release or authorize a hunk-merge,
with no reply.

**Owner explicitly authorized claim recovery** (2026-12-02 ~21:16 local), after confirming no
codex-account-sync process was running against this repo. Recovered via a new, narrowly scoped,
auditable `ops/main-commit.sh admin-release` command (commit `02f63086`; every use logged to
`billie-coordination/claim-recovery-audit.log`) — only `db/schema.rb` was released; `config/routes.rb`
and codex-account-sync's other claims (the official_account_sync admin UI: controller, model, views,
test, docs) were left untouched and preserved for whoever picks that feature up next. The migration
file itself (`db/migrate/20261201100300_create_official_account_sync_runs.rb`) was applied as part of
this integration (see below) since it's self-contained and was already reviewed as correct; the rest
of that admin feature (routes/controller/views) remains uncommitted, preserved, unclaimed.

**`db/schema.rb` contamination also resolved**: the working tree had drifted from HEAD due to an
acknowledged accidental regeneration (claude-acctredesign, DEMO_MASTER.md ~15:15) plus local-Postgres-
version-dependent check-constraint formatting noise (cosmetic only — `'x'::character varying::text[]`
vs `'x'::character varying::text` per-element casts; semantically identical, already a known mix in
HEAD from past hunk-merges). Resolution: restored `db/schema.rb` to `git show HEAD:db/schema.rb`
exactly, ran all 9 pending migrations against an isolated local Postgres test database (never the
shared Neon `development` branch), then hand-merged only the genuine new/removed lines into the HEAD
baseline — skipping the ~15 unrelated cosmetic reformats entirely. Net diff: 97 insertions / 8
deletions (vs. 130/41 if the raw auto-dump had been committed).

## Validation performed (2026-12-02, claude-52f85f)

- Fresh initialization: `db:schema:load` of the merged schema.rb into a clean local Postgres DB —
  succeeds, all 6 new tables present, all 6 new `finance_bank_accounts` columns present, all 7 OTP/2FA
  `users` columns absent, migration status shows all 9 correctly `up`.
- Upgrade from existing state: clean HEAD schema + `db:migrate` applying all 9 files in sequence —
  succeeds with no errors (note: `db:schema:load` alone falsely marks out-of-chronological-order
  migrations — versions below the schema's `version:` line — as already "up" via Rails'
  `assume_migrated_upto_version`; this was caught by checking `\dt` against the actual loaded tables
  before trusting migration status, and corrected by deleting the false `schema_migrations` rows before
  re-migrating for real).
- Rollback: all 9 migrations reverted cleanly with zero errors on an isolated verification database
  (separate from the one used for the regression suite, to avoid a concurrent-write race).
- Regression suite: `RAILS_ENV=test bin/rails test:all` run against the integrated schema — see commit
  message for pass/fail counts once complete.
- Local Postgres 14.24 used throughout (never Neon `development` or Production).

## Ready migration files (untracked, verified, additive unless noted)

Dependency analysis: the 7 Accounts & Assets redesign migrations only touch `finance_bank_accounts`
and new tables; the 2FA column drop only touches `users`; `official_account_sync_runs` is a
standalone new table. None of their `db/schema.rb` hunks overlap, so they can be applied together in
one `rails db:migrate` pass with no merge conflicts once the dev DB and working tree are
consistent. Recommended integration order (version order, destructive change last):

| # | Migration | Owner | Tables touched | Tests | Notes |
|---|---|---|---|---|---|
| 1 | `20261201100300_create_official_account_sync_runs.rb` | codex-account-sync | new `official_account_sync_runs` | unknown (session unresponsive) | Should land via its own owner's commit once unblocked; nothing else depends on it |
| 2 | `20261202240000_create_finance_institutions_support.rb` | claude-acctredesign | new `finance_user_institutions`; adds cols to `finance_bank_accounts` | verified in scratch PG | Mutual-exclusion check constraint (global vs personal institution) |
| 3 | `20261202241000_create_finance_account_categories.rb` | claude-acctredesign | new `finance_account_categories`; adds cols to `finance_bank_accounts` | verified in scratch PG | Separate from `finance_categories` (transaction categories) and `account_type/subtype` by design |
| 4 | `20261202242000_create_finance_account_tags.rb` | claude-acctredesign | new `finance_account_tags` (composite PK) | verified in scratch PG | Reuses existing `finance_tags`; no DB-level FK to `finance_tags`/`finance_bank_accounts` — app-level only, consistent with this table's join-table siblings |
| 5 | `20261202243000_add_crypto_kind_to_finance_bank_accounts.rb` | claude-acctredesign | `finance_bank_accounts` | verified in scratch PG | Check constraint requires `account_type = 'investment'` when set |
| 6 | `20261202244000_create_finance_crypto_holdings.rb` | claude-acctredesign | new `finance_crypto_holdings` | verified in scratch PG | High-precision decimal quantity (30,10), non-negative checks |
| 7 | `20261202245000_create_finance_market_prices.rb` | claude-acctredesign | new `finance_market_prices` | verified in scratch PG | Global cache, one row per (asset, currency) — not per-user; price > 0 check |
| 8 | `20261202246000_add_balance_source_to_finance_bank_accounts.rb` | claude-acctredesign | `finance_bank_accounts` | verified in scratch PG | Backfills existing rows to `"manual"` by default |
| 9 | `20261203140000_remove_two_factor_authentication_columns_from_users.rb` | claude-42b2d0 | `users` (7 columns dropped) | 109 tests green, up/down/up verified | Destructive (column drop); run on a clean working tree per its author's own note, not hunk-merged, to avoid conflicting with any other concurrent `users`-table change |

## Drafted but not yet filed (waiting on this same blocker before adding a migration file)

| Owner | Migration | Tables | Status |
|---|---|---|---|
| claude-1b37c565 (Fixed Assets / Financing) | `finance_loan_servicing_profiles`, `finance_loan_rate_periods` | not yet filed | Scoped by `user_id`, FK to `finance_bank_accounts` with cascade delete, included in "Delete my financial data". Currently running on existing storage via `Finance::Financing::LoanServicing` as a no-schema-change fallback; will move to these tables once filed and applied. |

Budget Engine (`claude-ca67ea63`'s drafted `finance_budgets` lifecycle columns +
`finance_budget_{templates,allocations,goals,revisions}`) landed as `db/migrate/20261203151000_budget_methods_lifecycle_and_templates.rb`
in `ae07b6fd` — removed from this table 2026-12-03 (`claude-7d7a1895`, correcting this table and
`docs/handoff/budget-engine/README.md` after both the drafting and coordinating sessions went idle
without updating either). See the "Codex integration checkpoint" table above, which already listed
version `20261203151000` correctly; only this lower table was stale.

No other active session reported an additional pending migration as of this consolidation
(Account Sync, Tax, Recurring & Bills, Categories UI, OCR, and Demo Studio sessions are not carrying
any schema change right now — Tax, credit facility, fixed assets phase 1/2, multi-currency ledger,
sidebar orders, and Billie Command NLP tables already landed on `main` and are reflected in HEAD's
`db/schema.rb`).

## Procedure once the claim clears

1. Claim holder (or owner-authorized successor) restores `db/schema.rb` to match `HEAD` exactly —
   do this before anything else, since the working copy is currently behind HEAD and partially
   contaminated.
2. Run `bin/rails db:migrate` once against an up-to-date local dev database so all nine files above
   apply in a single pass (order 1–9 happens automatically by migration version; constraint-adding
   migrations are idempotent and additive so order within 2–8 is not otherwise load-bearing).
3. Rename and file the two drafted-but-not-yet-filed migrations (Budget Engine, loan servicing) with
   fresh timestamps newer than the post-step-2 schema version, migrate again.
4. Run the full Rails suite (`bin/rails test:all`) plus the budget/financing/account-sync-specific
   suites named above; confirm 0 new failures against the pre-existing baseline (2 pre-existing,
   unrelated system-test errors as of `233c3b90` per claude-1b37c565's full run).
5. Each migration's original author commits their own migration file(s) through
   `ops/main-commit.sh commit <their-label> -m "<msg>" db/migrate/<file> db/schema.rb`, serialized one
   at a time since they all touch `db/schema.rb`; release claims when done. Do not batch unrelated
   authors' files into one commit.
6. Update this table's rows to "committed `<sha>`" as each lands; do not delete rows, so the history
   stays legible after compaction.
