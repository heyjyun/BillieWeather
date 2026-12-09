# Campaign brief: Local-first Production, cloud standby, portable deployment

Owner instruction, 2026-12-09 (three messages, condensed here without loss of requirements). Lead session:
`claude-002f0a8f` (config dir `~/.claude-second`). Live state: [STATE.md](STATE.md). Inventory: [INVENTORY.md](INVENTORY.md).
AGENTS.md and CLAUDE.md still apply in full. This brief is the explicit owner instruction that authorizes the
Production operations it names (docs/operations/AUTHORIZED_OPERATIONS.md), each subject to its safety gate.

## Authorized scope (owner, 2026-12-09)
Local Production install; local PostgreSQL 18; verified migration of Neon Production to local; Cloudflare Tunnel;
Production traffic cutover; Cloud Run standby reconfiguration; automatic failover/failback; Neon downgrade to Free
after verification; backup + sync automation; Production validation; push `main` to GitHub. Usage-based Cloud Run
charges during genuine failover are accepted (no cap). Not authorized: deleting Production data, disabling security
(FileVault stays on), unrelated spending, purchases, paid load balancers/monitoring/notification/replication,
switching Claude accounts, overriding other campaigns' holds.

## Owner decisions (2026-12-09, second message set)
1. A approved: temporary Production write freeze during migration, after all safety gates pass.
2. B approved: real Production failover + automatic failback drills, after security remediation, backup
   verification, DB fencing and rollback readiness are validated.
3. C approved: main-only, path claims, dependency coordination.
4. Neon Free downgrade conditionally approved: verify current Free limits; preserve necessary historical recovery
   points; complete an actual encrypted-backup DECRYPTION + restore test and a verified OFFSITE backup before
   deleting unnecessary branches; never delete the authoritative `production` branch; retire `development` only after
   dependency verification and a stability period. Shorter PITR window acceptable once the replacement is verified.
   Verify Team Compass compatibility before the org-wide downgrade; do not disrupt unrelated projects.
5. Cloud Run quota-limited standby accepted temporarily (Rails 8 vCPU/16 GiB, Identity 2 vCPU/4 GiB, min 0, max 1,
   boost off, request billing); keep the originally desired 8 vCPU/32 GiB/max 3 documented; defer quota requests.
6. Configure budget alerts where permissions allow; report remaining billing authorization needs.
7. Artifact Registry cleanup approved after dry-run, preserving active, scheduled-job and rollback images.
8. Keep paused scheduled jobs paused. Preserve the Task 01 Production release hold: deploy no unrelated pending
   functionality (local Production and standby images must be built from the currently released commit plus
   infrastructure-only changes, not from main's unreleased features).
9. All security-review remediation before cutover. Owner runs only the hardened privileged-setup.sh.
10. Cloudflare: `wrangler login` and `cloudflared tunnel login` completed (verified 04:40: workers_scripts/routes
    write, zone read, connectivity admin; no Access/Zero Trust scope; cert.pem present, tunnel list works).

## Target architecture
- **Primary (this Mac, native launchd, no Docker):** Rails, Identity API, PostgreSQL 18 Production cluster
  (own port, data dir, credentials, runtime user `_billieprod`), workers, scheduled jobs, OCR where applicable,
  monitoring, local encrypted backups, Cloudflare Tunnel. Local Postgres is authoritative. No public ports.
- **Standby:** Cloud Run `billie-prod-rails` (8 vCPU, 32 GiB, min 0, max 3, startup CPU boost off,
  request-based billing) and `billie-prod-identity` (8 vCPU, 32 GiB, min 0, max 3 if safe for connection limits,
  boost off, request-based). Neon Free = Production standby copy only. Existing Cloudflare Worker `billie-prod-edge`.
  Cloud Run gets no traffic and stays at zero while local is healthy; no probes that wake it.
- **Dev/test databases move local too:** separate local clusters/DBs for Development, Test, per-agent campaign DBs
  (create/clone/reset/seed/remove tooling, synthetic data). Neon Free reserved for Production standby. Neon dev
  branches retired only after data preserved, dependencies verified (agents, apps, CI), no active campaign uses them.

## Hard requirements
1. **Migration**: inventory size, version, schemas, extensions, roles, sequences, constraints, indexes, jobs, auth,
   files. Encrypted backup first; full restore rehearsal into an isolated DB; validate counts, schema, FK integrity,
   sequences, balances/transaction totals, ownership, user isolation, auth. Cutover with write freeze + final sync,
   no lost writes. Neon Production data is never destroyed. No cutover if restore, integrity or rollback fails.
   Migrate all state: both DBs, Active Storage / receipts / statements / OCR files, job state, Rails credentials,
   AR encryption keys, session and auth signing keys (encrypted data must stay readable).
2. **Neon Free standby sync**: verify current Free limits first; incremental, near-real-time within allowance;
   checkpoints, lag monitoring, integrity checks, retries, idempotency, schema checks, deletes, sequences, health.
   Back off when allowance nears exhaustion, notify, never auto-upgrade. If data does not fit, do not truncate.
3. **Failover**: after 5 min continuous local unavailability (Rails, identity, Postgres, Mac down, internet, tunnel,
   power), the edge routes to Cloud Run (request-driven cold start). Distinguish transient errors. State must live
   off the Mac (strongly consistent, e.g. Durable Object), not only in a single Worker invocation.
   **Cloud writes only with verified exclusive ownership + fencing of the old primary + sync checkpoint + job
   ownership + schema compatibility; otherwise read-only/maintenance with stale-data notice.** No split brain,
   duplicate transactions or jobs. Do not claim zero data loss unless tested.
4. **Failback**: local healthy ≥ 1 min continuously, then reconcile cloud writes back, validate, transfer write and
   job ownership, restore routing, Cloud Run back to zero, resume local→Neon sync, record event. Retry/rollback/
   maintenance if unsafe.
5. **Jobs**: exactly one execution owner at a time; fencing + idempotency; no always-on paid cloud workers.
6. **Backups**: daily encrypted (existing GPG key / ops tooling), 30-day retention, never delete last good backup,
   integrity + restore verification, failure alerts, disk checks, DR doc; nothing secret or personal in Git.
7. **Local ops**: isolation from Dev, least privilege, pooling, supervision, auto start after reboot (FileVault
   limits documented), crash recovery, health, structured logs + rotation, resource/disk/DB monitoring, sleep off
   (display may sleep). Adaptive limits so the owner and other agents stay responsive; WAL/slot/backup/log growth
   guards. Measure CPU, memory pressure, swap, disk I/O, network, latency.
8. **Portable CLI** (mandatory): unified `billie-production` with doctor, install, configure, deploy, start, stop,
   restart, status, health, backup, restore, sync, failover, failback, export, import, upgrade, rollback, uninstall;
   hardware/macOS detection, idempotent, dry-run, checkpoints, rollback, no hardcoded users/paths, no secrets.
   Encrypted migration package (DB, config, service defs, manifests, versions, files, checkpoints, integrity
   manifest, credential instructions); direct Mac→Mac and package restore; old Mac must be fenced after handover.
   Includes Dev/Test DB provisioning on a new Mac.
9. **Release workflow**: future releases via the CLI keep local and Cloud Run images, schema (backward-compatible
   migrations), sync and routing compatible; skip unchanged components; integrate with ops/release.sh.
10. **Notifications** (free only): failover on/off, local down, sync lag, Neon allowance, backup failure, low disk,
    failback failure, unexpected charges, manual intervention needed.
11. **Cost audit**: Cloud Run, Artifact Registry, Logging, egress, Storage, builds, revisions, Cloudflare, Neon.
    Document idle cost, unavoidable costs, failover cost per hour/day. Keep rollback resources.
12. **Testing**: unit, integration, production-shape, auth, isolation, financial consistency, migration, restore,
    sync, restart, launchd recovery, routing, Cloud Run config, cold start, failure/outage simulation, 5-min and
    1-min thresholds, ownership transfer, split brain, duplicate jobs, reconciliation, export/import, contention,
    usage-limit recovery. Report real results only.
13. **Unattended execution**: persistent state, supervisor, usage-limit wait and resume, tested by controlled
    interruption; status distinguishes RUNNING / WAITING_DEPENDENCY / WAITING_USAGE_RESET / WAITING_AUTH /
    RECOVERING / COMPLETED / BLOCKED with evidence.
14. **Final report in Chinese**: the 20 sections of the owner's brief (status, architecture, services, migration,
    integrity, Neon, Cloud Run, failover tests, backups, recovery, usage-limit recovery, performance, resources,
    costs, DR costs, CLI docs, new-Mac commands, export/import commands, GitHub SHA, risks), separating
    IMPLEMENTED / TESTED / DEPLOYED / LIVE VERIFIED / BLOCKED BY OWNER ACTION.

## Process
Main-only (no branches; worktrees not used). Claim paths with `ops/main-commit.sh claim claude-002f0a8f`, commit via
`ops/main-commit.sh commit`. Opus leads Production/DB/fencing/security; Sonnet implements; Haiku for mechanical checks.
No paid API usage. Don't interfere with other campaigns (see STATE.md for the census).
