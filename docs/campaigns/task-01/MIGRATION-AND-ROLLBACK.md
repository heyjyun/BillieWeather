# Migration, rollout and rollback

State on 2026-12-08: the automatic Development update deployed the engine's commits (`ops/dev-update.sh status`),
which applied the additive migrations to the Development database. Nothing else in this document has been done
anywhere: no trigger is installed, the mode is `off`, and Production was not touched. The engine is inert until the
steps in §2 are taken.

## 1. What a deploy of `main` does by itself

- Migrations `20261208160000_create_finance_materialization` and `20261208170000_create_finance_flow_valued_facts`
  create eight empty tables. Both are additive (`ops/migration_safety.rb`: additive), so `ops/dev-update.sh` applies them to Neon `development` automatically.
- No trigger is installed. `Finance::Materialization.signal?` is false, so every reader computes live as before.
- Cost while off: one catalog query per process every 30 seconds only when the mode is not `off`; none when `off`.

## 2. Enabling (per environment; owner-authorized for Production)

1. **Install the signal** with a role that may create functions and triggers (the migration role, not the
   restricted runtime role):
   `bin/rails finance:materialization:install`
   Expected output: `finance signal: installed (<fingerprint>)`. From now on every write appends to
   `finance_change_log`. Readers are still live.
2. **Check grants**: the runtime role needs INSERT on `finance_change_log` and USAGE on its sequence, and full DML
   on the five other tables. `ops/neon-release-provision.sql` default privileges cover tables created by the
   migration role. If a write fails with "permission denied for table finance_change_log", grant and retry; nothing
   was written (the trigger runs inside the writing statement).
3. **Shadow**: set `BILLIE_FINANCE_MATERIALIZATION=shadow`. Readers return live results and compare. Watch
   `bin/rails finance:materialization:status` for `events (7 days) shadow_mismatch`. Expected: none.
4. **Verify**: `bin/rails finance:materialization:verify` (exit status 0).
5. **On**: set `BILLIE_FINANCE_MATERIALIZATION=on`.
6. **Schedule** (recommended once on): `finance:materialization:refresh` every few minutes and
   `finance:materialization:verify` daily. Without the refresh job the log of owners who never read grows; reads
   stay correct.

Reinstall after every deploy that changes `lib/billie_finance_signal.rb` (the status task shows `signal installed:
false` with the expected fingerprint when it is out of date; readers are live until then).

## 3. Rollback, cheapest first

| Step | Effect | Data |
| --- | --- | --- |
| `BILLIE_FINANCE_MATERIALIZATION=off` | readers compute live at once | facts keep being marked dirty; nothing lost |
| `bin/rails finance:materialization:uninstall` | triggers and functions removed; writers back to pre-engine cost | log stops growing; a later install starts a new epoch, so old facts are never served |
| `TRUNCATE` the eight engine tables (`Finance::Materialization::TABLES`) | frees storage | derived data only |
| Roll back the two migrations | drops the eight tables | derived data only; uninstall first |

No step touches an authoritative table, so no rollback needs a data restore.

## 4. Failure modes during rollout

| Symptom | Meaning | Action |
| --- | --- | --- |
| `signal installed: false` after install | triggers disabled, `session_replication_role` not `origin`, or code and database fingerprints differ | reinstall with the deployed code |
| `shadow_mismatch` events | a reader's materialized result differed from live | keep `shadow`; run verify for that owner; report with the event's `reader` |
| `quarantined` owners | facts differed from the ledger twice | readers are live for them; investigate, then `finance:materialization:rebuild USER_ID=n` |
| `error` events | the materialized path raised; the live result was served | read `details.error` |
| log row count grows without bound | no reader and no refresh job | schedule `refresh` |

## 5. Not verified

- Neon (pooler, restricted role, PostgreSQL version): no credentials on this machine (decision D2). Everything was
  run on a local PostgreSQL 18 scratch cluster.
- Production data volumes. Benchmarks use synthetic books (BENCHMARK-RESULTS.md).
