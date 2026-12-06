# Budget period and scope relaxation: change set, test results, rollback plan (NOT LANDED)

Prepared 2026-12-05 by `claude-aca61274-budget`, a temporary sub-agent working for the Budget 2.0 workstream,
whose session is no longer running. **This file and the patch are for review only.** Nothing here is in
`db/migrate` or `db/schema.rb` on `main`. The owner decides separately whether to land it.

- Patch: [`period-relaxation-changeset.patch`](period-relaxation-changeset.patch). Applies cleanly to `96feae87`
  (`git apply --check`). It was built and tested against a clean `git archive` of `fd05877e`. Nothing on the
  touched paths changed between those two commits.
- Rollback disposition script (committed now, because the migration's `down` message points to it):
  [`migrations/budget_period_rollback_disposition.rb`](migrations/budget_period_rollback_disposition.rb).
- Earlier review: §14 of `docs/releases/2026-12-04-release-agent-closeout-handoff.md`.

## 1. What the patch contains

| Path | Change |
| --- | --- |
| `db/migrate/20261205100000_relax_budget_period_and_scope_constraints.rb` (new) | This is the reviewed draft `20261204010100_*` with a new timestamp. `20261204010100` is older than `db/schema.rb`'s version (`2026_12_04_100000`), and `db:schema:load` would mark it as already applied (see README §5). `up` is unchanged: it widens `finance_budgets_period` to the 9 Budget spec §7 kinds, and it replaces `index_finance_budgets_on_scope` with the partial `index_finance_budgets_on_legacy_scope`, which applies only to live (scheduled, active or paused) budgets with no name, no dates and no compound scope. `down` is new and guarded (see §3). |
| `db/schema.rb` | Three lines change: the `define(version:)` line (unavoidable, or a schema load leaves the migration pending), the `finance_budgets` scope index line, and the `finance_budgets_period` line. Both `finance_budgets` lines were copied from a real `db:schema:dump` taken after `db:migrate`. The full PG18 dump also re-renders unrelated constraints in other tables, and those changes were left out. A database loaded from this `schema.rb` and a database migrated from the HEAD schema have byte-identical `pg_dump -s -t finance_budgets` output. |
| `packages/finance-core/schema/financial-schema.json` | `budget_periods` widens from `month, year` to all 9 `budget_period_kinds`, in the same order. The comment is updated. This is how `Finance::Domain::BUDGET_PERIODS` widens, together with the Web form, `BudgetDrafts` validation, the `budget.plan_create`/`plan_update` command enums and the template period select that read it. `budget.create`, `budget.delete` and `budget.set` keep their hard-coded `month year`, so `Ai::CommandToolsTest` does not change. |
| `app/models/finance/budget.rb` | **A required fix that the earlier review did not list.** `storable_periods` returned `BUDGET_PERIODS ∪ (constraint ∩ KINDS)`. Once the JSON is widened, that union ignores the database: after a rollback the model would accept `weekly` and Postgres would reject it with a CheckViolation (500). The rehearsal showed this (§4, step 7, first run). The constraint is now authoritative: `KINDS ∩ constraint`, and an unreadable constraint falls back to `month year`. After a rollback the app again refuses new kinds with the `period_kind_unavailable` validation error. Only a code revert or restart is still needed, because the value is cached per process (see §3). |
| `test/integration/finance_budgets_homepage_test.rb` | The hard-coded `%w[month year]` becomes the 9 kinds. |
| `docs/handoff/budget-engine/migrations/20261204010100_relax_budget_period_and_scope_constraints.rb` (deleted) | The draft is replaced by the real migration. |

**Not in the patch, but required when it lands:**

1. **Rebuild the committed Web bundles.** `public/financial-overview.js`, `public/accounts-table.js`,
   `public/recurring-bills.js`, `public/budgets.js` and `public/reports-studio.js` (plus two content-hashed
   chunks under `public/reports-studio/chunks/`) embed `financial-schema.json`. They were fresh at
   `fd05877e`, and the JSON change makes all of them stale. The release gate `ops/check_bundle_freshness.py`
   (run by `ops/release.sh`) fails until they are rebuilt. The rebuilt bundles total about 14 MB of minified
   diff, so they are not in the patch. After applying the patch, from a clean archive or checkout of that
   commit, run:
   `for b in public/financial-overview.js public/accounts-table.js public/recurring-bills.js public/budgets.js; do node clients/universal/scripts/build-overview.mjs $b; done; node clients/universal/scripts/build-reports.mjs`.
   Commit the outputs in the same commit, then run `python3 -I ops/check_bundle_freshness.py <sha>`.
   `public/categories.js` and `public/insights.js` do not change.
2. **Expect drift in `config/baie/tool_contracts.json`.** The `budget.plan_create` and `budget.plan_update`
   `budget_period` enums gain 7 values. That file is already stale (`Baie::ToolContractsTest`, §14), and
   `config/baie` is claimed by the inactive `claude-4f5bc6f7-tools`. Regenerate it when the owner recovers
   that claim (Owner Decision Queue item 4).
3. **The Development update stops on purpose.** `ops/migration_safety.rb` (landed in `7aba3152`) classifies the
   migration as `review`: `remove_check_constraint`, the re-added check on existing columns, `remove_index`,
   and the unique partial index on existing columns. That is the intended stop. The owner approves the apply.
   `dev-update.sh` was not edited.

**Desktop/SQLite: no change needed for periods.** `budgets` in SQLite migration `0007` keeps
`CHECK (period IN ('month','year'))`. The Desktop never stores another period:

- `ledger.ts#saveBudget` and `budgetTemplates.ts` accept only month and year.
- `webSync.ts` never brings cloud budgets to the device (it only deletes a project's budgets).
- Backups are SQLite-to-SQLite.
- Nothing in `clients/universal/src` reads the TypeScript `BUDGET_PERIODS`. The `BudgetPeriod` type is a cast.

Changing a SQLite CHECK constraint would also mean rebuilding the table and its history triggers. The separate
draft `migrations/sqlite_next_budget_live_scope.sql` (live-scope index only) is independent of this change set
and was left as it is.

## 2. Test results (clean `git archive` of `fd05877e`, PG18 scratch cluster, Ruby 4.0.10)

These runs cover the 76 Rails test files that mention budgets (`grep -rlE "finance_budgets|Finance::Budget|budget" test`).

| Run | Result |
| --- | --- |
| HEAD baseline | 792 tests: 1 failure (`BudgetEntityRunnerTest`, unrelated, see the Task 2 report), 1 error (`UserUsageRegionIntegrationTest`: `application.js` was not built in the archive, an environment issue), **1 skip (`BudgetLifecycleTest` "apply_due …", skipped because `budget_periods` was not widened)** |
| Change set applied (final, including the `storable_periods` fix), schema loaded from the patched `schema.rb` | 792 tests, 12906 assertions: **0 skips (`BudgetLifecycleTest` apply_due PASS)**. The only failure and error are the same two as the baseline: `BudgetEntityRunnerTest`, unrelated, and the archive's missing `application.js` asset. No new failures. |
| Vitest: `packages/finance-core/test` plus client `test/budget*`, `committedBundlesLoad`, `personalTemplatesPlan`, `ledger*` (change set, rebuilt bundles) | 47 files, 907 tests, all pass |
| `tsc --noEmit` (clients/universal) | clean |
| standardrb on the new and changed Ruby files | no offenses on the new or changed lines. `budget.rb` has existing offenses elsewhere |
| Migration timing (scratch) | up 0.011–0.023 s, down 0.005–0.022 s |

Before landing, run the full `bin/rails test:all` against the real post-landing commit with the rebuilt
bundles, as README §8 requires. That run has not been done.

## 3. Rollback strategy

**Why the plain inverse is unsafe.** After the relaxation, rows can exist that the original rules reject:

- (a) a period other than month or year;
- (b) more than one budget in a legacy scope `(user, period, category, project)`, for example an archived, draft,
  named or dated budget next to a live one.

Re-adding the old check, or the old unconditional unique index, fails on those rows. Postgres DDL is
transactional, so a bare `down` fails atomically and leaves no half-revert. But it gives no inventory and no
way forward.

**1. Guarded `down`.** Before any DDL, `down` runs the two offender queries. The scope query keeps one row per
group: the live legacy row if there is one, otherwise the lowest id. If either query finds rows, `down` raises
`IrreversibleMigration`. The message gives both counts, up to 50 ids each, and the exact disposition commands,
and states that nothing was changed. There is no environment-variable override, because forcing it would fail
on the constraint anyway. The disposition script requires the migration file and reuses its SQL constants, so
the two can never disagree.

**2. Reviewed data disposition** (`bin/rails runner docs/handoff/budget-engine/migrations/budget_period_rollback_disposition.rb …`):

- `plan`: a dry run. It lists each offending budget (id, user, period, status, category, project, name), the
  child-row counts per table, and the number of other budgets whose parent link would be detached.
- `archive OUT.json` runs in one transaction:
  1. It takes `LOCK TABLE finance_budgets IN SHARE ROW EXCLUSIVE MODE`.
  2. It copies `to_jsonb` of every column into the side table `budget_period_rollback_archive (batch uuid,
     table_name, row_id, kind, payload jsonb)`. The copy covers every offending budget, its allocations,
     goals, notifications, periods and revisions (all `ON DELETE CASCADE`), and every other budget whose
     `parent_budget_id` points at an offender (`ON DELETE SET NULL`, recorded so the link can be restored).
  3. It writes the same rows, with counts and the SHA-256 of the row payload, to `OUT.json` and fsyncs the file.
  4. It deletes the offending budgets and re-checks that the offender queries return nothing.

  A file that already exists is refused. If the file write fails, or any offender remains, the whole
  transaction rolls back. The side table is deliberately not in `schema.rb`. Drop it by hand when the batch is
  no longer needed. Production would keep both the side table and an off-database copy of the JSON until the
  rollback is final.
- `restore [BATCH|IN.json]` runs after the relaxation is re-applied. It refuses unless the widened constraint
  and the partial index are present. Then, in one transaction, it re-inserts the budgets with their original
  ids (`jsonb_populate_record`, so every column type round-trips exactly) with `parent_budget_id` set to null,
  then the child rows, then re-attaches each parent link only where the budget still has no parent (a change
  made in the meantime wins). A JSON source is checked against its SHA-256. Any conflict rolls back the whole
  restore.

**3. Why there is no in-place "convert" mode.** None of the relaxed shapes has a month or year equivalent with
the same meaning. A weekly, quarterly, custom-range, one-time or until-goal budget relabelled as month or year
would count a different spending window. A second budget in a scope cannot be merged into the first without
changing one of them. Archiving and restoring is lossless instead, so it replaces conversion.

**4. Application side.**

- With the `storable_periods` fix, a rolled-back database plus the still-widened JSON is safe: new kinds are
  refused with `period_kind_unavailable` (rehearsed).
- `storable_periods` is cached per process, so restart Rails after `down`. A Development update restarts it.
- The Web period select still lists 9 kinds until the JSON change is reverted. The model refuses the 7 new ones
  with a clear message. Revert the JSON (and rebuild the bundles) in the same rollback commit.

**5. Order of operations for a real rollback.**

1. Run `plan`, then `archive /secure/path/budget-period-rollback-<date>.json`, and store the file off-host.
2. Deploy the code revert (JSON and bundles).
3. Run `bin/rails db:migrate:down VERSION=20261205100000`.
4. Restart.
5. To re-apply later: migrate, then run `restore` (from the batch or the JSON file).

Other references to deleted budget ids are outside this script's scope. Examples are Billie Command undo
payloads and history. Their undo paths already treat a missing budget as a conflict.

## 4. Rehearsal (disposable PG18 cluster, database `untitled_application_test_rh`, synthetic rows only)

Seven synthetic budgets were used:

- one live legacy month budget (kept);
- `custom_range` "Japan" (scheduled, with a goal and an allocation; parent of two budgets);
- `weekly` "Coffee" (2 allocations, a revision with nested JSON, a closed period row; child of "Japan");
- an archived duplicate of the legacy scope (with a notification);
- a named duplicate "Dinners out";
- a non-offending yearly budget whose parent is "Japan";
- one other user's budget.

| Step | Result |
| --- | --- |
| 1. Load the HEAD (pre-migration) schema | old constraint, `index_finance_budgets_on_scope` |
| 2. `db:migrate` (forward) | migrated in 0.011 s |
| 2b. `down`/`up` with no relaxed rows (earlier run) | clean revert and re-apply |
| 3. Seed relaxed rows | 7 budgets, 3 allocations, 1 goal, 2 notifications, 1 period, 1 revision |
| 4. `db:migrate:down` | **refused**: "period other than month/year (2): 2, 3" and "sharing a legacy scope (2, the live legacy one is kept): 4, 5". The snapshot is byte-identical to the one before the attempt. |
| 5. `plan` | 4 offenders, child counts per table, 1 detached parent link |
| 6. `archive archive.json` | batch with 12 rows: 4 budgets, 7 children, 1 parent link; 4 budgets deleted; cascades ran |
| 7. `down` | reverted in 0.005 s; old constraint and old index are back. **First run, before the fix:** `storable_periods` still returned all 9 kinds and `weekly` validated, which is the defect fixed in `budget.rb`. **After the fix (run 2):** `storable_periods = ["month","year"]`, `weekly` is invalid ("This period type is not available yet…"), and `BudgetActions#create(weekly)` returns `period_kind_unavailable`. |
| 8. `restore` before `up` | refused ("the relaxed constraints are not in place") |
| 9. `db:migrate` again | migrated |
| 10. `restore archive.json` (run 1) and `restore` from the side table's latest batch (run 2) | 4 budgets, 7 child rows and 2 parent links restored. **Every row of `finance_budgets` and the 5 child tables is byte-identical (`to_jsonb`, including timestamps) to the snapshot before the archive, in both runs.** Constraint and indexes are equal too. |
| Archive to an unwritable path | the write error rolls the transaction back: all 7 budgets and their children are still present, and the side table is unchanged (24 rows from the two earlier batches) |
| Archive to an existing file | refused ("already exists") |

Data loss beyond what was archived: none. What changes while the rollback is in effect: the offending budgets
are absent, and the yearly child budget's `parent_budget_id` is `NULL` until `restore` re-attaches it.

## 5. Related: why `BillieCommand::BudgetEntityRunnerTest` fails (not part of this change set)

**Root cause: the test's eval harness went stale. Budget entity resolution itself has no defect.**

- `6433ebde` (2026-12-04) made `budget.allocate` on a `simple` budget ask a method-switch question first:
  `BudgetPlan#method_switch` returns `{field: "method", code: "budget_method_switch"}`. That behavior is
  intended.
- The runner (`app/services/billie_command/evals/budget_entity_runner.rb`) sends allocate cases with only
  `budget_id`, `label` and `amount`. It therefore gets a clarification, grades it as `missing`, and the case
  `budget_explicit` (expected `found supplies_month`) fails.

A probe on a clean archive of HEAD showed:

- without `method`: `clarify`, with the method-switch question;
- with `"method" => "envelope"`: a preview whose target is the correct budget.

**The fix is one line in the runner:** add `"method" => "envelope"` to the `budget.allocate` params.

| Scenario (clean `fd05877e` archive) | Result |
| --- | --- |
| HEAD, no fix | fails: `["budget_explicit"]` |
| HEAD plus the runner fix | passes, 10/10 |
| Abandoned working-tree fixtures and test, without the working-tree `entity_resolver.rb` | fails: `budget_explicit, dv_bud_005, dv_bud_006, dv_bud_020, dv_bud_028` (with the runner fix: `dv_bud_005, 006, 020`) |
| Working-tree fixtures, test and `entity_resolver.rb` (the reported failure) | fails: `budget_explicit, dv_bud_028` |
| The same plus the runner fix | passes |

**The uncommitted edits do not fix the failure.** They were written 2026-12-03 14:31, before `6433ebde`. They
add a second allocate case (`dv_bud_028`) that fails for the same reason. Their `dv_bud_005/006/020` cases also
depend on the uncommitted `entity_resolver.rb` changes.

**Who can make the fix.** Every one of these paths is claimed by `claude-4f5bc6f7-entity` (since 2026-12-03,
session not running):

- `app/services/billie_command/evals/budget_entity_runner.rb`;
- the test;
- the fixtures under `test/fixtures/files/billie_command/budget_entities`;
- `app/services/billie_command/execution/entity_resolver.rb`.

The runner file itself has no uncommitted edits. Recovery needs the owner to authorize one of two options:

- (a) `ops/main-commit.sh admin-release <acting> claude-4f5bc6f7-entity -m "<reason>" app/services/billie_command/evals/budget_entity_runner.rb`,
  then commit only the one-line runner fix. This fixes `main` (HEAD fixtures, 10/10).
- (b) Additionally decide what happens to the abandoned resolver, fixture and test edits. Committed together
  with the runner fix they pass, but they are someone else's unreviewed work.
