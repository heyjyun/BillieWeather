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
