# BillieWeather Financial Mutation Inventory

Factual inventory of the code paths that create, change or delete financial data in the Rails app, as the base for a later "Financial Data Consistency & Materialization Engine" campaign. It describes what exists; it proposes nothing.

**Scope:** `app/`, `lib/` (rake tasks, cache and storage services), `config/routes*`, `db/schema.rb`. Tests were not searched. The Tauri/SQLite client source was not read; only what it sends to Rails (section 9).

## Review note

Reviewed by a Sonnet pass on 2026-12-08 against the code at `main` (bb2fd343 plus uncommitted work of other sessions). The first draft was largely unverified; it was rewritten rather than patched.

Corrected in the draft (counts are of distinct wrong statements found):
- 2 cited file paths did not exist: `app/services/finance/recurring_rule.rb` (the model is `app/models/finance/recurring_rule.rb`; posting is `app/services/finance/recurring_poster.rb`) and `docs/architecture/receipt-capture-and-reconciliation.md`.
- 3 cited classes did not exist: `Finance::Lock` (the lock is `User#with_lock`, see section 11), `Finance::Categories`, `Finance::Classification::Outcome` (the model is `Finance::ClassificationOutcome`).
- 14 behavioural claims were false (counted by distinct statement) and were replaced: Transaction has no `after_save` (tags are applied explicitly by `Ledger`); statement import writes no audit event; statements have no `deleted_at` (deletion is a hard `destroy!` that cascades); balances are not purely derived (`finance_profiles.current_balance` is written by `BalanceSync`); no Redlock, no `config/sidekiq.yml` queue "finance"; HTTP verbs/routes for purge, restore, archive, reorder and receipt match decisions were wrong; "FX has no backend" (an FX snapshot store and sync exist); and others noted inline in the sections below.
- 3 whole sections described non-existent behaviour ("connected account sync (future)", "Redlock", "document type detection") and were removed.
- Added: 16 write paths/sections missing from the draft (marked "ADDED"), a 29-row bypass table (section 1) and the existing change-detection mechanisms (section 2).

Marking: **VERIFIED** = the code was read, `file:line` given. **ASSUMPTION** = inferred, not confirmed in code. Line numbers are as of this review and will drift.

---

## 1. Write paths that bypass Active Record callbacks and/or `updated_at`

Relevant because `Finance::Transaction` has callbacks (`before_destroy`, `after_destroy`, `after_commit :schedule_accounting_post` via `Finance::JournalSource`, VERIFIED `app/models/finance/transaction.rb:7,64-66`, `app/models/concerns/finance/journal_source.rb:6`), and because "when did data change" is read from `updated_at` (section 2).

Column "updated_at" says whether the statement sets `updated_at` itself. "Profile touch" says whether the same code path later bumps `finance_profiles.updated_at`.

| # | file:line | Operation | Tables | updated_at set? | Profile touch? | Callbacks skipped |
|---|---|---|---|---|---|---|
| 1 | `app/services/finance/import_plan.rb:71` | `Transaction.insert_all!` (statement import: CSV, PDF draft, batch, client upload, demo library) | finance_transactions | yes (`updated_at: now`, line 72) | no (callers: `statements_controller.rb:46,164,174` do `@profile.touch`; client API `create_statement` does not) | `after_commit` journal posting (compensated only by `Statement#after_create_commit`, only if a default business Book exists) |
| 2 | `app/services/finance/bulk_insert.rb:31` (used by `Ledger#flush_bulk!`, `app/services/finance/ledger.rb:701`) | `insert_all!` of Transaction, TransactionLink, AuditEvent; `record_timestamps: false` with timestamps set manually (line 21-22) | finance_transactions, finance_transaction_links, finance_audit_events | yes | yes (`ledger.rb:715`) | all save/commit callbacks, including journal posting. ASSUMPTION: bulk-created entries are posted to the journal only by a later reconcile (`Book#reconcile_existing_sources`, `ReconcileBookJob`); not confirmed |
| 3 | `app/services/finance/tag_rule_applier.rb:33` | `TransactionTag.insert_all` | finance_transaction_tags | n/a (join row); `finance_transactions.updated_at` NOT changed | yes (line 43) | none on the join model |
| 4 | `app/services/finance/tag_rule_applier.rb:42` | `AuditEvent.insert_all!` | finance_audit_events | n/a | yes | none |
| 5 | `app/services/finance/tag_rule_applier.rb:56` | `TagRuleSuppression.insert_all` | finance_tag_rule_suppressions | n/a | no | none |
| 6 | `app/models/finance/transaction.rb:114,116,118` (`sync_kinds_for_category!`) | `update_all(kind: ...)` | finance_transactions (column `kind`) | **NO** | depends on caller: yes for `Category` callers (`category.rb:426,478`), no for `Categorizer`/`Ledger` callers but those follow with an `update_all` that does set `updated_at` | validations, `keep_kind_with_category`, accounting post |
| 7 | `app/models/finance/category.rb:473` | `update_all(category_kind: ...)` on categories, then `sync_kinds_for_category!` at `:476` | finance_categories, finance_transactions.kind | categories yes; transactions NO (via #6) | yes (`:478`) | all |
| 8 | `app/models/finance/category.rb:334` (`rewrite_name!`) | `update_all(category:, updated_at:)` | finance_transactions, merchant_rules, budgets, receipts, recurring_rules (template jsonb, `:340`), category_proposals | yes | yes (`:342`) | all |
| 9 | `app/models/finance/category.rb:404` (delete/merge category) | `update_all(category:, updated_at:)`, `rules.delete_all`, `budget.update_columns`, receipts and recurring templates `update_all` | same tables as #8 | yes | yes (`:426`) | all |
| 10 | `app/services/finance/categorizer.rb:232` (`update_category`; callers `recategorize_uncategorized!` `:196`, `apply_rule_to_uncategorized`) | `update_all(category:, category_source: "rule", updated_at:)` (+ `tax_review`) | finance_transactions | yes | **no**; no audit event | all |
| 11 | `app/services/finance/ledger.rb:256` (`apply_ai_categories`, `:238`) | `update_all(category, category_source: "ai", category_model, updated_at)` | finance_transactions | yes | yes (`:277`) | all (audit event inserted explicitly, `:276`) |
| 12 | `app/services/finance/ledger.rb:257,260,306` | `ClassificationOutcome` `update_all` / `insert_all!` | finance_classification_outcomes | n/a | covered by the enclosing touch | none |
| 13 | `app/services/finance/ledger.rb:146` (`delete`), `:167,171` (`restore`) | `update_columns(deleted_at:, updated_at:)` (soft delete / restore) | finance_transactions | yes | yes (`:156,175`) | validations, `after_commit` journal posting (not scheduled for trash/restore). ASSUMPTION: accounting reflects trash only after a reconcile |
| 14 | `app/services/finance/receipt_reconciler.rb:105,238,248,331,348` | `update_columns(superseded_by_id / original_amount / original_currency / reconciliation_status, updated_at:)` | finance_transactions | yes | yes (`:389` helper `touch`) in the confirm/undo flows. ASSUMPTION for `release_superseded`/`resupersede` called from `Ledger#delete/restore`: covered by Ledger's touch | validations, journal posting. Supersession changes which rows are `live` (changes totals) |
| 15 | `app/models/finance/transaction.rb:276-277` (`release_receipt_evidence`, `before_destroy`) | `update_all(superseded_by_id: nil, updated_at:)`, receipts `update_all(transaction_id: nil)` | finance_transactions, finance_receipts | yes | no | n/a (these are callback bodies) |
| 16 | `app/models/finance/receipt.rb:147` (`refresh_status!`) | `update_columns(status:, updated_at:)` | finance_receipts | yes | no | validations |
| 17 | `app/services/finance/settlements/recorder.rb:48,81,83,100,103,119,122,167,211,237,251,259` | `update_columns` / `update_all` on `settled_into_id`, `settled_*`, `bank_posting_status`, `settlement_status`, `reconciliation_status`; `Settlement.create!`, `SettlementAllocation.create!` | finance_transactions, finance_settlements, finance_settlement_allocations, finance_transaction_links | yes (explicit) except `:251,259` (ASSUMPTION: also sets it, line truncated in review; recheck) | not seen in this file; ASSUMPTION: the calling controller/ledger touches | validations, journal posting for the Transaction rows (Settlement itself includes `JournalSource`) |
| 18 | `app/services/finance/settlements/reconciler.rb:62-117`, `settlements/device_review.rb:155` | `update_columns` / `update_all` on `reconciliation_status`, link `status` | finance_transactions, finance_transaction_links | yes | not seen | validations, journal posting |
| 19 | `app/services/finance/financing/repayment_reconciliation.rb:73` | `Transaction.where(...).update_all(bank_posting_status, settlement_status, reconciliation_status ...)` | finance_transactions | line truncated in review; ASSUMPTION: sets `updated_at` | not seen | validations, journal posting |
| 20 | `app/services/finance/financing/repayment_recorder.rb:243,277,321` | `entry.update_columns(recurring_rule_id, recurring_on, updated_at:)` | finance_transactions | yes | covered by the `Ledger` calls in the same operation | validations |
| 21 | `app/models/finance/statement.rb:27-29` (`sync_transaction_account`, `after_update`) | `update_all(bank_account_id:, updated_at:)` on the statement's transactions, skipping rows with `user_locked_fields` containing `account` | finance_transactions | yes | the controller (`statements_controller.rb:88-89`) runs `BalanceSync.call` but no `@profile.touch` in `update`. Client API does not use this | validations, journal posting |
| 22 | `app/services/finance/data_deletion.rb:44-46` | `update_all(settled_into_id: nil)`, `update_all(reverses_transaction_id: nil)`, then `delete_all` of every model in `MODELS` (line 15-18) per user; `:48` `update_all("finance_categories_seeded_at = NULL, finance_knowledge_version = finance_knowledge_version + 1")` on users | ~60 finance_* tables, users | n/a (rows deleted) | n/a (profile deleted) | **all** model callbacks (`Transaction#before_destroy` receipt/settlement release, `Statement` dependent destroy). Order and FK `ON DELETE CASCADE` carry correctness |
| 23 | `app/services/official_account_sync/dataset.rb:82,85,110` | `record.update_columns(attributes.merge("updated_at" => ...))`, `insert_all!([attributes])`, `record.delete`, for the 18 tables in `catalog.rb:12-33` (profile, books, accounts, merchants, projects, tags, categories, merchant_rules, budgets, statements, recurring_rules, transactions, transaction_tags, links, customers, invoices, payments, receipts, matches) | those tables | update: yes; insert: DB default / `created_at` ASSUMPTION; delete: n/a | no touch seen in `dataset.rb` or `workflow.rb` | all model callbacks (documented in a comment at `dataset.rb:72-73`) |
| 24 | `app/services/demo_studio/personal_seed.rb:460` | `connection.exec_delete("DELETE FROM <table> WHERE user_id = ... AND id IN (...)")` (removal of sample data); inserts use model `create!` (`:167-215`) | finance tables for the demo target user | n/a | no | all (raw SQL) |
| 25 | `app/services/finance/amounts/migration.rb:32` (rake `finance:multi_currency:backfill`, `lib/tasks/finance_multi_currency.rake:8`) | `update_all("original_amount = amount, original_currency = source_currency")` | finance_transactions | **NO** | no | all |
| 26 | `app/models/finance/tag.rb:24-25` (merge) and `app/controllers/finance/dimensions_controller.rb:56-60` | `delete_all` / `update_all(tag_id:)` on TransactionTag; `Transaction.update_all(merchant_id/project_id/..., updated_at:)`; `Budget.update_all(project_id:)` | finance_transaction_tags, finance_transactions, finance_budgets, account_tags | transactions yes; join rows n/a | no | all |
| 27 | `app/services/finance/ledger.rb:119` | `entry.outgoing_links.where(link_type: "refund_of").destroy_all` | finance_transaction_links | n/a | covered (Ledger#update has no touch of its own, but `entry.save!` changes `updated_at`) | link destroy callbacks run (it is `destroy_all`) |
| 28 | `app/controllers/finance/accounts_controller.rb:127,129,130,146` | `update_columns(sort_order:)` | finance_bank_accounts | **NO** (cosmetic order only) | no | validations |
| 29 | `app/models/finance/account_category.rb:56-57,66-67`, `app/models/finance/user_institution.rb:34`, `app/controllers/finance/user_institutions_controller.rb:29`, `settings_controller.rb:147`, `client_api/v1/user_institutions_controller.rb:45` | `bank_accounts.update_all(account_category_id / user_institution_id ...)` | finance_bank_accounts | **NO** | no | validations, `JournalSource` (BankAccount includes it, `bank_account.rb:6`) |

Also hard deletes through `dependent:` that do not run callbacks (`delete_all`): `Transaction` -> `transaction_tags`, `outgoing_links`, `incoming_links` (`transaction.rb:21-23`); `BankAccount` -> `display_preferences`, `account_tags` (`bank_account.rb:20,25`); `Finance::Category`, `Merchant` etc. via `User has_many ... dependent: :delete_all` (`app/models/user.rb:46-56`).

Raw SQL (`exec_*`, `connection.execute`) against finance tables: only `demo_studio/personal_seed.rb:460` (`exec_delete`) and `lib/tasks/billie_official_accounts.rake:110,170` (`exec_query`; VERIFIED present, content not read for finance tables, ASSUMPTION: reads). `connection.execute` elsewhere is advisory locks only (`personal_seed.rb:367`, `billie_command/rule.rb:29`, `ai/credential_registry.rb:36`, `billie_credits/policy_store.rb:55`). `finance/fx/store.rb:37,41` uses `State.upsert` and `Sheet.insert_all` (FX rate snapshots). No `db/` seed or rake writes financial rows except the demo/official-sync tasks above.

---

## 2. Existing change-detection signals (what the app already reads)

All VERIFIED.

- **`finance_profiles.updated_at` as a per-user "something changed" stamp.** Written by `Profile.where(user_id:).touch_all` at: `Ledger#touch` (`ledger.rb:683-686`, called from `delete :156`, `restore :175`, `batch :225`, `apply_ai_categories :277`, `undo_batch :310`, `create_single :456`, `create_transfer :485`, `create_adjustment :517`, and in bulk at `flush_bulk! :715`), `TagRuleApplier` (`:43`), `ReceiptReconciler#touch` (`:389`), `Category` (`:133,253,283,342,383,426,478`), `categories_controller.rb:158`, SmartCommand `write_handlers.rb:62`, `account_handlers.rb:282,313`, client API `destroy_statement` (`client_api/v1/finance_controller.rb:167`), and `@profile.touch` in `statements_controller.rb:46,64,164,174` and `statement_drafts_controller.rb:27`.
- **Paths that change money figures but do NOT touch the profile** (VERIFIED by reading the method): `Ledger#update` (`ledger.rb:98`; it relies on `entry.save!` changing `finance_transactions.updated_at`), `Ledger#purge` (`:180`; hard delete, no touch, no `updated_at` change; the row simply disappears), `Categorizer.update_category` (`:225-233`), `StatementImporter#call` when run from the client API upload (`client_api/v1/finance_controller.rb:69`; no `@profile.touch`, no `finish_import!`; it calls `BalanceSync.call` at `:113`), `Statement#sync_transaction_account` (`statement.rb:27`), `Settlements::Recorder` (touch not seen in this file), account create/update/archive/destroy/adjust in `accounts_controller.rb` (no touch seen; `adjust` goes through `Ledger#create` which does touch), `profiles_controller.rb:16,32` (balance/currency edits).
- **Insight staleness:** `Finance::BaseController#finance_data_changed_at` = max(`finance_transactions.updated_at`, `finance_statements.updated_at`, `profile.updated_at`) (`app/controllers/finance/base_controller.rb:201-205`). It does not see hard deletes (purge, statement destroy without a profile touch) except via the profile touch.
- **Client sync fingerprint:** `GET /client_api/v1/finance` returns `version = SHA256(counts and max(updated_at) of statements, transactions, merchant_rules, categories, merchants, projects, tags, tag_rules, plus profile currency and profile.updated_at, plus constants and `finance_knowledge_version`)` (`client_api/v1/finance_controller.rb:19-47`). Counts catch deletes; max(`updated_at`) misses #6, #25, #28, #29 above for fields not covered by counts.
- **`users.finance_knowledge_version`:** incremented by `Finance::Knowledge#append` (`knowledge.rb:191`, `user.increment!`) and by `DataDeletion` (`:48`). Counts learned-category-rule changes only, not ledger rows.
- **Balances:** per-account balance is computed on read (`BankAccount#balance`, `app/models/finance/bank_account.rb:178-185`, sums `transactions.live`); the only stored balance is `finance_profiles.current_balance` / `balance_source` / `balance_as_of`, written by `BalanceSync.apply!` (`balance_sync.rb:44-52`), skipped when `balance_source == "manual"`. `BalanceSync.call` is invoked from `StatementImporter.finish_import!` (`statement_importer.rb:74-76`), `statements_controller.rb:63,89`, the client API (`:113,166`), `profiles_controller.rb:33`, and every Finance page load (`base_controller.rb:185`, VERIFIED).
- **Cached derived data:** Prophet forecasts in `Rails.cache`, key `["finance/prophet/v2", user.id, fx key, today, *stamp]` (`cash_flow_forecast.rb:455`), 12 h TTL (`prophet_projector.rb:33`); `DataDeletion.clear_cached_forecasts` clears prefix `finance/prophet/v1/<user_id>/` (`data_deletion.rb:60-62`; note the key written is `v2`, the cleared prefix is `v1`: possible mismatch, ASSUMPTION it is intentional or a bug, not verified).

---

## 3. Transactions (`finance_transactions`, model `Finance::Transaction`)

Callbacks on the model (VERIFIED `transaction.rb`): `before_validation :fill_original_description` (on create), `:default_lifecycle` (on create), `:follow_unsettled_original` (on update), `:keep_kind_with_category`; `before_destroy :release_receipt_evidence`; `before_destroy { Settlements::Recorder.release_for_removal!(self) }`; `after_destroy :refresh_released_receipts`; `after_commit :schedule_accounting_post` (via `JournalSource`). There is no `after_save`. Standing tag rules are applied explicitly by `Ledger` (`ledger.rb:90` in `create`, `:134` in `update`, `:714` in bulk), not by a model callback.

Concurrency control used by `Ledger`: `User.find(id).with_lock` (row lock on `users`), `ledger.rb:341-343`; `#bulk` holds it once (`:44`). There is no `Finance::Lock` class.

### 3.1 Create
- **Manual entry** (`POST /app/finance/entries`, `entries_controller.rb:34` -> `Ledger#create` `ledger.rb:69`): VERIFIED. One transaction under the user lock; writes entry (or two transfer legs + `TransactionLink`), `finance_audit_events` via `Ledger#audit` (`:676`), then `touch`. Single create is NOT `insert_all`; each save runs model callbacks. Adjustment entries via `create_adjustment` (`:506`).
- **Recurring post** (`Finance::RecurringPoster`, `recurring_poster.rb:12,61`): calls `Ledger#create(..., actor: "recurring", origin: "recurring")`, then `rule.update_columns(next_on:, updated_at:)` (`:72`; `finance_recurring_rules`). Entry point from controller: `recurring_rules_controller.rb:124` (`update_columns(next_on:)`). Draft claim "no dedicated recurring job" confirmed: no job class; trigger is a controller action and the rake/service. ASSUMPTION: where `RecurringPoster` is invoked on a schedule (not found).
- **Statement import** (CSV/XLSX, PDF draft, batch, device upload, demo library): see section 5. Bulk `insert_all!` (section 1 #1); **no audit events**, VERIFIED (`import_plan.rb`, `statement_importer.rb`, `statements_controller.rb` contain no `AuditEvent`).
- **Receipt to entry** (`POST /app/finance/receipts/:id/record`, route `config/routes.rb:71`, `receipts_controller.rb:81` -> `ReceiptReconciler#record!` `receipt_reconciler.rb:141`): creates the entry through `Ledger.new(@user).create` (`:149`), then `receipt.update!(entry: ...)` (`:156`). VERIFIED.
- **Settlement recording** (`Settlements::Recorder`): creates `finance_settlements` and `finance_settlement_allocations` and updates `finance_transactions` (section 1 #17). Entry points: client API `POST /client_api/v1/finance/settlements` (`config/routes/finance_settlements.rb:6` -> `settlements_controller.rb`, `Settlements::DeviceReview`), `Settlements::Reconciler#after_import` from `ImportPlan#insert!` (`import_plan.rb:88-92`). VERIFIED existence; per-field writes see Recorder lines in section 1.
- **Balance adjustment** (`POST /app/finance/accounts/:id/adjust`, `accounts_controller.rb:155` -> `Ledger#adjust_balance` `ledger.rb:316`): either `account.update!(opening_balance, opening_balance_on, balance_pending: false, balance_snapshot: true)` plus an `AuditEvent` (when the account balance is pending or on the snapshot date), or a `kind: "adjustment"` entry through `create`. VERIFIED (`:322-328`).
- **Loan repayment** (`Financing::RepaymentRecorder`, `repayment_recorder.rb:99,131,139,179,195,199,219,236-243,263,270`): creates/updates/deletes/restores entries through `Ledger` inside `User.find(...).with_lock`. Device route `POST /client_api/v1/finance/loan-allocations` (`config/routes/finance_loan_allocations.rb:12`, `Financing::DeviceAllocations`). **ADDED**.
- **Recurring match linking** (`Finance::RecurringMatcher`, `recurring_matcher.rb:70-131`; `POST /client_api/v1/finance/recurring-matches`, `config/routes/finance_settlements.rb:4`): `primary.update!(recurring_rule_id:, recurring_on:)`, `RecurringMatchMember.create!`, `transaction.update!(recurring_rule_id: nil, ...)`, `members.delete_all`. **ADDED**.
- **Transfer review** (`Finance::TransferReview`, `transfer_review.rb:40-50`): `Ledger#update(row, kind:)` on both legs and `TransactionLink` `find_or_initialize_by`/`update!`. **ADDED**.
- **Smart Command / Billie Command writes** (`Finance::SmartCommand::WriteHandlers` `write_handlers.rb:93,118,155` -> `row.update!`, `record.destroy!` for transactions/categories; `AccountHandlers` `account_handlers.rb:221,276,305,309,359-361,390`): `Ledger#adjust_balance`, `Ledger#delete`, `account.update!`, `account.destroy!`. Routes: `finance/commands_controller.rb:41` (web), `client_api/v1/commands_controller.rb`. **ADDED**. ASSUMPTION: whether `write_handlers.rb:93` updates a Transaction vs another model was not distinguished.
- **Demo data**: `DemoStudio::LibraryImporter` uses `StatementImporter` with a batch (`library_importer.rb:277`) and `Ledger#bulk` (`:291-292`); `Finance::DemoAccount` creates a guest user and uses `Ledger` (`demo_account.rb:26,49,62`); `DemoStudio::PersonalSeed` writes accounts, receivables, recurring bills, budgets, fixed assets (`personal_seed.rb:158-215`) and can remove them (`:460`). **ADDED**.

### 3.2 Modify
- **Manual or imported edit** (`PATCH /app/finance/transactions/:id`, `transactions_controller.rb:84`; also `entries_controller.rb:49`, `reviews_controller.rb:17`): `Ledger#update` (`ledger.rb:98-139`): row lock `entry.lock!`; manual entries edit all fields, imported entries only `DISPLAY_FIELDS` (`:23`); `entry.save!`; knowledge/classification side effects; audit event; tags applied. No profile touch (section 2). The draft's claim "`Knowledge.invalidate_evidence` on amount/date change" is VERIFIED (`:121`).
- **Batch change** (`POST /app/finance/transactions/batch`, `transactions_controller.rb:96` -> `Ledger#batch` `ledger.rb:193`): max 500 ids; per-entry `entry.save!` (callbacks run), audit with `batch_id`, then one `touch`. Actions: category, project, merchant, tag, delete. VERIFIED.
- **AI category apply** (`Ledger#apply_ai_categories`, `:238`; `update_all`, section 1 #11) and **undo** (`Ledger#undo_batch`, `:283`; `entry.save!(validate: false)` at `:304`, `UndoBatch` via `POST /app/finance/activity/:batch_id/undo`, `audit_events_controller.rb`). VERIFIED.
- **Rule-based recategorization** (`Categorizer.recategorize_uncategorized!`, `categorizer.rb:196`): section 1 #10; no audit event, no profile touch. The draft said "Grouped batch audit if changes made": **false**.
- **Category rename / merge / delete** rewrites transaction category text: section 1 #8, #9.
- **Statement account reassignment**: `statements_controller.rb:70-95` `statement.update!(bank_account:)` -> `Statement#sync_transaction_account` (section 1 #21).
- **Receipt supersession** (confirm/undo/resupersede): section 1 #14. The draft said receipt match confirm sets `superseded_by_id` on "the original receipt entry": VERIFIED (`receipt_reconciler.rb:331`).
- **Duplicate flagging**: `ImportPlan#insert!` creates `TransactionLink` rows with `link_type: "duplicate_of"`, `status: "suggested"` (`import_plan.rb:81-83`). The draft said `DuplicateDetector` updates `reconciliation_status` on transactions: not found; detector class exists (`app/services/finance/duplicate_detector.rb`) but its writes are not in it (ASSUMPTION it only classifies). Review/confirm of those links: `reviews_controller.rb:30-34` (`ledger.delete(link.from_transaction)` then `link.update!(status: "confirmed")`). **ADDED**.
- The draft cited "packages/finance-core/src/ledger/dedupe.ts called by Rails via JSON schema match": not verified; Rails dedupe is `ImportPlan` + `DuplicateDetector` (Ruby). Removed.

### 3.3 Delete
- **Soft delete (trash)**: `DELETE /app/finance/entries/:id` (`entries_controller.rb:59`) -> `Ledger#delete` (`ledger.rb:141`): `update_columns(deleted_at:, updated_at:)` on both transfer legs, settlement release, `Knowledge.invalidate_evidence`, audit event, receipt release/refresh, then touch. VERIFIED.
- **Restore**: **`PATCH`** `/app/finance/entries/:id/restore` (routes `config/routes.rb:112`; draft said POST) -> `Ledger#restore` (`ledger.rb:160`). VERIFIED.
- **Purge**: **`DELETE /app/finance/entries/:id/purge`** (routes `config/routes.rb:113`; draft said `?purge`) -> `Ledger#purge` (`ledger.rb:180`): only manual entries in the trash (`:184-185`); `audit("purge")` then `item.destroy!` (runs `before_destroy`/`after_destroy`; join rows `delete_all`). **No profile touch.** VERIFIED.
- **Statement deletion**: `DELETE /app/finance/statements/:id` (`statements_controller.rb:60`): `statement.destroy!` (cascades `dependent: :destroy` to every transaction, running each row's destroy callbacks, `statement.rb:14`), `BalanceSync.call`, `@profile.touch`. **Statements have no `deleted_at` column** (`db/schema.rb:2475-2492`); the draft's "only soft-deleted statements" was false. No audit event. Client API equivalent: `destroy_statement` (`client_api/v1/finance_controller.rb:163`). VERIFIED.
- **Whole-database delete**: `Finance::DataDeletion` (section 1 #22); callers: `client_api/v1/finance_controller.rb:61` (`destroy_all`, requires `confirm=delete`), `AccountDeletion` (`app/services/account_deletion.rb:49`), `Finance::DemoAccount` (`demo_account.rb:93`), the Settings "delete my data" flow (ASSUMPTION: via `financial_data_controller.rb` or settings; not traced). **ADDED**.
- **Recurring rule deletion**: `recurring_rules_controller.rb:97` `@rule.destroy!`. **ADDED**.
- **Demo guest cleanup**: `rake billie_demo:cleanup` -> `Finance::DemoAccount.cleanup!` (`lib/tasks/billie_demo.rake:6`). **ADDED**.

---

## 4. Accounts (`finance_bank_accounts`, model `Finance::BankAccount`)

Model includes `JournalSource` (`bank_account.rb:6`); `dependent:` rules at `bank_account.rb:14-27` (`transactions` is `restrict_with_error`).

| Operation | Route / entry | Code | Notes |
|---|---|---|---|
| Create (manual) | `POST /app/finance/accounts` | `accounts_controller.rb:38-56`: `@account.save`, `sync_tags`, `sync_crypto_holdings`, `audit!("create")`, `save_currency_display` | audit written. No profile touch. VERIFIED |
| Create (reviewed capture / Smart Command) | `Finance::AccountCapture` | `account_capture.rb:46-91` (save under `@user.with_lock`, `finance_command_executions.create!`, undo `account.destroy!`), `:211-217` credit facility, payment instrument, `AccountCurrencyLedger.ensure!` | **ADDED** |
| Create (statement identity) | `BankAccount.resolve(user:, identity:)` from `StatementImporter#import!` (`statement_importer.rb:~150`) and client API `upload_account` (`client_api/v1/finance_controller.rb:151-160`, also `account.update!(account_type:)`) | VERIFIED call sites; method body in `bank_account.rb` not read in detail |
| Create (demo / seed) | `DemoAccount`, `DemoStudio::LibraryImporter` (`:224`), `PersonalSeed` (`:180`) | **ADDED** |
| Update | `PATCH /app/finance/accounts/:id` | `accounts_controller.rb:65-92` `@account.update`, category auto-assignment, tags, crypto holdings, audit | VERIFIED |
| Rename | `bank_accounts_controller.rb:8` `account.update(custom_name:)` | no audit seen |
| Archive / unarchive | **`PATCH`** `/accounts/:id/archive`, `/unarchive` (routes `config/routes.rb:101-102`; draft said POST) | `accounts_controller.rb:106-115` `update!(archived_at:)` | no audit seen in the controller (draft claimed an audit: ASSUMPTION false) |
| Reorder / move | **`PATCH`** `/accounts/reorder`, `/accounts/:id/move` | `accounts_controller.rb:121-146` `update_columns(sort_order:)` | bypass #28 |
| Currency display preference | `PATCH /accounts/:id/currency_display` | `accounts_controller.rb:96-104`, `save_currency_display :199` -> `finance_account_display_preferences` | VERIFIED existence |
| Balance adjust | `POST /accounts/:id/adjust` | section 3.1 | VERIFIED |
| Delete | `DELETE /app/finance/accounts/:id` | `accounts_controller.rb:168-190`: refuses when any transaction, statement or receipt references it; `@account.destroy!` + audit in one DB transaction; `InvalidForeignKey` rescued | Cascades `currency_ledgers`, `payment_instruments`, `crypto_holdings` (`destroy`), `display_preferences`, `account_tags` (`delete_all`). Statements and statement drafts are `nullify` but the guard blocks accounts with statements |
| Account tags / categories / institutions | `client_api/v1/account_tags_controller.rb:27,35`, `account_categories_controller.rb:30`, `user_institutions_controller.rb:45`; web `finance/account_tags_controller`, `account_categories_controller`, `user_institutions_controller.rb:29`, `settings_controller.rb:132,147,148` | **ADDED**; bulk `update_all` rows are in section 1 #29 |
| Multi-currency subledgers | `AccountCurrencyLedger.ensure!` (`account_currency_ledger.rb:19`) called from `account_capture.rb:210,215`, `accounting/chart_of_accounts.rb:38`, and `Amounts::Migration` (`amounts/migration.rb:20-30`) | Draft claim "INSERT on first transaction in new currency" is ASSUMPTION; verified creators are the three above and `Settlements::Recorder` (`recorder.rb:48,167` reference a ledger) |
| Opening balance | creation / edit forms, `adjust_balance` | VERIFIED |

**Balances:** see section 2. The draft's "No direct UPDATE - balances are derived" was false for the profile balance (`balance_sync.rb:44-52`) and true for per-account balances (`bank_account.rb:178`). `finance_profiles` balance can also be edited manually (`profiles_controller.rb:16`) and reset (`:32`).

---

## 5. Statements and imports (`finance_statements`, `finance_statement_drafts`)

- **CSV/XLSX import** (`POST /app/finance/statements`, `statements_controller.rb:17-56`): `StatementImporter.new(...).call` (`statement_importer.rb:85`). Inside `User#with_lock` (`:136`, or the batch lock): `Profile.find_or_create_by!`, duplicate-file check by `sha256`, `BankAccount.resolve`, `ImportPlan.new`, `Statement.create!` (`:162`), `plan.insert!` (bulk insert, section 1 #1; also `TransactionLink` `create!`, `ReceiptReconciler#after_import`, `Settlements::Reconciler#after_import`, `Ai::UsageMeter.record_s0!`), `draft&.destroy!`. After commit: `finish_import!` (`:74-82`: `Categorizer.recategorize_uncategorized!`, `BalanceSync.call`, `TagRuleApplier.apply!`), a follow-up failure is logged and not raised (`:190-198`). The controller then `@profile.touch` (`statements_controller.rb:46`). Limits (2 MB, 5000 rows, 25 s) from the draft are ASSUMPTION; only `StatementImporter::MAX_BYTES` was seen referenced (`statements_controller.rb:33`).
- **PDF import**: `PdfStatementExtractor` creates a `StatementDraft` (`pdf_statement_extractor.rb`; expired-draft cleanup `delete_all` at `:108`); confirm via `POST /app/finance/statement_drafts/:id/confirm` (route `config/routes.rb:63`; draft said `/import`), `statement_drafts_controller.rb`, `DraftImport#call` -> `StatementImporter` (`draft_import.rb:23-27`), then `@profile.touch` (`statement_drafts_controller.rb:27`). Browser-OCR path: `statements_controller.rb:17-26` (`PdfStatementExtractor.new(...)`). Automatic accept: `import_pdf_automatically` (`statements_controller.rb:172-175`). `DraftImport` writes `LearningScope` events (`draft_import.rb:55-56`). The draft's "UPDATE imported_at" on the draft is false: the draft is destroyed (`statement_importer.rb`, `draft&.destroy!`).
- **Batch import** (`Finance::BatchStatementImport`, `batch_statement_import.rb:59,87`: `Statement.transaction { importer.call }` per file; `Finance::ImportBatch` holds the lock, profiles per currency (`import_batch.rb:46`), runs `finish_import!` once). `ReviewedStatementImport` (`reviewed_statement_import.rb:11`) runs the batch inside `User#with_lock` and **rolls back** (`raise ActiveRecord::Rollback`) when no confirmation token is given (preview mode). VERIFIED.
- **Device upload** (`POST /client_api/v1/finance/statements`, `client_api/v1/finance_controller.rb:69-114`): see section 9.
- **Account assignment** and **deletion**: section 3 (#21) and 3.3.
- **StatementPostJob**: `Finance::Statement#after_create_commit` (`statement.rb:4-10`) enqueues `StatementPostJob.perform_later(book.id, id)` **only when** the user has a default non-archived business `Book`. The job iterates the statement's transactions and calls `Accounting::AutomaticPosting#refresh` (`statement_post_job.rb:3-13`). The job's own header comment states that imports "do not fire individual Transaction callbacks". Both claims in the draft are VERIFIED. Active Job adapter is `:inline` in development and test (`config/environments/development.rb:123`, `test.rb:78`); production adapter is not set in `config/environments/production.rb` (commented line `:53`); Sidekiq config exists (`config/sidekiq.yml`, queues `critical, default, mailers, low, action_mailbox_routing`; there is no `finance` queue), ASSUMPTION about which adapter production runs.
- **Statement drafts**: also deleted by `statement_drafts_controller.rb:10,38`, `base_controller.rb:197` and `statements_controller.rb:39` sweeps (`delete_all`, expired). **ADDED**.

---

## 6. Receipts and OCR

- **Ingestion** (`POST /app/finance/receipts`, `receipts_controller.rb:17`; client `POST /client_api/v1/finance/receipts` `config/routes.rb:337` -> `client_api/v1/receipts_controller.rb:26`): `Finance::ReceiptIngestion.call` (`receipt_ingestion.rb:25,43`): under `User#with_lock` (`:56`) `Receipt.new` + file attach + `receipt.save!` (`:60-67`), then `ReceiptReconciler#process` (`:70`) which suggests/confirms matches. Dedupe by file hash (`:49,86`). VERIFIED. Other callers of the capture path (capture tokens, iOS Shortcuts): `Finance::CaptureToken` (`capture_token.rb:37` `update_column(:last_used_at)`). **ADDED**.
- **Local OCR** (`Finance::LocalOcr`, `app/services/finance/local_ocr.rb`): ASSUMPTION it only extracts text; no finance write was searched for in that file beyond the grep hit for writer methods (it was flagged by the writer grep, so it does contain an AR write; not read).
- **Receipt edit** (`PATCH /app/finance/receipts/:id`, `receipts_controller.rb:64` -> `ReceiptReconciler#update_fields` `:212-232`): `receipt.save!`, and `Ledger.new(@user).update(entry, ...)` for the linked entry (`:228`), `receipt.matches.suggested.delete_all`. VERIFIED.
- **Actions**: `record` `:141`, `dismiss` `:188` (`delete_all` of suggested matches, `update!(status: "dismissed")`), `reopen` `:200`, `mark_duplicate` `:177`, `not_duplicate` `:165`, `link` `:126` (`link_manually`), `decide` -> `confirm` `:61`, `reject` `:81`, `undo` `:95`, `reconsider` `:115`. Route for match decisions: `PATCH /app/finance/receipts/matches/:match_id/:decision` (`config/routes.rb:80`). Receipt statuses: `needs_review possible_duplicate duplicate pending_bank_match cash matched dismissed` (`receipt.rb:16`); the draft's status list (`open/confirmed/recorded`) was wrong.
- **Matching writes**: `suggest!` `:299` (`match.save!`), `link!` `:316` (confirm matches, supersede entries, `carry_original` `:343` / `carry_category` `:352` via `Ledger#update`), `after_import(transaction_ids)` `:50` (called from `ImportPlan#insert!`). Matches are removed with `delete_all` (bypass: no callbacks, `receipt_reconciler.rb:34,193,230,312,326`). VERIFIED.
- **Document-intelligence package** (`packages/finance-core/src/docintel`, Stage H1): per the repo history it is "not exported from the package index and not called by any product flow", so it writes nothing. Not read in this review: ASSUMPTION taken from the commit message of 06927d90.

---

## 7. FX, market data, multi-currency

- **FX snapshots:** `Finance::Fx::Synchronizer#sync` / `#sync_with_history` write via `Finance::Fx::Store#save` -> `Sheet.insert_all` (`fx/store.rb:40-41`), state upsert `:37`, under `store.with_lock` (`synchronizer.rb:20,35`). Entry points: rake `finance:fx_sync_batch`, `finance:fx_sync` (`lib/tasks/finance_fx.rake:3,10`), followed by `Finance::PendingAccountingPost.retry_available`. The draft's "no FX backend / no exchange rates applied" was false. **CORRECTED**.
- **Market prices:** `Finance::MarketData::Store` (`market_data/store.rb:49` `record.update!`), `MarketData::Synchronizer`. Table `finance_market_prices` ASSUMPTION from model name; `MarketPrice` model not re-read.
- **Per-transaction FX fields:** `source_currency` (`attr_readonly`, `transaction.rb:41`), `original_amount`/`original_currency` (set by `ReceiptReconciler#carry_original` `:348` and backfilled by `Amounts::Migration`, bypass #25), `settlement_fx`, `confirmed_fx` (settlement flows, section 3.1). Settlement allocations/records: `Settlements::Recorder` (section 1 #17).
- **FX display preferences:** `Finance::Fx::Preferences#update!` (`client_api/v1/accounts_controller.rb:14`) and `AccountDisplayPreference`.
- **Multi-currency rake:** `finance:multi_currency:backfill` (`Amounts::Migration.backfill!`), `:verify`, `:reconcile_book` (`lib/tasks/finance_multi_currency.rake:5,15,27`).

---

## 8. Jobs, scheduled and rake tasks (finance tables only)

Jobs in `app/jobs/finance/` (VERIFIED, all five exist):
- `StatementPostJob` (`perform(book_id, statement_id)`): journal posting per transaction of a statement.
- `AccountingPostJob` (`perform(book_id, targets)`): enqueued by `JournalSource#schedule_accounting_post` (`journal_source.rb:24`) for Transaction, BankAccount, Settlement, TransactionLink, ReceivableInvoice, ReceivablePayment commits. Retries on `Deadlocked`. **The draft said "Admin/batch operations": false.**
- `ReconcileBookJob`: enqueued by `Book` (`book.rb:16`, when a book becomes the default business book) and runnable by rake `finance:multi_currency:reconcile_book`.
- `BudgetMaintenanceJob` (queue `low`): budget lifecycle transitions, `finance_budget_periods` rows, notifications; per its header "no transaction, balance or plan amount changes". Run by rake `finance:budget_maintenance` (`lib/tasks/finance_budget_maintenance.rake:4`); no in-app scheduler found.
- `FixedAssetValuationRefreshJob` -> `FixedAssets::ValuationReview.run_due!`; header says it makes no outside requests and only updates review dates (`valuation_review.rb:75,93` `update_columns(valuation_next_review_on:)`). The draft said it "INSERTs new valuation from market data": false. Rake `fixed_assets:valuation_reviews`.
- Other jobs: `FinanceKnowledgeJob` (`app/jobs/finance_knowledge_job.rb`, enqueued by `knowledge.rb:151`), `DemoStudioGenerateJob`.

Rake tasks that write finance data (VERIFIED existence of task files; write details only where stated): `finance:receivables_sweep` (`Receivables::Snapshotter.sweep!` creates `ReceivablePredictionSnapshot`, `Reconciler.sweep!`, `ReceivableInvoice.sweep_missed_promises!`), `finance:multi_currency:*`, `finance:fx_*`, `finance:forecast_outcomes_sweep` (`ForecastReconciliation.run`), `finance:knowledge_maintenance` (`LearningOrchestrator.tick_report`; `learning_orchestrator.rb:53,297` write run/queue state), `finance:scheduled_reviews`, `finance:insight_outcomes_sweep`, `billie:privacy:cleanup` (`PrivacyRetention.call`, `privacy_retention.rb:20-23` nulls/deletes AI usage references and rows), `billie_demo:cleanup`, `demo_studio:*` (`demo_studio_imports.rake`, `demo_studio_library.rake`, `demo_studio_personal_seed.rake`), `billie_official_accounts` (`lib/tasks/billie_official_accounts.rake:162,196,199-200`: account maintenance on `users`, capture tokens, OAuth tokens; `:110,170` `exec_query`), `billie:local_databases:consolidate` (`billie_local_databases.rake:10`; `LocalDatabaseConsolidation` only changes `finance_local_database_reports` / `finance_local_devices` metadata, not money). The draft's task names `finance:fx_management`, `finance:knowledge` etc. were paraphrases; use the names above.

---

## 9. What client apps push into Rails finance tables (`client_api/v1`)

Routes: `config/routes.rb:296-338`, `config/routes/finance_settlements.rb`, `config/routes/finance_loan_allocations.rb`. All scoped to `current_user`. VERIFIED by reading `finance_controller.rb`; other controllers by grep only.

| Endpoint | Controller:line | Writes |
|---|---|---|
| `POST /client_api/v1/finance/statements` | `finance_controller.rb:69` (`create_statement`) | In `current_user.with_lock`: `Profile.find_or_create_by!`, `Category.ensure_for!` and `ensure_upload_category` (creates categories, `:329`), `ImportPlan#insert!` (bulk insert, `origin: "upload"`, `category_source: "file"`), `Statement.create!`, `BankAccount.resolve` (+`update!(account_type:)`); then `BalanceSync.call` (`:113`). No `finish_import!`, no tag rules, no `@profile.touch`. Max 50,000 rows (`:6`). Duplicate by sha256 returns `created: false` |
| `DELETE /client_api/v1/finance/statements/:id` | `:163` | `statement.destroy!`, `BalanceSync.call`, profile touch |
| `DELETE /client_api/v1/finance` (confirm=delete) | `:61` | `Finance::DataDeletion.call` |
| `PATCH /client_api/v1/finance` | `:50` | `users.cloud_database_name` |
| `POST /client_api/v1/finance/categorize` | `:241` | calls `AiCategorizer.suggest_with_proposals` (writes a user cooldown stamp via `claim_run!`, `ai_categorizer.rb:194`, and category proposals `:301`). Does not write transactions. ASSUMPTION |
| `POST /client_api/v1/finance/receipts` | `receipts_controller.rb:26` | `ReceiptIngestion` (section 6) |
| `POST /client_api/v1/finance/settlements` | `settlements_controller.rb` -> `Settlements::DeviceReview` | settlement allocations and transaction fields (section 1 #17-18) |
| `POST /client_api/v1/finance/loan-allocations` | `loan_allocations_controller.rb` -> `Financing::DeviceAllocations` -> `RepaymentRecorder` | ledger entries (section 3.1) |
| `POST /client_api/v1/finance/recurring-matches` | `recurring_matches_controller.rb:10,32` | section 3.1 |
| Receivables | `receivable_invoices_controller.rb`, `receivable_match_candidates_controller.rb`, `receivable_prediction_feedbacks_controller.rb` | invoices/payments/feedback; `ledger_transaction_id` link param at `receivable_invoices_controller.rb:21` |
| Account metadata | `account_tags`, `account_categories`, `user_institutions`, `accounts` (FX prefs) | section 4 |
| `PUT/DELETE /client_api/v1/devices/:device_id/databases/:database_id`, `DELETE /devices/:id` | `local_databases_controller.rb` -> `LocalDatabaseReport` / `LocalDevice` | metadata only ("never financial content", comment in `routes.rb:316`); `local_database_report.rb:60,76,100,118` use `update_columns`/`update_all`/`delete_all` on those metadata tables |
| `GET` endpoints | `show`, `statements`, `transactions`, `rules`, `categories` | read-only; `show` computes the change fingerprint (section 2) |

There is no generic row-level sync endpoint: the apps push whole statements, receipts, settlement/allocation decisions and recurring matches, not edits to individual ledger rows. (VERIFIED by the route list; ASSUMPTION about what the Tauri client does locally, source not read.)

---

## 10. Other financial-record writers (not the transaction ledger) ADDED

Listed for completeness; each was found by grep and exists; internals not traced unless stated.
- Budgets: `Finance::BudgetActions` (`budget_actions.rb`, `create :64`, `update :116`, `:166 update_all`), `budgets_controller.rb:54,108`, `BudgetLifecycle`, `BudgetHistory`, `BudgetRollover`, `BudgetNotifications`, `BudgetDrafts`, templates; `BudgetMaintenanceJob`.
- Fixed assets: `fixed_asset_records_controller.rb:27,69,117,130-137,153,173-175,189,208,229-230`, `Finance::FixedAssets::*` (`valuation_review.rb`, `financing_choice.rb`, `display_options.rb:43`), `FixedAssetValuation` `after_commit :reschedule_review` (`fixed_asset_valuation.rb:47`).
- Receivables: `receivable_invoices_controller.rb:138-139`, `ReceivableInvoice` (`receivable_invoice.rb:226 sweep_missed_promises!`, `:243 import_histories!`), `Receivables::Snapshotter`; `ReceivablePayment` includes `JournalSource`.
- Loans: `Financing::LoanServicing` (`loan_servicing.rb:115-219`), `LoanPayments` (`:79` updates a recurring rule template), `LoanRecurringSync` (`:86-90` creates recurring rules).
- Accounting journal: `Accounting::AutomaticPosting` (`automatic_posting.rb:23-27`, `PendingAccountingPost.delete_all`), `Accounting::Poster` (`poster.rb:314,359`), `ChartOfAccounts` (`chart_of_accounts.rb:38,59`).
- Profile / base currency / manual balance: `profiles_controller.rb:5,16,32`; `Finance::Profile` validation `currency_matches_existing_statements`.
- Institution connections (`finance_institution_connections`): `connections_controller.rb:47` creates a `pending` connection and a connection event, only when a provider is registered in `Finance::Connect::ProviderRegistry`. Only `connect/mock_provider.rb` exists; no sync job that imports transactions exists (VERIFIED by grep for `ConnectedAccount` callers: only the model). The draft's "Connected Account Sync (Future)" section described a non-existent path and was removed.
- Learning/insights/assistant tables (`finance_knowledge_revisions`, `finance_learning_*`, `finance_insights`, `finance_assistant_messages`, `finance_command_executions`): written by many services (e.g. `cloud_learning.rb:29`, `conversation_history.rb:39`, `message_rating.rb:36`). Not money; listed because `DataDeletion` deletes them.

---

## 11. Locking and transaction boundaries (VERIFIED)

- Per-user serialization is the `users` row lock: `User.find(id).with_lock` / `@user.with_lock` in `Ledger#locked` (`ledger.rb:341`), `StatementImporter` (`:182`), `ReceiptIngestion` (`:56`), `ReceiptReconciler#locked` (`:255`), `DataDeletion#call` (`:30`), `BalanceSync.call` (`:27`, only when a write is pending), `Financing::*`, `AccountCapture` (`:46,76`), `TransferReview` (`:40`), client API `create_statement` (`current_user.with_lock`, `:100ish`). Draft claims of "Finance::Lock / Redlock distributed lock" were false.
- Other locks: `Accounting::AutomaticPosting` locks the `Book` (`:23`), `Fx::Store#with_lock`, `RecurringMatcher` locks the rule (`:70,99,124`), advisory locks only in non-finance code and `PersonalSeed` (`:367`).
- `Ledger#bulk` takes the lock once and defers writes to `flush_bulk!`; a refused entry raises `Ledger::Invalid` at its own `create` call.
- `StatementImporter.finish_import!` runs after the import transaction commits; a failure is logged, not raised (`statement_importer.rb:190-198`), unless the caller holds an open joinable transaction (batch), in which case it is raised to roll back.

---

## 12. Constraints worth knowing (VERIFIED unless noted)

- Immutable columns: `Transaction.original_description`, `source_currency` (`attr_readonly`, `transaction.rb:41`). Amount range `(-10^13, 10^13)` (`:73`).
- Imported entries: only `Ledger::DISPLAY_FIELDS` editable (`ledger.rb:23`); `Ledger#purge` refuses imported rows (`:185`).
- `Finance::Statement`: unique `(user_id, sha256)` (`db/schema.rb:2489`), `transaction_count > 0` check (`:2491`), sha256 format check.
- Loan transfers require an explicit `loan_payment` mode: `allocated | principal_only | gross | restore` (`ledger.rb:333-339`).
- Refund integrity: `Ledger#validate_refund_integrity!` (`:614`).
- Totals read the `live` scope: `deleted_at IS NULL AND superseded_by_id IS NULL AND settled_into_id IS NULL` (`transaction.rb:54`). Any write that changes those three columns changes every total (bypass rows #13, #14, #17, #18).
- Account deletion / data deletion rely on FKs (`ON DELETE CASCADE`, per the comment at `data_deletion.rb:~12`); ASSUMPTION for which FKs exist beyond that comment.

---

## 13. Items from the draft that could not be confirmed and were dropped

- `finance_transactions.statement_id` "not null" for imports and "StatementImporter#import! bulk INSERT ... single ACID write": the bulk insert is in `ImportPlan`, in 500-row slices (`import_plan.rb:70`) inside the importer's transaction. Not "single statement".
- "`Categorizer` ... AI classification on import": the importer's `ImportPlan` calls a `categorizer` (`import_plan.rb:18`) for the initial category; AI categorization of leftovers is a separate user-triggered path (`ai_categorizer.rb`, `Ledger#apply_ai_categories`).
- Section on "Document Type Detection", "Local Device Audit", `Finance::LocalDatabaseAudit` writes: `LocalDatabaseAudit` exists (`app/models/finance/local_database_audit.rb`, `before_create` only) but its writer was not traced; treated as metadata.
- Performance numbers, size limits (10 files / 10 MB / 25 s batch), "24 h draft expiry", "ASSUMPTION" page-load balance sync: not confirmed in code.
