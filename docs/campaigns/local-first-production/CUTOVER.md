# Cutover runbook: Neon/Cloud Run Production to the Mac, with a write freeze

Status: written 2026-12-09 by the release workstream (`claude-2070f229-release`). Nothing in this document has been executed. Every
Production step needs an explicit owner instruction (docs/operations/AUTHORIZED_OPERATIONS.md); the campaign brief (BRIEF.md, owner
decision A) already approves the freeze itself. Tools: `ops/local-production/release/` (composer), `ops/local-production/cutover/`
(readiness, public env, Worker freeze patch). Protocol background: [FAILOVER_PROTOCOL.md](FAILOVER_PROTOCOL.md), [MAC_AGENT.md](MAC_AGENT.md),
[RUNTIME.md](RUNTIME.md), [APP_CHANGES.md](APP_CHANGES.md), [BACKUP_RESTORE_VERIFY.md](BACKUP_RESTORE_VERIFY.md).

Legend. **[OWNER]** only the owner can do it (password, browser login, console, decision). **[SUDO]** needs root: only the one-time
`privileged-setup.sh`; afterwards the sudoers drop-in lets the owner run `launchctl` for the fixed labels and any command as
`_billiepg` / `_billieprod`, so **no step in the cutover itself needs a password**. **[AGENT]** a Claude session may run it after the owner's
go. **[PROD]** changes Production state (reversible unless noted). Every step lists its rollback.

```sh
REPO=~/Documents/Develop/BillieWeather            # the checkout on main
BASE=/Library/BillieWeather/production
BP=$REPO/ops/local-production/bin/billie-production
REL=809bbc38d0effad9f83fb2408be72f4137c5e58f       # composite release id = git tree id of the overlay manifest (release/overlay.json)
PGBIN=/opt/homebrew/opt/postgresql@18/bin
ART=~/BillieWeather-Backups/production/cutover     # encrypted artifacts, 0700
```

## 0. What is released, and what must not be

Production serves `9127f5ea` on Cloud Run (Task 01 hold). The Mac and the new standby images run **`9127f5ea` + the infrastructure overlay only**:
base `9127f5ea`, overlay `a58a0fc4` (app side of local-first Production, docs excluded), tooling `ops/local-production` pinned at `c3da4951`
(without `campaign/`, `release/`, `cutover/`). Release id (currently `809bbc38d0effad9f83fb2408be72f4137c5e58f`: base 9127f5ea + overlays a58a0fc4, 867a10d1, 06706cb6, 9cde4bcd, cdb4af9f, tooling c93d74f4; see release/overlay.json) is the tree id, deterministic, and
`db/` plus the Identity migrations are byte-identical to the base (no new migration, so Neon, Cloud Run and the Mac share one schema).
`main` carries later commits and Task 01 migrations: none of them is in the release. Any change to the manifest changes the id and fails
`expected_tree`, which forces a review. Compose and verify (read-only, scratch, no refs):

```sh
python3 $REPO/ops/local-production/release/compose.py compose --out ~/billie-releases --source-tarball ~/billie-releases/source-$REL.tgz
python3 $REPO/ops/local-production/release/compose.py verify ~/billie-releases/$REL     # {"ok": true}
```

## 1. Gates before the window (no user impact; all reversible)

| # | Gate | Who | Check |
| --- | --- | --- | --- |
| G1 | `sudo ops/local-production/bin/privileged-setup.sh` | **[OWNER][SUDO]** | `cutover/readiness.sh`: `privileged` PASS |
| G2 | `billie-production install`, `db-credentials`, `configure` (Secret Manager into `$BASE/secrets`), `backup-key` (owner's backup public key for the agent account) | [AGENT] | `secrets`, `cluster` PASS |
| G3 | Non-secret config: `python3 ops/local-production/cutover/public_env.py --out $BASE/secrets/production-public.env` (derived from the live Cloud Run services; `BILLIE_DB_PROVIDER=local-production`, host `127.0.0.1`, `BILLIE_DB_TARGET_ID` unchanged because the marker row travels with the data) | [AGENT] | `public_env` PASS |
| G4 | Tunnel files: `$BASE/secrets/cloudflared/<TUNNEL_ID>.json` from Secret Manager `billie-prod-tunnel-credentials`, `config.yml` with ingress `origin-rails.billieweather.com` to `http://127.0.0.1:3100`, `origin-identity.billieweather.com` to `http://127.0.0.1:8200`, fallback `http_status:404` (0640, group `_billieprod`) | [AGENT] | `tunnel` PASS |
| G5 | Apply the two reviewed patches (their files belong to other workstreams): `release/deploy-from-dir.patch` (deploy.py, cli.py) and `cutover/worker-write-freeze.patch` (ops/cloudflare/worker.mjs) | owners of those files | `billie-production deploy --help` shows `--from-dir`; `node --test ops/cloudflare/worker.test.mjs` passes |
| G6 | Deploy the composite: `$BP deploy --from-dir ~/billie-releases/$REL` (copies the prepared directory, installs ruby/gems/identity venv/assets, switches `releases/current`) | [AGENT] | `release` PASS, `schema` PASS |
| G7 | Neon: apply `ops/local-production/sync/fence.sql` with the owner role (additive; invisible to the 9127f5ea image; excluded from sync) | [AGENT][PROD] | `fence` PASS with `--neon-read` |
| G8 | Neon applier credentials in `$BASE/secrets/sync.env` (`BILLIE_SYNC_TARGET_URL`, table-owner, direct endpoint) and `BILLIE_SYNC_SOURCE_URL` (replication role on the local cluster); coordinator key `$BASE/secrets/coordinator-hmac-key` from Secret Manager `billie-prod-edge-coordinator-key` (create it if absent: 32 random bytes, never printed) | [AGENT] | agent starts, `billie-production sync status` answers |
| G9 | Worker pre-staged in **legacy mode**: `wrangler deploy` from `ops/cloudflare` with the Durable Object binding, cron and secrets (`ORIGIN_AUTH_SECRET`, `COORDINATOR_HMAC_KEY`, `ACCESS_CLIENT_ID/SECRET` only if the optional Access layer exists) and **no** primary origins | [AGENT][PROD] | `GET https://api.billieweather.com/up` still served by Cloud Run; control API answers 404 |
| G10 | Backups: one local daily backup passed and restore-verified (`$BP backup`, `restore.sh --rehearse`), offsite copy present | [AGENT] | `backups` PASS |
| G11 | Dress rehearsal on the Mac without Production (recommended): restore the pre-migration encrypted backup into a scratch cluster, start Rails and Identity from the deployed composite against it on ports 3100/8200 with `BILLIE_JOB_LEASE=off`, log in with a test account | [AGENT] | services healthy, `release:check` passes |
| G12 | Go/no-go: `ops/local-production/cutover/readiness.sh --neon-read` shows only the three expected non-PASS rows (`slot`, `coordinator` legacy, `scheduler` pre-phase is PASS) | lead | see below |

Expected state at the go decision: every row PASS except `slot` (created inside the window), `coordinator` (BLOCKED while the Worker is legacy),
and the two rows that can only pass once Production data exists on the Mac: `cluster` (FAIL "marker is unreadable": `billie_release.target`
arrives with the C4 copy) and `schema` (BLOCKED "local database not readable yet"). Run readiness with `sync.env` sourced
(`set -a; . $BASE/secrets/sync.env; set +a`) or the `fence` row reports BLOCKED. Anything else FAIL or BLOCKED is a no-go.
Sequencing fix (2026-12-09, lead claude-582ff47d): `cluster` and `schema` are not waived, they move to the **C4→C5 gate** below, where
they are satisfiable; `c4_copy.py` itself already refuses to swap unless the marker and the schema fingerprint match.

## 2. The window

Time-box: freeze to lift under 20 minutes (dump of Neon `neondb` is about 4 MB and took 10 s, restore about 1 s; the rest is verification).
**Abort and roll back at 45 minutes**, or at any failed check. The owner is online for C9 (login test). Record every command and result in
`~/BillieWeather-Backups/production/cutover/cutover-log.txt` without secret values.

### C0. Final checks, announcement [OWNER decision, AGENT]
`cutover/readiness.sh --neon-read`; `gcloud run jobs executions list --region us-east5 --project billieweather --filter="status.runningCount>0"` shows none;
note the serving Cloud Run revisions (`release_verify.py live`) for rollback. Rollback: nothing changed yet.

### C1. Pause the cloud schedulers [PROD]
```sh
for j in billie-prod-fx billie-prod-identity-retention billie-prod-privacy-retention; do
  gcloud scheduler jobs pause $j --project billieweather --location us-east4; done      # command-retention and insight-outcomes are already PAUSED and stay so
```
The old image would otherwise write hourly to Neon during the freeze and, later, run duplicates of the Mac's jobs. Rollback: `gcloud scheduler jobs resume <job> ...`.

### C2. Encrypted safety backup of Neon [AGENT][PROD read-only]
```sh
set +x; umask 077; mkdir -p "$ART"; TS=$(date -u +%Y%m%dT%H%M%SZ)
NEON_OWNER_URL=$(neonctl connection-string --project-id sparkling-sun-34139417 --branch production --database-name neondb --role-name neondb_owner)   # in memory only
pg_dump "$NEON_OWNER_URL" -Fc | gpg --batch --encrypt --recipient "$(grep -m1 -o '[0-9A-F]\{40\}' ~/.billieweather-backup/config)" -o "$ART/neon-pre-freeze-$TS.dump.gpg"
shasum -a 256 "$ART/neon-pre-freeze-$TS.dump.gpg" > "$ART/neon-pre-freeze-$TS.sha256"
gcloud storage cp --no-clobber "$ART/neon-pre-freeze-$TS.dump.gpg" gs://billieweather-prod-backups-offsite-575127624994/cutover/
```
Public key only: no passphrase is needed to encrypt. Rollback: none needed (read-only).

### C3. Write freeze at the edge [PROD]
The 9127f5ea image has no standby mode, so the freeze is in the Worker (patch from G5): `WRITE_FREEZE=1` answers every request except `GET /up` and
`GET /health` with 503 + `Retry-After: 120`, in legacy and failover mode. GETs are frozen too because the old image writes on some GETs (session touch,
OAuth callback).
```sh
cd $REPO/ops/cloudflare && npx -y wrangler@4 deploy --var WRITE_FREEZE:1
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://api.billieweather.com/api/client/v1/session      # 503
curl -s -D- -o /dev/null https://api.billieweather.com/ | grep -i 'x-billie-edge: write-freeze'           # present
curl -s -o /dev/null -w '%{http_code}\n' https://api.billieweather.com/up                                 # 200
```
Drain: wait 120 s, then require **two consecutive samples 10 s apart with zero active application transactions on Neon**:
`psql "$NEON_OWNER_URL" -Atc "SELECT count(*) FROM pg_stat_activity WHERE usename IN ('billie_rails_runtime','billie_identity_runtime') AND state <> 'idle' AND pid <> pg_backend_pid()"`.
Rollback R3: `wrangler deploy` (no `--var`), which restores the unfrozen Worker in seconds. Neon is untouched.

### C4. Copy Neon to the Mac [AGENT][PROD read-only on Neon]
Scripted and tested: `ops/local-production/cutover/c4_copy.py` (the manual commands are in Appendix C4 below). Cluster up, empty
(`billie_production` exists from `cluster.sh init`), services stopped, `NEON_OWNER_URL` in the environment (never in argv).
```sh
PY=services/identity-api/.venv/bin/python          # has psycopg for neon_sync verify
$PY ops/local-production/cutover/c4_copy.py                                   # dry run: prints the plan, connects nowhere
$PY ops/local-production/cutover/c4_copy.py --execute --log "$ART/c4-$TS.log" --art-dir "$ART" --ts "$TS" \
    --sock-dir "$BASE/run" --port 5433                                         # copy + ACLs + ALL checks, no swap
$PY ops/local-production/cutover/c4_copy.py --execute --verify-only --swap --log "$ART/c4-$TS.log"   # swap after a green run
```
(or one step: `--execute --swap`). It creates `billie_production_cutover` (owner `billie_migrator`, locale copied from the
source database so text keys sort identically), runs one `pg_dump` stream tee'd to the gpg artifact
(`$ART/neon-final-$TS.dump.gpg`, recipient from `~/.billieweather-backup/config`) and `pg_restore --exit-on-error`, extracts and
filters the ACLs (REVIEW guard aborts if `cloud_admin|neon_` remains), applies them in one transaction plus the database
privileges, then runs every check without short-circuiting: per-table row count + md5 against Neon (psql digest and
`neon_sync.py verify`, 0 mismatches), schema fingerprint, 154 sequences `last_value >= max`, every FK validated with 0
orphans, per-grantee table privilege counts, `billie_release.target` = `production` /
`billieweather-production-sparkling-sun-34139417`. Exit 0 only when all hold (exit 4 otherwise, nothing swapped). `--swap`
renames `billie_production` -> `billie_production_empty` and `billie_production_cutover` -> `billie_production` (nothing may be
connected). Logs carry timestamps and no secret values. `neon_sync verify` connects to the new database as
`--verify-user` (default `billie_migrator`) over the socket as the invoking user; the socket accepts only the cluster account
by peer auth, so if that is not authenticable for the owner account pass `--skip-neon-sync-verify` (the psql digest is the same
algorithm and still runs) or run the script as the cluster account.
Rollback R4: `c4_copy.py --execute --rollback` (unswapped: drops `billie_production_cutover`; swapped: renames back); Neon unchanged; go to R3.
**Rehearsed:** `ops/local-production/tests/test_c4_copy.py` runs the whole flow on two scratch clusters loaded from the
real pre-fence dump (171 tables, 39,155 rows, 249 FKs, 154 sequences), plus the corrupt-row, wrong-marker, extra-grant,
orphan-row and neon_-ACL-line failure cases.

**C4→C5 gate (mandatory):** after the swap, `readiness.sh --neon-read` (with `sync.env` sourced) must show `cluster` PASS (marker
`production` / `billieweather-production-sparkling-sun-34139417`) and `schema` PASS (release schema = local database). Either one not PASS:
R4 then R3, no services are started.

### C5. Local services up, against the copied data [AGENT]
```sh
$BP db-credentials                           # SCRAM verifiers for the three roles on the restored database
$BP start postgres rails identity worker scheduler agent      # `rails` runs billie:release:check, which verifies the marker
$BP health; $BP status --strict
```
The write gate starts **closed** (no lease yet): local is read-only, which is what we want until C8. Rollback R5: `$BP stop` (services), Neon untouched.

### C6. Slot and Neon sync direction, installed but not yet fed [AGENT][PROD]
Neon already equals local, so the slot is created now, after the copy, with no overlap:
```sh
$BP sync setup        # publication billie_standby (schemas public, identity, billie_release), slot billie_neon_standby, Neon billie_standby.sync_state
$BP sync status       # lag 0, wal_status reserved
$BP sync verify       # 0 mismatches (re-check; neon_sync.py verify exit 5 on mismatch)
```
Rollback R6: `$BP sync drop-slot` (stops WAL retention).

### C7. Tunnel [AGENT]
`$BP start tunnel`; `cloudflared tunnel list` shows connections; then through the tunnel hostnames, bypassing the Worker, with the origin credential read from the environment file, not echoed:
```sh
curl -fsS -H "x-billie-origin-auth: $(sed -n "s/^BILLIE_ORIGIN_AUTH_SECRET='\(.*\)'$/\1/p" $BASE/secrets/shared.env)" https://origin-rails.billieweather.com/up
```
(Identity: `/health`. Writes cannot be tested yet: the gate is closed.) Rollback R7: `$BP stop tunnel`.

### C8. Coordinator activation and the edge flip, still frozen [PROD]
FAILOVER_PROTOCOL.md section 11.8. Set the three primary variables in `ops/cloudflare/wrangler.toml` (`PRIMARY_ORIGIN_ZONE`, `RAILS_PRIMARY_ORIGIN`, `IDENTITY_PRIMARY_ORIGIN`) and deploy **with the freeze still on**:
```sh
cd $REPO/ops/cloudflare && npx -y wrangler@4 deploy --var WRITE_FREEZE:1
$BP failover --status       # waits for: mode normal, writer local, epoch 1, lease_granted true, local healthy (probe + heartbeat)
```
The Durable Object starts at `{epoch 1, writer local, mode normal}`; the agent's heartbeat (every 20 s) obtains the lease and opens the gate. Reads now go to the Mac
(`x-billie-epoch` present; no Cloud Run request in its logs). Rollback R8: comment the three variables out and `wrangler deploy --var WRITE_FREEZE:1` (legacy mode again, Cloud Run on Neon, still frozen), then R3. Local writes cannot have happened yet.

### C9. Lift the freeze and smoke-test [PROD, OWNER for the login]
```sh
cd $REPO/ops/cloudflare && npx -y wrangler@4 deploy        # primary variables set, no WRITE_FREEZE
```
Smoke tests, in this order, stop at the first failure and use R9:
1. `GET https://api.billieweather.com/up` 200, `https://id.billieweather.com/health` 200, apex page 200; `GET /api/client/v1/account` without token 401.
2. **[OWNER]** sign in at the web app with the existing account (proves the Rails signing key, Identity HMAC key and password hashes moved intact), open a page that reads encrypted data (AI settings; proves Active Record encryption keys), and perform **one reversible non-financial write** (for example toggle a display setting and toggle it back). No financial record is created or edited during the smoke test.
3. The write is visible in the local database; `$BP sync run-once` then `$BP sync verify` shows it on Neon, 0 mismatches.
4. Login event rows and session rows were written (local), receipts/statements open (Active Storage rows are in the database).
5. `$BP health`, `$BP failover --status` (mode normal), `cutover/readiness.sh --phase post --neon-read` (scheduler jobs must be PAUSED).
6. Desktop/Stable app against the public API host: sign in and read (the host names did not change).

Rollback R9 (writes may now exist on the Mac): re-freeze (`wrangler deploy --var WRITE_FREEZE:1`), `$BP sync run-once` until lag 0 and `$BP sync verify` 0 mismatches (this carries every Mac write back to Neon), `$BP stop`, comment out the primary variables, `wrangler deploy`, resume the three Scheduler jobs. Cloud Run (old image, Neon) is Production again with no lost writes. The old Cloud Run revision stays untouched until C12 for this reason.

### C10. Enable continuous Neon sync (local to Neon) and jobs [AGENT]
The agent's sync scheduler (30 min batches, CU-hour and egress back-off) runs only in `normal` with a valid lease; confirm `$BP failover --local` shows sync enabled and
the first scheduled batch completes. Local jobs (fx hourly :07, identity-retention :23, privacy-retention 09:41 UTC) run under the lease; confirm one fx run in `state/` and **no** Cloud Run job execution in the same hour. Rollback: stop `agent` (sync and jobs stop; gate closes by itself when the lease lapses).

### C11. Stability window [AGENT]
At least 24 h with the old Cloud Run revision as the rollback target: backups succeed, sync lag below one batch, no `write_fenced`/`standby` banners, resource monitor clean. The owner decides when the window ends.

### C12. Cloud Run becomes the read-only standby [OWNER instruction, PROD]
Order matters: the edge sends Cloud Run reads with `x-billie-standby: readonly`, which the 9127f5ea image ignores. Until this step the agent keeps `standby_schema_ok=false`
(no `state/standby-release.json`), so the coordinator can promote Cloud Run to read-only only, never to write. Steps:
1. Build the standby images from the same composite (build only): `python3 ops/local-production/release/build_standby.py` (dry-run plan), then `--execute` after the owner's go. Images are tagged `rails|identity:<tree id>`, with `base-<12>` and `overlay-<12>` tags.
2. Deploy them as new revisions with `BILLIE_STANDBY_ROLE=standby` (read-only unless the edge sends a valid `write` header and epoch) at the settings in CLOUD_RUN_STANDBY.md. **This needs tooling that does not exist yet** (see section 4: `service.py` does not set the variable and `deploy_prod.py` takes commits). Manual equivalent until then: `gcloud run deploy`/`services update` of each service with `--image <registry>/<svc>@<digest of tag $REL> --update-env-vars BILLIE_STANDBY_ROLE=standby --no-traffic --tag standby`, check the tagged URL with an invoker token (`/up`, a read, a refused write with 503 `standby_readonly`), then `gcloud run services update-traffic --to-latest`.
3. `python3 ops/local-production/release/standby_verify.py verify $REL` (read-only; serving digest equals the digest tagged `$REL`).
4. Record the standby for the agent: `schema_compat.py record-cloud --rails-image-commit 9127f5ea... --identity-image-commit 9127f5ea...` (the composite has the base's migrations), then `$BP failover --status` shows `standby_schema_ok: true`.
5. Keep the Scheduler jobs PAUSED (the Mac owns the jobs). Cloud Run goes back to zero instances by itself.
Rollback R12: `gcloud run services update-traffic billie-prod-<svc> --to-revisions=<previous revision>=100` (names recorded in C0); the old image on Neon is intact.

## 3. Rollback summary

| After step | State of data | Way back |
| --- | --- | --- |
| C1 to C2 | Neon untouched | resume Scheduler jobs |
| C3 | Neon frozen, untouched | R3: `wrangler deploy` without the variable |
| C4 to C7 | Mac copy only, Neon untouched | R4/R5/R6/R7 then R3; the previous empty database is kept as `billie_production_empty`, the copy as an artifact |
| C8 | Edge routes reads to the Mac, no Mac writes | R8 then R3 |
| C9 to C11 | Mac holds writes | R9: re-freeze, drain sync to Neon (0 mismatches), flip back. This is the only path that is safe after writes exist. Never flip back without the final sync verify |
| C12 | Standby is the new image | R12 traffic to the previous revision |

The encrypted Neon dumps in `$ART` (and the offsite copy) are the last resort. Production data on Neon is never deleted by this runbook.

## 4. Open items and dependencies (found while writing this runbook)

1. **deploy.py accepts only commits.** `release/deploy-from-dir.patch` adds `billie-production deploy --from-dir DIR` (copy, keep RELEASE, add `deployed_at`); it is tested in `tests/test_release_compose.py` and must be applied by the owner of `deploy.py` and `cli.py` (G5).
2. **Worker has no freeze.** `cutover/worker-write-freeze.patch` (WRITE_FREEZE) must be applied to `ops/cloudflare/worker.mjs` by that file's owner (G5).
3. **Cloud Run manifests lack the standby variables.** `ops/cloud-run/service.py` does not set `BILLIE_STANDBY_ROLE=standby` for the Production services nor `BILLIE_JOB_FENCE=1` for the jobs. `deploy_prod.py`, `build-release.sh`, `source.sh` and `release_verify.py` identify releases by main commits (ancestor of main, `git log` ordering), so none accepts the composite tree id. `release/build_standby.py` and `release/standby_verify.py` cover build and verification meanwhile; deploy needs a small change in `deploy_prod.py` (accept a tree id and a prepared source) or the manual path in C12.
4. **run-service loads every `secrets/*.env` for every service**, so Rails receives Identity's secrets and the reverse. It works, but it is not least privilege; load `shared.env` plus `<service>.env` only.
5. **C4 copy tool:** done as `ops/local-production/cutover/c4_copy.py` (dry run, scratch-rehearsed test, swap and rollback). It is not wired into `billie-production`; the failback code still has its own copy of the pattern.
6. **Access service token layer** (optional hardening in FAILOVER_PROTOCOL.md section 8.2) is not yet created; the origin guard (`x-billie-origin-auth`) protects the tunnel hostnames meanwhile. Confirm the Worker runs without `ACCESS_CLIENT_ID/SECRET` before C8.
7. **Main drift.** Commits after `c3da4951` (for example the `/up/schema` endpoint, `867a10d1`) are not in this release. If the lead decides they are infrastructure, add them to `overlays` in `release/overlay.json`, recompute (`compose.py compose --no-expected-check`), review the new tree id and update `expected_tree`.

## Appendix C4. Manual C4 commands (the script above replaces them)
As `_billiepg` over the socket (owner via sudoers):
```sh
P="sudo -n -u _billiepg"; SOCK="-h $BASE/run -p 5433"
$P $PGBIN/createdb $SOCK -O billie_migrator -E UTF8 -T template0 --locale=en_US.UTF-8 billie_production_cutover
pg_dump "$NEON_OWNER_URL" -Fc --no-owner --no-privileges --exclude-schema=billie_standby --exclude-table=billie_release.write_fence \
    --no-publications --no-subscriptions \
  | tee >(gpg --batch --encrypt --recipient "$RECIPIENT" -o "$ART/neon-final-$TS.dump.gpg") \
  | $P $PGBIN/pg_restore --no-owner --no-privileges --exit-on-error --role=billie_migrator $SOCK -d billie_production_cutover
```
The same dump stream is encrypted for the record and restored (single snapshot, no passphrase). Then ownership, grants and database privileges from Neon itself:
```sh
pg_dump "$NEON_OWNER_URL" -s --schema=public --schema=identity --schema=billie_release \
  | grep -E '^(GRANT|REVOKE|ALTER DEFAULT PRIVILEGES) |^ALTER .* OWNER TO .*;$' | grep -vE 'cloud_admin|neon_' | sed 's/neondb_owner/billie_migrator/g' > "$ART/acl-$TS.sql"
grep -nE 'cloud_admin|neon_' "$ART/acl-$TS.sql" && echo "REVIEW: Neon-internal roles must be removed from acl-$TS.sql first"
$P $PGBIN/psql $SOCK -d billie_production_cutover -v ON_ERROR_STOP=1 -1 -f "$ART/acl-$TS.sql" \
  -c "REVOKE ALL ON DATABASE billie_production_cutover FROM PUBLIC" \
  -c "GRANT CONNECT ON DATABASE billie_production_cutover TO billie_migrator, billie_rails_runtime, billie_identity_runtime"
```
Verify before anything else uses it (all must hold, else go to R4): `neon_sync.py verify` with source = the new database and target = Neon (**171 tables, 39,052 rows at the 04:21 backup, now whatever Neon holds, 0 mismatches**), schema fingerprint equal, 154 sequences with `last_value >= max(col)`, every FK validated with 0 orphans, per-grantee table privilege counts equal on both sides (`SELECT grantee, count(*) FROM information_schema.role_table_grants WHERE table_schema IN ('public','identity','billie_release') GROUP BY 1`), `billie_release.target` says `production` / `billieweather-production-sparkling-sun-34139417`.
Swap (nothing is connected): `ALTER DATABASE billie_production RENAME TO billie_production_empty; ALTER DATABASE billie_production_cutover RENAME TO billie_production;` run as `_billiepg` against `postgres`.
Rollback R4: drop `billie_production_cutover` (or rename back); Neon unchanged; go to R3.
Verify (all must hold, else R4): `neon_sync.py verify`, schema fingerprint equal, sequences `last_value >= max(col)`, FKs validated with 0 orphans, per-grantee table privilege counts equal, `billie_release.target` marker. Swap: `ALTER DATABASE billie_production RENAME TO billie_production_empty; ALTER DATABASE billie_production_cutover RENAME TO billie_production;` as `_billiepg` against `postgres`.
