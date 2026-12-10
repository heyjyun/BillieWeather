# Patch 01: database-level enforcement of the Neon write fence (for the migration lead; not applied anywhere)

Files: `01-neon-fence-hardening.sql` (part 1, the trigger) and `01b-neon-role-read-only-default.sql` (part 2, the role
default; do not apply yet). Neon standby only, as the schema owner; idempotent. Simulation:
`sim/two_cluster_sim.py`, scenarios N5, N6b (the gaps) and N7 (the fix).

Why: on Neon nothing at the database stops a `billie_rails_runtime` write that skips the application check (N5), and
the runtime role may rewrite the fence row to any value, also to an older epoch (N6b: `UPDATE` is granted because the
claim needs it).

Two independent parts:

1. **Monotonic trigger on `billie_release.write_fence`** (safe to apply now, no application change): the epoch never
   goes backwards, and the writer changes only with a newer epoch or to `none`. The claim
   (`SET epoch = E, writer = 'cloud' WHERE epoch < E`) and the Mac's bump (`SET epoch = E, writer = 'none' WHERE
   epoch < E`, `failback.py`) both satisfy it. `neon_sync.py` only locks the row.
2. **`ALTER ROLE billie_rails_runtime SET default_transaction_read_only = on`** on Neon. A role default is applied
   when the server connection is made, so it also holds behind the transaction-mode pooler. DO NOT apply it before
   the application (a) issues `SET TRANSACTION READ WRITE` right after `BEGIN` in a fenced transaction, before the
   fence query, and (b) wraps fenced write statements issued outside a transaction (`update_all`, `insert_all`,
   `BilliePostgresCacheStore` counters) in a transaction; otherwise every such write fails in failover-write.
   Identity (`billie_identity_runtime`) needs the same two changes in `Database.transaction()` and its autocommit
   rate-limit counters. This part is an owner decision recorded in WS08.md.

Rollback: `DROP TRIGGER write_fence_guard ON billie_release.write_fence; ALTER ROLE billie_rails_runtime RESET
default_transaction_read_only;`
