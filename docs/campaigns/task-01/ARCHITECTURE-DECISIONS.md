# Task 01 architecture decisions

Each entry: the decision, what was rejected and why, and how to reverse it. Status is IMPLEMENTED unless marked.
Decided by the campaign lead (`claude-eeacfe1b`, Fable) on 2026-12-08.

## AD-1. The change signal is a database trigger, not application code

- Decision: statement-level PostgreSQL triggers on every covered finance table record changes.
- Rejected: Active Record callbacks or a `Finance::Ledger` hook (29 known write paths skip them, and a future
  `update_all` would too); `MAX(updated_at)` (bulk writes do not set it, deletes leave no trace, clock ties);
  logical replication or `xmin` polling (not available or not stable behind the Neon pooler).
- Reverse: `rake finance:materialization:uninstall`. Readers then compute live.

## AD-2. Triggers append to a log; they do not update a counter

- Decision: triggers only INSERT into `finance_change_log`. A refresher turns the log into revisions and facts.
- Rejected: `UPDATE finance_materialization_states SET revision = revision + 1` in the trigger. It adds a row lock
  per owner held to commit, so writers of one owner queue behind each other and can deadlock with existing lock
  orders (per-user ledger lock, account row locks). Inserts cannot.
- Cost: one small row per writing statement and bucket; a log that needs consuming (the refresher deletes what it
  consumes; owners nobody reads are refreshed by `rake finance:materialization:refresh`).

## AD-3. Facts are recomputed per bucket, never adjusted by deltas

- Decision: a dirty (account, month) bucket is deleted and re-aggregated from the ledger.
- Rejected: applying `+new - old` to stored sums. It is faster for one row, but it makes correctness depend on every
  event being applied exactly once and in order, and `MAX`/`MIN`/array measures cannot be un-applied at all.
- Consequence: refresh is idempotent; a missed or repeated event cannot leave a wrong sum once the bucket is dirty.

## AD-4. Freshness is decided inside the reading statement

- Decision: every materialized read returns `fresh` computed by the same statement.
- Rejected: check a revision first, then read (two snapshots: a write between them yields stale facts presented as
  current); a TTL (stale by design); REPEATABLE READ transactions around reads (does not compose with callers that
  are already in a transaction).

## AD-5. Monthly grain, own denomination, no conversion

- Decision: facts are exact sums per account, month and denomination. Conversion and rounding stay at read time.
- Rejected: storing reporting-currency totals. They depend on rate sheets, on the reporting currency setting and,
  for stale rates, on today's date; each would need its own invalidation, and per-row rounding means a monthly sum
  cannot reproduce today's figures to the minor unit.
- Rejected: daily grain (30 times the rows for the same boundary-month cost) and a running-balance column (one
  back-dated entry rewrites every later row).
- Converted sums are a separate layer, AD-12.

## AD-6. Per-owner try-lock; readers never wait

- Decision: the refresher takes `pg_try_advisory_xact_lock(owner)`. If another refresher holds it, the reader
  computes live.
- Rejected: a blocking lock (a slow rebuild would stall every read of that owner); a global lock; session-level
  advisory locks (unsafe with transaction pooling: the lock stays with a server connection another client reuses).

## AD-7. D4: keep `schema.rb`, install triggers with a verified installer

- Decision: see ARCHITECTURE.md §3. `schema.rb` remains the schema authority; triggers and functions are owned by
  `BillieFinanceSignal`, checked against the catalog at run time, and the engine is inert without them.
- Rejected: `structure.sql`. It would change how every session and `ops/dev-update.sh` load the schema, needs
  matching `pg_dump` versions on both Macs and CI, and turns every migration diff into dump noise. It also does not
  remove the need for a run-time check, because triggers can be disabled or dropped out of band.
- Rejected: triggers in a migration with raw SQL. `ops/migration_safety.rb` stops the Development update for any raw
  SQL, and a schema load (tests, new databases) would silently lack them.
- Reverse: moving to `structure.sql` later needs no data change; the installer SQL is the content to dump.
- Owner input wanted: none to proceed. The owner may still prefer `structure.sql` (PENDING-OWNER-DECISIONS.md).

## AD-8. Three modes behind one flag, default off

- Decision: `BILLIE_FINANCE_MATERIALIZATION` = `off` | `shadow` | `on`. `shadow` returns live results and reports
  differences. `BILLIE_FINANCE_MATERIALIZATION_STRICT=1` turns a shadow difference into an exception (test runs).
- Reason: adoption per environment without a code change, and a rollback that is one variable.

## AD-9. Readers keep their interfaces

- Decision: `AccountFacts`, `Snapshot`, `SpendingBreakdown` return what they returned. `BalanceSync.summary`,
  `Fx::LedgerValues.new` and `Fx::Portfolio#value` signatures are unchanged (the unmerged FIE branches depend on
  them).
- Rejected: a new "financial read API" that consumers must migrate to. It would create a second definition of every
  figure during the migration, which is the problem the campaign exists to remove.

## AD-10. Recovery repairs derived rows only, once

- Decision: verification failure → one rebuild → still failing → quarantine and live reads. No automatic retry.
- Reason: a mismatch that survives a rebuild from the ledger is a defect in the engine or the signal; retrying
  cannot fix it and would hide it.

## AD-11. The engine version is the digest of the facts SQL

- Decision: `Materialization.engine_version` hashes the aggregate definitions. Changing a definition makes every
  stored state stale and triggers a rebuild on next read.
- Rejected: a hand-maintained version constant (forgetting to bump it serves facts computed by the old definition).

## AD-12. Converted facts are stored as computed by `LedgerValues` and validated by a rate-sheet stamp at read time

- Decision: ARCHITECTURE.md §4a. Values come from the existing Ruby conversion, bucket by bucket; validity against
  rate sheets is recomputed inside the reading statement.
- Rejected: reimplementing conversion in SQL (a second definition of rounding, quotes and sheet selection, with
  different division precision); a trigger on `finance_fx_snapshots` feeding a global log read by cursor (a sheet
  committed late with a lower id than the cursor would be missed for ever); fanning a sheet change out to one log
  row per owner (unbounded growth for owners who never read, and a race with an owner's first build); storing
  per-entry conversions (as many rows as the ledger).
- Cost: the first read after a month becomes invalid pays the row-by-row conversion of that month once; a daily
  sheet invalidates the current month (and the next, in the last 7 days of a month) only.
- Limit: per-entry FX evidence is not stored, so callers must declare `evidence: false` to be served.
