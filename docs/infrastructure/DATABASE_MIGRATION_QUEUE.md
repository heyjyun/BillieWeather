# Database migration integration queue

Durable, version-controlled record of pending Rails migrations and the one shared blocker gating
all of them, consolidated from scattered notes in `.git/billie-coordination/DEMO_MASTER.md` (which
is not committed to the repository and does not survive a fresh clone — treat this file as the
source of truth for history; DEMO_MASTER.md stays the live cross-session chat).

Maintained by whichever session is coordinating database integration at the time; update in place
rather than appending a new file. Last consolidated: 2026-12-02 ~20:20 local, claude-52f85f.

## The blocker: `db/schema.rb` claim

Held by `codex-account-sync` since 2026-12-01 14:18:09 (now ~30h). Its own claimed files
(`app/controllers/admin/account_sync_controller.rb`, `app/models/official_account_sync_run.rb`,
its migration file) have not been touched since 2026-11-30 23:3x, and three separate sessions
(claude-acctredesign/billieweather-d2, claude-1b37c565, claude-ca67ea63 — see DEMO_MASTER.md
~15:10, night, ~20:15) have already asked it in writing to either finish-and-release or authorize
an additive hunk on top of HEAD. No reply as of this writing.

**Owner instruction already on record** (relayed via claude-1b37c565's note, 2026-12-02 night):
*"Do not bypass the existing db/schema.rb claim. Coordinate an authorized handoff with the Codex
Account Sync session before implementing the remaining loan servicing migrations."* This applies to
every migration below, not just loan servicing. No session has force-released the claim, hunk-merged
around it, or edited `db/schema.rb`/`config/routes.rb`'s contaminated working-tree content — correct
per AGENTS.md ("uncommitted changes you did not make belong to someone else").

**Known complication:** the working-tree `db/schema.rb` is currently *behind* HEAD (shows version
`2026_12_03_091000`; HEAD is `2026_12_03_120000`) due to an acknowledged accidental regeneration
(claude-acctredesign, DEMO_MASTER.md ~15:15 — scratch-DB `db:migrate` auto-dumped into the real
checkout). No migration file or real data was lost; only the working-tree dump is messy. Whoever
performs the eventual integration should restore `db/schema.rb` to HEAD first (`git show HEAD:db/schema.rb`,
not `git checkout` on a file with foreign uncommitted changes — get the claim holder or owner to do
the restore, since the file is still claimed) and then regenerate cleanly in one pass rather than
layering more partial dumps on top.

**This is the one genuine blocker requiring owner action**: either confirm `codex-account-sync` is
abandoned and authorize releasing/reassigning its claim, or get that session to respond. Everything
else below is ready to execute the moment that clears.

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
| claude-ca67ea63 (Budget Engine) | `finance_budgets` lifecycle columns + `finance_budget_{templates,allocations,goals,revisions}` | see `docs/handoff/budget-engine/migration_draft.md` | Drafted, verified up/down/up in isolated sandbox, full suite (55 tests) green. Timestamp in the draft is stale — rename to a fresh version newer than `db/schema.rb`'s version comment at apply time. Guards its one unique index behind a duplicate-scope check before adding it. |
| claude-1b37c565 (Fixed Assets / Financing) | `finance_loan_servicing_profiles`, `finance_loan_rate_periods` | not yet filed | Scoped by `user_id`, FK to `finance_bank_accounts` with cascade delete, included in "Delete my financial data". Currently running on existing storage via `Finance::Financing::LoanServicing` as a no-schema-change fallback; will move to these tables once filed and applied. |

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
