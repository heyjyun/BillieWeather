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
| `tests/test_local_production.py` | end-to-end tests |

`BILLIE_PROD_BASE` selects the base (default `/Library/BillieWeather/production`). A base other than the default means
**direct mode**: services run as the current user with pidfiles in `$BASE/run`, no launchd, no sudo. The default base means
**launchd mode**: `sudo -n /bin/launchctl bootstrap|bootout|kickstart -k|enable|disable|print` on exactly the labels the sudoers
drop-in allows. If the privileged setup is not done, the CLI prints the command it would run (exit 4, or 0 with `--dry-run`).

## CLI
`billie-production <cmd> [--dry-run] [--json]`

| Command | State |
| --- | --- |
| `doctor` | implemented: Apple Silicon/macOS/RAM/CPU/disk, PG 18 binaries, ruby via mise (`.ruby-version`), python 3.13 or uv, cloudflared, GPG backup key (`~/.billieweather-backup/config`), FileVault, sleep, privileged setup |
| `deploy [--sha S] [--skip-deps] [--skip-assets] [--restart]` | implemented: `git archive S` into `releases/<sha>`, copies the mise ruby into `runtime/ruby` (the service user cannot read the owner's home), `bundle install` into `runtime/bundle`, `uv sync --frozen` identity venv in `runtime/identity-venv`, assets precompile (as in `ops/cloud-run/rails.Dockerfile`), atomic `current` symlink swap, keeps the previous release, prunes beyond 3. State in `state/deploy.json`. Does not run migrations; `rails` start runs `billie:release:check` like `bin/render-start.sh` |
| `rollback [--restart]` | implemented: swap `current` back to the previous release |
| `start/stop/restart/status [svc...]`, `health` | implemented (`stop --disable` also disables the daemon; `status --strict` exits 1 unless postgres, rails, identity run; `health` probes pg_isready, Rails `/up`, Identity `/health`) |
| `backup`, `restore` | implemented, delegates to `backup/*.sh`; in launchd mode runs as `_billieprod` from the deployed release with the owner's GPG public key imported into `state/gnupg` |
| `dev-db` | delegates to `devdb/billie-dev-db` when it exists, else exit 3 |
| `install configure uninstall` (W5), `sync failover failback` (W7), `export import upgrade` (W9) | stubs, exit 3 |

Structured logs: JSON lines in `$BASE/logs/billie-production.jsonl`.

## Services and sizing
`run-service` loads defaults, then `$BASE/secrets/*.env`, then sizes workers from the detected hardware (`lib/billie_prod/sizing.py`;
explicit env wins). Production budget is about a third of RAM and cores: Puma `WEB_CONCURRENCY=min(3, cores/4, RAM*0.25/0.6 GB)`,
`RAILS_MAX_THREADS=5`; uvicorn 2 workers on 8+ cores and 12+ GB, else 1; `DB_POOL_MAX=3`; PG `shared_buffers = RAM/32` (512 MB on 16 GB).
Commands mirror the Cloud Run images: Rails `bundle exec rake billie:release:check` then `puma -C config/puma.rb` on `127.0.0.1:${BILLIE_PROD_RAILS_PORT:-3100}`;
Identity `uvicorn identity_api.main:app --no-access-log` on `127.0.0.1:${BILLIE_PROD_IDENTITY_PORT:-8200}`; tunnel via `TUNNEL_TOKEN` or
`secrets/cloudflared/config.yml`. Database URLs: per-service `RAILS_DATABASE_URL` / `IDENTITY_DATABASE_URL` from `secrets/*.env`
(generic `DATABASE_URL` is a Rails-only fallback); if absent, passwordless local URLs plus libpq `PGPASSFILE=$BASE/state/pgpass`.
Rails runs the FX/valuation threads in `config/puma.rb` because `K_SERVICE` is unset locally.

## PostgreSQL 18 cluster
`database/cluster.sh init` (run as the user owning `pgdata`: `sudo -u _billieprod env BILLIE_PROD_BASE=... cluster.sh init`):
UTF8, `en_US.UTF-8`, data checksums, local `peer` for the cluster owner (no password), `scram-sha-256` for all others,
`listen_addresses=127.0.0.1`, port `${BILLIE_PROD_PG_PORT:-5433}`, unix socket in `$BASE/run` (0770), `pg_hba` loopback only.
Roles `billie_migrator` (owner), `billie_rails_runtime`, `billie_identity_runtime` (no superuser/createdb/createrole, connection limits),
database `billie_production`, schemas `public identity billie_release`, extension `pgcrypto`, PUBLIC has no CONNECT.
Generated role passwords exist only in `$BASE/state/pgpass` (0600). Table grants come from `ops/cloud-run/runtime-grants.sql` after the restore.
`tune` rewrites `pgdata/billie.conf` (included from `postgresql.conf`) from RAM: `wal_level=logical`, 6 slots/senders,
`max_slot_wal_keep_size=4GB`, `wal_compression`, `max_wal_size 2GB`, checkpoints 15 min, logging collector with 7 daily files (100 MB cap),
`idle_in_transaction_session_timeout=5min`, `idle_session_timeout=1h`, keepalives. `check` verifies all of this against the live server.

## Backups
`backup/backup.sh` (daily; run as the cluster owner): one `pg_dump -Fc` stream under an exported REPEATABLE READ snapshot goes at once
to (a) `gpg --encrypt` for the recipient (refuses to run without one: no plaintext backups) and (b) `pg_restore --exit-on-error` into a
disposable socket-only cluster. Source and restored copies are compared per table (row count and order-independent md5 of every row) plus
constraint/index/sequence counts. Output in `$BASE/backups/daily/`: `production-<ts>.dump.gpg`, `.globals.sql.gpg` (roles, no passwords),
`.sha256`, `.manifest.json` (sizes, table fingerprints, recipient fingerprint; no row data). Guards: free disk >= max(2 GB, 3 x database size)
at both the backup and scratch directories; one run at a time (lock). Retention `BILLIE_BACKUP_RETENTION_DAYS` (30): older sets are
deleted except the newest verified set. Failure writes `$BASE/state/notifications/<ts>-<kind>.json` (kinds `backup-failed`, `low-disk`,
`backup-verify-failed`, `backup-busy`) and `state/backup-status.json`; `backup.sh status` exits 1 if the last success is older than 26 h.
`restore.sh FILE --rehearse` (scratch cluster) and `--into-db NAME` (new database; never the live one) check sha256, decrypt, restore and re-compare.
Decrypting needs the GPG secret key (passphrase via gpg-agent).

## Tests
`python3 -m unittest discover -s ops/local-production/tests -v` (about 10 s). Creates a temp base, a real PG 18 cluster on a free port and a
throwaway GPG key in a temp `GNUPGHOME`; removes all of it afterwards. Needs Homebrew `postgresql@18` and `gpg`.

## Not done / open
- Scheduling: no LaunchDaemon for the daily backup yet (needs a plist outside `privileged-setup.sh`'s fixed list, or the `scheduler` service hook).
- `deploy` dependency/asset steps and launchd-mode `start/stop/status/backup` are written to the sudoers contract but unexercised until the owner runs the privileged setup.
- Copying the mise ruby to `runtime/ruby` assumes a relocatable build; `deploy` verifies `ruby -e` runs and fails loudly otherwise.
- Local DB target pinning (`BillieDatabaseTarget`), Worker origin changes, secrets import: other workstreams.
