# Dependency graph: Fable deep architecture campaign

Maintained by the coordination agent (`claude-b2962c5e-coord`). Written 2026-12-10 12:10 CST from AGENT-BRIEF.md, the
claims file and the first workstream records. An arrow `A → B` means "B needs something A publishes". Live conflicts
are in [CONFLICT-REGISTER.md](CONFLICT-REGISTER.md) part C; decisions are indexed in
[ARCHITECTURE-DECISIONS.md](ARCHITECTURE-DECISIONS.md).

## 1. Contracts one workstream publishes and others consume

| # | Contract | Publisher | Consumers | Where it is (or will be) written | What the consumer must do |
| --- | --- | --- | --- | --- | --- |
| K1 | Journal invalidation API: one call that marks transactions (or a whole owner) as needing a re-post after a callback-free write, plus the durable marker and drain job | WS02 | WS07 (lifecycle writes, settlements, re-import), WS06 (`category.rb` rename/remove), WS05 (`create_statement` bulk import, admin account sync), WS09 (Billie Command handlers that write with `update_all`), WS10 (restore, bulk deletion) | `docs/architecture/journal-consistency.md`, `workstreams/WS02.md`; code under `app/models/concerns/finance/journal_source.rb`, `app/models/finance/journal_dirty_source.rb`, `pending_accounting_post.rb`, `app/jobs/finance/accounting_drain_job.rb` (all claimed by WS02) | Call it after commit from every write that changes `deleted_at`, `superseded_by_id`, `category`, `kind`, `bank_account_id`. Do not invent a second mechanism. WS07 keeps one hook method in `Finance::Lifecycle` for WS02 to fill (WS07.md) |
| K2 | Transaction lifecycle choke point (`Finance::Lifecycle`): the only place lifecycle columns change | WS07 | WS02 (hook), WS05 (what a transfer may set), WS03 (what a download may overwrite), WS09 (command handlers) | `workstreams/WS07.md` | New lifecycle writes go through it |
| K3 | Identity contracts: assertion claims (`iss`, audience, binding), account creation fields, flow table schema | WS01 | WS04 (registration `complete` creates accounts the same way; `password_chosen_at` must be set by both paths), Rails `GoogleAssertion` | `docs/architecture/google-sign-in-binding.md`, `docs/infrastructure/GOOGLE_SIGN_IN.md` | WS04 reads WS01.md before editing `main.py`, `accounts.py`, `config.py`, `schema.py`; WS01 reads WS04.md likewise |
| K4 | Registration proof-of-mailbox contract and `users.password_chosen_at` semantics | WS04 | WS01 (Google `complete` must set or not set `password_chosen_at`), WS10 (account deletion data side) | `docs/architecture/email-verification.md`, `workstreams/WS04.md` | Google `complete` with a typed password sets it; generated passwords do not |
| K5 | Transfer wire contract (rows with lifecycle and `source_currency`, refusal codes) | WS05 | WS03 (download applies the same lifecycle vocabulary; PWA-201 refusal rule), WS07 (importer after parse), WS10 (backup/snapshot carry the same columns) | `workstreams/WS05.md`, `docs/infrastructure/ACCOUNT_DATA_SYNC.md` for the admin sync | One lifecycle vocabulary for upload, download, backup |
| K6 | Client sync merge semantics (what a download may overwrite, tombstones, dimension adoption) | WS03 | WS05 (`store.ts` `exportData`), WS07 (device half of PWA-191/199/030), WS10 (`web_sync_skip`, restore), WS06 (budget dimension sync, `budget/scopes.ts`) | `workstreams/WS03.md` | Device writes to web copies follow it |
| K7 | Table coverage manifests: `financialTables`, `BACKUP_TABLES`, Rails account-deletion coverage, privacy retention | WS10 | every workstream that adds a table: WS02 (journal dirty/pending tables), WS06 (`budget_period_restatements`), WS01/WS04 (identity tables), WS03/WS05/WS06 (SQLite tables) | `workstreams/WS10.md`; `clients/universal/test/dataTablesCoverage.test.ts` fails on an uncovered SQLite table | New table → tell WS10 in your WS file ("Needs"), or add it to the manifest yourself if WS10 has released the file |
| K8 | Budget category reference rule (name or id keyed scopes; rename/merge/remove effect) and closed-period policy | WS06 | WS02 (shares `category.rb`), WS03 (dimension sync of categories and budgets), WS05/WS10 (budget tables in transfer/backup) | `docs/architecture/budget-engine.md`, `workstreams/WS06.md` | Category rename/remove call WS06's reference service and WS02's invalidation, in that order, in one transaction |
| K9 | Write fence / standby / job guard behaviour | WS08 | WS02 (drain and reconcile jobs must pass the job guard under `:inline`), WS09 (streamed interpret, credit reaper job), WS06 (`BudgetMaintenanceJob`), WS11 (request timeout vs streamed bodies), WS03 (PWA-200 fingerprint across two runtimes) | `workstreams/WS08.md`, patches in `patches/ws08/` | New jobs are written so they run inside a guarded transaction; schedules are handed to WS08 as patches (K10) |
| K10 | Production job schedule (`ops/local-production/agent/billie_agent/jobs.py`, Cloud Scheduler) | migration lead `claude-582ff47d`, other Mac (not this campaign) | WS02 (drain/reconcile), WS06 (budget maintenance), WS09 (hold reaper, grant expiry), WS10 (retention), WS11 (snapshot pruning) | patch files only: `patches/ws08/`; index in `docs/operations/SCHEDULED_JOBS.md` (claimed by WS09 at 12:05) | Nobody edits `ops/local-production/**`. Each job owner writes its schedule line in its WS file; WS08 collects them into one patch |
| K11 | Test and toolchain conventions (isolated Rust 1.94.0, CI workflow set, `ops/main-commit.sh`) | WS12 | all | `workstreams/WS12.md` | Use the exported `RUSTUP_HOME`/`CARGO_HOME`/`CARGO_TARGET_DIR` |
| K12 | Performance budgets and benchmarks (`test/performance/`) | WS11 | WS02 (bulk import cost before/after), WS03 (sync cost), WS07 (forecast) | `workstreams/WS11.md` | Hot-path changes report a before/after number |

**Update 2026-12-10 12:28 (K1 as published by WS02, `43c23437`):** consumers call nothing for writes made through
Active Record on journal source models (`update_columns`, `update_all`, `delete_all`, `insert_all`, `upsert_all` and
`Finance::BulkInsert.insert!` are tracked inside the writer's transaction). Only raw SQL and database cascades call
`Finance::Accounting::Outbox.mark(model, ids)` or `mark_book(user_id)`. So WS02 no longer needs to edit `ledger.rb`,
`receipt_reconciler.rb`, `category.rb`, `categorizer*` or `statement.rb` call sites (WS02.md "Needs"), and the
ordering rows for those files below apply to WS06, WS07 and WS05 only. WS02.md is the authority.

## 2. Shared files

"Short claim" means: claim, edit, test, commit, release within minutes (brief rule 5). Order = who should land first.

| File or directory | Workstreams | Order and rule |
| --- | --- | --- |
| `db/schema.rb`, `db/migrate/` | WS02 (journal dirty/pending tables), WS04 (`users.password_chosen_at`), WS06 (`finance_budget_period_restatements`, possibly scope columns), WS07 (PWA-013 FK, PWA-156 idempotency key), WS11 (PWA-018 indexes), WS09 (credits, if any), WS10 | Section 3 |
| `clients/universal/src-tauri/migrations/` | WS03 (tag length 40→60), WS06 (budget scope twin), WS05 (lifecycle/currency columns if the local book lacks them), WS10 | Section 3 |
| `services/identity-api/identity_api/migrations/` | WS01 (`0008_google_flow_binding.sql`, claimed), WS04 | Section 3 |
| `services/identity-api/identity_api/main.py` (the brief calls it `app.py`), `config.py`, `schema.py`, `accounts.py`, `ratelimit.py` | WS01, WS04, WS08 (PWA-223, read/patch) | Short claims. WS01 first (route changes for the bound flow), then WS04 |
| `app/models/finance/category.rb` | WS06 (rename/remove budget side), WS02 (invalidation calls), WS07 (`sync_kinds_for_category!`) | WS06 lands the reference rewrite first; WS02 adds one call per path after. Never hold it across a test run of more than a few minutes |
| `app/services/finance/ledger.rb` | WS02 (delete/restore/bulk/apply_ai_categories), WS07 (lifecycle choke point), WS11 (query shape) | WS07 lands `Finance::Lifecycle` with the hook, WS02 fills the hook; if WS02's API is ready first, WS02 edits the call sites directly and WS07 rebases its extraction onto it |
| `app/services/finance/receipt_reconciler.rb` | WS02 (supersede/release/carry), WS07 (PWA-195 settlement reversal) | Same lines (`:316-348`). WS07 first (it changes what the write does), WS02 second |
| `app/models/finance/statement.rb`, `app/services/finance/categorizer*.rb`, `duplicate_detector.rb`, `import_plan.rb` | WS02, WS07, WS05 | Short claims |
| `app/controllers/client_api/v1/finance_controller.rb` | WS05 (`create_statement`, `parse_row`), WS03 (download, fingerprint), WS11 (pagination) | Different methods; short claims, small commits |
| `app/services/finance/cash_flow_forecast.rb` | WS11 (Prophet double fit; claimed 12:04), WS07 (PWA-046, PWA-047) | See CONFLICT-REGISTER C-02 |
| `clients/universal/src/services/store.ts` | WS03 (`applyWebData`), WS05 (`exportData`), WS10 (backup tables), WS07 (device half of PWA-191), WS11 (PWA-075 reload) | Highest collision risk in the client. WS03 first (merge semantics), then WS05, then WS10; WS11 last. One method per commit |
| `clients/universal/src/services/ledger.ts`, `webSync*.ts` | WS03, WS07 (refund candidates), WS11 | WS03 owns; others hand patches through WS files |
| `clients/universal/src/hooks/useFinance.tsx` | WS11 (PWA-075), WS03 | WS03 first |
| `packages/finance-core/src/budget/`, `clients/universal/src/budget/` | WS06 (claimed), WS03 (dimension sync reads) | WS06 owns |
| `lib/billie_standby.rb`, `lib/billie_job_guard.rb`, `lib/billie_write_fence.rb` | WS08 (claimed) | Others report needs in WS files |
| `docs/operations/SCHEDULED_JOBS.md` | WS09 (claimed), WS02, WS06, WS08, WS10 | WS09 should release it after its commit; others append one row each |
| `app/services/account_deletion.rb`, `app/models/user.rb` | WS04 (password requirement), WS10 (data side) | WS04 first (`password_required?`), WS10 after |
| `config/puma.rb`, `config/environments/production.rb` | WS11 (request timeout), WS08, WS02 (`:inline` adapter) | Production runtime files: the migration lead's release pins them. Change only with a note in the owner decisions |
| `.github/workflows/`, `ops/*.sh`, `ops/*.py` | WS12 (claimed workflows) | Others do not edit |

## 3. Migration ordering

Rails (`db/migrate/`, `db/schema.rb`):

- Timestamp prefix per workstream (brief rule 5): `202612100NN` + four digits. WS02 `20261210020000…`, WS04
  `20261210040000…`, WS06 `20261210060000…`, WS07 `20261210070000…`, WS09 `20261210090000…`, WS11 `20261210110000…`.
  The prefix fixes the apply order (02 < 04 < 06 < 07 < 09 < 11) whatever the commit order, so a migration must not
  depend on a table created by a higher-numbered workstream. Known dependency to respect: none of the planned
  migrations reference each other's new tables. If one appears (for example a WS07 FK to a WS02 table: allowed, 07 > 02;
  a WS02 FK to a WS06 table: not allowed), the lower-numbered workstream asks the other to carry the FK.
- `db/schema.rb` is regenerated, not hand-merged: hold the `db/schema.rb` claim, run the migration against your `fdNN`
  database on top of the **current HEAD schema** (`git diff HEAD -- db/schema.rb` must show only your tables/columns and
  the version line), commit the migration and `schema.rb` together, release. The `version:` line in `schema.rb` is
  the highest timestamp present; a lower-numbered workstream that commits later must keep the higher version line.
- Additive only. Backfills that rewrite data (`password_chosen_at = created_at`, budget scope rewrites) go in a rake
  task or a separate data step with a recorded procedure, not in the schema migration, so `ops/migration_safety.rb`
  classifies the migration as additive. A backfill is a Production data operation: prepare only.
- All latest migrations on `main` are `20261208170000` (Task 01). Task 01's two migrations are on `main` but held out
  of the Production release; never edit them.

SQLite (`clients/universal/src-tauri/migrations/`): the last file is `0037_budget_view.sql`. Claim the directory, list
it, take the next number, commit, release. Expected takers: WS03 (tag length), WS06 (budget scopes/restatement twin),
WS05 (transfer columns) → 0038, 0039, 0040 in commit order. A SQLite migration cannot be renumbered once committed
(installed apps verify checksums), so never write the file before holding the claim. Every new table must be added to
`financialTables` / `BACKUP_TABLES` (K7) in the same or the next commit, or `dataTablesCoverage.test.ts` fails for
everyone.

identity-api (`services/identity-api/identity_api/migrations/`): last file `0007`. WS01 holds `0008_google_flow_binding.sql`.
WS04 takes `0009` (and later numbers) and must not create an `0008_*` file. Versions are applied in filename order in
one transaction and recorded in `identity.schema_migrations`; two files with the same number both apply, in
alphabetical order, which hides a collision: check `ls` before committing.

Release consequence: `ops/local-production/release/overlay.json` has `allow_schema_change: false` over `db/` and the
identity migrations, so none of these migrations can reach Production as an overlay. They need a normal release
(CONFLICT-REGISTER.md part B).

## 4. Graph

```
WS12 (toolchain, CI) ───────────────► all
WS08 (fence, job guard) ────────────► WS02, WS06, WS09, WS10, WS11
WS01 (identity contracts) ◄────────► WS04 (registration, password_chosen_at) ──► WS10 (deletion data side)
WS02 (journal invalidation K1) ─────► WS07, WS06, WS05, WS09, WS10
WS07 (lifecycle K2) ────────────────► WS02 (hook), WS05, WS03, WS09
WS06 (category references K8) ──────► WS02 (category.rb), WS03
WS03 (merge semantics K6) ──────────► WS05, WS07 (device half), WS10, WS06
WS05 (transfer contract K5) ────────► WS03, WS07, WS10
WS10 (table coverage K7) ◄────────── WS02, WS06, WS01, WS04, WS03, WS05
WS11 (budgets K12) ◄──────────────── WS02, WS03, WS07
```

Cycles to manage, not to break: WS02 ↔ WS07 (hook method in `Finance::Lifecycle`: agreed in WS07.md), WS03 ↔ WS05
(`store.ts`: one method each), WS01 ↔ WS04 (read each other's file before shared edits).

## 5. Safe integration order

All work lands on `main` continuously, so "integration order" means the order in which contracts must be committed
for the others to build on them, and the order the verification lead should check.

1. **Foundations:** WS12 toolchain record (done, `0231d67c`); WS08 fence/job-guard fixes; WS02 publishes K1's signature
   in WS02.md before its implementation is complete (a stub that only records the marker is enough for consumers).
2. **Schema, in prefix order:** WS02 tables → WS04 column → WS06 tables → WS07 columns/FK → WS11 indexes. One
   migration commit at a time under the `db/schema.rb` claim; the verification lead runs `db:test:prepare` from a
   `git archive` export after each.
3. **Rails write paths:** WS07 lifecycle choke point and WS06 category references, then WS02's call sites in
   `ledger.rb`, `receipt_reconciler.rb`, `category.rb`, `categorizer*`, `statement.rb`.
4. **Identity:** WS01 flow binding (migration 0008, routes), then WS04 registration proof (0009) and
   `password_chosen_at` in both account-creation paths.
5. **Client:** WS03 merge semantics in `store.ts`/`webSync*`, SQLite migrations in claim order, WS05 transfer
   contract (client and Rails `create_statement` in one coherent pair of commits), WS10 coverage manifests last so
   they include every new table.
6. **Consumers of jobs:** WS09 credits jobs, WS06 budget maintenance, WS02 drain: schedules collected by WS08 into
   one patch for the migration lead.
7. **Performance:** WS11 measures after steps 3-5 so the numbers include the new invalidation cost (K12).
8. **Whole-suite verification** by the verification lead from a `git archive` export: Rails, identity-api, vitest,
   `cargo test`, ops Python, Cloudflare.

Nothing in this order involves a push, a deploy or the other Mac: see CONFLICT-REGISTER.md part B for that.
