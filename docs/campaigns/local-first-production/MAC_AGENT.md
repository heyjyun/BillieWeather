# Mac-side Production agent (W7b)

Status: IMPLEMENTED and TESTED offline (disposable PostgreSQL 18 clusters, in-process fake coordinator). Not deployed, not
running on this Mac, nothing here is LIVE VERIFIED. Implements the Mac side of [FAILOVER_PROTOCOL.md](FAILOVER_PROTOCOL.md) §7 and §9.

Code: `ops/local-production/agent/` (`billie-agent` entry, package `billie_agent/`), service hooks `ops/local-production/services.d/agent`
and `services.d/job`, CLI wiring in `lib/billie_prod/cli.py`. Python 3.9-compatible, stdlib + psycopg 3. It runs with the identity
runtime venv (`$BASE/runtime/identity-venv/bin/python`, built by `billie-production deploy`), as LaunchDaemon
`com.billieweather.prod.agent` (`run-service agent` → `services.d/agent` → `billie-agent run`), user `_billieprod`.

## 1. Threads and processes

| Part | What it does |
| --- | --- |
| lease thread | heartbeat every 20 s, folds answers into the lease, opens/renews/closes the fence, checks the deadline every 0.5 s |
| watchdog (child process) | dead-man's switch: closes the fence at `deadline − fence lead` on its own, and immediately when the agent dies (stdin EOF) |
| scheduler thread | Neon sync, slot monitoring, backups, resource monitoring, jobs, notification delivery and digest |
| children | `sync-session`, `backup.sh run`, `services.d/job <name>`: all non-blocking, polled, output to files |

The agent keeps no database connection open between operations (renames during failback, restarts).

## 2. Lease and heartbeat (§6, §7.1–7.3)

- Signing: `HMAC-SHA256(COORDINATOR_HMAC_KEY, "BILLIE-EDGE-V1\n" + METHOD + "\n" + PATH + "\n" + TS + "\n" + NONCE + "\n" + hex(sha256(body)))`.
  The unit test checks the Python signature against `ops/cloudflare/worker.mjs`'s `sign()` (node). Nonce: 32 chars of `secrets.token_urlsafe`.
  Timestamps: Unix ms, strictly increasing for heartbeats and persisted (`state/control.json`), so a restart or a clock step back cannot
  produce a 409; the edge clock offset learned from `server_time` is applied (capped at ±50 s).
- Key: `BILLIE_COORDINATOR_HMAC_KEY` (from `$BASE/secrets/*.env`) or `$BASE/secrets/coordinator-hmac-key`. URL `BILLIE_COORDINATOR_URL`
  (default `https://api.billieweather.com/__billie/edge/v1/`). Without a key the gate never opens (fail-safe; pre-cutover use
  `billie-agent fence unfence-standalone`, refused once a key exists).
- Body: `renew`, `writable`, `standby_schema_ok`, `health {rails, identity, postgres}` (HTTP `/up` on 3100, `/health` on 8200, `SELECT 1`),
  and both LSNs or neither:
  - `last_local_commit_lsn` = end LSN of the newest COMMIT that logical decoding of the standby slot can see (peek to the end, publication
    `billie_standby`); with nothing pending, the slot's `confirmed_flush_lsn`. Same LSN space as neon_sync's `applied_lsn`. Read **after**
    the fence state in the same heartbeat, so a sealed report's LSN is taken with the fence in effect.
  - `neon_applied_lsn` = the slot's `confirmed_flush_lsn` (advanced only after the Neon commit, so never above what Neon applied; read
    locally, Neon is not woken).
  - Both are omitted when Postgres is unreadable, the slot is missing, or the applier holds the slot. Never cached.
- Lease (`lease.py`): `t_send` is taken from the system-wide `CLOCK_MONOTONIC` (on macOS it counts sleep and is shared between processes;
  Python's `time.monotonic()` does not count sleep). Deadline `t_send + lease_ms − 10 s`. Only a successful answer with
  `lease_granted && writer=local && mode=normal` and an epoch ≥ every epoch this Mac ever accepted grants; any other successful answer
  closes the gate at once; failures (network, 401, 409, 5xx, timeouts) change nothing, so the gate closes at the deadline. The HTTP timeout is
  bounded so the thread is always back before the close point. Epoch floor and deadline persist in `state/lease.json` (deadline only for the
  same boot, `kern.boottime`).

## 3. Write fence (§7.4, §7.5)

`fence.close()`:
1. gate file `state/write-gate.json` → closed (`writable:false, writer:none`);
2. `ALTER SYSTEM SET default_transaction_read_only = on; SELECT pg_reload_conf()`;
3. wait until a fresh plain session sees `on` and take `T = clock_timestamp()` (server clock, no skew). Every backend has then been signalled
   and applies the reload before its next command, so every transaction that starts after T is read-only;
4. terminate (`pg_terminate_backend(pid, 2000)`, repeated until none remain) every **non-superuser** client backend that started before T:
   runtime roles, jobs, migrations, human psql sessions (lead security review H3). That aborts any transaction that might still be read-write,
   including idle-in-transaction ones and sessions with a session-level override. Superuser sessions are the cluster owner's own tooling;
5. check holes: `pg_db_role_setting` overrides of `default_transaction_read_only`, prepared transactions;
6. record in `billie_agent.lease` (schema `billie_agent`, not published, not in Neon).

Sealed (= may report `writable:false`) only when 3–6 hold; `fence.state()` re-verifies it for every heartbeat. A second close keeps the first T
(no repeated session drops). `open_gate()` only after a granted lease with ≥ fence lead + 2 s left: row → open with epoch and deadline,
`ALTER SYSTEM RESET`, reload, wait until a fresh session sees `off`, gate file → open. The agent sends the new deadline to the watchdog and waits for
its acknowledgement **before** opening.

Defaults: lease safety 10 s, fence lead 15 s (closing starts 25 s before the coordinator-side `lease_expires` at the latest), heartbeat 20 s.
After a seal, the agent alerts (`seal-violation`, critical) if a later heartbeat sees a higher commit LSN, and reports the true value.

Threat model: protects against honest code continuing to write. A non-superuser role could still `SET default_transaction_read_only = off`
in a session opened after the fence; the application never does. During the 5-minute window before failover, GETs that write fail (see
APP_CHANGES.md §2 for the app-side read-only handling).

Gate file `state/write-gate.json` (agent-internal state, unsigned): `{"epoch", "writer": "local"|"none", "writable", "lease_expires_at"
(Unix s, = agent deadline − fence lead), "deadline_unix", "open", "reason"}`, mode 0644, atomic rename. Applications read the signed **job lease file** instead (§7). In-database check for jobs:
`SELECT billie_agent.assert_write_epoch(<epoch>)` (SECURITY DEFINER, raises 25006 if closed, epoch changed or deadline passed).

## 4. Neon sync scheduler

- Runs `sync-session` (Neon pre-check of `billie_release.write_fence` and `schema_migrations`, then `neon_sync.py run-once`, plus `verify` once a
  day at or after `BILLIE_SYNC_VERIFY_HOUR`=4 local, in the same session) every `BILLIE_SYNC_INTERVAL`=1800 s, **only while mode=normal,
  writer=local, the lease is valid and the gate is open** (lead security review). Never in failover-readonly/-write/failback or during a
  failback. Consequence: Neon is not caught up after a seal (see §9, open issue 1).
- Budget (`state/neon-budget.json`): compute = session wall time + 300 s autosuspend tail (overlaps counted once) × `BILLIE_NEON_CU`=0.25,
  against 100 CU-h; egress estimate 256 KB per run + 2 MB per verify against 5 GB. Interval doubles (≤ 6 h) while the used or projected month
  share is > 70 %, halves once < 50 %; each change is notified. Default projection: ~32 CU-h/month (tested). Never upgrades.
- `standby_schema_ok` = last run-once exit 0 (fingerprint equal) AND Neon `max(schema_migrations.version)` equals
  `schema_migrations_version` in `state/standby-release.json` (written by the release workflow for the deployed Cloud Run revision; absent ⇒
  false) AND standby not stale.
- Slot (every 60 s, local query only): `wal_status != reserved` → warning/error; retained WAL ≥ 50 % / 80 % of `max_slot_wal_keep_size` →
  warning/error; `lost` → critical `standby-stale`, sync stops, `standby_schema_ok` false (re-initialise under a write freeze; nothing is
  dropped). Exit 4 (schema drift), 6 (Neon fenced), 7 (re-copy needed), 8 (LSN regress) → critical at once; others → warning, retry in 5 min. Sync older than 3
  intervals → `sync-lag`.

## 5. Backups and monitoring

- Daily `backup/backup.sh run` from `BILLIE_BACKUP_HOUR`=3 local; postponed in 15-min steps while 1-min load per core > 0.6 or memory pressure
  ≥ warning, forced after 6 h; ≤ 3 attempts a day; retention and failure records by backup.sh. Needs `BILLIE_BACKUP_GPG_RECIPIENT` and the
  public key in `state/gnupg` (as `billie-production backup` prepares it).
- Every 60 s (`state/monitor.json`): disk free (warn 15 GB, critical 6 GB), `kern.memorystatus_vm_pressure_level`, swap (`vm.swapusage`, warn
  2 GB), log directory size (warn 1 GB), PostgreSQL reachability and connections (> 80 %). The agent's own log `logs/agent.jsonl` rotates at 20 MB × 3.

## 6. Notifications

JSON records in `state/notifications/` (same format as backup.sh), de-duplicated per (kind, key) for 1 h (critical) to 24 h (info), an
escalation is always new. Delivery every 30 s: every undelivered record (agent and backup.sh) is marked delivered with its channels;
`osascript display notification` only when the agent runs as the console user (a LaunchDaemon as `_billieprod` has no GUI session, so in
Production the channel is the file plus the coordinator's own e-mail on transitions). FAILOVER_PROTOCOL.md defines no Mac→Worker notify path.
Daily digest `digest-<UTC day>.json`.

## 7. Jobs and the job lease file (D4)

fx (hourly :07), identity-retention (hourly :23), privacy-retention (daily 09:41 UTC), command-retention (daily 04:41), insight-outcomes (hourly :17),
receivables-sweep (daily 05:23) via `services.d/job` with the APP_CHANGES.md §4 commands (`rake billie:job:guard ...`). `BILLIE_AGENT_JOB_LIST` (config.py) still defaults to the first three. Start only with the gate
open and ≥ `BILLIE_JOB_MIN_LEASE_S`=30 s left; terminated (process group) when the gate closes, the epoch changes or a failback starts; once per period, ≤ 3 attempts.
Env: `BILLIE_JOB_EPOCH`, `BILLIE_JOB_NAME`, `BILLIE_JOB_PERIOD`, `BILLIE_JOB_LEASE_FILE` (= `state/job-lease.json`), `BILLIE_JOB_DEADLINE_UNIX`.

**Job lease file** (`jobs.py`; format and reader rules in APP_CHANGES.md §4): `state/job-lease.json`, `{v, epoch, writer, writable, issued_ms, valid_until_ms, lease_expires_at, reason, sig}`,
mode 0644, written by `_billiepg` (the service account can read, not write), atomic (temp file + fsync + rename + directory fsync). `valid_until` = wall now + (monotonic remaining − fence lead −
`BILLIE_JOB_LEASE_MARGIN_S` 5 s), capped at 600 s. `sig` = HMAC-SHA256 with `BILLIE_JOB_LEASE_KEY` or `$BASE/secrets/job-lease-key` (32+ random bytes, readable by the agent account and the service
account, created by the owner/installer, never printed or logged), else a `sha256:` integrity field only (detects corruption, not a deliberate writer; Production should have the key).

Hook for the agent loop:
- `JobRunner.tick()` already calls `sync_lease(now)` on every scheduler pass (1 s), which republishes at most every 2 s (immediately when the epoch or the open/closed state changes). No change to `agent.py` is needed
  for correctness: the file is time-limited and a stopped agent leaves a lease that ends at its `valid_until` (before the agent's own deadline) and is refused as stale after 60 s.
- Recommended in `agent.py` (schema agent's file): after every successful heartbeat that grants/renews the lease call `self.jobs.sync_lease(force=True)`; in `close_fence(...)` (and where the lease is revoked or the epoch
  changes) call `self.jobs.revoke_lease(reason, epoch=...)` as the first action; `self.jobs.stop("agent stopping")` already revokes. Both are idempotent, never raise, and use the monotonic gate view
  (`gate_info()`), so they cannot extend a lease.

Readers re-check before every commit and external side effect (APP_CHANGES.md §4); Puma's FX and valuation threads, ApplicationJob, the rake guard and `identity_api.maintenance` are all covered.

## 8. CLI

| Command | Effect |
| --- | --- |
| `billie-production failover --status` | coordinator `GET status` (HMAC) + local agent state |
| `billie-production failover --local` / `sync` | local agent state only |
| `billie-production sync setup\|run-once\|status\|verify\|drop-slot` | neon_sync.py with the agent's environment |
| `billie-production failback [--dry-run] [--allow-missing-fence] [--drain-s N]` | reconciliation below |
| `billie-agent fence state\|close` | inspect / close the fence by hand |

Installed mode runs these as `_billieprod` from the deployed release with `$BASE/secrets/*.env` loaded.

**Failback** (mode `failback` only): lock `state/failback.lock` (agent pauses sync/jobs/backups, never opens the gate) → close the local fence
(must seal) → Neon `UPDATE billie_release.write_fence SET epoch=E, writer='none' WHERE epoch < E` (refuses without the table unless
`--allow-missing-fence`, which waits 310 s) → refuse if the local slot holds commits Neon never applied → `pg_dump | pg_restore` Neon → new
database `<db>_fb<E>_<ts>` (no plaintext file; `billie_standby` and `write_fence` excluded; owner = owner of the live DB) → copy ownership/grants
from the live DB → verify (per-table count + md5 via neon_sync's digest, sequences, validated constraints, ownership/ACL fingerprint equal to
the live DB) → swap under `ALLOW_CONNECTIONS false` in one transaction (live → `<db>_prefb<E>_<ts>`, kept, connections disabled) → drop the old
slot, create publication + slot, `neon_sync setup`, set Neon `applied_lsn` to the slot start, `verify` → `POST reconciled {epoch E}` (retries
while the coordinator says local is unhealthy). Failure before `reconciled`: Cloud stays fenced, critical notification, new DB kept.
`--dry-run` prints the plan and checks preconditions only.

## 9. Tests (real results, 2026-12-09)

`services/identity-api/.venv/bin/python -m unittest discover -s ops/local-production/tests -p 'test_agent_*.py' -v` → 31 tests OK in about 40 s
(three consecutive runs). Fence/lease (`test_agent_fence.py`, 8): pre-fence writers of every kind (long transaction, idle-in-transaction,
identity role, human psql role) cannot commit after the fence; coordinator blackhole with 5 writer threads (~80k commits) — last commit 3.1 s after
the outage, agent bound 4.6 s, coordinator `lease_expires` 5.6 s, zero commits after the bound (server commit timestamps); sealed LSN equals the
last decodable commit and no commit follows it; reopen only with a granted newer-or-equal epoch; stale epoch never opens; watchdog closes on
parent death and for a hung parent; planned stop seals; unreachable Postgres omits LSNs. Units (20): HMAC = worker.mjs, control client
(401/503/refused, increasing timestamps across restarts), lease rules, budget tail/rollover/projection/back-off, slot thresholds, scheduler
gating + drift alert + stale, backup quiet hour/postpone/force, monitor thresholds, notification dedup/delivery/digest, jobs gating/epoch/
idempotency/termination, CLI wiring. Sync + failback (3): scheduler paused without a lease, applies and verifies with one, heartbeat LSNs converge;
failback refuses to discard unapplied local commits; failback of Cloud inserts/updates/deletes/sequence advance reconciles exactly, keeps the old
DB, re-seeds the slot, preserves grants (identity role still cannot read balances), and a later local write reaches Neon.

## 10. Open issues

1. **Seal catch-up vs. lead rule.** Protocol §7.6 says keep applying in failover-readonly so Neon catches up to the seal; the lead's review rule
   forbids syncing outside normal/local/lease. With the rule, `failover-write` is reachable only if Neon was already at the sealed LSN (no local
   writes since the last batch); otherwise Cloud stays read-only. Decide which applies; the switch is `Agent.sync_allowed`.
2. **Coordinator seal handling.** `coordinator.mjs` silently raises `sealed.lsn` when a later sealed heartbeat reports a higher LSN. It should
   record a `seal-violation` event and block promotion for that episode (the agent alerts locally already).
3. `test_local_production.py` / CLI: `sync`, `failover`, `failback` are no longer stubs (the current test iterates `cli.STUBS`, so it passes).
4. Not exercised: launchd mode (`sudo -u _billieprod`), the real Worker/DO, Neon, osascript delivery, the rake job guard (Ruby side), backups
   under the agent.
