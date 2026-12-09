# Local Production tooling

Runtime, database, backups and the `billie-production` CLI for local-first Production. Reference:
`docs/campaigns/local-first-production/RUNTIME.md`. Moving to a new Mac: `docs/campaigns/local-first-production/NEW_MAC.md`.

| Path | Purpose |
| --- | --- |
| `bin/billie-production` | CLI (Python 3.9+ stdlib). `--dry-run` and `--json` on every command |
| `bin/privileged-setup.sh` | the one command that needs sudo |
| `lib/billie_prod/` | `install`, `configure`, `package` (export/import), `upgrade`, `uninstall`, `ownership` (handover interface), plus runtime modules |
| `migration/` | `secrets.json` (Secret Manager names for `configure`), `FORMAT.md` (package format v1) |
| `database/`, `backup/`, `sync/`, `devdb/` | PostgreSQL 18 cluster, encrypted backups, Neon standby applier, Dev databases |

Portable deployment commands (no secrets in Git; values only in memory, then 0640 files):

    billie-production install   [--dry-run] [--reset] [--skip STEP]    idempotent, resumable bootstrap; ends with the sudo command and logins still needed
    billie-production configure [--dry-run]                             Secret Manager -> $BASE/secrets/*.env
    billie-production export    [--fence] [--to ssh://host/path] ...    encrypted migration package
    billie-production import    PACKAGE [--replace] [--take-ownership]  restore, verify against the manifest, switch
    billie-production upgrade   --sha S [--apply [--neon]]              plan (default) or apply a release
    billie-production uninstall [--purge-data --confirm TEXT]           stop services; data kept unless purged; backups never deleted

Tests (scratch directories, throwaway GPG keys, fake brew/mise/uv/gcloud/ssh, no sudo, no Production):

    python3 -m unittest discover -s ops/local-production/tests -p 'test_install_*.py' -v
    python3 -m unittest discover -s ops/local-production/tests -p 'test_migration_*.py' -v
