# Verification notes for `migration_draft.md`

All runs below used the isolated `git archive`-sandbox technique from
`docs/progress/BUDGET_ENGINE.md` ("Testing under concurrent schema contention"): `git archive HEAD |
tar -x` into a scratch directory outside any git worktree, so its test database gets a plain,
unsuffixed name fully isolated from the shared repo's own test database and from every other
session's in-flight work. Nothing below touched the real repository, the shared Postgres `development`
branch, or any other session's data.

## 2026-12-02 ~20:10–20:20 local (claude-ca67ea63), against `main` at commit `357b36c7`

1. `bundle check` — clean.
2. `RAILS_ENV=test bin/rails db:test:prepare` — clean (loads the *current*, unmigrated schema).
3. Ran the full Budget Engine test surface as committed so far (no migration applied yet):
   `test/services/finance/budget_engine_test.rb`, `budget_actions_test.rb`,
   `test/models/finance/budget_test.rb`, `test/integration/finance_budgets_controller_test.rb`,
   `test/services/billie_command/handlers/budget_handlers_test.rb`, and
   `budget_delete_test.rb` (the Billie Command owner's own file, built independently on the same
   `Finance::BudgetActions` contract — see `docs/progress/BUDGET_ENGINE.md` item 10). **Result: 55
   tests, 195 assertions, 0 failures, 0 errors, 0 skips.** Confirms this session's work and the Billie
   Command owner's independently-built `budget.delete` are mutually compatible at current `main`.
4. `cd clients/universal && node node_modules/vitest/vitest.mjs run ../../packages/finance-core/test/budget.test.ts`
   — 23 tests, all passing (TS engine + template/localization coverage, unaffected by any of this).
5. Copied `migration_draft.md`'s migration into the sandbox's `db/migrate/` (a fresh file that exists
   only in that sandbox, never committed anywhere) and ran it for real:
   - `bin/rails db:migrate` — clean: all 7 new `finance_budgets` columns, both check constraints, the
     guarded unique scope index (0 duplicate scopes found, so it was added, not skipped), and all four
     new tables with their foreign keys/indexes created without error.
   - `bin/rails db:rollback` — clean: all four new tables dropped, the new index/constraints/columns
     removed, in dependency order (revisions → goals → allocations → templates, then the
     `finance_budgets` column/constraint/FK removals).
   - Diffed the sandbox's `db/schema.rb` from immediately before step 5 against immediately after the
     rollback: identical except the version-number comment (which `db:rollback` doesn't revert back
     down on its own — expected Rails behavior, not a migration bug). Confirms the `down` method is a
     complete, correct inverse of `up` for every object it touches.
   - `bin/rails db:migrate` a second time — clean, idempotent (same statements, same timings as the
     first run).
   - Re-ran the same 55-test Budget Engine suite from step 3, now with the migration actually applied
     (new columns/tables exist in the database): **55 tests, 195 assertions, 0 failures, 0 errors, 0
     skips.** Confirms the new columns' defaults (`method: "simple"`, `status: "active"`) don't disturb
     any existing behavior — every one of today's budgets (created without knowing those columns exist)
     keeps passing every existing assertion unchanged.

## Broader repo-wide regression attempt — inconclusive, not claimed as passing

Also started a wider `bin/rails test test/models test/services test/controllers test/integration`
(304 test files) in the same sandbox, with the migration applied, under a `timeout 500` wrapper. That
window was too short for a suite this size (304 files is a large fraction of the ~2458-test full repo
suite) and the captured output is a short, truncated fragment with no final pass/fail summary line and
one `Stopped processing SimpleCov as a previous error not related to SimpleCov has been detected`
message — inconclusive, and explicitly **not** being reported as "the full suite passed." Not re-run
with a longer window this update; the targeted, twice-verified budget suite above is the real evidence
for this migration specifically. For overall repo health independent of this migration,
`.git/billie-coordination/DEMO_MASTER.md` already has a very recent (2026-12-02 night, same session
night) full `bin/rails test:all` result from `claude-1b37c565`: 2458 tests, 0 failures, 2 pre-existing
unrelated errors, at commit `233c3b90` — a reasonable independent baseline, though it predates this
migration (which isn't on `main` yet anyway).

## Known limitation of this verification

The isolated sandbox has no data beyond what each test creates — it does not prove the guarded unique
scope index is safe against real Production data (only that it correctly detects "0 duplicates, safe
to add" against an empty/synthetic set, and that the `say`-and-skip fallback path is syntactically
correct Ruby that would run if duplicates existed). The migration's own comment already documents that
Development's real data was separately checked read-only (`RAILS_ENV=development bin/rails runner`,
0 existing budgets, 0 duplicate scope groups, as of drafting) — that check should be re-run immediately
before this migration actually runs against Development for real, since Development's data changes
over time and this handoff directory's existence doesn't freeze it. Re-checked again 2026-12-02 ~20:25
local, same read-only query: still `budgets=0 duplicate_scope_groups=0`.
