# Campaign state: local-first Production (lead `claude-582ff47d`, took over from `claude-2070f229` 2026-12-09 16:53)

Resume here. Read [BRIEF.md](BRIEF.md) first. Update this file and commit after every milestone.
Machine-readable status: `state.json` next to this file. Runtime supervisor state (outside Git):
`~/.billieweather-dev/campaigns/claude-582ff47d/` (supervisor) and the superseded
`~/.billieweather-dev/campaigns/claude-2070f229/` (STOP + SUPERSEDED, do not resume).

## CUTOVER DONE 2026-12-10 00:48 UTC (18:48 CST): the Mac mini is the Production primary
Window log: `~/BillieWeather-Backups/production/cutover/cutover-log.txt` (outside Git). Sequence (CUTOVER.md):
- C0 no running Cloud Run job executions; rollback targets rails `billie-prod-rails-00029-xm8`, identity `billie-prod-identity-00023-9m4`.
- C1 Scheduler fx, identity-retention, privacy-retention paused (all 5 PAUSED; they stay paused while the Mac owns writes).
- C2 encrypted Neon safety dump `neon-pre-freeze-20261210T003404Z.dump.gpg` (sha256 a650520b…0553), decrypt/list check, offsite copy.
- C3 Worker freeze 8ceeda50 (writes and pages 503 `x-billie-edge: write-freeze`); drain: 0 active app transactions on Neon (2 samples).
- C4 `c4_copy.py --execute --swap`: 171 tables, 39,170 rows, 0 mismatched, schema fingerprint equal, 154 sequences, 249 FKs 0 orphans,
  grants equal, marker ok; artifact `neon-final-20261210T003746Z.dump.gpg`. C4→C5 gate: cluster PASS, schema PASS.
  (Two live dry runs before the window found and fixed the write_fence ACL defect, d02385d4.)
- C5 services up. Fixed live: release `log/`,`tmp/` not writable by `_billieprod` (Rails EACCES on log/avo.log) → deploy now does it (2971f5f0).
- C6 sync-role grants on the new DB, publication + slot `billie_neon_standby` (created in an admin session: the DB default is read-only
  until the lease opens the gate), `sync verify` 171 tables / 39,170 rows 0 mismatched.
- C7 tunnel: launchd PATH lacked Homebrew (cloudflared "not installed") → fixed (5d25b7ee); 4 connections; origin guard 403 without the
  origin credential on non-health paths, 200 with it.
- C8 first deploy failed closed (Worker required the optional Access token) → R8 rollback to 8ceeda50 → fix 5d25b7ee → deploy b253f1d3:
  coordinator epoch 1, writer local, mode normal, lease granted, gate open.
- C9 freeze lifted, Worker **bf8a80cd**: api `/up` 200, id `/health` 200, apex 200, account without token 401; a tagged public request
  appears in the local Rails log and not in Cloud Run logs. Owner sign-in / reversible write smoke test (step 2) is the owner's.
- C10 sync first batch ok; local jobs fx and identity-retention failed once (job script used a removed pgpass path) → fixed (dcb75dec),
  retried rc=0 under epoch 1. Agent backups needed the recipient + public keyring for `_billiepg` → `secrets/backup.env`
  (GNUPGHOME=$BASE/state/gnupg, public key only) + `billie-production backup-key` (2971f5f0). Backup production-20261210T010003Z
  (172 tables, 39,171 rows, restore-verified) and offsite ok. Agent restarted twice (gate closed ~2 s each).
- Release recomposed to **809bbc38** (tooling c93d74f4; app files identical to 0ba77f79) and switched without restart; schema gate
  "applied". Post readiness (`--phase post --neon-read`): PASS 13, FAIL 0 → READY.
- Rollback still available: R9 (re-freeze, sync run-once + verify, stop, comment primaries, deploy, resume Scheduler). Cloud Run revisions
  untouched until C12.

## Next actions (execution queue)
1. C11 stability window (24 h, until ~2026-12-11 01:00 UTC): sync batches every 30 min, hourly fx / identity-retention, daily backup +
   offsite, `readiness.sh --phase post --neon-read`, no Cloud Run job executions, coordinator stays epoch 1 writer local.
2. Owner smoke test C9 step 2 (sign in, read encrypted settings, one reversible non-financial write) and step 6 (Stable app sign-in).
3. C12: standby images BUILT 2026-12-10 09:25 UTC (build only, nothing deployed): rails@sha256:27884b30…, identity@sha256:db17cc82…,
   tagged `809bbc38d0ef…` plus base/overlay tags; `deploy_standby.py --release 809bbc38… --target-spec` dry run OK (no-traffic, tag standby).
   Note: target spec puts both services at 8 vCPU/32 GiB = 64 GiB > the 40 GiB regional quota, so expect the fallback on at least one.
   Remaining after C11 ends (~2026-12-11 01:00 UTC): `deploy_standby.py` (try 8 vCPU / 32 GiB / max 3; fall back
   on quota), runtime-grants.sql in the grants transaction, `standby_verify.py`, `schema_compat.py record-cloud`.
4. Failover/failback drill (owner decision B) after C12.
5. Non-blocking: Neon 29 release-restore branches (owner decision), Free downgrade NO-GO (NEON_BRANCH_ARCHIVE.md); Cloud Run quota (owner
   console); GPG secret key offline escrow (owner).
6. OWNER DECISION (not shipped; the release manifest admits infrastructure overlays only): audit app fixes that would matter in
   Production if added as overlays: 82243f10 (journal_source inline retry escaping after_commit -> 500 after a committed write) and
   081aab7d (receipt amount "12,50" read as 1250; budget transfer replay). No migrations in either. Adding them changes the release id,
   needs a scratch rehearsal, a redeploy of the Mac release and a standby rebuild (C12). Details: docs/audits/project-wide-audit/MIGRATION-COORDINATION.md.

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
| G6 deploy composite | PASS: 0ba77f79 at the window, now 809bbc38; schema PASS after C4 | releases/current |
| G7 Neon fence | PASS (`billie_release.write_fence` epoch 0 writer none); pre-fence dump `neon-pre-fence-20261209T231931Z.dump.gpg` decrypted by the owner | readiness with sync.env sourced |
| G8 sync credentials | PASS pre-window: `billie_sync_source` (LOGIN REPLICATION, SELECT only), BILLIE_SYNC_SOURCE_URL + TARGET_URL in sync.env; publication/slot at C6 | G8 report |
| G9 Worker legacy | PASS: live 4c1d8ea2 with COORDINATOR DO + cron, rollback 69069a23 | wrangler |
| G10 local backup | PASS (production-20261209T235426Z restore-verified + offsite) | readiness |
| G11 dress rehearsal | PASS (scratch; Puma fork + grants defects fixed b06c3bae, d73108f0) | |
| G12 go/no-go | PASS (only expected pre-C4 rows) → window run 2026-12-10 00:31–00:58 UTC | cutover-log.txt |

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
