# Known risks and limits (Task 01)

| # | Risk or limit | Status | Mitigation / next step |
| --- | --- | --- | --- |
| R-1 | Not run against Neon: pooler, restricted runtime role, grants on the new tables, trigger creation rights | UNVERIFIED (D2) | rollout steps check each; engine is inert until installed |
| R-2 | Write amplification: every statement on a covered table inserts log rows; a bulk import of N rows inserts one row per distinct (account, month), not per row | MEASURED locally, see BENCHMARK-RESULTS.md | uninstall removes the cost entirely |
| R-3 | Converted facts are computed on first use: the first read of a reporting currency (and of a month after its entries or rate sheets changed) pays the row-by-row conversion once. Partial months and callers needing per-entry evidence stay row by row | KNOWN LIMIT | `finance:materialization:refresh` could pre-compute; not done |
| R-13 | Converted facts rely on the 7-day sheet reach in `LedgerValues#convert` and on sheet ids being content digests. A change to either rule changes `Valued.version` only if made in the digested files | GUARDED by the version digest, the check constraint and `flows_test.rb` (sheet added, replaced, removed) | keep `Valued::SOURCES` complete when conversion code moves |
| R-4 | Readers not yet on `Flows`: `CategoriesController#load_page` (file claimed by another session during this campaign), `LedgerReport`, `Budget::Actuals`, `OverviewData` flow totals, `AmountQuery`, `ReadHandlers` | KNOWN LIMIT | adopt one at a time; `Flows` is value-identical to `LedgerValues` |
| R-5 | Log growth for owners that write but are never read when no refresh job is scheduled | KNOWN | schedule `finance:materialization:refresh` (not scheduled by this campaign: scheduling in Production is an owner-authorized operation) |
| R-6 | A session that disables triggers (`session_replication_role = replica`, restore tools) writes unrecorded changes | DETECTED only by `verify` or by reinstall | contract rule for writers; daily `verify` |
| R-7 | `signal?` is cached for 30 seconds per process: after an uninstall, a process may serve facts for up to 30 seconds while writes are unrecorded | KNOWN | uninstall with the mode `off` first (MIGRATION-AND-ROLLBACK.md §3 order) |
| R-8 | Composite `ON DELETE SET NULL` foreign keys abort deletes (handoff Q4) | UNRESOLVED, outside the engine | needs a non-additive migration (`SET NULL (column)`), which stops the Dev update for review |
| R-9 | SQLite device ledger keeps its own derived figures; no shared materialization | OUT OF SCOPE | parity is held by the shared fixtures |
| R-10 | Unmerged FIE branches read `BalanceSync.summary`, `Fx::LedgerValues.new`, `Fx::Portfolio#value` | signatures unchanged | re-run their suites after they merge |
| R-11 | The verifier shares the facts definition with the builder, so it cannot detect a wrong definition | BY DESIGN | definition is tested against independent references (FINANCIAL-INVARIANTS.md E2) |
| R-12 | 600 dirty buckets per refresh is a fixed threshold for switching to a full rebuild | TUNABLE (`Facts::MAX_KEYS`) | measured rebuild cost in BENCHMARK-RESULTS.md |
