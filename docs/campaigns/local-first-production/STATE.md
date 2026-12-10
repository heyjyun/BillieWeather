# Campaign state: local-first Production (lead `claude-582ff47d`, took over from `claude-2070f229` 2026-12-09 16:53)

Resume here. Read [BRIEF.md](BRIEF.md) first. Update this file and commit after every milestone.
Machine-readable status: `state.json` next to this file. Runtime supervisor state (outside Git):
`~/.billieweather-dev/campaigns/claude-582ff47d/` (supervisor) and the superseded
`~/.billieweather-dev/campaigns/claude-2070f229/` (STOP + SUPERSEDED, do not resume).

## Takeover 2026-12-09 16:53 (lead `claude-582ff47d`)
- The previous lead `claude-2070f229` hit its 5-hour limit (last message 16:15 CST, "resets 6:30pm America/Chicago"). No process
  of it was alive. Its supervisor (pid 98003, tmux `billie-lfp-supervisor`) was stopped; its runtime now holds `STOP` and `SUPERSEDED`.
- Its file claims (`claude-2070f229`, `-release`, `-sync`: 23 paths) were released with `admin-release` (audited in
  `billie-coordination/claim-recovery-audit.log`). The campaign paths are now claimed by `claude-582ff47d`.
- Other sessions not touched: `claude-eeacfe1b` (Task 01, 37 paths), `claude-2a86b28e-sidebar`, interactive sessions `billieweather-bf`
  and `billieweather-0c`, the `regression-9127f5ea` campaign (COMPLETED), Dev services on :3000/:8100, devdb on :5434.
- Readiness at 16:52 (`cutover/readiness.sh --neon-read`): NOT READY. PASS privileged, scheduler; FAIL cluster (nothing on 5433),
  secrets (db/*.pgpass absent), coordinator (public `/up` timed out once; re-checked: `api.billieweather.com/up` 200, Cloud Run Rails 200);
  BLOCKED release, public_env, backups, schema, slot, tunnel (config.yml missing), fence (`BILLIE_SYNC_TARGET_URL` not set).
- Next: see "Next actions". Production stays on Cloud Run until CUTOVER.md gates G1–G12 pass; the owner has authorized running the window
  automatically once they do (2026-12-09 evening instructions).

## Gate status (updated 2026-12-09 ~18:00 CST)
| Gate | Status | Evidence |
| --- | --- | --- |
| G1 privileged | PASS | readiness |
| G2 install/db-credentials/configure | PASS (secrets); cluster up on 5433 (manual `cluster.sh start`, not yet launchd) | 55141af4 |
| G3 public env | PASS | readiness |
| G4 tunnel files | PASS (connector not started) | readiness |
| G5 patches | DONE | ecd3db93 (deploy --from-dir, Worker WRITE_FREEZE) |
| G6 deploy composite 9b45c25a | release PASS; schema BLOCKED until C4 import (deploy gate ran "unverified" on the empty DB) | releases/current |
| G7 Neon fence | PASS (`billie_release.write_fence` epoch 0 writer none); pre-fence dump `neon-pre-fence-20261209T231931Z.dump.gpg` decrypted by the owner | readiness with sync.env sourced |
| G8 sync credentials | PASS pre-window: `billie_sync_source` (LOGIN REPLICATION, SELECT only), BILLIE_SYNC_SOURCE_URL + TARGET_URL in sync.env; publication/slot at C6 | G8 report |
| G9 Worker legacy | PASS: live 4c1d8ea2 with COORDINATOR DO + cron, rollback 69069a23 | wrangler |
| G10 local backup | RUNNING | |
| G11 dress rehearsal | RUNNING (scratch 04:21 copy, Rails :3100 / Identity :8200) | |
| G12 go/no-go | PENDING | |

## Next actions (execution queue; supervisor runs take the first eligible item)
1. G10: finish local backup + scratch restore + offsite check (running, sub-label `-g10`).
2. G11: finish dress rehearsal (running, `-g11`). Then hand PostgreSQL to launchd (`billie-production restart postgres` after stopping the manual instance), check every service plist starts from releases/current with jobs fenced (no lease = read-only).
3. G12: readiness with sync.env sourced; expected non-PASS rows only slot, coordinator (legacy), schema/cluster marker (cleared by C4).
4. Window C0–C9 per CUTOVER.md (pause schedulers, safety backup, Worker freeze, Neon→Mac copy + verify incl. schema PASS, services, slot/publication, tunnel, coordinator activation, edge flip, smoke tests). Rollback per step.
5. Post-cutover: Cloud Run standby redeploy from 9b45c25a, sync lag check, failover/failback drill (owner decision B), backups daily, docs, push.
6. Separate, non-blocking: Neon branch cleanup + Free downgrade (team-compass shares the org); Cloud Run 8 vCPU/32 GiB quota (owner console request).

## Takeover 2026-12-09 15:25 (lead `claude-2070f229`)
Owner approved D1–D6 (commit pending changes; compensating Neon sync while Cloud is read-only; block promotion on
unexpected commit-position advance; job lease enforcement; standby schema compatibility; resume). Former lead session
exited after handing over. Supervisor: old tmux supervisor stopped (old runtime keeps STOP + SUPERSEDED); new single
supervisor in tmux `billie-lfp-supervisor`, label `claude-2070f229`, runtime `~/.billieweather-dev/campaigns/claude-2070f229/`,
watches lead session `2070f229*` + its subagents. D1 committed c3da4951 (corrects e5a6914b's test claim).
GPG backup key decrypts non-interactively now (agent cache), so the decrypt+restore test no longer needs the owner.
Release composition: base 9127f5ea + overlay a58a0fc4 (applies cleanly; held Task 01 migrations excluded).
Parallel workstreams (sub-labels `claude-2070f229-<ws>`): backup (decrypt/restore verify), sync (D2/D3 + coordinator),
jobs (D4), schema (D5), release (composer, standby image plan, readiness check, CUTOVER.md), live-state inventory.
Live state 15:40 (LIVE_STATE_2026-12-09.md): Identity serves -00023-9m4 (docs said -00022-6mr); Neon org still on
`launch` plan (Free downgrade not done), 38 prod branches; `billie_release.write_fence` absent on Neon; live Worker
69069a23 has no COORDINATOR DO binding; secret `billie-prod-edge-coordinator-key` absent; tunnel 0 connectors;
Scheduler fx/identity-retention/privacy-retention ENABLED (Cloud is still primary, correct until cutover; pause at
cutover and run locally), command-retention/insight-outcomes PAUSED (stay paused).
**Critical-path owner action:** `sudo ~/Documents/Develop/BillieWeather/ops/local-production/bin/privileged-setup.sh`.

## Owner actions (2026-12-09 ~04:00 sweep)
| Item | Status |
| --- | --- |
| `sudo ops/local-production/bin/privileged-setup.sh` (reviewed c3da4951) | PENDING owner (critical path) |
| `wrangler login`, `cloudflared tunnel login` | DONE (verified 04:40) |
| Confirm A (write-freeze during cutover), B (live failover drill), C (no worktrees) | PENDING owner |
| Neon downgrade to Free (console only). Prerequisite needs an explicit owner decision: delete ≥28 of 38 prod-project branches (31 `release-restore-*` + release rehearsal branches = irreversible Production restore points; replaced by encrypted backups + verified rehearsal), history 7 d → Free max, org-wide (also affects team-compass). See COST_AUDIT.md | OWNER DECISION |
| Optional: enable Budgets API / set a GCP budget alert (agent lacks billing permission) | OPTIONAL |
| GPG decrypt for restore test | NOT NEEDED (agent cache decrypts, 15:30) |
| Optional: console quota increase us-east5 Cloud Run CPU/memory if the 8 vCPU / 32 GiB / max 3 spec is still wanted (API request auto-denied) | OPTIONAL |

Already available: gcloud (Secret Manager readable), neonctl, GitHub credential in Keychain, GPG backup public
key F8F9042F…4A6BCEBE (encrypt OK), cloudflared 2026.12.0, PostgreSQL 18.7 (Homebrew), sleep disabled.

## Machine facts
Mac mini, Apple M6, 16 GB RAM, macOS 27.2.1, 228 GB disk (66 GB free), FileVault ON, sudo needs password.

## Architecture decisions
- **D1 Runtime**: native launchd LaunchDaemons `com.billieweather.prod.<svc>` running as `_billieprod`, base
  `/Library/BillieWeather/production` (releases + runtime owner-writable/service read-only; pgdata 0700).
  FileVault: after power loss the Mac waits for unlock. During that gap the edge fails over to Cloud Run, but Cloud gets write ownership
  only if Neon has applied everything up to the last local commit position reported before the lease expired (FAILOVER_PROTOCOL.md);
  otherwise Cloud serves read-only with a stale-data notice until the owner unlocks the Mac (corrected 2026-12-09 after the audit finding).
- **D2 Neon standby sync**: Neon cannot subscribe to a NAT'd local publisher. Push model: local logical-decoding
  slot (pgoutput/wal2json) consumed by a local applier that connects outbound to Neon and applies whole
  transactions in batches, storing the applied LSN in Neon inside the same transaction (idempotent restart).
  Neon Free: 1 GB storage, 100 CU-h/month, 5 GB egress, autosuspend after 5 min. Default batch every 30 min
  (≈ 40 CU-h/month at 0.25 CU), adaptive back-off near budget. `max_slot_wal_keep_size` caps local WAL.
  **RPO of the standby is the batch interval (≤ 30 min), not zero.** Local daily backups are separate.
- **D3 Coordination/fencing**: Cloudflare Durable Object (SQLite, strongly consistent, Free plan) holds the
  ownership record `{epoch, owner, lease_expires, last_local_commit_lsn, neon_applied_lsn}`. Local pushes heartbeats
  outbound; local accepts writes only while its lease is valid (loses lease ⇒ local goes read-only itself).
  Failover after 5 min of continuous failed edge checks recorded in the DO (not per-invocation state).
  **Cloud gets write ownership only if neon_applied_lsn ≥ last_local_commit_lsn reported before the lease expired;
  otherwise Cloud Run serves read-only with a stale-data banner.** KV is never used for ownership.
- **D4 Failback**: local healthy ≥ 1 min ⇒ if cloud wrote, replay cloud changes (Neon→local) under freeze,
  verify, bump epoch to local, route back, Cloud Run scales to zero.
- **D5 Jobs**: job runner checks the DO epoch/lease before claiming work; one owner at a time.
- **D6 Dev/Test DBs**: separate local cluster (owner user, own port) for Development/Test/campaign DBs; Neon
  `development` retired only after data preserved and no dependency remains.
- **D7 Unattended continuation**: supervisor loop in tmux session `billie-lfp-supervisor` (launchd cannot read
  ~/Documents). When the lead session has been idle > 25 min and the campaign is not COMPLETED, it starts a NEW
  headless session (`claude -p --permission-mode auto`) with "continue from STATE.md" — never resumes a session ID
  that an interactive session may still hold. Detects usage-limit messages, records the reset time, sleeps until then.

## Workstreams
| ID | Workstream | Owner | Status |
| --- | --- | --- | --- |
| W0 | Owner authorization sweep | lead | WAITING_AUTH |
| W1 | Production inventory (INVENTORY.md) | sonnet agent | COMPLETED (prod DB 46 MB, PG 18.7, pgcrypto; jobs inline; uploads in DB; no Redis) |
| W2 | Free-tier limits research | sonnet agent | COMPLETED (in D2/D3) |
| W3 | Recovery tooling discovery | sonnet agent | COMPLETED (in D7) |
| W4 | Supervisor + controlled interruption test | lead | RUNNING |
| W5/W6 | CLI, run-service, PG cluster, backup/restore | sonnet agent | DONE 80c584fc..0385f26d (22 tests) |
| W6 | Local PG18 prod cluster, backup pipeline, restore rehearsal | — | PENDING (needs W0 sudo, W1) |
| W7a | DO coordinator + edge failover routing | opus agent | DONE f9913cce (42 tests), not deployed |
| W7b | Local→Neon sync applier (D2) | lead | DONE 55db433f (5 tests) |
| W7c | Mac-side agent: lease/heartbeat, DB write fence, sync scheduler, backups, monitoring, failback | opus agent | RUNNING |
| W11 | App: local prod DB target, read-only standby mode, cloud write fence, local job commands | sonnet agent | RUNNING |
| W8 | Cloud Run standby reconfig | lead | DEPLOYED 5761d66e: Rails 8 vCPU/16 GiB, Identity 2/4 GiB, min 0, max 1, boost off, request billing (quota-limited; docs/operations/CLOUD_RUN_STANDBY.md) |
| W9 | Local Dev/Test DB tooling, Neon dev retirement | sonnet agent | TOOLING DONE a2137afb (42/42, Neon dev import verified into scratch); switch-over of dev-update/neon-dev-env PENDING (patches in DEV_DATABASES.md §4); Neon dev branch kept |
| W12 | Cost audit | sonnet agent | DONE ea64ff20 (now ≈$80/mo, idle after ≈$2–2.5/mo, failover ≈$1.04/h max) |
| W10 | Cutover, validation, Neon downgrade, push, final report | lead | PENDING |

## Other campaigns (census 2026-12-09 03:57)
No live campaign processes besides this one. Claims: claude-eeacfe1b (Task 01 finance materialization, 37 paths,
inactive since 12-08 16:41), claude-2a86b28e-sidebar (stale). No recorded release freeze or Neon-dev hold.
Dev deployed at 80cc0bc9; origin/main 37fa2f27.

## Migration gate evidence
- 2026-12-09 04:21 CST: encrypted pre-migration backup of Neon Production `neondb`
  (`~/BillieWeather-Backups/production/premigration/neon-production-20261209T102056Z.dump.gpg`, 0600, sha256 beside it;
  dump 4.1 MB in 10 s). Restore rehearsal into a disposable PG18 cluster (roles neondb_owner, billie_*_runtime,
  cloud_admin, neon_superuser pre-created): restore 1 s, `neon_sync.py verify` Neon vs restore: **171 tables,
  39,052 rows, 0 mismatches** (row count + md5 of every row in primary-key order). First attempt showed 4 identity
  tables "different" only because timestamptz text depends on TimeZone; verify now pins TimeZone=UTC etc.
- Owner setup still not done at 04:25 (no `_billieprod`, no Cloudflare login): cutover, tunnel, live failover blocked.
- 2026-12-09 owner override: machine dedicated to BillieWeather; maximize safe parallelism.

## Progress 2026-12-09 04:40–04:55
- Production serving commit verified with `ops/cloud-run/release_verify.py live`: both images built from
  **9127f5ea** (Task 01 and later app commits are NOT in it; 65 commits / 18 touching app code on main since).
  Release-hold rule: local Production and new standby images = 9127f5ea + this campaign's infrastructure overlay only.
- Cloudflare: named tunnel `billie-prod-local` created, CNAMEs origin-rails/origin-identity.billieweather.com
  (serve nothing until a connector runs); tunnel credentials stored as Secret Manager `billie-prod-tunnel-credentials` v1.
  Wrangler OAuth has no Access/Zero Trust scope → Access service-token layer optional (owner dashboard).
- Budgets: existing "BillieWeather monthly usage" $100 (25/50/75/100%); added "BillieWeather standby (local-first)
  early warning" $10 (20/50/100% actual, 100% forecast). Will fire this month (current spend ≈ $80 from the old primary).
  Notifications go to billing admins by default.
- Offsite backups: private bucket `gs://billieweather-prod-backups-offsite-575127624994` (us-central1, uniform access,
  public access prevention, versioning, lifecycle: daily/ objects 120 d, noncurrent 30 d). Pre-migration encrypted
  backup uploaded and verified by download + sha256 of the ciphertext. Only GPG ciphertext goes there.
- Artifact Registry cleanup: agent tagging protected digests + simulating + policy in dry-run mode (not enforced).
- Portable CLI (install/configure/export/import/upgrade/uninstall) committed f58f2a43.
