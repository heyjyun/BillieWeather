# Database architecture inventory (Task 01 handoff)

Inventory only: what exists, with evidence, and what is risky. No versioning, trigger, materialization or
concurrency design is proposed here. Companion documents: `docs/handoff/task-01/FINANCIAL-MUTATION-INVENTORY.md`,
`docs/operations/PERFORMANCE_ARCHITECTURE.md` (section "Deferred: per-user summary invalidated by a data
version"), `docs/operations/PERFORMANCE_2026-12-06.md` (section 8.3), `docs/dual-mac/DATABASE_ISOLATION.md`.

Date: 2026-12-08. Commit inspected: `bb2fd343` on `main`. Labels: **VERIFIED** (read in code or measured),
**ASSUMPTION** (inferred, not proven).

How the catalog numbers were obtained: `db/schema.rb` was loaded with `RAILS_ENV=test bin/rails db:schema:load`
into a throwaway PostgreSQL 18 cluster (scratch directory, own port, since deleted) and queried through
`pg_catalog` / `information_schema`. Nothing touched Neon or Production.

## 0. Headline facts

| Fact | Value | Status |
| --- | --- | --- |
| Schema version | `2026_12_06_010000` (`db/schema.rb:13`) | VERIFIED |
| Tables / `finance_*` tables / with `user_id` | 165 / 96 / 84 `finance_*` tables | VERIFIED (catalog) |
| Foreign keys / check constraints / indexes | 249 / 272 / 576 | VERIFIED (catalog) |
| Triggers, views, materialized views, RLS policies, user-defined functions in the schema-loaded database | **0 / 0 / 0 / 0 / 0** (the 37 `public` functions are pgcrypto's) | VERIFIED (catalog) |
| Rails migrations | 235 files in `db/migrate`; 235 rows in `schema_migrations`; 103 of them dated 2026-11-07 .. 2026-12-06 | VERIFIED |
| SQLite (Tauri client) migrations | 37 (`0001_initial.sql` .. `0037_budget_view.sql`); 195 `CREATE TRIGGER` statements | VERIFIED |
| Extensions | `plpgsql`, `pgcrypto` (`db/schema.rb:15-16`) | VERIFIED |
| Transaction isolation | Rails default (READ COMMITTED) except two `official_account_sync` workflows | VERIFIED |
| Optimistic locking | Only `finance_report_definitions.lock_version` | VERIFIED |
| Data-version / changed-since signal for money | None. Staleness is guessed from `MAX(updated_at)` | VERIFIED |

Correction to a sibling document: `FINANCIAL-MUTATION-INVENTORY.md` mentions "Finance::Lock.lock_for!". No such
class or method exists (`grep -rn "lock_for!\|module Lock\|class Lock" app lib` returns nothing). The per-user
lock is `User.find(id).with_lock` (a `SELECT ... FOR UPDATE` on the `users` row), `app/services/finance/ledger.rb:341-342`.

## 1. Finance tables, money columns, ownership

### 1.1 Money columns (VERIFIED, `db/schema.rb`)

| Table | Money columns | Type | Currency source | Date / flags / status |
| --- | --- | --- | --- | --- |
| `finance_transactions` (`:2566`) | `amount` | `numeric(15,2) NOT NULL`, CHECK `|amount| < 1e13` (`finance_transactions_amount_range`) | **No currency column on the row for the main amount.** `source_currency char(3)` is nullable; `denominated_currency = source_currency \|\| statement.currency \|\| bank_account.currency` (`app/models/finance/transaction.rb:41`) | `booked_on date NOT NULL`, `occurred_at_time`, `deleted_at` (trash), `excluded bool`, `superseded_by_id`, `settled_into_id`, `reverses_transaction_id`, `kind` (8 values), `bank_posting_status` (pending/posted/cancelled/reversed), `settlement_status`, `reconciliation_status`, `entry_origin`, `category_source` |
| same | `original_amount numeric(28,4)`, `settled_amount numeric(28,4)` | | `original_currency`, `settled_currency` (CHECKs tie each amount to a currency) | `settled_on` |
| `finance_bank_accounts` (`:854`) | `opening_balance numeric(15,2) default 0`, `credit_limit numeric(15,2)` | | `currency char(3)` **nullable, no format CHECK** | `opening_balance_on`, `archived_at`, `balance_pending`, `balance_snapshot`, `balance_source` (default/manual/statement_import/bank_sync/calculated), `include_in_net_worth` |
| `finance_statements` (`:2475`) | `closing_balance numeric(15,2)` | | `currency string NOT NULL` (no limit, no CHECK; model validates against `Finance::Profile::CURRENCIES`) | `closing_balance_on`, `balance_observed_on`, `transaction_count int` (CHECK > 0), `sha256` (unique per user) |
| `finance_statement_drafts` (`:2455`) | `closing_balance` | `numeric(15,2)` | `currency` | `expires_at`, `rows jsonb` |
| `finance_receipts` (`:2044`) | `total, subtotal, tax, tip, discount` | `numeric(15,2)`, CHECK ranges (`finance_receipts_money`) | `currency char(3)` nullable, CHECK `^[A-Z]{3}$` | `purchased_on`, `status` (7 values), `direction`, `duplicate_of_id` |
| `finance_transaction_links` (`:2534`) | `amount numeric(15,2)` (CHECK >= 0), `fx_details jsonb` | | none | `link_type` (5), `status`, `decided_by` |
| `finance_profiles` (`:1987`) | `current_balance numeric(15,2) default 0` (a stored, derived balance, see 4.3) | | `currency` default `USD` | `balance_source`, `balance_as_of` |
| `finance_currency_balances` (`:1222`) | `amount numeric(28,4)` | | `currency char(3)` | `observed_on`; **no `user_id` column** |
| `finance_account_currency_ledgers` (`:783`) | none (one row per account x currency) | | `currency_code` CHECK `^[A-Z]{3}$` | `status` active/closed |
| `finance_audit_events` (`:837`) | none; `changes_data`, `undo_data` jsonb | | | `created_at` only |
| `finance_budget_revisions` (`:985`) | `snapshot jsonb` | | | `created_at` only |

Catalog findings (VERIFIED): no `real`/`double precision`/`money` columns in any `finance_*` table. 49 `numeric`
columns matched name patterns for money. `deleted_at` exists only on `finance_transactions`,
`finance_report_definitions`, `finance_local_database_reports`. Everything else uses `archived_at` or hard delete.
Only 68 of 96 `finance_*` tables carry `updated_at`.

### 1.2 Ownership and isolation

* 84 of the 96 `finance_*` tables carry `user_id bigint NOT NULL`. 9 child tables have no `user_id` and inherit
  ownership through a parent (budget allocations/goals/revisions, currency balances, loan rate periods, pending
  accounting posts, learning tables; list in `PERFORMANCE_2026-12-06.md` section 8.3, VERIFIED there, not re-derived).
* Isolation is application-level plus composite foreign keys. There is **no Row Level Security** (0 tables with
  `relrowsecurity`), no database roles per tenant. Controllers scope by `current_user` / `where(user_id:)`
  (ASSUMPTION for completeness across all controllers; the mutation inventory covers writers).
* Composite owner FKs: 26 tables expose a unique index `(id, user_id)` named `*_on_id_and_owner`; 67 two-column
  FKs use it (e.g. `fk_transactions_bank_account_owner`, `fk_transactions_statement_owner`,
  `fk_finance_receipts_transaction_id_owner`, `fk_statements_bank_account_owner`). The effect is that a transaction
  cannot point at another user's account, statement, merchant, project, recurring rule, instrument, receipt, link.
  Introduced by `db/migrate/20261116000100_enforce_finance_integrity.rb` and later migrations.
* Gaps (VERIFIED by catalog query "bigint `*_id` column in `finance_*` with no FK covering it"):
  `finance_account_tags.account_id/tag_id/user_id`, `finance_crypto_holdings.bank_account_id/user_id`,
  `finance_connected_accounts.bank_account_id/user_id`, `finance_financing_scenarios.bank_account_id` and
  `.fixed_asset_id`, `finance_bank_accounts.account_category_id` and `.user_institution_id`,
  `finance_journal_entries.source_id` (polymorphic), `finance_pending_accounting_posts.source_id` (polymorphic),
  `finance_forecast_assumptions.source_id`, `finance_fixed_asset_valuations.corrects_id`,
  `finance_forecast_snapshots.fx_snapshot_id`, `finance_knowledge_revisions.category_id/origin_usage_event_id`,
  `finance_classification_outcomes.predicted_category_id`, `finance_learning_runs.actor_id/usage_event_id`,
  `finance_account_categories.parent_id`, `finance_institution_connections.user_id`, `finance_user_institutions.user_id`.
  Some of these are application-guarded (for example `BankAccount has_many :account_tags, dependent: :delete_all`,
  `app/models/finance/bank_account.rb:25`), which the database does not enforce.

## 2. Indexes, uniques, checks, foreign keys

### 2.1 `finance_transactions` (`db/schema.rb:2566-2640`, VERIFIED)

Indexes: PK; unique `(id, user_id)`; unique `uuid`; unique partial `index_finance_transactions_recurring_once
(recurring_rule_id, recurring_on, bank_account_id) WHERE recurring_rule_id IS NOT NULL` (idempotent recurring
posting); unique partial `index_finance_transactions_one_reversal (reverses_transaction_id)`; `(bank_account_id,
booked_on, amount)`; `(user_id, booked_on DESC, id DESC) WHERE deleted_at IS NULL` (live feed); `(user_id,
deleted_at) WHERE deleted_at IS NOT NULL` (trash); `(user_id, kind)`; `(user_id, bank_posting_status) WHERE <>
'posted'`; partial indexes on merchant, project, payment_instrument, settled_into, superseded_by; `statement_id`.
There is **no unique key for imported rows** (no `(user_id, statement_id, row hash)`); duplicate protection for
imports is the `finance_statements (user_id, sha256)` unique index plus the application's `DuplicateDetector`.
There is no index on `(user_id, updated_at)`, so `MAX(updated_at)` staleness probes (section 8) scan by `user_id` only.

CHECKs (17): amount range, `kind`, `entry_origin`, `category_source`, `bank_posting_status`, `settlement_status`,
`reconciliation_status`, `category <> ''`, `original_description <> ''`, `user_locked_fields` is a jsonb array,
`occurred_at_time` regex, `(settled_amount IS NULL) = (settled_currency IS NULL)`, `original_amount IS NULL OR
original_currency IS NOT NULL`, `statement_id IS NOT NULL OR entry_origin IN (manual, recurring, receipt)`, no
self-reference for `reverses`/`settled_into`/`superseded_by`, `superseded_by_id IS NULL OR entry_origin='receipt'`.
Not enforced in the database: sign of `amount` per `kind`, deleted rows not being linked, currency of an entry
matching its account, `deleted_at` consistency between transfer legs.

FKs from `finance_transactions` (catalog, VERIFIED): composite owner FKs to `finance_bank_accounts`
(`fk_transactions_bank_account_owner`, NO ACTION), statements (`fk_transactions_statement_owner`, NO ACTION),
merchants/projects/recurring rules (NO ACTION composite plus a second single-column FK with `ON DELETE SET NULL`,
the latter being `fk_rails_*`), payment instruments, `reverses_transaction_id` (NO ACTION),
`superseded_by_id` (NO ACTION), `settled_into_id` (**`ON DELETE SET NULL` on a composite key, see risk R1**),
and `users` (NO ACTION).

### 2.2 Other core tables

* `finance_bank_accounts`: unique `(user_id, identity_key)`, unique `(id, user_id)`, unique `uuid`; 9 CHECKs
  (type, subtype pairing, `balance_source`, statement/due day, `manual OR identity_key IS NOT NULL`, one institution
  reference, crypto kind). FK to `users` only (plus the gaps in 1.2). `opening_balance` has a range check only in
  the model (`app/models/finance/bank_account.rb:41-48`), not in SQL (ASSUMPTION: no SQL CHECK; none listed in `schema.rb:854-902`).
* `finance_statements`: unique `(user_id, sha256)`, unique `(id, user_id)`, index `bank_account_id`; CHECK sha256
  regex, `transaction_count > 0`; FK composite `fk_statements_bank_account_owner` (NO ACTION, so a bank account
  with statements cannot be deleted; Rails `dependent: :nullify` at `bank_account.rb:14` clears it first).
* `finance_receipts`: unique `(user_id, sha256)` partial, unique `(user_id, client_request_id)` partial
  (idempotency), unique partial `transaction_id` (one receipt per entry), 13 CHECKs including money ranges and
  status/duplicate coupling. Composite FKs to bank accounts, transactions, itself (`duplicate_of`); NO ACTION.
* `finance_receipt_matches`: unique `(receipt_id, transaction_id)`, unique partial `transaction_id WHERE
  status='confirmed'` (one confirmed receipt per entry), CHECKs for status/level/decided_by; composite FK to
  transactions `ON DELETE CASCADE`.
* `finance_transaction_links`: unique `(link_type, from_transaction_id, to_transaction_id)`; CHECK
  `to <> from`; composite FKs to transactions `ON DELETE CASCADE`.
* `finance_audit_events`: indexes on `(user_id, created_at)`, `batch_id`, unique `uuid`; FK to `users` only;
  `subject_id` is a string, so **no FK to the audited row** (audit survives purge by design).
* FK delete actions overall (VERIFIED): 92 NO ACTION, 134 CASCADE, 22 SET NULL, 1 RESTRICT. Account deletion
  therefore depends on the `Finance::DataDeletion::MODELS` list and order (`app/services/finance/data_deletion.rb`, line not pinned) rather
  than `ON DELETE CASCADE` from `users`.

## 3. Triggers, functions, views

* Rails migrations: `grep -rniE 'CREATE (OR REPLACE )?(TRIGGER|FUNCTION|VIEW|MATERIALIZED)|create_view|create_function|create_trigger' db/migrate` returns **no matches** (VERIFIED). `execute` appears in 16 migrations, all `UPDATE`/`INSERT`/`DELETE` data steps, `LOCK TABLE`, or `GRANT` inside a `DO $$` block (for example `20261201000100_create_billie_cache_entries.rb:19-30`, `20261126000200_materialize_finance_categories.rb:24-26`).
* No `db/structure.sql`; the app uses `db/schema.rb` (`ls db` shows `schema.rb`, `migrate`, `deferred`, `seeds`). `config/environments/production.rb:76` sets `dump_schema_after_migration = false`.
* Consequence: today `schema.rb` is complete for what exists. **There is nothing the test DB lacks**, because
  PostgreSQL has no triggers or functions at all. The risk is forward-looking and stated in
  `PERFORMANCE_ARCHITECTURE.md` ("Deferred ..."): any trigger added later is invisible to `db:schema:load`, so
  test/CI databases would run without it.
* Other things outside `schema.rb` (VERIFIED): `GRANT`s to the role `billie_rails_runtime` (DO block above;
  `ops/neon-release-provision.sql`, `ops/cloud-run/dev_roles.py` per the migration comment); the `identity.pending_registrations` schema referenced at `db/migrate/20261122000100_trim_usage_regions.rb:42` (a separate identity-api schema).
* SQLite does use triggers heavily (195 `CREATE TRIGGER` across 27 migration files: link integrity, editing history
  `0010_editing_history.sql` has 44, business journal `0031` has 30, refund guards `0008`/`0009`). The two stores
  therefore enforce invariants by different mechanisms (database triggers on the client, Ruby `Ledger` plus CHECKs on the server).

## 4. Active Record callbacks and validations (finance models)

### 4.1 Callbacks with side effects (VERIFIED, `grep` over `app/models/finance`)

| Model | Callback | Side effect |
| --- | --- | --- |
| `Transaction` (`transaction.rb:35-36, 62-66`) | `before_validation` on create (source currency, original description, lifecycle), `before_destroy :release_receipt_evidence`, `before_destroy Settlements::Recorder.release_for_removal!`, `after_destroy :refresh_released_receipts` | Writes to receipts and settlement rows (and `update_all` on children) during `destroy` |
| `Statement` (`statement.rb:4-11, 20, 25-30`) | `after_create_commit` enqueues `StatementPostJob` (business book) and **swallows any error** (logs a class name only); `after_update :sync_transaction_account` | `update_all(bank_account_id:, updated_at:)` on the statement's transactions, skipping rows whose `user_locked_fields` contains `account` |
| `Statement has_many :transactions, dependent: :destroy` | per-row destroy, runs the `Transaction` destroy callbacks | |
| `Book` (`book.rb:13`) | `after_save_commit :reconcile_existing_sources` | Back-posts accounting entries |
| `FixedAssetValuation` (`:47`) | `after_commit :reschedule_review` | |
| `Category` (`category.rb:179-180`) | `after_save`/`after_destroy` clear an in-process lookup cache | Per-process only; other processes keep stale names until their cache is cleared (ASSUMPTION on cache lifetime) |
| `FixedAssetPreference` (`:14`) | `before_save { revision += 1 }` | Hand-rolled revision counter |
| `BudgetRevision` (`:15`) | `before_update` raises `ReadOnlyRecord` | Append-only guard (not enforced by SQL) |
| `AuditEvent` (`audit_event.rb:20-22`) | `readonly?` when persisted | Append-only in Ruby only; `delete_all` and SQL can still remove rows |
| `ReceivablePredictionFeedback` (`:31`) | `after_create` records learning evidence | |

`counter_cache`: none. `touch: true`: none. (`grep -rnE 'counter_cache|touch: true' app/models` returns nothing.)
`finance_statements.transaction_count` is a plain column set once at import (`app/services/finance/import_plan.rb`,
`client_api/v1/finance_controller.rb:107`); no code updates it afterwards (`grep` shows only reads and creates), so it
is not a live count once entries are soft-deleted.

### 4.2 `dependent:` map that matters for money

`BankAccount`: statements and statement_drafts `:nullify`; **transactions `:restrict_with_error`** (an account with any
entry cannot be destroyed through Rails); currency ledgers, payment instruments, crypto holdings `:destroy`;
display preferences, account tags `:delete_all`. `Transaction`: tags/outgoing_links/incoming_links `:delete_all`.
`Statement`: transactions `:destroy`. `Merchant`, `Project`, `RecurringRule`: transactions `:nullify`.
`Project`: budgets `:destroy`.

### 4.3 Validations that the database does not repeat

`Transaction`: `validate :same_owner_as_references` (SQL has composite FKs, so this duplicates), `validate
:amount_has_cent_precision` (SQL has `numeric(15,2)` which rounds silently instead of rejecting), `validate
:locked_fields_are_known`, `validate :category_is_known` (category is a free `string` column; no FK to
`finance_categories`), `original_facts_immutable`, `settled_amount_immutable`, `attr_readonly :original_description,
:source_currency`. `TransactionLink#transfer_balances`. `Budget`: `amount > 0`, `alert_percent 1..100`. Anything written
through `insert_all`, `update_all`, `update_columns` or `save!(validate: false)` (for example
`ledger.rb:300-301` undo uses `entry.save!(validate: false)`) skips all of these.

Materialized/derived money columns that exist today: `finance_profiles.current_balance`, `balance_source`,
`balance_as_of`, written by `Finance::BalanceSync.call` **from page reads** (`app/services/finance/balance_sync.rb:25-36`,
called by `Finance::BaseController` at `base_controller.rb:185`). Account balances are otherwise computed live
(`Finance::AccountFacts`, `BalanceSync.summary`), and `finance_bank_accounts.balance_pending/balance_snapshot` are flags.

## 5. Migration history

### 5.1 Rails

* 235 migration files (`ls db/migrate | wc -l`); first `20161115160419_devise_create_users.rb`, last
  `20261206010000_create_feedback_tables.rb`. Per-day counts for 2026-11 and 2026-12 (VERIFIED): 11-07: 9, 11-08: 4,
  11-09: 6, 11-11: 1, 11-13: 1, 11-15: 4, 11-16: 1, 11-17: 1, 11-22: 1, 11-23: 1, 11-24: 1, 11-25: 1, 11-26: 3,
  11-28: 6, 11-29: 6, 11-30: 5, 12-01: 12, 12-02: 12, 12-03: 20, 12-04: 7, 12-06: 1. The finance domain was built in
  that month (45 migration files have "finance" in the name).
* Finance timeline (selected, VERIFIED by file name): `20261107000000_create_finance_workspace` (transactions,
  statements) -> `20261107001200_add_finance_bank_accounts` -> `20261115000200_add_ledger_columns_to_finance_transactions`
  (kind, origin, trash, dimensions; data step recomputes `kind` from sign and category) -> `20261115000400_create_finance_ledger_tables`
  -> `20261116000100_enforce_finance_integrity` (composite owner FKs, CHECKs, redundant index removal) ->
  `20261117000100_add_receipt_capture_and_reconciliation` -> `20261126000100/200_create_finance_categories`,
  `materialize_finance_categories` (**destructive** `DELETE FROM finance_categories`) -> `20261129140000_add_finance_fx` ->
  `20261130170000_create_finance_knowledge_revisions` -> `20261201100000_create_finance_receivables` ->
  `20261202150000_unified_multi_currency_ledger` -> `20261203120000_create_tax_domain` ->
  `20261203151000_budget_methods_lifecycle_and_templates` -> `20261204010000_budget_periods_scopes_rollover_notifications` ->
  `20261204040000_create_finance_forecast_assumptions`.
* Data migrations (raw `execute`/`update_all`) in `db/migrate`: `20261115000200`, `20261115000300`,
  `20261116000100`, `20261107000300`, `20261107001200` (sets `balance_observed_on` from statements and transactions),
  `20261126000200`, `20261201000200` (seeds learning queues), `20261203200000` (legacy auth, takes `ACCESS EXCLUSIVE`
  on `users`), plus older Bullet Train ones. `20261203220000` contains the word `execute` only in a string.
* `ops/migration_safety.rb` (VERIFIED, `:1-120`): allowlist, fail closed, Prism-parsed. Additive only:
  `create_table` (no `force:`), `add_column` (nullable, or NOT NULL with a constant default), `add_index` (non-unique,
  or unique only on a new table/columns), `add_check_constraint`/`add_foreign_key` only on a new table/new columns,
  enum additions, comments, `reversible`/`up_only` up-direction, `*_exists?` guards. Everything else needs review: all
  raw SQL (`execute`, `exec_*`, `insert`, `update`, `delete`), `change_column*`, renames, removals, `enable_extension`,
  `validate_*`, `safety_assured`, `transaction`. `ops/dev-update.sh:183-187` runs it before applying migrations to Neon
  `development` and stops the update when a migration is not additive. Consequence for Task 01: **adding a trigger
  or function by `execute` is "review" by definition** (`DESTRUCTIVE[:execute]`), as is any backfill of a version
  table (`insert`/`execute`), and adding a CHECK/FK to an existing populated table.
* Dev DB isolation: `config/database.yml:15-16` (`BillieDatabaseTarget.local!`), `docs/dual-mac/DATABASE_ISOLATION.md`.

### 5.2 SQLite (Tauri client)

* 37 numbered files in `clients/universal/src-tauri/migrations` (`0001_initial.sql` .. `0037_budget_view.sql`),
  compiled into a list by `build.rs` and applied through `tauri-plugin-sql` (`src-tauri/src/lib.rs:31-49, 81`).
  "Existing files are never edited" (`lib.rs:32`); sqlx stores a checksum per applied migration
  (`_sqlx_migrations.checksum`, `lib.rs:335-337, 467`), and a test asserts the generated list equals the folder
  (`lib.rs:268-272`). Older app versions refuse a database migrated past their version (`0007_ledger.sql` header).
  A copy of every database slot file is taken before migrating (`snapshot.rs`, `lib.rs:85`).
* Money model differs from the server: integer cents (`opening_balance_cents INTEGER`, `0007_ledger.sql`), TEXT
  dates, TEXT uuids; the server has `numeric(15,2)` and real `date`/`timestamp`. Conversion happens in
  `packages/finance-core` (`decimalToCents`, imported by `clients/universal/src/services/webSync.ts:9`).

### 5.3 Client <-> server sync model (VERIFIED unless stated)

* Direction: **download only**. `webSync.ts:1-4`: GET requests only, never a body, "nothing on this device is
  uploaded (enforced by test/privacy.test.ts)". Device identity and counts are reported one way through
  `ClientApi::V1::LocalDatabasesController#upsert` (allow-listed fields, no amounts).
* Transactions: `GET /api/client/v1/finance/transactions?after_id=N`, keyset on `id`, page size `PAGE_SIZE`
  (`client_api/v1/finance_controller.rb:185-207`), filters `deleted_at IS NULL AND superseded_by_id IS NULL AND
  statement_id IS NOT NULL`. The device loops until `next_after_id` is null, max 500 pages (`webSync.ts:120-132`).
  Matching key on the device is `transactions.remote_id` (unique partial index, `0002_web_sync.sql`). A row the person
  edited locally (`locally_modified = 1`) keeps local values (`webSync.ts:324-341`).
* There is **no `updated_at` cursor, no revision counter and no tombstone feed** for server-side finance rows in
  this path. How the device removes a row that the server soft-deleted or superseded after the first download is
  not visible in the endpoint (rows are simply absent) (ASSUMPTION: reconciled by a diff in `applyWebData` in
  `store.ts`, not read in this pass). Reports use revisions (below). Dimensions (merchants, projects, tags) merge by
  `remote_id` with "website edits always win" (`webSync.ts:217-227`).
* Two-way revision sync exists only for report definitions (`app/services/finance/reports/sync.rb:5, 48-74`:
  `base_revision != row.lock_version` -> conflict) and for preferences with `revision` columns (module preferences,
  sidebar order, account classification: `classification_revision` in `client_api/v1/account_tags_controller.rb:54`).

## 6. Transaction isolation and locking

* `config/database.yml`: pool = `RAILS_MAX_THREADS` (default 5); no `variables:` block, no `statement_timeout`/`lock_timeout`
  (`grep -rn 'statement_timeout\|lock_timeout' config app lib` finds none outside a migration `SET LOCAL lock_timeout` at
  `db/migrate/20261203200000_retire_legacy_authentication_columns.rb:5`).
* Pooler (VERIFIED, `config/database.yml:35-37, 100-102`): when `DATABASE_URL` contains `-pooler.` Rails gets
  `advisory_locks: false` and `prepared_statements: false` (Neon PgBouncer, transaction mode). Migrations run on the
  direct endpoint (`bin/billie-dev-db`, comment at `database.yml:30-31`). `PERFORMANCE_ARCHITECTURE.md:70` states that
  the pipeline-mode batching (`lib/billie_query_pipeline.rb`) is **not yet verified through the Neon pooler** in
  Production.
* Isolation levels (VERIFIED): `official_account_sync/workflow.rb:13,28` REPEATABLE READ, `:87` SERIALIZABLE;
  `demo_studio/personal_seed.rb:363` REPEATABLE READ. Everything else, including every finance writer, is READ COMMITTED.
* Per-user serialization (VERIFIED): `User.find(id).with_lock` is the finance lock (`ledger.rb:341-342`). It is used by
  `Ledger` for create/update/delete/restore/purge/batch/undo, by `BalanceSync` (only when a write is pending,
  `balance_sync.rb:26`), `StatementImporter#with_user_lock` (`statement_importer.rb:136`), `DataDeletion#call`,
  `AccountDeletion` (`@user.lock!`), settings/profile/AI/module-preference controllers, and
  `ClientApi::V1::FinanceController` (`:88`). Row locks: `Transaction ... .lock` in `ledger.rb:248` and `entry.lock!`
  at `ledger.rb:102, 203`, `billie_command/handlers/*`.
* Advisory locks: `pg_advisory_xact_lock` in `billie_command/rule.rb:29`, `billie_credits/policy_store.rb:55`,
  `demo_studio/personal_seed.rb:367` (transaction scoped, safe under transaction pooling).
  **Session-level** `pg_try_advisory_lock`/`pg_advisory_unlock` in `billie_command/observability/retention.rb:34, 51`
  is not safe behind a transaction-mode pooler (lock and unlock can run on different server connections) (ASSUMPTION
  that Production uses the pooled URL for this job; the pooler use itself is VERIFIED in `PERFORMANCE_ARCHITECTURE.md:70`).
* No `lock_version` on `finance_transactions`, `finance_bank_accounts`, `finance_statements`, `finance_receipts`
  (catalog: only `finance_report_definitions.lock_version`). There is no check that a form submit edits the version
  the user saw; the per-user lock serializes writes but a stale form silently overwrites.
* Multi-row writes: Ledger operations run inside `with_lock` (a transaction). `Ledger#bulk` flushes entries, links and
  audits in one transaction (`ledger.rb:42-55, 700-715`). Statement import: `Statement.transaction { importer.call }`
  (`batch_statement_import.rb:59, 87`). Not provably transactional (NEEDS CHECK by Task 01): paths that call
  `Transaction.insert_all!` in `import_plan.rb:71-77` and then create links, run the receipt and settlement reconcilers
  (`:85-92`) outside a `with_lock` unless the caller supplies one; `Finance::RecurringPoster` has no `lock` of its own
  and relies on `Ledger#create` locking per entry (`recurring_poster.rb`: 0 matches for lock). The recurring unique
  index (`index_finance_transactions_recurring_once`) is the safety net there.

## 7. Bulk-write mechanisms (callbacks and `updated_at` bypass)

Counts over `app lib` (`grep -rnE`, VERIFIED; "scoped" = finance models/services/controllers, client_api, jobs):

| Pattern | All of app+lib | Finance-scoped |
| --- | --- | --- |
| `update_all` | 72 | 55 |
| `delete_all` | 99 | 46 |
| `insert_all` / `insert_all!` | 11 | 8 |
| `upsert_all` | 0 | 0 |
| `update_columns` | 54 | 42 |
| `update_column` | 56 | 43 |
| `touch_all` | 16 | 16 |
| `destroy_all` | 8 | 6 |
| `increment!` | 3 | 3 |
| `exec_query` / `exec_delete` / `connection.execute` | 2 / 6 / 4 | 0 / 0 / 0 |

`PERFORMANCE_2026-12-06.md:8.3` counts 136 sites; the numbers above are from this pass and differ slightly in scope.
Of 62 `update_all/update_columns/update_column` lines that do **not** mention `updated_at` on the same line, those
touching ledger or account data (VERIFIED by reading):

* `app/models/finance/transaction.rb:114, 116, 118` (`sync_kinds_for_category!`): `update_all(kind: ...)` with no `updated_at`.
  `kind` decides whether an entry counts (`Domain::COUNTED_KINDS`), so totals change while `updated_at` stays.
  Callers: `category.rb:403, 476`, `categorizer.rb:231`, `ledger.rb:255` (the last one sets `updated_at` in a following
  statement, the others do not).
* `app/services/finance/amounts/migration.rb:32`: `update_all("original_amount = amount, original_currency = source_currency")`.
* `app/services/finance/data_deletion.rb:44-45`: clears `settled_into_id`, `reverses_transaction_id` (deletion path; acceptable).
* `app/controllers/finance/accounts_controller.rb:127-130, 146`: `update_columns(sort_order:)` (cosmetic).
* `app/models/finance/account_category.rb:56-67`, `user_institution.rb:34`, `settings_controller.rb:147`,
  `dimensions_controller.rb:60`: classification columns.
* `app/services/finance/budget_actions.rb:166`: `allocations.where(kind: nil).update_all(kind: "spending")` (budget allocation kind, no `updated_at` on that table).

Writers that do set `updated_at` explicitly (good, but by convention only): `ledger.rb:146, 167`,
`receipt_reconciler.rb:105, 238, 248, 331, 348`, `settlements/recorder.rb:81, 103, 211, 251, 259`, `statement.rb:29`,
`transaction.rb:276`, `ledger.rb:256`.

Insert paths: `Finance::BulkInsert.insert!` (`app/services/finance/bulk_insert.rb:12-40`) for Transaction,
TransactionLink, AuditEvent, ReceivableInvoice/Payment (used at `ledger.rb:702-713`,
`receivable_invoice.rb:252-254`); its header states the model must have no save/create callbacks. It runs
model validations first (`validate!`) and sets `created_at/updated_at`. Direct `insert_all!`:
`import_plan.rb:71` (Transaction, **no audit event, no validations**, `ON CONFLICT` not used), `ledger.rb:260, 276`
(ClassificationOutcome, AuditEvent), `tag_rule_applier.rb:33, 42, 56` (TransactionTag, AuditEvent, TagRuleSuppression;
`insert_all` without bang = silently ignores unique conflicts), `fx/store.rb:41`. No `upsert_all`.

Raw SQL strings: `Arel.sql("kind = CASE ...")` (`transaction.rb:118`); `jsonb_exists(user_locked_fields, ...)` predicates.

## 8. Caching and memoization

* Cache stores (VERIFIED): production `config/environments/production.rb:173-180` is `BilliePostgresCacheStore`
  (`lib/billie_postgres_cache_store.rb`, table `billie_cache_entries`) or Redis when `REDIS_URL` is set (Render);
  development `:memory_store` (`development.rb:29`); test `:null_store` (`test.rb:23`). Consequence: tests never exercise
  cache invalidation (null store), and Dev (per-process memory) differs from Production (shared Postgres).
* Finance uses of `Rails.cache` (VERIFIED, `grep`): Prophet forecast rows (`prophet_projector.rb:33`, 12 hours), FX/market
  prices (`market_data/store.rb:26-30`, 10 minutes), insight suggestion text (`insight_suggestion.rb:23-28`), fixed-asset
  idempotency key (`fixed_assets_controller.rb:408`), fixed-asset valuation values (`fixed_assets/*.rb`).
* Forecast cache key (VERIFIED, `cash_flow_forecast.rb:455`): `["finance/prophet/v2", user_id, fx_key, today, COUNT(*), MAX(updated_at)]`
  over the *baseline scope*. It is blind to any write that changes `amount` or `kind` without bumping `updated_at`
  (section 7), and to a hard delete that is balanced by an insert with an older `updated_at`.
* Invalidation helper is out of step with the key (VERIFIED, risk R4): `Finance::DataDeletion.clear_cached_forecasts`
  deletes the prefix `finance/prophet/v1/<id>/` (`data_deletion.rb:58`) but the live key prefix is `finance/prophet/v2/<id>/...`.
  Tests pin the old `v1` prefix (`test/services/finance/data_deletion_test.rb:6-7`).
* Insight staleness: `finance_data_changed_at` = max of `MAX(finance_transactions.updated_at)`, `MAX(finance_statements.updated_at)`,
  `profile.updated_at` (`app/controllers/finance/base_controller.rb:202-211`). It ignores bank accounts, budgets, receipts and
  links, and any `updated_at`-less write.
* Per-request: ActiveRecord query cache (cleared on every write through the connection), `BillieQueryPipeline` warms it
  with several SELECTs in one libpq pipeline round trip (`lib/billie_query_pipeline.rb:1-60`; only SELECTs, never beyond the request).
  Memoization: `Finance::AccountFacts` (`@accounts ||=`, `@statements ||=`, `@summary ||=`, `account_facts.rb:30-54`) lives for the
  object (a request); `Category.with_lookup_cache` / in-process category lookup cache; `DRAFT_SWEEPS` memory store (`base_controller.rb:192`).
* HTTP caching: no `fresh_when`, `stale?`, ETag or `expires_in` in controllers; finance pages send
  `Cache-Control: no-store, private` (`base_controller.rb:213-215`). VERIFIED by grep.
* Client caches: SQLite is the local store (the working copy of ledger data); `localStorage` is used by several UI modules
  (`clients/universal/src/...`, for example `insights/displayedOnce.ts`, `accounts/AccountsPage.tsx`), content not audited
  (ASSUMPTION: UI preferences only). An FX cache table exists in SQLite (`0014_fx_cache.sql`).
* `PERFORMANCE_ARCHITECTURE.md` documents that no persisted per-user summary exists and why (see its "Deferred" section).

## 9. Does anything already provide financial data versioning?

| Mechanism | Where | Coverage | Is it a usable "money changed" signal? |
| --- | --- | --- | --- |
| `updated_at` | 68 of 96 finance tables | Set by AR saves and by some explicit bulk writers | **No**: skipped by `sync_kinds_for_category!`, `amounts/migration.rb`, `insert_all` without it, SQL maintenance (stated in `PERFORMANCE_ARCHITECTURE.md:145-152`) |
| `finance_audit_events` | `finance_audit_events` (`:837`), written by `Ledger#audit` (`ledger.rb:23` lists audited fields) and some reconcilers | Ledger single/bulk create/update/delete/restore/purge, AI apply/undo, receipt and settlement reconcilers (`receipt_reconciler.rb` 18 refs, `settlements/recorder.rb` 6) | **Partial**: statement import and recurring posting write no audit rows (`import_plan.rb`, `statement_importer.rb`, `recurring_poster.rb`: 0 refs; the Statement row itself is the evidence); append-only only in Ruby; no row version, no per-user sequence |
| `finance_budget_revisions` | `:985` | Budget plan changes through `Finance::BudgetActions` only; `snapshot jsonb`, append-only in Ruby | Budgets only |
| `finance_knowledge_revisions` | `20261130170000_...` | Classification knowledge (rules), `version bigint`; `users.finance_knowledge_version` counter (`data_deletion.rb:50`) | Classification only, not money |
| `lock_version` | `finance_report_definitions` only | Report definitions (optimistic lock, used by client report sync) | No |
| `revision` columns | `finance_module_preferences`, `finance_sidebar_orders`, `finance_fixed_asset_preferences` (`before_save` increment), `tax_workspaces`, `tax_workspace_revisions`, `users.finance_knowledge_version` | Preferences, tax workspace | No |
| `finance_loan_servicing_profiles.version`, `billie_credit_policy_versions.version`, `billie_command_rules.version` | | Loan profile, credit policy, command rules | No |
| Sync cursors | Client download keyed by `after_id` only (section 5.3); `finance_local_database_reports.synced_at`; `finance_fx_sync_states`; `learning_scopes.evidence_cursor` | None for ledger rows | No |
| `finance_data_versions` (per-user version row + statement triggers) | **Not built** (designed in `PERFORMANCE_2026-12-06.md:216-240` and `PERFORMANCE_ARCHITECTURE.md:145-155`) | | n/a |
| paper_trail / audited gems | none found (`Gemfile` not exhaustively read: ASSUMPTION) | | |

Conclusion (VERIFIED): there is no table or column that changes whenever *any* financial row of a user changes,
and none that a client can compare to know "my copy is current".

## 10. Known consistency risks (with evidence and a minimal reproduction idea)

R1. **Composite `ON DELETE SET NULL` also nulls `user_id` (NOT NULL) and aborts the delete.** VERIFIED in PostgreSQL 18.
`fk_finance_transactions_settled_into_owner` (`db/schema.rb:3277`, catalog `confdeltype = n`, `confdelsetcols IS NULL`) is
declared `on_delete: :nullify` on `[settled_into_id, user_id]`. PostgreSQL then sets both columns to NULL on delete of the
referenced row; `user_id NOT NULL` fails. Reproduced on a temp table with the same constraint shape: "null value in
column user_id ... violates not-null constraint". Same shape on `fk_finance_forecast_assumptions_matched_transaction_owner`
and `fk_finance_receivable_collection_events_snapshot_owner`. Reproduction on the real schema: create transaction A, mark B
`settled_into_id = A.id`, `DELETE FROM finance_transactions WHERE id = A.id`. App paths avoid it by clearing
`settled_into_id` first (`settlements/recorder.rb:103`, `transaction.rb:276`, `data_deletion.rb:44`), so it is a latent trap for
any new writer or SQL maintenance. Fix choice belongs to Task 01 (Rails does not emit `SET NULL (col)`).

R2. **`updated_at` is not a reliable change signal.** `transaction.rb:114-118` `update_all(kind:)` without `updated_at`;
`amounts/migration.rb:32`. Repro: categorize an expense into a transfer-kind category via `Category` bulk move
(`category.rb:403`), then compare `MAX(updated_at)` before/after; `kind` changes, the forecast key (`cash_flow_forecast.rb:455`)
and `finance_data_changed_at` do not.

R3. **No row version on money rows; lost update across stale forms.** Only `finance_report_definitions` has `lock_version`.
Repro: open the same manual entry in two tabs, save both; the second save overwrites silently (the per-user lock only
serializes). Also affects the client download, which has no per-row version to detect server edits.

R4. **Forecast cache invalidation helper targets the wrong key version.** `data_deletion.rb:58` prefix `v1` vs
`cash_flow_forecast.rb:455` key `v2`. Repro: run a forecast (Production store), run `DataDeletion#call`, inspect
`billie_cache_entries` for keys beginning `finance/prophet/v2/<id>/`; they remain for up to 12 hours (the key embeds
COUNT/MAX(updated_at), so a re-import is usually keyed differently, but a deleted-then-identical-count state could match; ASSUMPTION on collision likelihood).

R5. **Import writes bypass validations and audit.** `import_plan.rb:71-77` `Transaction.insert_all!` (no model validations; only
CHECKs and FKs apply; no `AuditEvent`). Repro: craft a row with 3-decimal amount; `numeric(15,2)` rounds silently
(`validate :amount_has_cent_precision` never runs). ASSUMPTION that upstream parsing rounds first; not proven here.

R6. **Statement-created accounting post errors are swallowed.** `statement.rb:4-11`: `after_create_commit` rescues all
errors and logs a class name; a failed enqueue leaves the business book without postings (`finance_pending_accounting_posts`
is the retry mechanism, ASSUMPTION that a sweeper exists).

R7. **`finance_statements.transaction_count` goes stale** (no update path; `Ledger#delete` soft-deletes imported rows, `own(...)`
does not exclude them). Repro: import a statement, delete one of its entries, read `transaction_count`.

R8. **Missing FKs** (section 1.2): `finance_account_tags.account_id`, `finance_crypto_holdings.bank_account_id`,
`finance_connected_accounts.bank_account_id`, `finance_financing_scenarios.bank_account_id`, `finance_bank_accounts.account_category_id`
and `.user_institution_id`. Repro: delete a bank account row with SQL (no entries) and observe orphan rows; Rails `dependent:`
hides this in normal use. Owner isolation for those children is app-only (no composite owner FK).

R9. **Currency is derived, not stored, for the main amount.** `finance_transactions` has no required currency column;
`source_currency` is nullable. If the statement or account currency changes (`finance_bank_accounts.currency` is mutable and has
no format CHECK; `finance_statements.currency` has no CHECK), historical entries change meaning. Repro: change an account's
`currency`, then read a transaction with `source_currency IS NULL`.

R10. **Test DB cannot show trigger-based invariants, and `schema.rb` cannot carry them** (forward-looking; section 3). Also
`db/schema.rb` omits GRANTs; `billie_rails_runtime` role grants exist only in migration DO blocks.

R11. **Session-level advisory lock behind a transaction pooler** (`retention.rb:34, 51`; section 6). Not a money table, but it shows the
pattern that a new "version bump with advisory lock" design would trip over (`advisory_locks: false` also disables Rails'
migration lock when the pooled URL is used).

R12. **Client/server drift.** Download-only sync without cursors or tombstones (section 5.3): server edits (amount, kind, category)
to already-downloaded rows are only seen if the device re-pages from `after_id=0` and its apply step overwrites unmodified rows
(ASSUMPTION about `applyWebData`; `locally_modified` rows never update). Money representation differs (cents vs `numeric`), invariants
are enforced by triggers on SQLite and Ruby/CHECK on PostgreSQL, so two implementations of the same rule can diverge.

R13. **Audit trail is not complete or tamper-proof.** Imports and recurring posts write no audit rows; `AuditEvent` immutability is Ruby-only
(`audit_event.rb:20-22`); `DataDeletion` and `delete_all` remove rows by design; no FK from audit to subject.

R14. **Read paths write.** `BalanceSync.call` runs from page loads (`base_controller.rb:185`) and may take the per-user lock and write
`finance_profiles` (`balance_sync.rb:25-36`): GET requests contend with writers, and the stored `current_balance` is only as fresh as the last page view.
`balance_source == "manual"` short-circuits the update (`balance_sync.rb:35`).

R15. **No isolation above READ COMMITTED for ledger reads.** Reports and balances read several tables in separate statements without a
snapshot (only `official_account_sync` and the demo seed use REPEATABLE READ), so a report can see a transfer's first leg without its second
if it runs between statements outside the per-user lock (ASSUMPTION: reads are not wrapped in a transaction; only writers lock).

## 11. Pointers for the Task 01 lead

* The schema-wide catalog queries used here are reproducible: load `db/schema.rb` into an empty PostgreSQL 18 and query `pg_trigger`,
  `pg_constraint` (`confdeltype`, `confdelsetcols`), `information_schema.columns`.
* Highest-value starting files: `app/services/finance/ledger.rb` (single write path with lock and audit), `app/services/finance/bulk_insert.rb`,
  `app/services/finance/import_plan.rb`, `app/models/finance/transaction.rb` (`sync_kinds_for_category!`), `app/services/finance/balance_sync.rb`,
  `app/controllers/client_api/v1/finance_controller.rb` and `clients/universal/src/services/webSync.ts` (sync), `ops/migration_safety.rb`.
* Constraint from process rules: trigger/function creation and backfills are non-additive for `ops/migration_safety.rb` (stops the Development
  update for review), `db/schema.rb` cannot represent them, and `db/schema.rb` / `clients/universal/src-tauri/migrations` must be claimed
  before editing (AGENTS.md, "Working alongside other sessions", item 5).
