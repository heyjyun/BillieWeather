# Development, Test and per-agent databases on a local PostgreSQL 18 cluster (workstream W9)

Tool: `ops/local-production/devdb/devdb.sh`. Tests: `ops/local-production/devdb/tests/devdb_test.sh`.
Neon is reserved for the Production standby. Nothing in this workstream changes shared files; section 4 holds the
exact patches for the lead to apply.

## 1. Dependencies on Neon `development` (project odd-firefly-71205607, branch br-tiny-brook-besd7lsc, endpoint ep-old-surf-be0dnct5)

Scripts
- `ops/neon-dev-env.sh` (writes `.env.local` and `services/identity-api/.env`: `BILLIE_DB_ENV=development`, `BILLIE_DB_HOST`, `BILLIE_DB_NAME`,
  `BILLIE_DB_TARGET_ID`, `DATABASE_URL` (pooled), `DATABASE_URL_UNPOOLED`, `NEON_BRANCH*`; uses `neon auth`, `neon connection-string`,
  reads `billie_release.target`; `--check` is run by doctor). Also runs `neon link`.
- `ops/dev-update.sh`: `verify_dev_db` (requires `BILLIE_DB_ENV=development`, `DATABASE_URL_UNPOOLED`, host != prod endpoint, host matches
  `BILLIE_DB_HOST`) and `migrate` (additive-only check, then `bin/billie-dev-db db:migrate`). Log text says "Neon development".
- `bin/billie-dev-db`: refuses unless `.env.local` has `BILLIE_DB_ENV=development` and `DATABASE_URL_UNPOOLED`; allowed tasks db:migrate*, db:seed.
- `ops/doctor.sh` (calls `neon-dev-env.sh --check`, fails on any `neon.tech` host in the shell env), `ops/sync-dev-mac.sh` (requires the `neon` CLI,
  runs neon-dev-env.sh), `ops/install-dev.sh` and `ops/dev-services.sh` (comments/descriptions only; dev-services itself uses no env file).
- Docs: CONTRIBUTING.md (Development updates), `docs/dual-mac/DATABASE_ISOLATION.md`, `DEV_UPDATES.md`.

Application code
- `config/database.yml` (`BillieDatabaseTarget.local!`; pooled => `advisory_locks: false`, `prepared_statements: false`),
  `config/initializers/billie_development_database.rb` (every connection must read `billie_release.target` = development + target id),
  `lib/billie_database_target.rb` (`development_target!` requires a `*.neon.tech` host; `verify_development_connection!`),
  `lib/billie_database_pooling.rb`, identity-api `identity_api/database_target.py` (same rules) and `db.py`/`schema.py` (identity schema migrations on startup).
- Running processes: Rails :3000 and identity-api :8100 (2 identity processes seen) read the two dotenv files at start.

Apps: Dev app (`com.billieweather.client.dev`) only talks to :3000/:8100, so it depends on Neon indirectly. Stable and Production never use it
(`ops/release-build.sh` gates reject Neon hosts in builds).

CI: `.github/workflows/_run_tests.yml`, `_database_schema_check.yml`, `security-and-identity.yml` use a `postgres:18-alpine` service container.
They have no Neon dependency, only comments that say "same major version as Neon". Local tests use the default socket DB `untitled_application_test`
(config/database.yml `test:`), no Neon. `bin/billie-local` already has its own isolated cluster (`billie_isolated_*`, own socket) for worktree-style runs.

Agents/campaigns: no campaign file under `~/.billieweather-dev/campaigns` names the Neon dev branch; any session that runs `bin/billie-dev-db`, `dev-update.sh`
or the Dev app uses it. `lib/tasks/neon.rake` and `neon.ts` are release/Production-side, unrelated. `ops/release.sh`, `backup-daily.sh`, `infrastructure.py`
concern Production only.

## 2. The local cluster

- Home `${BILLIE_DEVDB_HOME:-~/.billieweather-dev/postgres}`, port `${BILLIE_DEVDB_PORT:-5434}`, `127.0.0.1` + unix socket `run/` (mode 0700),
  `scram-sha-256` for both, role = the current user (superuser of this dev cluster only). Password in `password` and `pgpass` (0600), never printed.
- Guards (checked on every command): refuse a non-local `PGHOST`, `PGPORT` other than the devdb port, any `PGSERVICE`/`PGHOSTADDR`/`PGUSER`/`PGDATABASE`,
  port 5433 (Production), a home under `/Library/BillieWeather` or containing `production`; the server on the port must report our own `data_directory`.
  `drop`/`clone` refuse names containing `prod`; `drop` refuses system DBs. `import-neon-dev` refuses the Production Neon project.
- Metadata lives in the database comment (`billie-devdb {kind,label,created,expires}`), so there is no side registry. `gc` drops expired `agent` DBs.
- Per-agent: `create-agent <label>` creates `billie_agent_<label>_development` (+ `_test` with `--test`) and an empty `identity` schema, default TTL 72 h.
  Deviation from `billie_agent_<label>`: both the Rails guard and identity-api accept a local database only when its name ends `_development` or `_test`
  (`BillieDatabaseTarget.local!`, `database_target.py`), so the suffix is required for the app to start. Labels are lowercase alphanumerics (`claude190ddcd1`).
- `seed <name>`: `db:schema:load db:seed` from the repo with `BILLIE_DB_ENV=local` and the DB's own URL, `.env.local` values neutralised (dotenv never overrides).
  Uses `mise exec` for the repo toolchain. `identity` tables come from identity-api's own startup migration (`identity_schema_ready`), run it against the URL once.
- LaunchAgent: `devdb.sh launchagent print|install` renders `com.billieweather.devdb.plist.template` (runs Homebrew `postgres` directly, RunAtLoad,
  KeepAlive, data under `~/.billieweather-dev` because launchd cannot read `~/Documents`). `install` writes `~/Library/LaunchAgents/` but never loads it.
- `url <name>`: no-password socket URL (`postgresql://user@/db?host=<run>&port=<port>`, libpq reads `PGPASSFILE=<home>/pgpass`) or `--password` for the
  `127.0.0.1` URL with the generated password.

## 3. Migration of Neon `development` to local

`devdb.sh import-neon-dev <target> [--replace]`: verifies Neon CLI login, builds the direct connection the same way as neon-dev-env.sh (in variables, never
printed), checks host/role/db and the `billie_release.target` marker = development, dumps read-only (`pg_dump -Fc --no-owner --no-acl`; reads run with
`default_transaction_read_only=on`), restores into a new local database, compares exact row counts of every table on both sides, and reports the marker,
`schema_migrations` (public and identity) and sequence count. The dump lives in a 0700 temp dir that is removed on exit.

Real run (2026-12-09) into scratch `billie_import_scratch_development`: Neon PG 18.7, extensions `plpgsql,pgcrypto` (both available locally), 25 MB,
dump 2.1 MB, 13 s total. Row counts identical on all 179 tables / 6,767 rows (largest: finance_categories 2342, finance_audit_events 1330,
finance_transactions 1111, schema_migrations 237, user_sessions 236). Marker restored as `development billieweather-development-odd-firefly-71205607`,
public.schema_migrations 237 rows (max 20261208170000), identity.schema_migrations 7, 162 sequences. The scratch DB was dropped afterwards; the Neon branch was only read.
Seed test: `seed` into a fresh `_development` DB loaded the schema and ran db/seeds in about 2 s.

Final import (do when no session writes to Neon dev): `devdb.sh import-neon-dev billie_development`. Re-run with `--replace` for a last refresh just before switch-over.
The imported marker row says environment `development`; the local path does not use it (the Neon-only `development_target!` branch is skipped).

## 4. Proposed switch-over (nothing applied)

1. `devdb.sh init && start`, then `devdb.sh launchagent install` and `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.billieweather.devdb.plist` (owner/lead, after stopping the manual server with `devdb.sh stop`).
2. `devdb.sh import-neon-dev billie_development`.
3. New `ops/local-dev-env.sh` (replaces `neon-dev-env.sh`) writes `.env.local` and `services/identity-api/.env` with only
   `BILLIE_DB_ENV=local`, `DATABASE_URL=<devdb.sh url billie_development --password>`, `DATABASE_URL_UNPOOLED=<same>` (no `-pooler`, no `BILLIE_DB_HOST/NAME/TARGET_ID`), mode 600.
   Both app guards then take the `local!` path (host 127.0.0.1, name `*_development`, no Neon marker needed).
4. `ops/dev-update.sh` patch: replace `verify_dev_db` with
   ```
   verify_dev_db() { local env="$1/.env.local" url port="${BILLIE_DEVDB_PORT:-5434}"
     [[ -f "$env" ]] || fail migrate "no .env.local (run ops/local-dev-env.sh)"
     grep -qx 'BILLIE_DB_ENV=local' "$env" || fail migrate ".env.local is not BILLIE_DB_ENV=local"
     url="$(sed -n 's/^DATABASE_URL_UNPOOLED=//p' "$env" | tr -d '"'"'")"
     [[ "$url" == postgresql://*@127.0.0.1:$port/*_development ]] || fail migrate "database is not the local devdb cluster"
     [[ "$port" != 5433 ]] || fail migrate "refusing the Production cluster port"
     /opt/homebrew/opt/postgresql@18/bin/pg_isready -q -h 127.0.0.1 -p "$port" || fail migrate "devdb cluster not running"; }
   ```
   Also, change `bin/billie-dev-db` to accept `BILLIE_DB_ENV` in `development|local`, and reword the log line to "local development". Keep the additive-only migration gate and `PROD_ENDPOINTS` check.
5. `lib/billie_database_target.rb` / `database_target.py`: add a port check to `local!`/`local_target` (reject `5433`, and any port not in `BILLIE_DEVDB_PORT`/5432 when the host is local TCP) so a local URL cannot reach the Production cluster; optionally allow `billie_agent_*` names.
6. Tests: point `config/database.yml` `test:` at the devdb socket via `DATABASE_URL`-less env (`PGHOST=<run dir>`, `PGPORT=5434`, `PGPASSFILE`) or keep using the default local cluster; per-agent runs use `create-agent <label> --test` then `devdb.sh url billie_agent_<label>_test --password` as `DATABASE_URL`. CI is unchanged (service container).
7. `ops/doctor.sh`: replace the `neon-dev-env.sh --check` and "no neon host" checks with `ops/local-dev-env.sh --check` and `devdb.sh status`; `ops/sync-dev-mac.sh`: drop the `neon` requirement, call `devdb.sh init/start` and `local-dev-env.sh`. Update CONTRIBUTING.md/AGENTS.md wording ("Neon `development`" to "local devdb `billie_development`").
8. Restart Rails/identity through `ops/dev-update.sh run --force`; verify `/health` and a login. Keep the Neon `development` branch untouched until the owner confirms (never delete; retire only after one stable week and no campaign using it).

## 5. Switch-over applied (2026-12-09, claude-002f0a8f)

- Cluster running under LaunchAgent `com.billieweather.devdb` (the template needed `LC_ALL=en_US.UTF-8` in `EnvironmentVariables`, otherwise
  postgres aborts with "postmaster became multithreaded during startup" under launchd; fixed).
- `import-neon-dev billie_development`: 179 tables / 6,767 rows identical, marker restored, 237 migrations.
- New `ops/local-dev-env.sh` (`--check` used by doctor); `ops/dev-update.sh` `verify_dev_db` now requires BILLIE_DB_ENV=local, 127.0.0.1, port == BILLIE_DEVDB_PORT
  (never 5433), name `*_development`, running cluster, marker (if present) = development. `bin/billie-dev-db` accepts `BILLIE_DB_ENV=local`.
  `ops/doctor.sh`, `ops/sync-dev-mac.sh` (no `neon` tool needed), CONTRIBUTING.md updated. `ops/neon-dev-env.sh` is marked deprecated, not deleted.
- Tests ran on local databases `billie_rails_test_test` (Rails) and `billie_identity_compat` (identity-api).
- Still referencing Neon `development` after this change: nothing running. Remaining text only: `ops/neon-dev-env.sh` (deprecated), `docs/dual-mac/DATABASE_ISOLATION.md`,
  `DEVELOPMENT_QUICKSTART.md`, `MAC_MINI_SETUP.md`, `docs/security/CREDENTIALS.md`, `identity_api/config.py` message, the dormant Neon `development_target!` code
  path in `lib/billie_database_target.rb` / `database_target.py` and `neonctl link` metadata. `devdb.sh import-neon-dev` can still re-read it.
  The branch is NOT deleted; the lead can retire it after a stable week.
