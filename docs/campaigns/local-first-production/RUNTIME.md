# Local Production runtime: `billie-production`, services, database, backups

Workstreams W5 (CLI skeleton, service entrypoint) and W6 (PostgreSQL 18 cluster, backups). Code: `ops/local-production/`.
Nothing here touches Neon, Cloud Run or Cloudflare. Everything is testable in a scratch base without root.

## Layout
| Path | Purpose |
| --- | --- |
| `bin/billie-production` | CLI dispatcher (Python 3.9+ stdlib, modules in `lib/billie_prod/`) |
| `bin/run-service <svc>` | foreground entrypoint the LaunchDaemons exec (`postgres rails identity tunnel`; `worker scheduler ocr agent` run `services.d/<svc>` if present, else exit 0) |
| `bin/privileged-setup.sh` | one-time root setup (owner), see the script header |
| `database/cluster.sh` | `init`, `tune`, `check`, `start`, `stop` for the PG 18 cluster |
| `backup/backup.sh`, `backup/restore.sh` | encrypted, restore-verified backup; restore into a NEW database or a scratch rehearsal |
| `config/production.env.example` | non-secret defaults (never override the environment; `$BASE/secrets/*.env` override them) |
| `lib/billie_prod/envfile.py` | strict KEY=VALUE parser used by `run-service` for the defaults and `secrets/*.env` (nothing is shell-evaluated) |
| `lib/billie_prod/dbcreds.py` | owner-side per-service database credentials (SCRAM verifiers to `cluster.sh set-passwords`) |
| `lib/billie_prod/backupctl.py` | backup/restore dispatch: backup as the cluster account, restore decrypted by the owner |
| `tests/test_local_production.py` | end-to-end tests |

## Accounts and permissions (security review 2026-12-09)
| Account | Runs | Database access |
| --- | --- | --- |
| `_billiepg` | `postgres`, `agent`, backups | owns `pgdata`; the only superuser, via socket peer auth (socket dir `run/` 0750, socket 0700) |
| `_billieprod` | `rails`, `identity`, `worker`, `scheduler`, `ocr`, `tunnel` | 127.0.0.1 + SCRAM only, one role per service; never in `pg_hba` |
| owner | `billie-production` (deploy, upgrade, db-credentials, restore decrypt) | migrator via `control/migrator.pgpass`; superuser only through `sudo -u _billiepg` |

`$BASE` (root:_billieprod 0750): `releases/`, `runtime/` owner:_billieprod 2750 (switchable symlink `releases/current`, renamed
atomically by the owner; `$BASE/current` is a fixed root-owned symlink to it); `control/` owner 0700 (`deploy.json`,
`migrator.pgpass`, `billie-production.jsonl`); `secrets/` owner:_billieprod 2750 (`secrets/db/rails.pgpass`, `identity.pgpass`,
0640, one role each; run-service copies the file into a 0600 private copy because libpq rejects group-readable password files);
`pgdata/` 0700, `run/` 0750, `backups/` 0700 (scratch restores in `backups/scratch` 0700) all `_billiepg`; `state/`, `logs/`
_billiepg:_billieprod 2750 (services read only); `storage/` _billieprod 2770; `home/` _billieprod 0700 (its HOME).
launchd stdout/stderr: `/Library/Logs/BillieWeather/prod-<svc>.log` (dir root:wheel 0755, files pre-created root:<group> 0660),
so no service can plant a symlink for launchd's root-side open. The owner may run anything as either account (sudoers), never root.

`BILLIE_PROD_BASE` selects the base (default `/Library/BillieWeather/production`). A base other than the default means
**direct mode**: services run as the current user with pidfiles in `$BASE/run`, no launchd, no sudo. The default base means
**launchd mode**: `sudo -n /bin/launchctl bootstrap|bootout|kickstart -k|enable|disable|print` on exactly the labels the sudoers
drop-in allows. If the privileged setup is not done, the CLI prints the command it would run (exit 4, or 0 with `--dry-run`).

## CLI
`billie-production <cmd> [--dry-run] [--json]`

| Command | State |
| --- | --- |
| `doctor` | implemented: Apple Silicon/macOS/RAM/CPU/disk, PG 18 binaries, ruby via mise (`.ruby-version`), python 3.13 or uv, cloudflared, GPG backup key (`~/.billieweather-backup/config`), FileVault, sleep, privileged setup |
| `deploy [--sha S] [--skip-deps] [--skip-assets] [--restart]` | implemented: `git archive S` into `releases/<sha>`, copies the mise ruby into `runtime/ruby` (the service user cannot read the owner's home), `bundle install` into `runtime/bundle`, `uv sync --frozen` identity venv in `runtime/identity-venv`, assets precompile (as in `ops/cloud-run/rails.Dockerfile`), atomic `releases/current` symlink swap (before it, each release's `log/`, `tmp/` and `tmp/{pids,cache,sockets}` are made group `_billieprod`, g+rwX, setgid, so Rails can write `log/*.log`), keeps the previous release, prunes beyond 3. State in `control/deploy.json` (owner-only). Does not run migrations; `rails` start runs `billie:release:check` like `bin/render-start.sh` |
| `rollback [--restart]` | implemented: swap `releases/current` back to the previous release; the id must be 40-hex, a real directory directly inside `releases/` with a matching `RELEASE` file |
| `db-credentials [--rotate]` | `dbcreds.run`: generates/reuses role passwords, writes the three pgpass files, sends only SCRAM verifiers to `cluster.sh set-passwords` (as `_billiepg`). CLI wiring pending in `cli.py` |
| `backup-key [--recipient R]` | `backupkey.run`: the agent/backups run as `_billiepg` (HOME `/var/empty`), which has neither `~/.billieweather-backup/config` nor a keyring. Resolves the recipient (arg, `BILLIE_BACKUP_GPG_RECIPIENT`, owner config) to a fingerprint, exports ONLY the public key (refuses any secret packet), imports it into `$BASE/state/gnupg` (`_billiepg` 0700, created via `sudo -n -u _billiepg`; refuses a keyring holding secret keys), writes `secrets/backup.env` atomically (0640, owner:`_billieprod`: `BILLIE_BACKUP_GPG_RECIPIENT`, `GNUPGHOME`; loaded by run-service), then test-encrypts as `_billiepg` and checks it cannot decrypt. Repeatable; run it after install/db-credentials/configure on a replacement Mac and after rotating the backup key. The `backups` readiness row points here when the last failure was a missing recipient |
| `start/stop/restart/status [svc...]`, `health` | implemented (`stop --disable` also disables the daemon; `status --strict` exits 1 unless postgres, rails, identity run; `health` probes pg_isready, Rails `/up`, Identity `/health`) |
| `backup`, `restore` | `backupctl.backup`: runs `backup/backup.sh` as `_billiepg` from the deployed release with the owner's GPG public key in `state/gnupg`. `backupctl.restore`: `sudo -u _billiepg cat FILE` -> the owner's `gpg --decrypt` (own keyring/agent) -> `restore.sh FILE ... --plaintext-stdin` as `_billiepg` (sha256 checked first). `cli.py` still calls its old `_delegate` until it is switched to `backupctl` |
| `dev-db` | delegates to `devdb/billie-dev-db` when it exists, else exit 3 |
| `install configure uninstall` (W5), `sync failover failback` (W7), `export import upgrade` (W9) | stubs, exit 3 |

Structured logs: JSON lines in `$BASE/logs/billie-production.jsonl`.

## Services and sizing
`run-service` loads defaults, then `$BASE/secrets/*.env` (both through `envfile.py`: a syntax error or `$(...)`/backticks outside
single quotes refuses the start; PATH, PGPASSFILE, DYLD_*, BASH_* and similar keys are ignored), checks the account (launchd
mode), then sizes workers from the detected hardware (`lib/billie_prod/sizing.py`;
explicit env wins). Production budget is about a third of RAM and cores: Puma `WEB_CONCURRENCY=min(3, cores/4, RAM*0.25/0.6 GB)`,
`RAILS_MAX_THREADS=5`; uvicorn 2 workers on 8+ cores and 12+ GB, else 1; `DB_POOL_MAX=3`; PG `shared_buffers = RAM/32` (512 MB on 16 GB).
Commands mirror the Cloud Run images: Rails `bundle exec rake billie:release:check` then `puma -C config/puma.rb` on `127.0.0.1:${BILLIE_PROD_RAILS_PORT:-3100}`;
Identity `uvicorn identity_api.main:app --no-access-log` on `127.0.0.1:${BILLIE_PROD_IDENTITY_PORT:-8200}`; tunnel via `TUNNEL_TOKEN` or
`secrets/cloudflared/config.yml`. Database URLs: per-service `RAILS_DATABASE_URL` / `IDENTITY_DATABASE_URL` from `secrets/*.env`
(generic `DATABASE_URL` is a Rails-only fallback); if absent, passwordless local URLs. `PGPASSFILE` is always the private copy of
that service's own `secrets/db/<svc>.pgpass` (rails/worker/scheduler/ocr: rails role; identity: identity role; agent: none, peer).
Rails runs the FX/valuation threads in `config/puma.rb` because `K_SERVICE` is unset locally.

## PostgreSQL 18 cluster
`database/cluster.sh init` (run as the cluster account: `sudo -u _billiepg env BILLIE_PROD_BASE=... cluster.sh init`; refuses
`_billieprod` and root): UTF8, `en_US.UTF-8`, data checksums, local `peer` for the cluster account only, `scram-sha-256` for all
others, `listen_addresses=127.0.0.1`, port `${BILLIE_PROD_PG_PORT:-5433}`, unix socket in `$BASE/run` (0700), `pg_hba` loopback only.
Roles `billie_migrator` (owner), `billie_rails_runtime`, `billie_identity_runtime` (no superuser/createdb/createrole, connection limits),
database `billie_production`, schemas `public identity billie_release`, extension `pgcrypto`, PUBLIC has no CONNECT.
Roles are created without passwords; then the owner runs `db-credentials` (see above). `check` also verifies that peer auth
is for the cluster account only, it is the only superuser, all three roles have SCRAM verifiers and each service file holds
only its role. Table grants come from `ops/cloud-run/runtime-grants.sql` after the restore.
`tune` rewrites `pgdata/billie.conf` (included from `postgresql.conf`) from RAM: `wal_level=logical`, 6 slots/senders,
`max_slot_wal_keep_size=4GB`, `wal_compression`, `max_wal_size 2GB`, checkpoints 15 min, logging collector with 7 daily files (100 MB cap),
`idle_in_transaction_session_timeout=5min`, `idle_session_timeout=1h`, keepalives. `check` verifies all of this against the live server.

## Backups
`backup/backup.sh` (daily; run as the cluster owner): one `pg_dump -Fc` stream under an exported REPEATABLE READ snapshot goes at once
to (a) `gpg --encrypt` for the recipient (refuses to run without one: no plaintext backups) and (b) `pg_restore --exit-on-error` into a
disposable socket-only cluster. Source and restored copies are compared per table (row count and order-independent md5 of every row) plus
constraint/index/sequence counts. Output in `$BASE/backups/daily/`: `production-<ts>.dump.gpg`, `.globals.sql.gpg` (roles, no passwords),
`.sha256`, `.manifest.json` (sizes, table fingerprints, recipient fingerprint; no row data). Guards: free disk >= max(2 GB, 3 x database size)
at both the backup and scratch directories; one run at a time (`flock` on `backups/backup.lock`, released by the kernel when the
holder dies). The tee stops and kills `pg_dump` as soon as either consumer dies (no deadlock). Scratch clusters live under
`backups/scratch` (0700); a `scratch-*` left by a crashed run (creator pid gone, or no pid file and older than 10 min) is stopped
and deleted at the next backup/restore start. Retention `BILLIE_BACKUP_RETENTION_DAYS` (30): older sets are
deleted except the newest verified set. Failure writes `$BASE/state/notifications/<ts>-<kind>.json` (kinds `backup-failed`, `low-disk`,
`backup-verify-failed`, `backup-busy`) and `state/backup-status.json`; `backup.sh status` exits 1 if the last success is older than 26 h.
`restore.sh FILE --rehearse` (scratch cluster) and `--into-db NAME` (new database; never the live one) check sha256, decrypt, restore and re-compare.
Decrypting needs the GPG secret key (passphrase via gpg-agent): in launchd mode that is the owner's (`backupctl.restore`),
never the cluster account's.

## Offsite copy and backup schedule
`offsite/offsite.py` (stdlib; `billie-production offsite run [--backup] | status | install-agent | uninstall-agent`). `install-agent` copies
the script to `~/Library/Application Support/BillieWeather/offsite/` (launchd user agents cannot read `~/Documents`) and loads
`~/Library/LaunchAgents/com.billieweather.prod.offsite.plist` (hourly, RunAtLoad). Each run: (1) with `--backup`, if the last verified
backup is older than 22 h, runs `backup.sh` as `_billiepg` (same command as `billie-production backup`); the dump is read-only
(REPEATABLE READ), so it runs regardless of the write lease, and the cluster account cannot run gcloud, which is why the schedule lives
in the owner agent and not in `services.d/job`; (2) reads each complete set from `daily/` via `sudo -n -u _billiepg cat`, checks the
dump sha256 against its sidecar and the manifest's `verified.ok`, uploads missing objects with `gcloud storage cp --no-clobber`
(sha256 as custom metadata) and compares the object's md5/size with the local file; existing objects are never overwritten and nothing
is deleted. State: `~/Library/Application Support/BillieWeather/offsite-status.json` plus `notifications/` there on failure. Readiness
row `offsite` needs the newest backup offsite and verified within 26 h. The agent needs the owner logged in; missed hours catch up on wake.

## Tests
`python3 -m unittest discover -s ops/local-production/tests -v` (about 10 s). Creates a temp base, a real PG 18 cluster on a free port and a
throwaway GPG key in a temp `GNUPGHOME`; removes all of it afterwards. Needs Homebrew `postgresql@18` and `gpg`.

## Schema compatibility (owner decision D5)
Promotion of the Cloud Run standby, `upgrade`, `deploy`, sync and failback all depend on one question: do local Production,
the Neon standby and the Cloud Run image agree on the schema? Anything that cannot be verified counts as **not compatible**.
Code: `lib/billie_prod/schema_compat.py` (standalone, stdlib at import; the database parts need psycopg 3, so run its CLI with the identity venv python).

**Schema identity** of a database: Rails versions in `public.schema_migrations` and Identity versions in
`identity.schema_migrations` (each as count, max, sha256 of the sorted versions joined by `\n`), plus the structural fingerprint
`neon_sync.fingerprint()` (imported, not copied; it covers the replicated schemas and excludes `billie_release.write_fence` and `billie_standby`).
`id` = short digest of those three. A database is `complete` only when every part could be read.
**Expected identity of an image**: the same two digests, computed from the migrations it contains: `GET /up/schema` (Rails,
`lib/billie_schema_version.rb`, origin-guard exempt like `/up`, names versions only) and `schema` on Identity `GET /health`
(`identity_api/schema_version.py`); offline from `git ls-tree` of the commit it was built from (`expected_from_git`) or from a
release directory. Rails versions follow Rails' own filename rule (engine copies `name.engine.rb` count); the Rails test database
equals the file list, which a test pins.

**Rule.** Compatible only when EQUAL. A standby behind, ahead or diverged is classified (`standby-behind`, `standby-ahead`,
`diverged`) so the reason is visible, but is never compatible; unreadable or incomplete input is `unverifiable`, also not compatible.
There is deliberately no "additive difference tolerated" mode: `neon_sync` refuses a standby whose fingerprint differs (exit 4), and old code
on an additive schema is a rollback property, not a promotion property.

| Where | Behaviour |
| --- | --- |
| `deploy` | new step before the symlink switch: the release's expected schema (its own directory when it has migrations, else the commit) must be applied locally. Missing migrations: refused, use `upgrade`. Database unreadable: refused only if the release brings migrations over the current one; otherwise continues and records `schema_gate.status: unverified` in `control/deploy.json` |
| `upgrade` | refuses (exit 2, `--reviewed` does not lift it) when Rails/Identity migrations are `unchecked`, or when migrations would run without `--neon` (the standby would diverge). Step `migrate-neon` is "apply the same migrations to the standby"; step `standby-check` runs `schema_compat.py compare --expected-sha S` after the local migrations: local database must equal the release (else the code switch is rolled back), local must equal Neon when a Neon URL is configured (`BILLIE_SCHEMA_STANDBY_URL` or `BILLIE_SYNC_TARGET_URL`); without one the result is recorded as unverified. The plan warns when the Cloud Run images expect a different schema than the release |
| agent heartbeat | body gains `schema` (`id`, `complete`, `rails_max/count/digest`, `identity_max/count/digest`, `fingerprint`, `problems`, `relation`). `standby_schema_ok` = the sync scheduler's attestation (last run-once exit 0, Neon max migration equals the record) AND the local identity equals `state/standby-release.json` (digests). The coordinator reads only `standby_schema_ok` (`ops/cloudflare/coordinator.mjs`: `canPromote` -> `schema`, line `s.standby_schema_ok = body.standby_schema_ok === true`), so no coordinator change is needed; `schema` is informational |
| failback | refuses (before the fence is touched, also in `--dry-run`) when local and Neon identities are not equal; the new local copy is compared with Neon again in the verification |
| sync | `neon_sync` run-once keeps its fingerprint gate (exit 4); the scheduler's `schema_ok()` is unchanged |

`state/standby-release.json` describes the Cloud Run revision that is deployed. Nothing wrote it before; after the owner runs
`ops/release.sh deploy`, run `schema_compat.py record-cloud --rails-image-commit A --identity-image-commit B` (writes the digests plus the legacy
`schema_migrations_version` that `sync_sched.schema_ok()` reads). A record without digests is unverifiable.
CLI (identity venv python; URLs only from the environment, never printed): `schema_compat.py snapshot [--versions]`, `compare [--expected-sha S]`,
`expected --sha S`, `record-cloud`; exit 0 compatible, 3 incompatible, 4 unverifiable.
Tests: `tests/test_schema_compat.py` (unit, disposable PG 18 clusters, fake coordinator); app side `test/lib/billie_schema_version_test.rb`,
`test/integration/billie_schema_version_route_test.rb`, `services/identity-api/tests/test_schema_version.py`.

## Not done / open
- Scheduling: done by the owner LaunchAgent `com.billieweather.prod.offsite` (hourly; see Offsite below). It needs no privileged setup.
- `deploy` dependency/asset steps and launchd-mode `start/stop/status/backup` are written to the sudoers contract but unexercised until the owner runs the privileged setup.
- Copying the mise ruby to `runtime/ruby` assumes a relocatable build; `deploy` verifies `ruby -e` runs and fails loudly otherwise.
- Local DB target pinning (`BillieDatabaseTarget`), Worker origin changes, secrets import: other workstreams.
