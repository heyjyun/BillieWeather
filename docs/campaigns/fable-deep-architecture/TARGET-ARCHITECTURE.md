# Target architecture, subsystem by subsystem (written 2026-12-10, HEAD `10176728`)

Written by `claude-b2962c5e-rep2` (Sonnet 5.5). The system as it runs today, with diagrams 1, 5 and 6, is in
[CURRENT-ARCHITECTURE.md](CURRENT-ARCHITECTURE.md). Tags used in every row:

| Tag | Meaning |
| --- | --- |
| EXISTING | at `468f69e1` |
| IMPLEMENTED `<sha>` | committed on local `main` today; not pushed, not deployed, not released |
| IN TREE | in the working tree, uncommitted, may change; **not on `main`** |
| DESIGNED (doc) | specified in the named document only |
| ASSUMED | not checked by this writer |

Design documents that open with "implemented on `main`" (`journal-consistency.md`, `financial-transfer-contract.md`,
`sync-contract.md`, `data-lifecycle.md` Rails side) describe IN TREE work. Treat the code state in the tables below as
authoritative over those status lines. Three of those documents are themselves untracked.

## Diagram 2: target overall architecture

Solid = IMPLEMENTED or EXISTING. Dashed = IN TREE or DESIGNED. Labels name the contract that governs each edge.

```mermaid
flowchart TB
  subgraph Clients["Clients"]
    UC["Universal Client\nTauri, browser, phone"]
    SQ[("SQLite book\nmanifest-driven, 0039")]
    UC --- SQ
  end
  subgraph Id["identity-api"]
    GF["Google flow: PKCE held by device\nIMPLEMENTED 75fd0e8d"]
    RG["Registration: client proof\nIMPLEMENTED 66285ae4"]
    AS["Signed assertion: iss pinned in Rails\nIMPLEMENTED 37ab112d"]
  end
  subgraph Rails["Rails"]
    RA["Reauthentication for irreversible actions\nIMPLEMENTED b40cd4a7"]
    LCY["Finance::Lifecycle + LedgerInvariants\nIMPLEMENTED 11c47e31"]
    OBX["Journal outbox, sweep, audit\nIN TREE"]
    TC["TransferContract v2\nIN TREE"]
    BUD["Budget references + restatements\nIN TREE"]
    CMD["Billie Command: origin, replay, deadline\nmigration IMPLEMENTED c0ebef3c, code IN TREE"]
    CRD["Billie Credits: metering, maintenance\nIMPLEMENTED 4f7195b9 336c0e21 48032c45"]
    DLM["Data lifecycle manifest Rails\nIN TREE"]
    CF["Change feed: sequence, epoch, tombstones\nDESIGNED sync-contract sec. 9"]
    VAL["Valuation contract\nDESIGNED, not written"]
  end
  PG[("PostgreSQL")]
  FC["billieforecast: gate, cache\nIMPLEMENTED 03be4dcc"]
  subgraph Prod["Local Production and standby"]
    FN["Default-deny write fence\nIMPLEMENTED cb16a715"]
    CO["Coordinator epoch + lease"]
    NEON[("Neon standby + write_fence")]
    PT["Ops patches 01 to 22 for the migration lead\nDESIGNED, not applied"]
  end
  UC --> GF --> AS --> RA
  UC --> RG
  UC -->|"sync, commands, transfer"| Rails
  Rails --> PG
  RA --> LCY --> PG
  LCY -.-> OBX -.-> PG
  TC -.-> LCY
  BUD -.-> PG
  CMD --> CRD
  CF -.->|"cursor carries write-fence epoch"| FN
  FN --> PG
  PG --> NEON
  CO --> FN
  PT -.-> CO
  Rails --> FC
  DLM -.-> PG
```

## Diagram 3: campaign architecture and agent organization (simple version)

The detailed organization, model assignments and registry are in `AGENT-ORGANIZATION.md` (written by another agent; not
checked here) and `AGENT-REGISTRY.json`, `FABLE-TASK-REGISTRY.json`.

```mermaid
flowchart TB
  OWN["Owner: decisions D1 to D15, pushes, releases"]
  LEAD["Lead claude-b2962c5e\nFable 5.2 at start, Opus 5.5 since ~13:00 CST"]
  OWN --> LEAD
  LEAD --> COORD["Coordination: registry, conflicts, dependency graph"]
  LEAD --> VER["Verification lead fdv: clean git archive exports"]
  LEAD --> WS["Workstreams WS01 to WS12\n12 Fable agents, paused 12:55 CST on usage limit"]
  WS --> PF["Pre-Fable sub-leads (Opus 5.5)\nWS01+WS04, WS03+WS05, WS08+WS12, others"]
  PF --> HELP["Helpers Sonnet / Haiku, reviewers Opus\nsuffix labels -x, -xr"]
  LEAD --> FREM["Fable-only remainder, F1..F9\nFABLE-HANDOFF.md, not launched"]
  VER --> PF
  OTH["Other Mac: migration lead claude-582ff47d, Task 01 claude-eeacfe1b\nread only for this campaign"]
  PF -.->|"patches/ws08, ws07, ws12, ws04-wip"| OTH
```

## 1. Identity and authentication (WS01, WS04)

| Aspect | Content |
| --- | --- |
| Existing weakness | EXISTING: Google flow finished by identity; verifier alone completed it (F1 variants 1 and 2: attacker-started flow yields an assertion for a linked account, or creates an account with the victim's Gmail and the attacker's password); `status` revealed email before binding; Rails accepted any non-empty `iss`. Email sign-up verified on a click, anywhere. Deletion needed only a live session plus the typed email |
| Target design | Google: client holds PKCE verifier and `state`; the callback relays the code to the consenting device; `POST /v1/google/flows/{id}/code` (verifier, state, code) is the only path to `verified`. Per platform: desktop loopback (RFC 8252 sec. 7.3), phone private-use scheme `billieweather://google/callback`, browser same-tab with an HttpOnly cookie. Registration: verified only by the client holding the secret together with the link token or the 8-digit code; `complete` is a separate step. Reauthentication: password, or Google confirmation bound to purpose and session (website) or a single-use purpose-bound assertion (apps) |
| Implemented | IMPLEMENTED `75fd0e8d` (Google binding end to end, identity migration `0008`), `37ab112d` (Rails issuer pin), `66285ae4` (registration proof, migration `0009`), `e6dd964e`, `42806550` (website and app), `e681a454` (columns), `b40cd4a7` (reauth), `f9408598` (refuse `TRUSTED_PROXY_HOPS` below 1), `52f89e97` (email_verifications is audit-only) |
| Components and interfaces | identity `google.py`, `registration.py`, `main.py`, `assertions.py`, `config.py`; Tauri `google_loopback.rs`; client `googleFlow.ts`, `registration.ts`, `Register.tsx`, `Login.tsx`; Rails `google_assertion.rb`, `recent_authentication.rb`, `GoogleReauthentication`, `AccountDeletion`. Docs: `google-sign-in-binding.md`, `email-verification.md`, `account-reauthentication.md` |
| Data and control flow | App: `POST /flows` with S256 challenge, delivery, loopback port or return URL; browser to Google; Google to identity callback which only forwards code to the device; device `POST /code` with verifier; identity marks `verified`, `complete`/`link`/`assertion` allowed only then; Rails verifies signature, pinned `iss`, optional `binding` claim |
| State | `identity.oauth_flows` (`delivery`, `loopback_port`, `return_to`, `browser_digest`, `code_redeemed_at`), registration rows (client proof digest), `users.password_chosen_at`, `user_sessions.reauth_purpose`, `reauth_verified_at` |
| DB relationships and transactions | identity and Rails share one database but separate schemas; identity writes `users` with SQL, so it must set `password_chosen_at` in the same statement as the password it stores (contract, tested). Reauth proof is spent by one conditional `UPDATE` |
| Concurrency | Registration status takes a row lock; proof is single-use by conditional update; rate limits per IP and per address (25 guesses an hour per address against 10^8, accepted residual PWA-220) |
| Failure recovery | Legacy polling flow off by default (`GOOGLE_LEGACY_POLLING_FLOW=false`): old builds get 426 and `google_available: false`; rollback is setting it true, which re-opens F1 |
| Security boundaries | A party with only the link token or only the secret cannot reach verified or complete; `/begin` requires the flow's `Origin`; loopback listener has a 3 s per-request deadline; app Google assertions are not yet purpose-bound for reauth (follow-up) |
| Cross-subsystem dependencies | Rails issuer equals identity `PUBLIC_URL` (Production `https://id.billieweather.com`; the Render fallback needs `BILLIE_IDENTITY_ASSERTION_ISSUERS`); WS08 patch 02 (identity rate-limit writes under the fence); WS10 account deletion data side |
| Backward compatibility | Installed Stable apps lose the Google button until a new build ships once Identity is released; password sign-in unaffected; old apps fail closed with 403 on irreversible actions |
| Migrations | identity `0008`, `0009` (additive, IMPLEMENTED); Rails `20261210040000` (additive, IMPLEMENTED); SQLite none |
| Remaining decisions | Owner: release timing (D2), O1 revoke platform OAuth rows (D4), O8 NULL means unknown (D9), PWA-017 durable job backend for security notices (Fable/owner, in WS08). WS01 says no Google Cloud change is needed (O3); OWNER-DECISIONS D3 still lists one: the documents disagree, WS01.md is the more recent. Not verified anywhere: real Google, real Tauri, phone device path, Windows. PWA-218 duplicated account-creation logic (optional) |

## 2. Journal consistency, dirty-source outbox (WS02)

| Aspect | Content |
| --- | --- |
| Existing weakness | EXISTING: posting from `after_commit` only; callback-free writes (`update_columns`, `update_all`, `insert_all`, `BulkInsert`, `delete_all`) left stale entries (trashed expenses in the P&L, superseded receipts posted twice); nothing durable between commit and post; no periodic re-check (PWA-012). Under `:inline`, a deadlock retry could raise out of the writer's request |
| Target design | Every write that can change a posting records a marker in the writer's own transaction; posting runs after commit from the markers and removes one only when journal and source agree; scheduled sweep drains leftovers; audit compares whole books with sources. `journal-consistency.md` |
| Implemented | IMPLEMENTED `43c23437` (API record only). **IN TREE, not committed**: migration `20261210020000_create_finance_journal_outbox.rb` (two tables: `finance_journal_dirty_sources`, `finance_journal_states`; not in `db/schema.rb`), `JournalSource`, `JournalDimension`, `Outbox`, `Consistency`, jobs, `lib/tasks/finance_accounting.rake`, tests `journal_write_paths`, `outbox`, `journal_guard`, `journal_consistency_property`, `journal_concurrency` |
| Components | `JournalSource` concern (overrides `update_columns`, `delete`, relation `update_all`, `delete_all`, `insert_all(!)`, `upsert_all`, `BulkInsert`), `Outbox.mark/mark_book/drain/sweep`, `Poster`, `Consistency` (`drift`, `audit`, `violations`), `AccountingPostJob`, `ReconcileBookJob`. Raw SQL and cascades call `Outbox.mark` explicitly; a guard test scans `app/` and `lib/` for unlisted raw writes |
| Data and control flow | write, marker `INSERT ... SELECT` joining `finance_books` (Business only), COMMIT, after-commit drain of one book, poster re-reads committed facts, delete exactly the drained marker ids |
| State | markers `(book_id, source_type, source_id, attempts, retry_at, last_error)`, insert-only, no unique index; per-book audit state |
| DB and transactions | Marker in the writer's transaction (not `after_commit`); `update_all` takes its marker snapshot one statement earlier (known small gap); more than 64 marking savepoints may lose the after-commit drain (markers stay for the sweep) |
| Concurrency | Writers never update or lock marker rows, so never wait for the poster; a marker committed after a drain read survives; known lock-order deadlock between first `AccountCurrencyLedger` creation and the user row (poster retries) |
| Failure recovery | Process death after commit: markers remain, sweep drains; job refused by the lease: markers remain; rollback of the commit rolls back its markers; rollback of the code: tables can stay |
| Security boundaries | Sweep prints counts only (no amounts or names) |
| Dependencies | WS07 lifecycle writes tracked automatically (no hook); WS05 `Upload#insert!` and WS10 erasure must not use raw SQL without `mark`; PWA-013 cascade needs `mark`; WS08 job guard under `:inline`; Task 01 `lib/billie_finance_signal.rb` (two `EXCLUDED` lines, one-line merge point); WS03 change feed wants the same tracking point |
| Compatibility | With no markers behaviour is the old one; first audit of each Business book reconciles old data. Personal books store nothing |
| Migrations | Rails `20261210020000` additive, IN TREE; SQLite none (device journal reconciles by full compare, EXISTING) |
| Remaining decisions | Fable (F2): carrying-value entries (transfers, card repayments, receivable payments in a non-functional currency) are valued at posting time, so an earlier-dated source added later leaves realized FX different from a rebuild; J6 holds only for same-currency books. Options: re-post the chain from the earliest changed date; periodic revaluation; documented detected exception. Owner: schedule `finance:accounting:sweep AUDIT=20` hourly (about USD 0.10 a month; D14); re-posting existing Business books in Production is a data operation. Bulk-import cost before and after was to be measured (not recorded) |

## 3. Transaction lifecycle model (WS07)

| Aspect | Content |
| --- | --- |
| Existing weakness | EXISTING: receipt match superseded a settled entry (PWA-195); reversal did not restore prior lifecycle (PWA-199); re-import revived trashed rows (PWA-030); typed entry and later bank row both counted (PWA-028); recurring guard vs unique index (N-FIN-2); batch-delete undo bypassed restore; composite FK `ON DELETE SET NULL` nulls `user_id` (PWA-013) |
| Target design | Three dimensions (presence, settlement, reconciliation); `Finance::Lifecycle` is the only writer of the lifecycle columns, each method checks the transition and refuses otherwise; `LedgerInvariants` with 17 codes; identity rules that prevent duplicate effects. `transaction-lifecycle.md` |
| Implemented | IMPLEMENTED `11c47e31` (choke point, checker, generated-sequence tests, migration `20261210070000`: `final`, `prior_lifecycle` on `finance_settlement_allocations`), `94830659` (`client_request_id`, unique per invoice, migration `20261210070100`), `aec92d62` (same order number another day is a possible duplicate), `bbb441dc` (bare `$` no longer trusted for non-dollar books), `01fb7026` (one rule for which recurring occurrences the forecast expects), `eb961d41` (exact FX in receivables), `decf7c89` and `47ac267f` (device halves). IN TREE: receivables state model and N-FIN-1 rounding, net worth subledgers (PWA-022), forecast double count (PWA-046/047) from three sub-agents, outputs unreviewed |
| Components | `lifecycle.rb`, `ledger_invariants.rb`, `ledger.rb`, `receipt_reconciler.rb`, `duplicate_detector.rb`, `import_plan.rb`, `settlements/recorder|reconciler`, `settlement_allocation.rb`; scan test `lifecycle_choke_point_test.rb` fails if another file writes lifecycle columns (allow-list: `transfer_contract.rb#reconcile!` until it uses `Lifecycle.suggestion!`) |
| Data and control flow | caller to `Lifecycle.<transition>!` to row lock and check to write columns without callbacks (journal markers recorded by `JournalSource`, once committed) to allocations carry `final` and `prior_lifecycle` so reversal restores the previous state |
| State | per row: `deleted_at`, `superseded_by_id`, `settled_into_id`, `bank_posting_status`, `settlement_status`, `settled_*`, `reconciliation_status`; allocation memory columns (NULL means "reverse as before") |
| DB and transactions | One PostgreSQL transaction per operation; PWA-013: the application clears pointers on destroy; the constraint change (three FKs to `ON DELETE SET NULL (column)`) is raw SQL, not additive, prepared in `patches/ws07/` |
| Concurrency | Row locks in the transition; the recurring and restore paths rely on the unique index and now report the conflict instead of retrying forever |
| Failure recovery | Invariant checker finds drift; generated-sequence tests cover transition orders; 13 of 14 lifecycle tests failed before the repair, 15 pass (clean export) |
| Security boundaries | Ownership tests per row via the generic cross-tenant sweep (`15efc62d`) |
| Dependencies | WS02 (tracking is automatic), WS03 (device halves PWA-191, 199, 030), WS05 (`reconcile!`, `ImportPlan#insert!(settle: false)`, conflict C-18), WS10 (`DataDeletion` must clear forecast pointers first), Task 01 valuation files (read-only) |
| Compatibility | Additive columns, NULL means old behaviour |
| Migrations | Rails `20261210070000`, `20261210070100`, IMPLEMENTED; SQLite `0039`, IMPLEMENTED |
| Remaining decisions | Fable (F7): valuation contract for PWA-001 (two sources of base currency, about ten "USD" fallbacks), PWA-036 (net worth accepts a rate sheet of any age), PWA-040 (rounding by currency); `valuation-contract.md` does not exist yet. Blocked on reconciling Task 01 (other Mac). Owner: PWA-013 constraint change; Task 01 resume or release (D12) |

## 4. Rails to SQLite synchronization (WS03)

| Aspect | Content |
| --- | --- |
| Existing weakness | EXISTING: single-batch merge aborts on a refund link (PWA-191), read-then-write race (PWA-192), hard delete of edited copies (PWA-193), 100,000-statement native cap hit by three statements per removed copy (PWA-197), name-adopted dimensions deleted with budgets (PWA-198/019), fingerprint blind to clock skew between the Mac and Cloud writers (PWA-200), whole ledger re-downloaded on any change (PWA-077), tag length 40 on device vs 60 on Rails |
| Target design | Ownership table: a website copy keeps device edits (overlay rule evaluated inside SQLite's write); per-entity conflict table; suspend an invalid refund link instead of aborting; trash, not hard delete, for copies with device work; bounded batching; a bad row never aborts a download; a download never deletes device work or budgets. Later: server change feed (sequence in the writing transaction, epoch in the cursor, tombstones with retention, `GET .../finance/changes?cursor=`). `sync-contract.md` |
| Implemented | IMPLEMENTED `65318669` (tags 60, SQLite `0038`, parity test), `11fa2dfc`, `8eddaf10`, `9e606b77`, `9374bb23`, `decf7c89`, `47ac267f`, `3fe826e7`. IN TREE: `webSyncApply.ts`, `webSync.ts`, `store.ts`, `localSettlements.ts`, `fxCache.ts`, `fx_controller.rb`, `transaction.rs`, tests `webSyncMerge`, `webSyncScale`, `client_api_sync_contract_test.rb`; `sync-contract.md` itself untracked. DESIGNED (sync-contract sec. 9): change feed |
| Components | client `webSync*.ts`, outboxes, `store.ts#applyWebData`, Rails `ClientApi::V1::FinanceController` (`show` fingerprint, `transactions`), `FxController` |
| Data and control flow | fingerprint compare, whole download in keyset pages of 2,000, `applyWebDownload` then dimensions then transaction dimensions then `markWebChecked`; uploads are explicit idempotent commands (replay contract tests); removal step takes a list of ids, independent of whether they come from absence or tombstones |
| State | `settings.web_sync_version`; `remote_id` marks website copies; outbox tables and replay keys |
| DB and transactions | Device: bounded batches under the native statement cap; Rails: reads only; change feed needs a per-user sequence written in the same transaction as every finance write, including bulk and raw paths |
| Concurrency | Write predicates instead of snapshot decisions (PWA-192); two server writers during failover are the reason the cursor needs the write-fence epoch |
| Failure recovery | Lost reply: same request id replays, not a conflict; changes the website refuses are set aside with a reason; a failing loan split is held and does not block the splits behind it |
| Security boundaries | Per-person scoping at the API; the privacy test pins which services import which |
| Dependencies | WS08 epoch semantics; WS02 tracking point; Task 01 `finance_change_log` (default off, D8); WS05 `statements.sha256`; WS10 manifest classification of sync settings; WS06 budgets never edited by a download |
| Compatibility | Old apps keep working when the feed is added (`GET .../finance` unchanged) |
| Migrations | SQLite `0038`, `0039` IMPLEMENTED; Rails change-sequence table proposed with prefix `20261210030000`: DESIGNED, not written |
| Remaining decisions | Fable (F3): the change feed (distributed-state consistency; monotonicity of a sequence across logical replication Mac to Neon and failback is not given). Owner: enable Task 01 change log (D8); whether a schema change is worth it now. Opus: finish PWA-191/192/193/197/198 and commit. Reproduction for PWA-200 specified but not yet written as a test |

## 5. Cloud to local transfer contract (WS05)

| Aspect | Content |
| --- | --- |
| Existing weakness | EXISTING: version 1 rows are date, description, amount, category, flags, kind, original description, all posted in the statement currency; cancelled, pending, reversed and foreign-currency rows were silently booked as posted (NIGHTLY F5); admin official-account sync drops lifecycle (PWA-023; OD-A2 says do not run it) |
| Target design | A destination stores what the source states or refuses the whole statement (422 with reasons, nothing written; refusal per statement because identity is the file hash). Version negotiation: `transfer_contract: {current: 2, supported: [1, 2]}` in `GET .../finance`; `statement.contract_version`; settled rows inserted awaiting settlement then recorded through `Settlements::Recorder` with `decided_by: "import"` and compared with the stated cache. `financial-transfer-contract.md` |
| Implemented | IMPLEMENTED `24d730d0` (record only). IN TREE: `transfer_contract.rb`, `financialTransfer.ts`, `cloudTransferRead.ts`, `cloudUpload.ts`, `transfer.ts`, `official_account_sync/`, tests `financialTransfer.test.ts`, `client_api_transfer_contract_test.rb`, `official_account_sync_lifecycle_test.rb`; the controller hooks (`create_statement`, `show`, `lifecycle_payload`) need a short claim on `finance_controller.rb` |
| Components | device read and write (`mergeFactsStatements`), cloud read and upload, `Finance::TransferContract::Upload`, refusal codes (`unrepresentable`, `settlement_evidence_missing`, `settlement_mismatch`, `relationship_refused`, `unsupported_contract_version`, `unknown_lifecycle`, `unsupported_currency`, `inconsistent_fx_evidence`, `server_contract_too_old`) |
| Data and control flow | App asks for the summary first; sends v2 to a v2 server, v1 only for plain statements to an old server, otherwise refuses locally; server validates from stated facts before writing, then per-user transaction, then its own automation (auto-settle count returned) |
| State | statement hash, `contract_version`, relationships (refund, transfer, settlement allocations) |
| DB and transactions | One per-user transaction per statement; a refusal found while storing rolls back everything including dimensions |
| Concurrency | Duplicate detection by statement hash (v2 upload of known rows answers `409 all_duplicates`) |
| Failure recovery | Refused statement can be re-sent after the app is updated; `reconciliation_reset` counted rather than claimed |
| Security boundaries | Same per-person scope as other client API writes; `Recorder` remains the only settlement writer |
| Dependencies | WS07 (`Lifecycle.suggestion!`, `ImportPlan#insert!(settle: false)`, C-18), WS02 (no raw SQL without `mark`), WS03 (same lifecycle vocabulary, PWA-201 refusal), WS10 (backups carry the same columns) |
| Compatibility | v1 kept for old apps (stored as before, no new keys, lifecycle already lost on the device side); download additive |
| Migrations | none planned (Rails and SQLite) |
| Remaining decisions | Opus: finish, review, commit. Known refusals not defects: shared settlements across statements, cross-currency transfer links without portable `fx_details` (sec. 9). Owner: OD-A2 stands until PWA-023 is committed and verified; O5 answered by the contract |

## 6. Budget engine (WS06)

| Aspect | Content |
| --- | --- |
| Existing weakness | EXISTING: category rename left scopes and plan lines with the old name (spent 40 to 0); `Category#remove!` destroyed a budget with its history; `close_due_periods` froze `spent` and `carry_out` the day after a period, so a late entry left carry wrong; device rewrote only `budgets.category`, not `budget_plans.document`; floating point in the TypeScript engine (PWA-003) |
| Target design | D1: category identity stays name-keyed; rename, merge and remove are one complete transactional rewrite and "a reference follows the entries it counted"; a schema test fails when a `finance_budget*` JSON or `categor*` column is not listed as rewritten, historical or unrelated. D2: a closed period is never edited; each close records `basis`; corrections are append-only versioned rows in `finance_budget_period_restatements` with `reason` and `trigger`; effective figures read the latest applied version; a merge or remove freezes affected periods. `budget-engine.md` sec. 9, 10 |
| Implemented | IMPLEMENTED `6eef3936` (migration `20261210060000`: `finance_budget_periods.basis` jsonb, restatements table), `6d2c30c5` (device: rename, merge, delete keep budgets), `75e74783` (TypeScript budget engine in exact minor units, half away from zero like Rails). IN TREE: `budget_category_references.rb`, `budget_close_policy.rb`, `budget_restatements.rb`, `budget_period_restatement.rb`, `budget_history.rb`, `budget_scopes.rb`, `category.rb`, `BudgetMaintenanceJob`, finance-core `budget/` restatement twin and fixtures, `budget-engine.md` edits (modified, uncommitted) |
| Components | Rails `BudgetHistory`, `BudgetRestatements#restate` (latest 24 closed periods), `BudgetClosePolicy`, `BudgetMaintenanceJob.maintain` (lifecycle, restatements, closing, notifications); TypeScript twin sharing the fixture `budget-restatements.json` |
| Data and control flow | category change transaction rewrites every reference; maintenance job re-measures closed periods against their stored basis and appends a version; carry chain restated downstream |
| State | closed rows immutable; `basis = {scope, rollover_policy, currency, close_policy}`; restatement rows `version`, `previous_*`, new figures, `reason`, `trigger`, `policy`, `applied` |
| DB and transactions | Rewrite in the same transaction as the category change; restatements under the budget's row lock; all idempotent |
| Concurrency | Row lock per budget; version unique with `budget_period_id` |
| Failure recovery | Rollback drops basis and table, periods read their original figures; frozen periods are never restated |
| Security boundaries | per-person budgets; device budgets are not synced and are never edited by a download |
| Dependencies | WS02 shares `category.rb` (no journal call needed), WS03 (dimension sync), WS05, WS10 (new table must be in the manifest), `lib/billie_finance_signal.rb` (one `EXCLUDED` line), Production schedule for `BudgetMaintenanceJob` (none: until it runs, no period closes and nothing is restated) |
| Compatibility | Rows closed before `basis` existed have none and are never restated |
| Migrations | Rails `20261210060000` IMPLEMENTED, additive |
| Remaining decisions | **Owner (O4/D5), and the records disagree about the default.** `budget-engine.md` sec. 10 (working tree) says with nothing configured the policy is `grace_period` with 0 days (close the day after, never change figures, record differences with `applied = false`); WS06.md and FABLE-HANDOFF.md say the default is `restatement`. Resolve before release. Rollover unification (PWA-048/049, FT-8) is Opus work |

## 7. Settlement and reconciliation (WS07, WS05, WS03)

| Aspect | Content |
| --- | --- |
| Existing weakness | EXISTING: settlement cache on a row could diverge from allocations; reversal lost state; match supersede ignored settlement; `ON DELETE SET NULL` hit `matched_transaction_id`; receivable payments had no idempotency key (PWA-156); receivables converted with a rounded unit rate (PWA-002) |
| Target design | `Settlements::Recorder` is the only writer of settlements, so the cache is always rebuildable from confirmed allocations (`finance:multi_currency:verify`); allocations carry `final` and `prior_lifecycle`; suggestions on the Reconciliation page are never automatic (PWA-028); payments take a client request id unique per invoice |
| Implemented | IMPLEMENTED `11c47e31`, `94830659`, `eb961d41`, `decf7c89`, `47ac267f`, `9e606b77`. IN TREE: receivable state model, N-FIN-1 rounding, `receivable_*` controllers and models (modified), transfer-time settlement recording |
| Components | `Settlements::Recorder`, `Reconciler`, `SettlementAllocation`, `ReceiptReconciler`, device `localSettlements.ts`, `cloudSettlements.ts` |
| Flow, state, transactions, concurrency | As sec. 3. A reversal of an earlier partial settlement keeps an entry settled by its final one (device, `decf7c89`) |
| Failure recovery | Refused cases are reported (`settlement_mismatch`); a recovered command after a lost reply reloads current state, never repeats against stale revisions (`9e606b77`) |
| Dependencies | Task 01 valuation (`fx/ledger_values.rb`, other Mac); PWA-002 lists about seven converters, not unified |
| Migrations | see sec. 3 |
| Remaining decisions | Fable: valuation contract (sec. 3). Owner: PWA-013 FK change |

## 8. AI command and credits (WS09)

| Aspect | Content |
| --- | --- |
| Existing weakness | EXISTING: agent read-only enforced at confirm only for `route == "agent"`, so text-tool plans escaped; a database error after COMMIT reported the change as failed and a retry could repeat it; desktop replay returned no plan; no wall-clock budget across agent rounds; request id reused for other words returned old state; Ask Billie double submit ran the provider twice; commentary privacy filter was a denylist of four names; credits: revoking a grant stranded reserved units, reaper and expiry never scheduled |
| Target design | `origin = "agent"` stored on the request and checked at confirm; text tools scoped by skill (`outside_agent_scope`); nothing after COMMIT can report failure; interpret result kept one day in `interpretation` and replayed for the same id and words (`request_id_reused` otherwise); `Ai::Deadline` 90 s agent, 75 s System 2, no Puma request timeout; in-flight marker per request id; report commentary allowlist by column, fail closed. Credits: buckets and invariants 1 to 7, revocation or expiry with open holds closes the grant at once, `Metering.with_hold` charges once per request key (including retries after a zero-unit settle, tariff change or expired hold), one idempotent maintenance run. `billie-command.md` sec. 4a, `ai-runtime.md` sec. 9, `billie-credits-api.md` |
| Implemented | IMPLEMENTED `c0ebef3c` (migration `20261210090000`: `origin`, `interpretation`, `interpretation_expires_at`), `48032c45`, `336c0e21` (maintenance exists, not scheduled), `4f7195b9`, `f1e44cc2` (open-access window capped at 14 days), `07b83a2c` (desktop retry). **IN TREE**: gateway origin check, `Ai::Deadline`, `CommandTools.text_scope`, in-flight marker, commentary allowlist, usage event closed on non-`Ai::Error`; at HEAD the migration lands without its consumer |
| Components | `billie_command/gateway.rb`, `ai/agent.rb`, `ai/command_tools.rb`, `ai/gateway.rb`, `billie_credits/{accounting,maintenance,metering}.rb`, `BillieCredits::MaintenanceJob`, client `commandApi.ts` |
| Data and control flow | interpret (request row, origin) to plan stored one day to confirm (re-check ownership, expiry, token, availability, locks, versions, read-only policy) to execute to commit; credits: reserve hold, run task, settle, release or reap |
| State | `billie_command_requests`, turns, executions; credits ledger buckets, holds, grants, wallets |
| DB and transactions | Confirm re-checks inside the executing transaction; metering exactly once per request key; credits operations idempotent |
| Concurrency | `in_progress` while fresh, retry takes over after 105 s; metering and holds under concurrency tests (`concurrency_test.rb`) |
| Failure recovery | Maintenance expires overdue holds and grants and reconciles every wallet (`rake billie:credits:maintenance`); scheduler supports only hourly or daily cadences, so a 15-minute reaper needs a migration-lead change |
| Security boundaries | Custom AI Connections stay exclusive to the Mac Dev app; Production and Stable use the server AI; model-produced figures reach people unverified outside the agent path (PWA-088, PWA-089: open) |
| Dependencies | WS11 `X-Billie-Deadline-Ms` (forecast service honours it, `Finance::BillieForecastClient` sends 120 s; WS09 should pass the remaining budget, C-22); WS08 job guard for scheduled jobs; FIE V2 branch `fie-v2-baie` (other Mac, dormant) rewrites `grounding.rb`, `agent.rb`, `evidence.rb`, `numeric_guard.rb`, `verification.rb` |
| Compatibility | Additive columns; credits feature off in Production |
| Migrations | Rails `20261210090000` IMPLEMENTED |
| Remaining decisions | Owner: FIE V2's fate decides whether Fable designs grounding here (blocks F9); schedule credits maintenance when credits are enabled (D14). Fable (F9): verify every figure in model output against tool or ledger evidence. Not verified: any live provider (all mocked) |

## 9. Local Production and standby (WS08)

| Aspect | Content |
| --- | --- |
| Existing weakness | EXISTING: standby fence covered write-mode requests only; GETs that write, request threads, async jobs, console and rake escaped; job lease checked before COMMIT only; runtime role could move the fence row backwards (N6b); local fence is a session default, overridable (L7); epoch gate called by nothing (L8); PostgreSQL writable after an unclean stop until the agent runs (L9); PWA-168 no off-machine alert, PWA-169 lag alert relative, PWA-170 single points of failure |
| Target design | Invariants I1 to I6 (`FAILOVER_WRITE_INVARIANTS.md`): one writer epoch; a writer that lost ownership cannot commit; no acknowledged write lost in a controlled failover (seal then `applied_lsn >= seal`); failback cannot resurrect stale rows; a standby process writes only under a grant (default deny); a job runs on one side only. Database enforcement on Neon: monotonic fence trigger and a read-only role default (patches) |
| Implemented | IMPLEMENTED `cb16a715` (`BillieWriteFence.default_deny`, `BillieStandby#write` carries epoch on every method, `ScopedBody`, `JobEpoch`, lease re-read at BEGIN, empty lease file refuses), `a632e7c1`. Patches only (`patches/ws08/`, DESIGNED, not applied): `01` monotonic trigger, `01b` Neon role read-only default (wait for an application change that wraps fenced writes issued outside a transaction), `02` identity rate-limit writes under fence, `03`, `10` to `22` (failback, sync, heartbeat, backup, supervisor, `14` postgres starts read-only closes L9, `19` unscheduled Production jobs PWA-016, `20` absolute lag alert) |
| Components | `lib/billie_write_fence.rb`, `billie_standby.rb`, `billie_job_guard.rb`, `config/initializers/zz_billie_standby.rb`; `ops/cloudflare/coordinator.mjs`, `worker.mjs`; `ops/local-production/agent/billie_agent/` (fence, sync, failback); simulator `patches/ws08/sim/two_cluster_sim.py` |
| Data and control flow | See diagram 5. In a standby process, a context with an epoch is fenced `FOR SHARE` row-compared after BEGIN; a guarded Cloud job is fenced by the job guard; everything else gets `SET TRANSACTION READ ONLY` |
| State | Coordinator record (epoch, writer, mode, lease, LSNs, incident); `billie_release.write_fence`; `billie_standby.sync_state` |
| DB and transactions | A fenced write is one transaction that locks the fence row; the applier's batch is one Neon transaction under the same lock (compare-and-swap with the promotion); a long fenced transaction holds `FOR SHARE` and delays the failback bump (PWA-015, unbounded) |
| Concurrency | Promotion waits for an in-flight batch or the batch never starts; two Cloud instances under the granted epoch both commit |
| Failure recovery | See the failure table in CURRENT-ARCHITECTURE sec. 4. A leaked commit above the seal is detected after the fact (`commit_after_seal` incident blocks promotion) |
| Security boundaries | Cloud: application only (N5: nothing in the database stops a runtime-role write that skips the check, until patch 01b). Known rough edge: 19 files rescue `ActiveRecord::ActiveRecordError`, turning a fence refusal into their generic failure. `write_query?` classifies by leading keyword, so a writing `SELECT function()` is not stopped outside a transaction |
| Dependencies | Migration lead `claude-582ff47d` owns `ops/local-production/**`, `ops/cloudflare/**`, `docs/campaigns/local-first-production/**` (not edited here); change feed epoch (sec. 4); scheduler cadences; WS09 retention job (PWA-015); PWA-017 job backend under the guard |
| Compatibility | Local Production and Development are untouched by default deny (no standby role, no query added) |
| Migrations | none (Neon patch SQL is DESIGNED) |
| Remaining decisions | Fable (F8): PWA-170 lease length and hysteresis (about 65 s of failed heartbeats closes the fence and terminates every client backend; availability vs split-brain; coordinator as single point of failure); PWA-168 alert channel (owner choice, enabling is a Production configuration change); PWA-015 bound on fenced transactions; whether the local epoch gate (L8) must be called; what a change-feed cursor may rely on across failover and failback. Owner: patch `01b` timing, PWA-016 job list, PWA-171 retire legacy backup, PWA-166 GPG key escrow. Not run: `two_cluster_sim.py` and repro suites against the final patch series; no failover drill on Production |

## 10. Backup, privacy and data lifecycle manifest (WS10)

| Aspect | Content |
| --- | --- |
| Existing weakness | EXISTING: regex allowlists decided coverage; Report Studio tables escaped deletion and backup (row 35, fixed earlier); `web_sync_skip` dropped by "delete all data" so removed statements came back; unsent assistant commands and website mirrors travelled in backups; another account could restore a backup of someone else's book; a book holding only templates or unsent commands counted as empty; automatic pre-migration copies survived "delete all data" |
| Target design | Every place that stores a person's data is classified in exactly one manifest, nothing covered by default: local tables (`LOCAL_TABLES`), settings keys (`SETTING_RULES`, an unknown key travels and fails the test), Rails tables (`config/data_lifecycle.yml`), device storage outside SQLite. Ownership rules and backup format 2 (account digest, `other_account` refusal, "made by a newer version"); removal rules so deleted data stays deleted; Rails rules R1 to R4 (financial data deletion, account deletion, no resurrection, feedback files). A generic test puts a synthetic row in every table and checks deletion, detection and backup |
| Implemented | IMPLEMENTED `dd903ea9` (client manifest, ownership, format 2), `4599f1d8` (privacy policy proposal, live policy unchanged). IN TREE: `config/data_lifecycle.yml`, `data_lifecycle_manifest_test.rb`, `data_lifecycle_deletion_test.rb`, seeder, native snapshot deletion (`snapshot.rs`, `snapshots.ts`; needs one line in `lib.rs` claimed by WS01), `Finance::DataDeletion` and `AccountDeletion` changes, `data-lifecycle.md` (untracked) |
| Components | `dataManifest.ts`, `backup.ts`, `store.ts#financialTables`, `snapshot.rs`; Rails `Finance::DataDeletion`, `AccountDeletion`, retention jobs; server-side dumps by the local Production agent |
| Data and control flow | Backup writes manifest-selected tables with the owner digest; restore checks digest, format and unknown tables; deletion deletes in an order given by `financialTables` and removes copies |
| State | manifest files; retention constants checked in code |
| DB and transactions | Forecast snapshots deleted first so the matched-entry pointer (PWA-013) cannot block; account deletion destroys feedback reports through the model because the FK cascade runs no callback |
| Concurrency, failure recovery | Jobs queued before a deletion do nothing afterwards (tested in tree); a refused restore leaves the book untouched |
| Security boundaries | Reauthentication before irreversible actions (sec. 1); deleted accounts' credentials refused (`deleted_account_sync_test.rb`) |
| Dependencies | Every workstream that adds a table adds its manifest line in the same commit (K7); WS07 `DataDeletion` ordering; WS02 `mark` for raw SQL erasure |
| Compatibility | Format 2 backups read by older builds as "made by a newer version" rather than damaged |
| Migrations | none |
| Remaining decisions | Owner: privacy-policy proposal for feedback reports and Billie Command retention (open questions in the proposal). Open: `billie.accounts.learned.v1:<tenant>` localStorage not cleared by "delete all data"; backup manifest not authenticated; restore name pattern (PWA-172 parts 3 and 4) |

## 11. Performance (WS11)

| Aspect | Content |
| --- | --- |
| Existing weakness | EXISTING: report export loaded all history (20k rows: +143 MB RSS, 100k: +664 MB); Chronos queue unbounded on one lock; scenario sliders repeated inference; Prophet fitted twice per view with an untested cache key; forecast snapshots unbounded; receipts read whole; Transactions CSV N+1 suspected |
| Target design | Keyset batches of 2,000 `(booked_on, id)` on the existing partial index inside one read-only REPEATABLE READ transaction; XLSX with deflated spool for Transactions rows, byte-identical to caxlsx; admission control in `billieforecast/gate.py` (bounded queue, deadline via `X-Billie-Deadline-Ms`, result reuse); Prophet cache keyed by a digest of exactly what the model reads; snapshot cap and pruning; receipt stream with strong ETag and ranges |
| Implemented | IMPLEMENTED `03be4dcc`, `3d1818f9`, `53de9713` (24 new request shapes per person per day), `5a135c29` (512 KiB reads, 304 without reading the file), `824f9c7d` (two indexes, partial, concurrent). IN TREE: report export batching and XLSX spool; Transactions CSV not measured |
| Concurrency, DB | Foreign-key indexes built concurrently; export isolation prevents an entry appearing twice |
| Dependencies | WS09 (pass remaining deadline), WS02 (bulk import cost before and after: not recorded), `test/performance/` harness |
| Migrations | Rails `20261210110000` IMPLEMENTED (additive indexes) |
| Remaining decisions | Run after-measurements at a quiet moment (the machine was loaded by other agents); Accounts and Assets query shapes not examined; no owner decision |

## 12. Release engineering and verification (WS12, verification lead)

| Aspect | Content |
| --- | --- |
| Existing weakness | EXISTING: release stages could use a dirty tooling tree; migration gate failed closed after the irreversible step; `git archive | tar` under `pipefail` failed about 1 run in 100; `tag-release.yml` ran with a write token and a branch-referenced action; ops tests ran only by hand; secret guard could pass unchecked on an invalid pattern; dev-update ran under load; skipped real-OCR tests invisible |
| Target design | Every release stage from a pinned export verified blob by blob; migration gate with a journal and resume; CI runs ops tests, pins actions, read-only tokens, Brakeman baseline; skipped tests listed at the end of each run; `BILLIE_REQUIRE_REAL_OCR=1`; claims and lock in `main-commit.sh` |
| Implemented | IMPLEMENTED `24e2a292`, `85fe44a1`, `5f7d0016`, `f5c7a77e`, `da04d69f`, `adafea7e`, `32626c1c`, `4ffe8524`, `f888d8ad`, `3975e550`, `6118abb6`, `36dc80ac`, `b7f12f57`, `fe2b88b8`, `8973e637`, `0ed47870`; verification records `PRE-FABLE-VERIFICATION.md` (defects VL2-1 to VL2-11; VL2-8 registration deadlock regression, VL2-10 PWA-101 still open) |
| Security boundaries | Test-only redirects (`SCRATCH_ONLY`) honoured only in a remote-less clone; `BILLIE_RELEASE_PINNED_ROOT` must hash to the commit's blobs |
| Remaining decisions | Owner O6: delete ten unused Bullet Train workflows (patch ready, `patches/ws12/`). Not run: `cargo audit` (PWA-131 not reproducible at HEAD), byte diff of vendored `tauri-plugin-sql` (PWA-130), GNU-sed secret guard on Linux (CI only). Pushes, Production deploys, Stable builds: owner instructions only |

## Diagram 4: subsystem dependency relationships

An arrow A to B means B needs a contract A publishes (from `DEPENDENCY-GRAPH.md` K1 to K12, checked against the WS files).

```mermaid
flowchart LR
  ID["Identity (WS01, WS04)"]
  JR["Journal outbox (WS02)"]
  LC["Lifecycle (WS07)"]
  SY["Sync (WS03)"]
  TR["Transfer (WS05)"]
  BU["Budget (WS06)"]
  AI["AI and credits (WS09)"]
  FN["Standby fence (WS08)"]
  DL["Data lifecycle (WS10)"]
  PF["Performance (WS11)"]
  RE["Release and CI (WS12)"]
  VA["Valuation contract (Fable F7)"]
  CF["Change feed (Fable F3)"]
  JR -->|"K1 markers tracked automatically"| LC
  JR -->|"K1"| BU
  JR -->|"K1 mark for raw SQL"| TR
  JR -.->|"same tracking point"| CF
  LC -->|"K2 choke point"| TR
  LC -->|"K2 device halves"| SY
  LC --> AI
  TR -->|"K5 vocabulary"| SY
  SY -->|"K6 merge rules"| BU
  SY -->|"K6 web_sync_skip"| DL
  BU -->|"K8 name references"| SY
  FN -->|"K9 epoch"| CF
  FN -->|"K9 job guard"| JR
  FN --> AI
  FN --> BU
  CF -.-> SY
  DL -->|"K7 manifest line per table"| JR
  DL --> BU
  DL --> ID
  ID -->|"K3 K4 assertions, password_chosen_at"| DL
  PF -->|"K12 deadline header"| AI
  PF -->|"K12 before/after"| JR
  VA -.->|"Task 01 files, other Mac"| LC
  RE -->|"K11 test tooling"| FN
  RE --> ID
```

Cross-cutting facts behind the diagram:

| Item | Detail |
| --- | --- |
| Shared hotspots | `db/schema.rb` (migration prefix `202612100NN...` per workstream; `020000` journal outbox, IN TREE and waiting), `finance_controller.rb` (WS03, WS04, WS05, WS11, short claims), `store.ts`, `ledger.ts`, `category.rb`, `lib/billie_finance_signal.rb` (Task 01, other Mac, one-line `EXCLUDED` merge point) |
| Other Mac | The Production Mac's checkout may hold commits and claims this clone cannot see (Task 01: `db/schema.rb`, `materialization*`, `account_facts`, `fx/ledger_values`; migration lead: `ops/local-production/**`, `ops/cloudflare/**`). Nothing from this campaign is pushed (111 commits local, 0 behind); reconciliation procedure in `CONFLICT-REGISTER.md` |
| Production scheduling gap | Journal sweep, credit reaper and grant expiry, budget maintenance, snapshot pruning have no Production schedule (`docs/operations/SCHEDULED_JOBS.md`, D14); the agent scheduler supports hourly and daily cadences only |
| Sequence for rollout | D1 push, then D2 release through the normal gate after the C11 stability window (about 2026-12-11 01:00 UTC); Identity and Rails with `75fd0e8d` and `37ab112d` should ship with a new Stable build; none of this is released |
| ASSUMED | That the Mac mini Production is healthy and unchanged; that test counts in the WS files were produced as described |
