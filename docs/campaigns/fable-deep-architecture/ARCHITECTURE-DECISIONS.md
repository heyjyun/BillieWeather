# Architecture decisions index: Fable deep architecture campaign

Maintained by the coordination agent (`claude-b2962c5e-coord`); refreshed on each coordination pass. One line per
decision recorded in a workstream file, with a pointer. The workstream file (and the `docs/architecture/` document
it names) is the authority; this is only the index. "Announced" means the decision is visible from a claim or a
record but the workstream has not yet written it under "Architecture decisions".

## Pass 0: 2026-12-10 12:10 CST (HEAD `40f795cb`)

| WS | Decision | Status | Pointer |
| --- | --- | --- | --- |
| WS01 | Bind the Google flow to the starting device with a new identity table (migration `0008_google_flow_binding.sql`); design document `docs/architecture/google-sign-in-binding.md` | announced (claims only) | `workstreams/WS01.md` (not written yet) |
| WS02 | Journal consistency through durable state: models `Finance::JournalDirtySource`, `Finance::JournalState`, `Finance::PendingAccountingPost`, an `AccountingDrainJob`, a rake task; design document `docs/architecture/journal-consistency.md` | announced (claims only) | `workstreams/WS02.md` (not written yet) |
| WS03 | none recorded | | `workstreams/WS03.md` (uncommitted, status IMPLEMENTING) |
| WS04 | Registration proof of mailbox ownership: new `tokens.py`, `test_registration_ownership.py`, verify-email pages and client `Register.tsx`; design document `docs/architecture/email-verification.md` | announced (claims only) | `workstreams/WS04.md` (not written yet) |
| WS05 | Takes the admin official-account sync (PWA-023) into the transfer workstream: lifecycle test `official_account_sync_lifecycle_test.rb` | announced (claims only) | `workstreams/WS05.md` (not written yet) |
| WS06 | Budget category references as a service (`budget_category_references.rb`); closed periods get restatement rows (`budget_restatements.rb`, `Finance::BudgetPeriodRestatement`) **and** a close policy (`budget_close_policy.rb`): both O4 options appear to be prepared | announced (claims only) | `workstreams/WS06.md` (not written yet) |
| WS07 | One lifecycle choke point, `Finance::Lifecycle`, with a single hook method for WS02's journal invalidation; WS07 builds no journal mechanism | recorded | `workstreams/WS07.md` "Division of work" (`edb8014c`) |
| WS07 | Rails side of PWA-191 / PWA-199 / PWA-030 by WS07; device side only in files unclaimed at the time, otherwise handed over as a need | recorded (proposal to WS03; see CONFLICT-REGISTER C-01) | same |
| WS07 | `create_statement` stays with WS05; WS07 changes only the importer after parsing (`ImportPlan`, `DuplicateDetector`) | recorded | same |
| WS08 | none recorded | | `workstreams/WS08.md` (not written yet) |
| WS09 | none recorded (working in `billie_credits/accounting.rb`, new `open_holds_test.rb`) | | `workstreams/WS09.md` (not written yet) |
| WS10 | none recorded; no claim yet | | |
| WS11 | Workload benchmark harness under `test/performance/` (`workload_benchmark.rb`, `workload_guard_test.rb`, `support/workload.rb`) | announced (claims only) | `workstreams/WS11.md` (not written yet) |
| WS12 | Isolated Rust toolchain 1.94.0 outside the repository and outside `~/.cargo` / `~/.rustup`; shared `CARGO_TARGET_DIR`; never build or launch a bundle | recorded | `workstreams/WS12.md` "Isolated Rust toolchain" (`0231d67c`) |

Coordination decisions (this agent, reversible; reasons in the named file):

| Decision | Pointer |
| --- | --- |
| Identity-api migration numbers: WS01 `0008`, WS04 `0009`+ | DEPENDENCY-GRAPH.md §3, CONFLICT-REGISTER.md C-04 |
| Rails migration apply order follows the workstream prefix; a lower-numbered workstream never references a higher one's new table | DEPENDENCY-GRAPH.md §3 |
| Reconciliation with the Production Mac: it pushes first, this clone merges (ordinary merge, no rebase, no force) | CONFLICT-REGISTER.md part B |
| PWA-023 moved from WS07 to WS05 | CONFLICT-REGISTER.md C-03 |

## Campaign-level decisions

| Decision | Decided by | Pointer |
| --- | --- | --- |
| Model rule amended 2026-12-10 about 12:35 CST: the campaign is Fable-led, not Fable-only. Pick the lowest-cost model that can reliably do the task to standard: Fable for architecture, invariants, security design and high-risk root causes; Opus for complex but well-defined implementation of a written contract, independent review and release engineering; Sonnet for routine implementation, well-defined fixes and regression work; at most 3 sub-agents at a time. Consequence here: coordination moves from this Fable agent to a Sonnet agent after pass 1 | owner, recorded by the lead | AGENT-BRIEF.md rule 10 (`350aa69a`); handoff section at the top of CONFLICT-REGISTER.md |

## Pass 1: 2026-12-10 12:28 CST (HEAD `350aa69a`)

Only WS02, WS05, WS06 (uncommitted), WS07 and WS12 have a record with content. Rows marked "from commits" are read
from commit subjects and claims, not from a recorded decision.

| WS | Decision | Status | Pointer |
| --- | --- | --- | --- |
| WS01 | Loopback delivery of the Google authorization code on desktop (`clients/universal/src-tauri/src/google_loopback.rs`, `googleFlow.ts`), flow binding table in identity migration `0008` | from claims; nothing committed | `docs/architecture/google-sign-in-binding.md` (claimed, not committed) |
| WS02 | Journal consistency by a transactional outbox: journal source models record a durable marker inside the writer's transaction for every Active Record write, including `update_columns`, `update_all`, `delete_all`, `insert_all`, `upsert_all` and `Finance::BulkInsert`; consumers call nothing. Raw SQL and cascades call `Finance::Accounting::Outbox.mark` / `mark_book` | recorded | `workstreams/WS02.md` "API for other workstreams" (`43c23437`) |
| WS02 | Tracking moved from `after_commit` to `after_save` / `after_destroy` inside the transaction | recorded | same |
| WS02 | `insert_all` / `upsert_all` on a journal source must return the primary key; otherwise `ArgumentError` | recorded | same |
| WS02 | Its two outbox tables are classified `EXCLUDED` in Task 01's `lib/billie_finance_signal.rb`; stated not to change the signal fingerprint | recorded (need) | `workstreams/WS02.md` "Needs" |
| WS03 | SQLite migration `0038_tag_name_length.sql` rebuilds `tags` keeping ids, references, indexes and history triggers; a parity test fails when website and device constraints drift | from commits (`65318669`) | `docs/architecture/sync-contract.md` (claimed) |
| WS03 | A command whose reply was lost reloads the website's state instead of repeating against stale revisions; a refused shared-classification change is set aside with a reason, not shown as a conflict | from commits (`9e606b77`, `8eddaf10`, `9374bb23`) | `workstreams/WS03.md` (uncommitted) |
| WS04 | Registration proof of mailbox: an emailed 8-digit code typed into the registering client; a link opened elsewhere no longer enables sign-up | from commits (`42806550`) | `docs/architecture/email-verification.md` |
| WS04 | `users` password provenance and reauthentication columns (migration `20261210040000`, not committed); platform OAuth revocation service and rake task prepared | from claims | `workstreams/WS04.md` (not written) |
| WS05 | Versioned transfer contract in one Rails service (`app/services/finance/transfer_contract.rb`) with client twin `financialTransfer.ts`; version negotiation in `create_statement`; version 2 rows carry lifecycle and relationship identifiers | recorded in "Needs" | `workstreams/WS05.md` (`24d730d0`), `docs/architecture/financial-transfer-contract.md` (claimed) |
| WS05 | A version 2 upload inserts its own rows so that `Settlements::Reconciler#after_import` does not run inside `ImportPlan#insert!` | recorded (need to WS07) | `workstreams/WS05.md` "Needs" |
| WS06 | D1: category references stay name-keyed; rename, merge and remove are one complete transactional rewrite ("a reference follows the entries it counted"); nothing is destroyed; a schema test guards unlisted category columns | recorded (uncommitted file) | `workstreams/WS06.md` D1 |
| WS06 | D2: closed periods stay immutable rows with versioned restatements (`finance_budget_period_restatements`, period `basis`); the grace period is kept as the alternative policy for owner decision O4 | recorded (uncommitted file) | `workstreams/WS06.md` D2; migration `6eef3936` |
| WS07 | As pass 0. New since: receipts with the same order number on another day become a possible duplicate a person decides (`aec92d62`, PWA-099); receivable payments carry a client request id unique per invoice (`94830659`, PWA-156); "lifecycle memory" on settlement allocations (migration `070000`, not committed) | from commits; record not updated since `edb8014c` | `workstreams/WS07.md`, `docs/architecture/transaction-lifecycle.md` (claimed) |
| WS08 | none recorded; uncommitted changes in `lib/billie_{standby,job_guard,write_fence}.rb` | | `workstreams/WS08.md` (not written) |
| WS09 | Billie Command requests record who proposed the plan (`origin`) and keep an interpret-only result for one day (migration `20261210090000`) | from commits (`c0ebef3c`) | `workstreams/WS09.md` (not written) |
| WS10 | One client data manifest (`dataManifest.ts`) decides backup, restore, deletion and ownership for every table and settings key; backups name their account. Rails twin `config/data_lifecycle.yml` (claimed) | from commits (`dd903ea9`) | `docs/architecture/data-lifecycle.md` (claimed) |
| WS11 | Report export by streaming (`report_streaming_test.rb`); workload benchmark harness | from claims | `workstreams/WS11.md` (not written) |
| WS12 | CI runs the ops tests on every push (`adafea7e`); a new Brakeman warning fails CI, 40 existing ones baselined (`f888d8ad`); actions pinned, tokens read-only (`32626c1c`); workflow deletion prepared as a patch only (`3177d9e4`); `main-commit.sh` claim/release normalise paths (`36dc80ac`) | from commits; record not updated since `0231d67c` | `workstreams/WS12.md`, `patches/ws12/` |

## Pass 2: 2026-12-10 12:35 CST (HEAD `80f71fd9`)

Campaign-level decisions by the lead, recorded this pass: new `finance_*` tables are classified by a one-line edit to
`lib/billie_finance_signal.rb` (merge point with the other Mac); WS03 owns the device half and WS07 the Rails half of
PWA-191 / PWA-199 / PWA-030; WS12 may edit Production release tooling in `ops/cloud-run` that the previous campaign
already changed, while `ops/local-production`, `ops/cloudflare` and standby files are patches only.

| WS | Decision | Status | Pointer |
| --- | --- | --- | --- |
| WS01 | Bind the Google flow to the device with a verifier and a one-time code redeemed at `/code`; loopback delivery on desktop; a bound flow is `verified` only after redemption; the result and legacy callback pages name the account; Rails pins the assertion issuer; `GOOGLE_LEGACY_POLLING_FLOW` left unset. O3: no Google Cloud change needed | recorded (uncommitted file) | `workstreams/WS01.md`, `docs/architecture/google-sign-in-binding.md` |
| WS03 | Two forks (A: tag length, constraint parity, FX archive; B: upload queues). Change-feed design (PWA-077/200) needs a server change counter | recorded, no decisions section yet | `workstreams/WS03.md` (uncommitted) |
| WS04 | Password provenance and reauthentication columns (`e681a454`, O8); app signs up with an emailed code, a website link verifies only in the starting browser and elsewhere shows a code, device and time (`e6dd964e`); platform OAuth revocation service | from commits and claims; no record | `docs/architecture/account-reauthentication.md`, `email-verification.md` |
| WS06 | D1 and D2 as pass 1 (name-keyed categories rewritten transactionally; restatements, grace period as alternative); both O4 policies implemented, default `restatement` | recorded | `workstreams/WS06.md` |
| WS07 | `Finance::Lifecycle` has no journal hook (WS02 tracks writes); undo of a batch delete goes through restore; a recorded entry matched to a bank row keeps its state when the statement is deleted; PWA-013 FK change is prepared as a patch, not a migration (not additive) | recorded | `workstreams/WS07.md`, `patches/ws07/` |
| WS08 | none recorded (patches in `patches/ws08/`, `docs/architecture/FAILOVER_WRITE_INVARIANTS.md` untracked) | from files | none |
| WS09 | Request deadline (`app/services/ai/deadline.rb`), credit metering and maintenance jobs; `origin` and interpret-only result kept one day (`c0ebef3c`) | from files | none |
| WS10 | As pass 1; data manifest decides backup, restore, deletion and ownership | recorded | `workstreams/WS10.md` (`7fac0627`) |
| WS11 | Export by keyset inside one read-only REPEATABLE READ transaction (no new index); XLSX keeps caxlsx except the Transactions rows (spool), byte-identical to the old output; forecast admission control in the service (`billieforecast/gate.py`, bounded queue, deadline header, prediction reuse `03be4dcc`) | recorded | `workstreams/WS11.md` |
| WS12 | Release stages run from a verified git-archive export of the release commit; the dirty-tooling bypass is gone (`24e2a292`) | from commit | `workstreams/WS12.md` |
