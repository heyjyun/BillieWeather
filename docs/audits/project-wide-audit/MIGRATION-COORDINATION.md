# Migration campaign coordination (local-first Production)

Written 2026-12-09 ~18:05 CST by the Migration and Cross-Campaign Liaison for audit Director `claude-3413dc26`.
Read-only sources: `ops/agent-census.py` (18:01), `.git/billie-coordination/*`, `docs/campaigns/local-first-production/{STATE.md,state.json,CUTOVER.md}`,
`git log main` (head `b2f4a7e9`). Nothing here was verified against live systems (the audit may not touch them); gate states are quoted from STATE.md.

## Campaign

| Field | Value |
| --- | --- |
| Campaign | local-first Production: move Production from Neon + Cloud Run to the Mac mini (PostgreSQL 18 on :5433, native launchd services), Cloud Run becomes read-only standby |
| Lead label | `claude-582ff47d` (session name "BillieWeather local production migration takeover", started 12-09 16:50, busy) |
| Previous leads | `claude-002f0a8f`, `claude-2070f229` (usage limit 16:15; claims admin-released and re-claimed by `claude-582ff47d`) |
| state.json | status RUNNING, updated 2026-12-09T16:55 |
| Priority | Highest. The owner authorized running the window automatically once G1-G12 pass (STATE.md). Audit yields to it. |
| Supervisor | tmux `billie-lfp-supervisor`; runtime `~/.billieweather-dev/campaigns/claude-582ff47d/`; launchd `com.billieweather.campaign-status.claude-852f5f73` every 300 s |

## Gate table G1-G12 (STATE.md, "updated 2026-12-09 ~18:00 CST")

| Gate | Status | Note |
| --- | --- | --- |
| G1 privileged | PASS | |
| G2 install/credentials/configure | PASS (secrets) | cluster up on 5433 started manually, not yet launchd |
| G3 public env | PASS | |
| G4 tunnel files | PASS | connector not started |
| G5 patches | DONE | ecd3db93 |
| G6 deploy composite 9b45c25a | release PASS; schema BLOCKED until C4 | |
| G7 Neon fence | PASS | pre-fence dump taken |
| G8 sync credentials | PASS pre-window | publication and slot at C6 |
| G9 Worker legacy | PASS | live 4c1d8ea2, rollback 69069a23 |
| G10 local backup | RUNNING | backup + scratch restore + offsite check |
| G11 dress rehearsal | RUNNING | scratch copy of the 04:21 dump; Rails :3100, Identity :8200 |
| G12 go/no-go | PENDING | readiness with sync.env sourced; cluster and schema rows move to a C4->C5 gate |

Pending owner items (STATE.md): confirm A (write freeze), B (live failover drill), C (no worktrees); Neon Free downgrade needs deleting >= 28 of 38 prod branches (owner decision).

## What the window does (CUTOVER.md; "freeze to lift < 20 min, abort at 45 min")

C0 final checks, C1 pause Cloud Scheduler jobs, C2 encrypted safety backup of Neon, C3 Worker WRITE_FREEZE, C4 Neon -> Mac copy (`c4_copy.py`, swap, verify; then C4->C5 readiness gate),
C5 start postgres/rails/identity/worker/scheduler/agent from `releases/current` (gate closed), C6 create publication `billie_standby` + slot `billie_neon_standby`, C7 cloudflared tunnel,
C8 coordinator activation and edge flip (still frozen), C9 lift freeze and smoke tests (owner logs in), C10 continuous sync Mac -> Neon every 30 min and local jobs, C11 24 h stability, C12 Cloud Run redeployed as standby (owner instruction).
Rollbacks R3-R12 per CUTOVER.md; R9 (after writes exist) must drain sync to Neon with 0 mismatches first.

## Release composition (why audit commits do not ship)

Production release id `9b45c25a46256dd71360fe55041376a236a6a8e2` = base `9127f5ea` + overlay commits (a58a0fc4, 867a10d1, 06706cb6, 9cde4bcd) + `ops/local-production` tooling pinned at `63194f62`
(release tree a2dd5967 per 5c532227). It is a deterministic git TREE id; any manifest change fails `expected_tree`. Later `main` commits (Task 01 migrations, NLP/OCR, audit fixes) are NOT in the release.
Consequence: audit fixes to `app/`, `db/`, `packages/` will not reach Production through this migration; they only reach Development.

## Owned paths, ports, services, data, schedules

- Paths (claimed `claude-582ff47d`): `docs/campaigns/local-first-production/{STATE.md,state.json,CUTOVER.md}`, `ops/local-production/campaign`; plus by BRIEF/log-claims `ops/local-production/**`, `ops/cloudflare/**`, `ops/cloud-run/**`, release tooling, `docs/campaigns/local-first-production/**`. The old `-release`/`-sync` sub-claims (22 paths, 12-09 16:52 takeover) are visible in `claim-recovery-audit.log` and now sit under 582ff47d.
- Ports: PostgreSQL production **5433**; scratch dress rehearsal Rails **3100**, Identity **8200** (G11; also the tunnel ingress targets 3100/8200 at C7). Production-tunnel hostnames origin-rails/origin-identity.billieweather.com.
- Dirs: `/Library/BillieWeather/production` (releases, runtime, secrets, pgdata 0700), `~/billie-releases`, `~/BillieWeather-Backups/production/**` (premigration, cutover, offsite), `~/.billieweather-dev/campaigns/claude-582ff47d/`.
- External systems: Neon production project (38 branches), Cloud Run `billie-prod-rails` / `billie-prod-identity`, Cloudflare Worker `billie-prod-edge` + Durable Object, tunnel `billie-prod-local`, Secret Manager, GCS offsite bucket, Cloud Scheduler jobs. All forbidden to the audit.
- Schedules: Cloud Scheduler paused at C1; local jobs fx hourly :07, identity-retention :23, privacy-retention 09:41 UTC after C10; sync batches every 30 min; heartbeat 20 s; daily backups; launchd `com.billieweather.dev-update` every 60 s (shared Dev pipeline).

## Resource-sensitive phases (audit must throttle: static reading only, no test runs)

1. Now (G10 backup/restore, G11 dress rehearsal): scratch PG18 + Rails + Identity running; avoid any `nice`-ed test as well unless the lead is idle.
2. Whole window C0-C9 (a 45-minute box, time not yet scheduled: the lead will start it when G12 passes, likely soon): zero audit CPU/disk activity, no `git` writes, no `main` commits.
3. C4 (pg_dump/restore), C5 (Rails/Identity boot with asset install), C6 (slot creation), and G6 composite deploy (gems/assets): heaviest.
4. C9 owner login test and C11 24 h window: reads only; do not touch :3000/:8100/:5434/:5433.
5. Every `main` commit triggers `ops/dev-update.sh` (Dev build, Rails restart on :3000/:8100, Dev.app rebuild: tens of CPU-minutes). Currently deployed 5c532227, committed main b2f4a7e9 (build 1773 pending), so one build is already queued/running.

## Reaching the lead

The Director (not this liaison and not other audit agents) sends a message with SendMessage to the session named "BillieWeather local production migration takeover" (same account, label `claude-582ff47d`).
Fallback: `docs/campaigns/local-first-production/STATE.md` (lead updates after each milestone) and `ops/main-commit.sh claim` conflicts. Do not admin-release its claims.

## Log (append-only, dated; newest last)

- 2026-12-09 ~18:00 Director sent a boundary notice to `claude-582ff47d` (audit is read-only on ops/local-production, ops/cloudflare, ops/cloud-run, :5433, Neon, Cloud Run, Cloudflare; defers to migration).
- 2026-12-09 18:05 Liaison snapshot: main `b2f4a7e9` (origin/main `9e11366d`, local is ahead); lead claims 4 paths (newest 18:00:57, CUTOVER.md); working tree dirty only with `docs/audits/project-wide-audit/` (audit's own); gates as above. No reply or ack from the lead seen yet.

- 2026-12-09 ~18:05 CST: migration lead claude-582ff47d replied. It accepts the boundaries, will message before the C0-C9 window starts and again when it closes, and asks that during the window the audit pauses commits to main and keeps tests niced. Audit findings for its area belong in this file. It will read them before G12.
- 2026-12-09 ~18:15 CST, FYI for the migration (low severity, no action requested before G12): `config/environments/production.rb:98` sets `queue_adapter = :sidekiq`, and `:170` sets `= :inline` afterwards, so inline wins. The intent is consistent with INVENTORY.md ("jobs inline"). Line 98 is dead and misleading, and the Procfile still declares a `sidekiq` worker. Re-classified by the Director from L4 to L2. The audit will not edit config/environments while the migration release is in flight.

## Audit findings for the migration (read-only review, full details in raw/A16-A20.json)
- 2026-12-09 ~18:25 CST. **A16-01 (high, verified by the Director by grep):** no code under ops/local-production uploads `daily/` backups offsite. The only `gs://` reference is release/build_standby.py, which uploads build sources. `readiness.check_backups` checks only the freshness of the local backup-status.json. After cutover, the only copy of the data off the Mac is the Neon logical standby, which also replicates bad writes. G10's "offsite check" claim should be re-examined.
- A16-02 (medium, low confidence): no evidence that the GPG backup secret key exists anywhere except this Mac.
- A16-03 (high, doc vs design): after power loss with FileVault, Cloud stays read-only by design (FAILOVER_PROTOCOL §2 requires a sealed report), but STATE.md D1 says "cloud failover covers the gap". There is no documented break-glass promotion.
- A16-04 (medium): failure notifications are local JSON files only. OWNER_NOTIFY is commented out in wrangler.toml, and backup status is not in the heartbeat.
- A16-05 (medium): the documented RPO is 30 min, but the scheduler backs off to 6 h and the lag alert fires at 3× the interval (up to 18 h).
- A20-02 (medium hypothesis): dev-update builds on every main move with no memory-pressure guard on the shared 16 GB host.
- 2026-12-09 ~18:35 CST, reply from the migration lead claude-582ff47d:
  - A16-01 offsite gap: CONFIRMED. The migration is fixing it with a scheduled daily backup, an owner LaunchAgent offsite upload and a readiness offsite check.
  - A16-02 GPG key: accepted as an owner action (offline key escrow).
  - A16-03 D1 wording: accepted. STATE.md D1 will be corrected.
  - A16-04/05 notifications and RPO drift: accepted as known risks, to be listed in the migration final report.
  Audit status for these items: handed over to the migration, no audit action.
- 2026-12-09 ~18:50 CST. **A03-A15-01 (high; verified by the Director against activejob 8.1.4.1 source):** under Production's `:inline` adapter, `retry_on ... wait:` makes `enqueue_at` raise `NotImplementedError`, which is a ScriptError. Two places are affected. (a) `Finance::AccountingPostJob` (retry_on Deadlocked) is enqueued from `JournalSource#schedule_accounting_post` in after_commit, whose `rescue => error` cannot catch the error: on a deadlock the user gets a 500 for an already-committed write, the journal post is never made, and a client retry may duplicate a manual record. (b) `BillieCommand::RetentionJob` (retry_on StandardError, wait: 10.minutes): any error becomes NotImplementedError. The fix lies in app code, not migration paths. The audit proposes an L1 fix after the cutover window: rescue NotImplementedError alongside StandardError in schedule_accounting_post, plus a test. It needs a release to reach Production. Tell me if you want it earlier or not at all.
- **A03-A15-04 (medium, YOUR AREA, report only):** in Cloud fence mode, `BillieJobGuard` (lib/billie_job_guard.rb:342-364) checks the fence only at transaction begin. Writes outside a transaction skip it, for example `login_events/retention.rb:33-39` delete_all/update_all run by privacy-retention. Race: the Cloud job passes the guard, the Mac failback bumps the epoch, and the job's unfenced deletes still land on Neon. BillieWriteFence covers this case for requests (preprocess_query); the job guard does not.
- A03-A15-05 (low, yours): long transactions hold the Neon fence row open across FX HTTP calls and the command-retention run, which delays failback. A03-A15-06 (low): budget maintenance and scheduled reviews have no Production schedule anywhere, and forecast/knowledge learning never runs on local Production.
- 2026-12-09 ~18:55 CST, migration lead reply: (1) A03-A15-04 was accepted, and the lead is fixing it. Job sessions default to read-only, the guarded transaction switches to READ WRITE after the fence/lease check, and retention writes move inside the guarded path. It ships in the migration release before C12. (2) A03-A15-01 stays with the audit, to be done after the window and shipped with a later normal release (Task 01 hold). **Hold:** no audit commits to `app/models/concerns/finance/journal_source.rb` or `lib/billie_job_guard.rb` until the lead says the window has closed.
- 2026-12-09 ~19:05 CST, identity-api (raw/R3c.json, static review, low severity, yours, report only):
  - **R3c-10:** rate-limiter writes go through `pool.connection()` and bypass the Neon write fence. Not verified against a live fence.
  - **R3c-02:** production config validation does not require `TRUSTED_PROXY_HOPS` or the origin-guard secret, and hops defaults to 0. Today's ops files set both correctly.
  - **R3c-09:** the identity retention job skips `rate_limit_windows`.
- 2026-12-09 ~19:35 CST: lead announced the cutover window C0-C9. The audit is FROZEN: no commits, no test runs, nothing against api/id.billieweather.com. Last audit commit before the window: 081aab7d.
- 2026-12-10 00:48 UTC: lead reported window CLOSED. The Mac mini is the Production primary (epoch 1, writer local, Worker bf8a80cd, release 809bbc38); origin/main = 1431a12b. The audit resumes commits. **Now LIVE Production: :3100, :8200, :5433 on this Mac, never to be used for tests.** The journal_source hold is lifted; the fix reaches Production only if the lead adds it to release/overlay.json.
