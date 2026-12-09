# Edge failover protocol: local primary, Cloud Run standby (W7a)

Status: IMPLEMENTED and TESTED offline (node:test, pytest against disposable PostgreSQL 18 clusters). Not deployed.
Nothing here is LIVE VERIFIED. Owner decisions D2 (safe compensating Neon sync) and D3 (unexpected commit-position
protection) are specified in 2a and 2b below.
Code: `ops/cloudflare/worker.mjs` (routing, control API, cron), `ops/cloudflare/coordinator.mjs` (Durable Object),
tests `ops/cloudflare/coordinator.test.mjs` and `ops/cloudflare/worker.test.mjs`. This implements decisions D3 to D5
in [STATE.md](STATE.md).

## 1. Components

| Component | Role |
| --- | --- |
| Worker `billie-prod-edge` | Public hostnames `api.`, `id.`, apex. Routes each request using the Coordinator's decision, which it caches in the isolate for 5 s. Serves the authenticated control API under `https://api.billieweather.com/__billie/edge/v1/`. A Cron Trigger runs every minute and probes the tunnel origins. |
| Durable Object `Coordinator` | One SQLite-backed instance, named `global`. Holds the authoritative ownership record. All transitions are serialized and committed with a compare-and-swap on `epoch`. |
| Primary origins | The Mac, reached through a named Cloudflare Tunnel: `https://origin-rails.billieweather.com` → Rails, `https://origin-identity.billieweather.com` → identity-api. A Cloudflare Access service token protects both hostnames. |
| Standby origins | The existing Cloud Run URLs `billie-prod-{rails,identity}-575127624994.us-east5.run.app`, with Neon Free as their database. |
| Mac agent | Built by another workstream. It sends heartbeats, holds the write lease, gates local writes, runs the Neon applier and performs reconciliation (§7). |

Legacy mode: when `RAILS_PRIMARY_ORIGIN` and `IDENTITY_PRIMARY_ORIGIN` are both unset, the Worker behaves exactly as
before. It proxies to Cloud Run, the cron returns at once and the control paths answer 404. If only part of the
failover configuration is present, every request gets a 503 (fail closed).

## 2. Ownership record

`{epoch, writer: local|cloud|none, mode: normal|failover-readonly|failover-write|failback, lease_expires,
last_local_commit_lsn, neon_applied_lsn, standby_schema_ok, sealed {lsn, at}, first_failure_at, consecutive_failures,
last_success_at, local_healthy_since, last_probe_*, last_heartbeat_*, cloud_wrote, failback_started_at, neon_applied_max, neon_report {at, epoch, applied_lsn, fence_epoch, fence_writer,
applied_epoch, applied_mode}, last_heartbeat_lsn_missing, incident}`.
Events are stored as separate rows `event:<seq>`. The last 200 are kept and the status endpoint returns them.

`epoch` is the fencing token. Every transition increments it. The record starts at `{epoch 1, writer local, mode normal}`.

| From | Condition | To (epoch+1) |
| --- | --- | --- |
| normal | local unavailable continuously for ≥ 5 min, with ≥ 3 failed observations | failover-readonly, writer none |
| failover-readonly | local healthy continuously for ≥ 60 s (Cloud never wrote) | normal, writer local |
| failover-readonly | promotion conditions (below) | failover-write, writer cloud |
| failover-write | local healthy continuously for ≥ 60 s | failback, writer none (Cloud fenced) |
| failback | authenticated `reconciled` call with the current epoch, and local healthy | normal, writer local |
| failback | local unavailable continuously for ≥ 5 min | failover-write, writer cloud |

**Promotion (Cloud gets write ownership).** All of the following must hold:

- `now ≥ lease_expires + 30 s`. The old primary is fenced by its own lease contract.
- A sealed report exists. The Mac sent `writable:false` together with a `last_local_commit_lsn`, and it has
  received no lease since then. The DO never grants a lease outside `normal`/`local`.
- `neon_applied_lsn ≥ sealed.lsn`. Neon has applied every local commit. The seal LSN never moves once set (a higher
  commit LSN after the seal is an incident, 2b). The newest sealed heartbeat must carry its LSNs: a heartbeat with
  `postgres: true` but no LSNs (the slot was busy) means "not caught up" until the next one arrives.
- **Neon attests its own position** (`neon-report`, 2a) at or after the seal, under the current epoch: applied LSN ≥
  the seal, `write_fence.writer ≠ cloud`, `write_fence.epoch ≤` the coordinator epoch.
- **No open incident** (2b).
- `standby_schema_ok` is true in the latest heartbeat.
- Local is still unable to serve. Either a tunnel probe failed after the seal, or the Mac reports unhealthy services.
  A Mac that is only coming back fails back instead of promoting Cloud.

If the Mac crashes (power loss), no sealed report arrives, so Cloud stays read-only. This is intentional. Any local
writes after the last applier batch are not in Neon, and letting Cloud write could collide with them (sequences,
duplicate transactions). The standby RPO stays the batch interval (D2). This protocol does not claim zero data loss.

## 2a. Compensating Neon sync (D2)

While the coordinator is in `failover-readonly` the Mac, if it is still up and sealed, keeps pushing the commits it
already made so that Neon reaches the seal and promotion becomes possible. Nothing else changes: single writer stays
strict, and the Neon -> local direction exists only inside failback reconciliation (7.8).

Rules, all enforced in `ops/local-production/sync/neon_sync.py run-once --compensating --epoch E --seal-lsn S`:

- **Only the applier writes.** The apply transaction first takes `billie_standby.sync_state` and then
  `billie_release.write_fence` `FOR UPDATE`. That is a compare-and-swap inside the same Neon transaction as the batch:
  `writer = 'cloud'` stops the run (exit 6), `fence.epoch > E` stops it (exit 10), an unreadable or missing fence
  table or row, a missing privilege, or a lock wait over 15 s (`BILLIE_SYNC_FENCE_LOCK_TIMEOUT`) stops it (exit 9,
  fail closed). Because the applier holds the row for the whole batch, a promotion (Cloud's `UPDATE ... SET epoch =
  <req>, writer = 'cloud'`) either waits until the batch has committed whole, or has already committed and the batch
  never starts. A batch that fails midway rolls back entirely, and the slot is advanced only after the Neon commit.
- **Never past the seal.** `--seal-lsn` is the LSN the Mac reported to the coordinator. A source commit above it
  means the local fence leaked: nothing is applied and nothing is acknowledged (exit 11, `lsn_beyond_seal`). A Neon
  `applied_lsn` already above the seal is refused too (exit 11, `applied_beyond_seal`).
- **Compensating needs proof.** The Mac session re-derives its plan on every run instead of trusting the scheduler: a
  persisted coordinator answer no older than 180 s with `mode = failover-readonly`, `writer = none` and an integer
  epoch; no failback running; `fence.state` reports the local database read-only with no pre-fence backend, no
  override and no prepared transaction; the seal LSN is known. Anything else is exit 9 with nothing applied.
- **Stop before promotion.** The coordinator promotes only on its own record and the rules in section 2. The first
  Cloud write transaction carries the new epoch (8.5), so any applier transaction that starts afterwards sees
  `fence.epoch > E` or `writer = cloud` and aborts, and a heartbeat in `failover-write`/`failback` never starts one
  (the scheduler runs compensating sessions only for a fresh `failover-readonly` answer).
- **Attribution.** Every applied batch records `applied_epoch` and `applied_mode` (`normal` or `compensating`) in
  `billie_standby.sync_state` (columns added idempotently by the applier itself).
- **Report.** After every run (also a refused one) the session reads Neon (`neon_sync facts`: applied LSN, applier
  epoch and mode, fence epoch and writer) and POSTs it to `neon-report`. That report, not the local slot, is the
  coordinator's evidence about Neon. Cadence: every 20 s until caught up, then every 300 s; failures retry after 300 s.
  Neon budget: the scheduler accounts these sessions like any other (CU-hours and egress), and nothing runs outside
  `failover-readonly` besides the normal interval.

Exit codes of `run-once`: 0 ok, 2 bad arguments, 4 schema drift, 6 fenced (cloud), 7 missing row (re-copy), 8 applied
LSN would regress, 9 fence/plan unreadable, 10 epoch moved, 11 beyond the seal.

## 2b. Commit-position protection (D3)

The coordinator blocks promotion (and keeps Cloud read-only) and opens an **incident** when the commit positions it
sees cannot be explained by a legitimate compensating sync. An incident is an event (`incident`, with `kind`), a
public field of the record (`incident: {id, kind, detail, at, epoch, mode, count, kinds[]}`), part of `status` and
`promotion.noIncident`, and an owner notification. It persists across mode changes until cleared. Kinds:

| Kind | Source | Meaning |
| --- | --- | --- |
| `commit_after_seal` | heartbeat, or an applier report of exit 11 | the Mac reports a commit LSN above the seal |
| `commit_lsn_regression` | heartbeat | the Mac reports a commit LSN below the seal |
| `neon_lsn_beyond_seal` | heartbeat or `neon-report` | Neon's applied LSN is above the seal |
| `neon_lsn_regression` | heartbeat (after seal or outside `normal`) or `neon-report` | an applied LSN went backwards |
| `report_epoch_ahead` | `neon-report` | a report under an epoch above the coordinator's |
| `neon_cloud_writer_unexpected` | `neon-report` | `write_fence.writer = cloud` while Cloud holds no grant (split brain) |
| `neon_fence_epoch_ahead` | `neon-report` | `write_fence.epoch` above the coordinator epoch |
| `unattributed_neon_change` | `neon-report` | the applied LSN moved without a recorded applier mode, under a future epoch, or by a non-compensating applier during `failover-readonly` |
| `applier_after_promotion` | `neon-report` | the applied LSN moved while Cloud owns writes |

A report made under an older epoch gets 409 and changes nothing. While Cloud owns writes (`failover-write`,
`failback`) local positions are not judged; the failback reconciliation replaces them, and `reconciled` retires an open
incident (event `incident-cleared`).

**Clearing.** `POST incident-clear {epoch, incident_id, verify: {ok, tables, rows, mismatched: [], age_s},
neon: {applied_lsn, fence_epoch, fence_writer, applied_epoch?, applied_mode?}, local_commit_lsn}` re-checks
consistency before promotion can proceed. The Mac runs `python -m billie_agent.sync_sched reconcile`: it reads the
open incident, runs a compensating catch-up to the verified local head (the sealed database is the authority),
runs `neon_sync verify` (row count and content hash of every replicated table, source vs Neon) and posts the result.
The coordinator refuses (409, nothing changes) unless: an incident is open and `incident_id` and `epoch` match; the
mode is not `failover-write`/`failback`; verify passed on at least one table with no mismatch and is at most 300 s old;
Neon's applied LSN is at least the local head; the fence writer is not `cloud` and its epoch is not ahead. On success
the incident is lifted, the seal and the position baselines move to the verified head, and the usual promotion rules
(2) run again, including Neon's own attestation. Clearing never promotes by itself.

**Fail closed.** No report, no LSN, no readable fence, an old verify, or a verify that could not run all mean no
promotion and no apply.

## 3. Constants (`coordinator.mjs`)

Lease 90 s. Fence margin 30 s. Failover after 5 min with ≥ 3 failed observations. Failback after 60 s.
A heartbeat counts as stale after 75 s (the agent sends one every 20 s). A probe counts as stale after 150 s (the
cron runs every 60 s). Timestamp window ±60 s. Nonce TTL 10 min. Route cache 5 s per isolate. Probe timeout 10 s.
Standby cold-start timeout 90 s. A standby counts as warm for 5 min after it answers.

## 4. Failure detection (traffic-independent)

An observation is either a cron probe result or a heartbeat. After each observation the DO evaluates:
`healthy = last probe ok (Rails /up = 200 and identity /health = 200 through the tunnel, ≤ 150 s old)
AND last heartbeat ≤ 75 s old AND that heartbeat reports rails, identity and postgres all true`.

- Unhealthy: `first_failure_at` is set if empty, `consecutive_failures` is incremented and `local_healthy_since` is
  cleared.
- Healthy: the failure window is cleared, `last_success_at` is updated and `local_healthy_since` is set if empty.

A single healthy observation therefore restarts the 5-minute window, so transient errors never cause a failover.
Visitor requests are not observations and never write to the DO. During the window requests still go to the Mac.
If the tunnel answers with a network error or a Cloudflare 502/504/52x/530, the visitor gets a friendly 503 page
with `Retry-After: 60` (JSON for `/api/` and `/v1/` paths). The request is not retried and Cloud Run is not woken.
A 503 produced by the application itself passes through.

## 5. Routing per mode

| Mode | GET/HEAD | POST/PUT/PATCH/DELETE | WebSocket `/cable` |
| --- | --- | --- | --- |
| normal | tunnel | tunnel (no retry) | tunnel |
| failover-readonly | Cloud Run, `x-billie-standby: readonly` | 503, `Retry-After: 300` | 503 |
| failover-write | Cloud Run, `x-billie-standby: write` | one wake-up probe, then sent exactly once, no timeout and no retry | Cloud Run |
| failback | Cloud Run, `readonly` | 503 | 503 |

Every forwarded request carries `x-billie-epoch` and `x-billie-writer`. The Worker strips any client-supplied
`x-billie-standby`, `x-billie-epoch`, `x-billie-writer`, `x-billie-origin-auth` and `cf-*` headers. Only tunnel
requests carry the Access token headers.

Cloud Run requests (GET/HEAD) have a 90 s timeout and are retried once on a network error. Before Cloud Run gets a
non-idempotent request, the Worker sends one wake-up GET of `/up` (Rails) or `/health` (identity), shared by all
concurrent requests in the isolate. If Cloud Run does not answer 200, the client gets a 503 and the write is never
sent. On a transition into failover, the cron or control call wakes both standbys once.

If the Coordinator cannot be reached, the isolate keeps its last decision. With no previous decision it routes to
the Mac. That is safe because Cloud can never write without a recorded grant, and its writes are also fenced in Neon
(§8).

## 6. Control API (Worker → DO)

Base `https://api.billieweather.com/__billie/edge/v1/`. These paths exist only on the API host and are never
forwarded to an origin. The body limit is 8 KiB.

Authentication for every call uses these headers:

- `x-billie-timestamp`: Unix milliseconds, 13 digits, within ±60 s of edge time.
- `x-billie-nonce`: 16 to 64 characters from `[A-Za-z0-9_-]`. Single-use; the DO stores it for 10 minutes.
- `x-billie-signature`: lowercase hex of `HMAC-SHA256(COORDINATOR_HMAC_KEY, S)`, where
  `S = "BILLIE-EDGE-V1\n" + METHOD + "\n" + PATH + "\n" + TIMESTAMP + "\n" + NONCE + "\n" + hex(SHA-256(raw body))`.
  For GET the body is empty.

The Worker verifies the signature in constant time (WebCrypto `verify`). The DO checks the nonce. Heartbeats must
also have a strictly increasing timestamp, otherwise they get 409. Any authentication failure gets a 401
`{"ok":false,"error":"unauthorized"}`.

| Endpoint | Body | Answer |
| --- | --- | --- |
| `POST heartbeat` | `{renew: bool, writable: bool, last_local_commit_lsn: "X/Y"\|omitted, neon_applied_lsn: "X/Y"\|omitted, standby_schema_ok: bool, health: {rails, identity, postgres}}` | `{epoch, writer, mode, lease_granted, lease_ms, lease_expires, server_time, reconcile_required, transitions[]}` |
| `POST reconciled` | `{epoch: <failback epoch>, status: "complete", neon_lsn?, rows_replayed?, checks_passed?}` | 200 with the new state, or 409 (not in failback, epoch mismatch, local unhealthy) or 400 |
| `POST neon-report` | `{epoch, applied_lsn, fence_epoch, fence_writer, applied_epoch, applied_mode, error?}` | 200 `{epoch, writer, mode, incident, transitions[]}`, 409 for an older epoch, 400 for invalid fields |
| `POST incident-clear` | see 2b | 200 with the new state, 409 (refused, nothing changed) or 400 |
| `GET status` | none | full public record (including `incident`, `neon_report`), `healthy`, `promotion` breakdown (`neonAttested`, `noIncident`), last 50 events |

A lease is granted only when `renew` is true, the mode is `normal` and the writer is `local`.

## 7. Mac-side contract (agent and local Rails/identity)

1. **Heartbeat** every 20 s. Each heartbeat is signed with a fresh nonce and the current time from NTP. Never resend
   a cached LSN: if Postgres cannot be read, omit both LSNs and report `postgres:false`.
2. **LSNs.** Both values are commit LSNs, in the same space, of transactions in the replicated publication.
   - `last_local_commit_lsn` is the commit LSN of the newest transaction that logical decoding can see (peek to the
     end of the slot). This is not `pg_current_wal_lsn()`, because background WAL would move that value.
   - `neon_applied_lsn` is the last commit LSN that the applier committed in Neon. The applier stores it inside the
     same Neon transaction (D2).
3. **Write lease.** Record a monotonic timestamp `t_send` before sending each heartbeat. Writes are allowed only while
   all of the following hold:
   - the last answer had `lease_granted: true`, `writer: "local"` and `mode: "normal"`;
   - `monotonic_now < t_send + lease_ms − 10 s`;
   - the epoch equals the epoch of that answer.

   This bound uses only the Mac's monotonic clock and is always earlier than the DO's `lease_expires`. If renewal
   fails (network error, 401/409/5xx, or `lease_granted: false`), the agent keeps the gate open only until that
   deadline and then closes it. It does not wait for another answer.
4. **Write gate.** The gate is closed by default after boot. When closed, local Rails and identity refuse
   non-idempotent requests with 503 and `Retry-After`, show the read-only banner, and stop job claiming (§9).
   Postgres enforces this as well: `default_transaction_read_only = on` for the runtime roles while the gate is
   closed.
5. **Seal.** Report `writable: false` only after the gate is closed and every in-flight write transaction has ended.
   After a seal, reopen the gate only after a new answer with `lease_granted: true`.
6. **Applier.**
   - In `normal`, apply on the interval. In `failover-readonly`, run the compensating sync (2a) while sealed, so the
     seal catches up and never goes past it.
   - In `failover-write` and `failback`, stop. Neon now holds Cloud's authoritative writes.
   - Every applier transaction takes the Neon fence row `FOR UPDATE` and aborts if `writer = 'cloud'`; a compensating
     one also aborts if the fence epoch is ahead of the epoch the Mac holds (2a). A normal-mode session is gated by
     the agent's valid lease and does not pass `--epoch`. After each run the Mac sends `neon-report`.
7. **Schema.** Set `standby_schema_ok` to true only when Neon's `schema_migrations` matches the schema of the Cloud
   Run revision currently deployed, as recorded in the release manifest.
8. **Failback with reconciliation.** When an answer says `mode: "failback"` (`reconcile_required: true`), the Mac
   does the following, in order:
   1. In Neon, run `UPDATE billie_release.write_fence SET epoch = <answer.epoch>, writer = 'none' WHERE epoch < <answer.epoch>`
      and commit. The row lock waits for in-flight Cloud writes, and no Cloud write can commit after this statement.
   2. Replay Cloud's writes (Neon → local) with the gate closed.
   3. Validate counts, balances, FK integrity and sequences. Advance local sequences past Neon's values.
   4. `POST reconciled {epoch: <failback epoch>, status: "complete", ...}`.
   5. Recreate or reposition the logical slot so that the applier resumes after the replayed data.
   6. Open the gate only after the next heartbeat returns `lease_granted: true` with the new epoch.

   If validation fails, do not call `reconciled`. Cloud stays fenced (read-only), and the owner is notified through the
   status and events.
9. **Planned stop.** Close the gate, seal, let the applier catch up, then stop. Planned handover without the 5-minute
   wait is not implemented.

## 8. Rails and identity-side contract (changes required in the app; not done by W7a)

1. **Origin guard (exists).** `BillieOriginGuard` and `identity_api/origin_guard.py` check `x-billie-origin-auth` on
   both local and Cloud Run. Add `x-billie-standby`, `x-billie-epoch` and `x-billie-writer` to the headers they trust
   only after authentication. They are already stripped from clients at the edge.
2. **Tunnel protection.** Local Rails, identity and Postgres listen on 127.0.0.1 only. `cloudflared` ingress maps
   `origin-rails` → `http://127.0.0.1:<rails>` and `origin-identity` → `http://127.0.0.1:<identity>`, with
   `originRequest.access: {required: true, teamName: <team>, audTag: [<aud>]}`. cloudflared then rejects any request
   without a valid Access JWT for the application. As an option, Rails and identity can also verify
   `Cf-Access-Jwt-Assertion` (team JWKS, `aud`). Access policy: Service Auth, which requires the edge service token,
   and no other include rule.
3. **Local write gate.** Rails and identity read the agent's gate state from a root-owned file or a local socket, and
   refuse writes while it is closed, as in §7.4. Optional extra defence: reject writes whose `x-billie-epoch` differs
   from the epoch in the agent's lease.
4. **Standby read-only (`x-billie-standby: readonly`).** Once Cloud Run is the standby (new env
   `BILLIE_STANDBY_ROLE=standby`, set at cutover; today's Cloud Run Production must stay writable without the header),
   it treats every request as read-only unless it carries `x-billie-standby: write`. Read-only means:
   - a stale-data banner ("Standby copy, data as of <neon applied time>; changes are disabled");
   - writes refused with 503 and a JSON `{error:"standby_readonly"}`;
   - `default_transaction_read_only` set for the session;
   - no session writes beyond the cookie;
   - no mail sends.

   Sign-in still works where it needs no DB write. Identity must check whether its token issuance writes, and if it
   does, refuse in read-only.
5. **Cloud write fencing (`x-billie-standby: write`).** Add a Neon table
   `billie_release.write_fence(id int primary key check (id = 1), epoch bigint, writer text)` with an additive
   migration. In every write transaction Cloud Run does:
   - `SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1 FOR SHARE`;
   - if `request epoch > fence.epoch`, first `UPDATE … SET epoch = <req>, writer = 'cloud' WHERE epoch < <req>`;
   - commit only if `fence.epoch == request epoch` and `writer == 'cloud'`, otherwise roll back and answer 503.

   Requests from isolates with a stale cache therefore cannot write after a failback starts. The Mac's update in
   §7.8 bumps the fence past them.
6. **Health.** `/up` (Rails) and `/health` (identity) stay unauthenticated GET paths. Postgres health comes from the
   heartbeat (`health.postgres`), not from `/up`.

## 9. Job ownership contract (D5)

The epoch and lease that gate writes also gate jobs.

- **Local jobs** (launchd sweeps, FX, retention): before claiming work, a job asks the agent for the gate state. It
  runs only while the gate is open, and it stores the lease epoch in the job's claim row. Before each commit it
  checks that the gate is still open with the same epoch, otherwise it rolls back. Jobs must be idempotent, keyed by
  their natural period (for example the FX hour).
- **Cloud jobs** (Cloud Scheduler → Cloud Run Jobs): keep them PAUSED while local owns Production. A cloud job
  calls `GET status` (HMAC) and runs only if `mode = failover-write` and `writer = cloud`. It carries that epoch into
  the write-fence check (§8.5) for each transaction. The Mac's CLI unpauses the scheduler triggers on
  `failover-write` and pauses them again at failback, but the fence check is the authoritative guard. An unpaused
  trigger in the wrong mode does nothing.
- There are no always-on cloud workers.

## 10. Free-plan budget

- **Routing reads.** Normal requests read the in-isolate cache and make at most one DO request per isolate per 5 s.
  They write nothing to storage.
- **Writes.** Each heartbeat writes about 3 rows (state, nonce, expired nonce). Each probe writes 1 row.
- **Simulated day** (`coordinator.test.mjs`): 4,320 heartbeats and 1,440 probes stay under 20,000 rows written
  (limit 100,000/day). DO requests: about 5,800/day plus route refreshes. Worker requests: 1,440 cron runs plus
  4,320 heartbeats plus visitors (limit 100,000/day).
- **CPU.** One HMAC verification and one SHA-256 per control call, well under 10 ms.

## 11. Deployment checklist (owner logs in first; none of this is done)

1. `npx -y wrangler@4 login` (owner). `cloudflared tunnel login` (owner).
2. **Tunnel.**
   - `cloudflared tunnel create billie-prod-local`.
   - DNS: `cloudflared tunnel route dns billie-prod-local origin-rails.billieweather.com`, and the same for
     `origin-identity` (proxied CNAMEs to `<uuid>.cfargotunnel.com`).
   - Ingress as in §8.2, with `access.required`. Run cloudflared as a LaunchDaemon under `_billieprod`, with
     credentials in `/Library/BillieWeather/production`.
3. **Access** (Zero Trust Free plan).
   - Create a self-hosted application covering `origin-rails.billieweather.com` and
     `origin-identity.billieweather.com`, with a Service Auth policy only.
   - Create service token `billie-prod-edge`. Store the client ID and secret in GSM as
     `billie-prod-edge-access-client-id` and `billie-prod-edge-access-client-secret`.
   - Verify that a request without the token gets 403, and that one with the token reaches the Mac.
4. **Secrets** (`wrangler secret put`, values piped from GSM, never printed): `ORIGIN_AUTH_SECRET` (existing),
   `ACCESS_CLIENT_ID`, `ACCESS_CLIENT_SECRET`, `COORDINATOR_HMAC_KEY` (new GSM secret
   `billie-prod-edge-coordinator-key`, at least 32 random bytes; the Mac agent reads the same value).
5. **First deploy, legacy mode** (safe before cutover): `wrangler deploy` from `ops/cloudflare/`. It creates the
   `COORDINATOR` binding, migration `v1` (`new_sqlite_classes = ["Coordinator"]`) and cron `* * * * *`, while the
   primary vars stay commented. Verify that `/up` through the edge is still served by Cloud Run and that
   `/__billie/edge/v1/status` answers 404.
6. **Optional notifications.**
   - Enable Email Routing, verify the destination address, and uncomment `[[send_email]]` (`OWNER_NOTIFY`) together
     with `NOTIFY_FROM`/`NOTIFY_TO`.
   - Test with a forced transition in a drill. The `cloudflare:email` `EmailMessage` path is untested offline (Node
     uses a stand-in class).
7. **App changes from §8** are deployed to both local and Cloud Run (backward-compatible, additive fence migration).
   The Mac agent from §7 is running and its heartbeats show `lease_granted: true` in `status`, before the next step.
8. **Cutover.** Uncomment `PRIMARY_ORIGIN_ZONE`, `RAILS_PRIMARY_ORIGIN` and `IDENTITY_PRIMARY_ORIGIN`, then run
   `wrangler deploy`. Verify that public `/up` is served by the Mac (an `x-billie-epoch` echo, or local logs) and that
   no Cloud Run request appears in Cloud Run logs.
9. **Drills** (owner confirmation B in STATE.md):
   - stop cloudflared for 6 minutes, expecting `failover-readonly`, then `failover-write` once sealed and caught up,
     then failback with reconciliation;
   - power-off simulation (agent stopped), expecting read-only only;
   - verify the events and notifications.
10. `ops/cloudflare/activate.sh` still manages DNS and routes. Its script upload now sends both modules and keeps the
    `durable_object_namespace` and `send_email` bindings. Cron triggers are not touched by the script upload.

## 12. Known limits

- Promotion needs two independent views of Neon: the heartbeat's local slot position and Neon's own `neon-report`.
  If the Mac seals and then dies before its first report, Cloud stays read-only until it returns (same stance as a
  crash without a seal). If Postgres is down with the agent alive (`postgres: false`, no LSNs), the earlier seal stands
  and promotion still needs a post-seal report.
- Incidents are never cleared automatically except by failback reconciliation. A stale incident left behind by a
  returning local primary blocks the next promotion until `sync_sched reconcile` runs; `status` shows it.

- The routing cache (5 s) means isolates can act on an old decision for a few seconds. The Neon write fence (§8.5)
  and the local lease make that safe, but only once the §8 app changes are deployed. Until then, do not enable the
  primary origins.
- `failover-write` requires a sealed report from a living Mac. A dead Mac means read-only standby until it returns.
- None of the following has been exercised live: DO behaviour on Cloudflare, Access, the tunnel, cron, email and
  cold starts. Only offline tests ran.
