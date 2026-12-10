# Failover write invariants: who may commit, and what enforces it

Workstream 08 of the Fable deep architecture campaign (2026-12-10). This is the contract for write ownership
between the local primary (Mac mini, PostgreSQL 18) and the cloud standby (Neon + Cloud Run). The protocol itself
is in [FAILOVER_PROTOCOL.md](../campaigns/local-first-production/FAILOVER_PROTOCOL.md); this file states what must
always hold, which layer enforces each statement, and what was observed in simulation. Nothing here was run against
Production: every result comes from disposable PostgreSQL 18 clusters, the Rails test database and mocked
Cloudflare bindings.

"Database" means PostgreSQL refuses the write whatever the application does. "Application" means the code has to
ask. "Procedure" means a person or a tool has to follow a rule.

## The invariants

| # | Invariant | Local primary | Cloud standby |
| --- | --- | --- | --- |
| I1 | At most one writer epoch can commit application data at a time | Coordinator (one record, compare-and-swap on `epoch`), lease bound on the Mac's monotonic clock | Application: every write transaction locks the fence row `FOR SHARE` and compares epoch and writer |
| I2 | A writer that lost ownership cannot commit after the flip | **Database** for sessions that do not override the default (`default_transaction_read_only = on` + every earlier backend terminated). **Application** for the one code path that overrides it (job processes, lease re-read at BEGIN and before COMMIT) | **Application** only (see "Cloud side" below). Database enforcement is prepared as patch 01 |
| I3 | No acknowledged write is lost in a controlled failover | Coordinator: Cloud is promoted only when Neon attests `applied_lsn ≥ seal`, and the seal is read after the fence closed | n/a |
| I4 | Failback cannot resurrect stale rows | Procedure + agent: the Mac bumps the Neon fence, replays Neon → local with the gate closed, verifies, then recreates the slot | Application: stale-epoch transactions are refused after the bump |
| I5 | A standby process writes only under a grant | n/a | **Application, default deny** (this workstream): no epoch in the execution context means read-only transactions |
| I6 | A job runs on one side only | Application: signed lease file, re-read at BEGIN, before COMMIT and before each external side effect | Application: fence row re-read `FOR SHARE` in every transaction; Scheduler triggers paused by procedure |

## Local side: what the database fence guarantees

`ops/local-production/agent/billie_agent/fence.py` closes the gate with `ALTER SYSTEM SET
default_transaction_read_only = on`, a reload, and `pg_terminate_backend` for every non-superuser backend that
started before the reload was visible. Observed (`two_cluster_sim.py`, scenarios L1 to L9, against the real
`fence.py`):

- A transaction open at the flip cannot commit (L1). A writer that reconnects is read-only, in a transaction and
  in autocommit (L2). A session that set its own override before the flip is terminated with the rest (L3). A
  streaming writer stops between two chunks (L4).
- Six writers committing continuously while the fence closes: 2,810 acknowledged commits, none lost, none
  acknowledged after the close returned, row count unchanged afterwards (L5). So the commit LSN read after the
  close is a true upper bound of what clients were told, which is what I3 needs.
- A prepared transaction keeps the fence unsealed, so no seal is reported (L6). A closed fence survives an
  unclean stop (L9b).

Boundaries, all observed:

- **The fence is a session default, not a privilege (L7).** A runtime-role session that connects with
  `-c default_transaction_read_only=off`, or runs `SET TRANSACTION READ WRITE`, commits behind a closed fence, and
  `fence.state()` still reports `sealed`. PostgreSQL has no way to forbid a user-settable parameter. The
  application overrides the default in exactly one place: `BillieJobGuard::Adapter#begin_db_transaction` in a
  process-enforced job. That path now re-reads the lease before it makes the transaction writable (it used to
  check only before COMMIT). The agent's own tools (`db.py`, sync, failback) override it on purpose and run as
  the cluster superuser.
- A commit that does leak is detected after the fact: the next heartbeat reports a commit LSN above the seal, the
  coordinator opens `commit_after_seal` and blocks promotion. Detection, not prevention.
- **The epoch gate is not wired in (L8).** `billie_agent.assert_write_epoch(expected)` refuses a stale epoch and a
  closed gate even for an overriding session, but nothing in Rails or identity-api calls it. Local web requests
  have no application-level epoch check at all; they rely on the session default.
- **After an unclean stop with the gate open, PostgreSQL is writable before the agent runs (L9).** The agent's
  first act is to close the fence, but launchd starts the database, the services and the agent independently.
  This cannot produce two writers (Cloud is promoted only after a seal, and a crash sends none), so it breaks
  only the rule "no lease, no local write". Closing it needs a boot-time default in the cluster start script
  (owned by the migration lead; listed in WS08.md).

## Cloud side: the fence row and default deny

`billie_release.write_fence` (one row: `epoch`, `writer`) lives only in Neon. Observed (scenarios N1 to N7):

- Two instances under the granted epoch both commit (N1). The Mac's bump `UPDATE ... SET epoch = E, writer =
  'none' WHERE epoch < E` waits for an in-flight cloud transaction that holds the share lock; that commit lands
  before the bump and is part of what failback replays; the next stale-epoch transaction is refused (N2). A stale
  writer that reconnects is refused, and so is the failback epoch itself (N3). A newer coordinator epoch
  re-claims the row after an interrupted failback (N4).
- The runtime role cannot delete, insert, truncate or drop the row (N6).

Boundaries:

- **Nothing at the database stops a runtime-role write that skips the check (N5).** Neon has no read-only
  default (a session setting would leak through the pooler). Before this workstream these paths skipped it:

  | Path | Before | Now |
  | --- | --- | --- |
  | Lazy response body (Billie Command stream), write mode | fenced since `63e770e6` (verified independently) | fenced |
  | `ActionController::Live` action | fenced (Rails copies the execution state into its thread) | fenced |
  | **GET that writes, write mode** (session touch, OAuth callback, e-mail confirmation link) | unfenced | fenced: every method carries the epoch |
  | **Thread started by a request** | unfenced, also in read-only mode | read-only transaction |
  | **In-process async job** (`FinanceKnowledgeJob`, `AccountSecurityDeliveryJob`) | unfenced, runs after the response | carries the request's epoch (`BillieWriteFence::JobEpoch`); refused once the epoch is stale |
  | **Lazy body of a read-only GET** | writable | read-only (`BillieStandby::ScopedBody`) |
  | **Console, rake task, boot hook in a standby process** | writable | read-only unless a guarded Cloud job |

- **The runtime role can set the fence row to any value, also backwards (N6b).** `UPDATE` is granted because the
  claim needs it; there is no monotonic guard. Honest code never does it. Patch 01 adds a trigger.

### Default deny (contract)

In a process with `BILLIE_STANDBY_ROLE=standby`, `config/initializers/zz_billie_standby.rb` sets
`BillieWriteFence.default_deny`. From then on, in `lib/billie_write_fence.rb`:

1. A context with an epoch (`with_epoch`: HTTP in write mode for every method, a cable action, a job that carries
   its request's epoch) is fenced as before: row locked `FOR SHARE` right after `BEGIN`, compared, rolled back on
   mismatch; a write statement outside a transaction is checked just before it runs.
2. A Cloud job that passed `BillieJobGuard` in fence mode is fenced by the job guard (same row). Outside a
   transaction it is exempt only when the whole process is enforced (`BillieJobGuard.enforce!`, session read-only
   by default in PostgreSQL); a thread-level `with_enforcement` does not make PostgreSQL refuse an autocommit write,
   so such a statement is denied by rule 3 (review finding, test "a guarded job enforced only on its thread").
3. Every other context is denied: `SET TRANSACTION READ ONLY` right after each `BEGIN`, and a write statement
   outside a transaction raises `ActiveRecord::ReadOnlyError` before it reaches the database.
4. `BillieWriteFence::Fenced` is a subclass of `ActiveRecord::ReadOnlyError`, so code that tolerates a read-only
   refusal on a read path (`UserSession#touch_use`, the cache store) tolerates a fenced one. The flip side: the 19
   files with `rescue ActiveRecord::ActiveRecordError` (for example `billie_command/gateway.rb`,
   `account_deletion.rb`, `finance/financial_data_controller.rb`, `smart_command/executor.rb`) turn a fence refusal
   into their generic failure instead of "changes paused". Nothing is written; only the message is less precise.
5. Statement classification (`write_query?`) is by the leading keyword: `WITH … DELETE … RETURNING` used as a
   read and `SELECT some_writing_function()` count as reads, so outside a transaction rule 3 does not stop them.
   None exists in the application today; the Neon role default (patch 01b) is what would close it in the database.
6. `BILLIE_STANDBY_UNFENCED_WRITES=maintenance` switches default deny off for one owner-run maintenance process.
   Never set it on a service.

Rule 3 is still enforced by the application (the adapter), but it no longer depends on every author remembering
the fence: a new thread, job or hook is read-only until someone gives it an epoch. Local Production and
Development are untouched (no standby role, no epoch, no query added).

### Database enforcement on Neon (prepared, not applied)

`docs/campaigns/fable-deep-architecture/patches/ws08/01-neon-fence-hardening.*`: a monotonic trigger on the fence
row (safe to apply at any time), and, separately in `01b-neon-role-read-only-default.sql`, `ALTER ROLE billie_rails_runtime SET default_transaction_read_only = on` on
Neon with `SET TRANSACTION READ WRITE` issued by the fenced path. Scenario N7 shows the SQL works: an unfenced
write fails with `ReadOnlySqlTransaction`, the row cannot move backwards, the fenced path still commits. The role
default must wait for an application change that wraps fenced writes issued outside a transaction (`update_all`,
`insert_all`, the cache store's counters); with the default alone they would all fail in failover-write.

## Single points of failure and their blast radius (PWA-170)

Derived from the constants at HEAD (`ops/cloudflare/coordinator.mjs` `LEASE_MS` 90 s; agent `config.py` heartbeat 20 s,
`lease_safety_ms` 10 s, `fence_lead_ms` 15 s), not measured by a drill. "Fail closed" is the intended behaviour
everywhere; the table states what each failure costs.

| Component | If it fails | Writes | Recovery |
| --- | --- | --- | --- |
| Mac mini, its power, PostgreSQL | Local Production down | None until the coordinator fails over (5 min to read-only Cloud; Cloud writes only after a seal, which a crash never sends) | Owner restarts the Mac (FileVault unlock, PWA-167); failback |
| Home internet link | Heartbeats stop | Local fence closes after ~65 s of failed heartbeats (lease 90 − safety 10 − lead 15); every non-superuser backend is terminated | First granted heartbeat reopens the gate |
| Cloudflare (Worker, Durable Object coordinator, tunnel, DNS) | No lease for anyone; public traffic stops | Same as the internet link: local read-only after ~65 s; Cloud cannot be promoted either | Cloudflare recovers; no second path exists |
| Coordinator HMAC key, job lease key | Heartbeats or job leases refused | Local read-only; jobs refused | Owner restores the key (Secret Manager / Mac secrets) |
| Neon standby | Standby stale | None locally; RPO grows (PWA-169); promotion blocked while `applied_lsn` < seal | Neon recovers; sync catches up |
| Backup GPG key | Backups cannot be decrypted | None | Key escrow (PWA-166) |
| Owner | FileVault unlock, failback, owner decisions | Depends on the step | Documented procedures only |

Open design question (reserved for Fable with the migration lead, WS08.md): whether a blip of about one minute in
the control plane should close the fence and terminate connections, or whether a longer lease, a heartbeat retry over a
second network path, or a connection-preserving fence is preferable. Each trades local availability against how fast
Cloud may take over.

## Reproducing

```
# Rails: escape paths and default deny (13 tests, including the thread-guard autocommit case), job lease at BEGIN
TEST_ENV_NUMBER=<tag> RAILS_ENV=test bin/rails test test/lib/billie_write_fence_escape_test.rb \
  test/lib/billie_standby_test.rb test/lib/billie_job_guard_test.rb
# Two clusters, real fence.py and fence.sql, 19 scenarios (14 PASS, 5 BOUNDARY)
cd docs/campaigns/fable-deep-architecture/patches/ws08/sim && \
  uv run --python 3.13 --with 'psycopg[binary]' python two_cluster_sim.py
```

## D04 availability and writer-term decisions

**Lease policy.** Retain the 90-second grant, 20-second heartbeat, 10-second safety deduction and 15-second local fencing lead. The local cutoff is 65 seconds after the last successful heartbeat's monotonic send time. A lost response never extends it. Two missed renewals can recover at second 60; a grant delayed past the cutoff requires a new gate-open check. A negative grant closes the local gate immediately. Keep the existing coordinator hysteresis (five minutes and three failed observations for failover; 60 seconds of continuous health for failback) and its separate 30-second post-expiry margin. A network partition can make both sides read-only. Extending the grant to preserve local service would also lengthen the time before the other writer can safely start. Change these durations only after measuring actual renewal latency, fence-close duration and outage frequency.

**Transaction budget.** Set a design target of five seconds per fenced database transaction. The implementation should report elapsed time and abort a transaction at the limit, including time spent waiting or idle inside the transaction. A per-statement timeout alone cannot bound multiple statements. Perform provider calls and other network I/O outside the fenced transaction. FX synchronization should claim a renewable, expiring, uniquely identified fetch in a short transaction, fetch outside, then publish in a fresh transaction after checking both grant and claim identity. A superseded fetch cannot overwrite a newer one. Retention should commit a bounded row batch per owner and recheck the epoch before the next batch. An interrupted batch can resume from durable progress. Give the ownership-change transaction a five-second lock wait per attempt and a 30-second monotonic deadline across attempts. On expiry keep the gates closed, report the pending transition and retry after a new coordinator check. These are implementation budgets pending workload measurements, not measured failback times.

**Local epoch and feed identity.** Require the local epoch/closed-gate check in the same database transaction as each application write, including web, identity and jobs; the existing lease watchdog and cloud transaction check still apply. A process starts read-only until it observes a valid grant. Feed a client the coordinator's granted writer term, scoped to a persistent deployment lineage. A heartbeat renewal in the same term leaves cursors valid. A writer transition, failback to the same physical database, or a recovery into a new lineage invalidates the old cursor even if the restored sequence number happens to match. A read-only origin can serve a snapshot only with an attested matching term and data watermark. Without a verified grant and watermark, the feed stays unavailable. Preserve local device edits while the service is unavailable. This contract does not establish that the required local transaction gate is already deployed.

**Operations and evidence.** The normal-path synthetic scenarios exercise renewal, expiry and recovery with the repository's lease class and mocked coordinator bindings. They do not measure network, database lock-hold percentiles, or the migration lead's final patch series. Before operational adoption, verify the final series and measure those times. The owner selects the PWA-168 incident channel and recipient. A coordinator e-mail can report a live coordinator's incidents; an independently hosted heartbeat-age monitor can also report loss of the coordinator. Neither channel grants authority to promote a writer. Incident notifications should contain state, term and elapsed time only.
