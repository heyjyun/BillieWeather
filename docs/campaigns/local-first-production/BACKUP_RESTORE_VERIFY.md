# Encrypted backup: decryption and restore verification (2026-12-09)

Run by claude-2070f229-backup for the lead claude-2070f229. Until now only the ciphertext had been verified. Here an
encrypted backup was decrypted and restored. No secrets, passphrases or personal data appear below. All clusters were
disposable Homebrew PostgreSQL 18.7 on unix sockets in a 0700 scratch directory (ports 55481, 55482, 55483; never
5433/5434, the Dev cluster or Neon). No connection to Neon was made. All clusters were stopped and all plaintext dumps
and scratch data deleted afterwards.

## A. Real pre-migration backup (offsite copy)
Object: `gs://billieweather-prod-backups-offsite-575127624994/premigration/neon-production-20261209T102056Z.dump.gpg`
(the only object in the bucket at the time).

| Step | Result |
| --- | --- |
| Download offsite object | 3.9 s; 2,968,734 bytes |
| Ciphertext sha256, offsite vs local copy | both `47a97424a0e87c869061ddfed23ad987d0a41e839b498606558158e35b78bbee`; `cmp` identical |
| Decrypt, `gpg --batch --pinentry-mode error --decrypt` | exit 0 in 0.17 s, non-interactive (key `F8F9042F...4A6BCEBE`, cv25519 subkey 9EE768F41B35FD84) |
| Plaintext sha256 | `86ec578b00cbb27deb615a9d114242886e551872b1a7a979d1669c1d9f6df9a0`; equals the local `.sha256` sidecar |
| Local ciphertext decrypted independently | plaintext sha256 identical (86ec578b...) |
| Restore (`pg_restore --exit-on-error`) into cluster A (offsite) and cluster B (local) | 0.64 s each, no errors |

Note: the sidecar `neon-production-...dump.sha256` is the hash of the PLAINTEXT dump, not of the `.gpg` file. The
ciphertext hash above is recorded here for future offsite comparisons.

Roles pre-created in each cluster: neondb_owner (superuser), billie_rails_runtime, billie_identity_runtime, cloud_admin,
neon_superuser. Database `neondb` owned by neondb_owner, template0, UTF8.

Verification:
- `neon_sync.py verify`, source = restore of the OFFSITE copy (A), target = independent restore of the LOCAL copy (B):
  `{"ok": true, "tables": 171, "mismatched": [], "rows": 39052}` (row count and md5 per table in primary-key order), 0.37 s.
- Independent `count(*)` of every table in both clusters: 171 tables, 39,052 rows, per-table counts identical.
- Schema-only `pg_dump -s` A vs B: identical apart from the random `\restrict` token lines pg_dump 18 emits.
- Foreign keys: 249 FK constraints, all `convalidated`; plus an explicit orphan query per FK (no triggers disabled): 0 orphans.
- Sequences: 154 owned sequences, all `last_value >= max(column)` (0 violations).

Not verified here: the dump's content against live Neon (done separately at backup time: 171 tables, 39,052 rows, 0
mismatches, see STATE.md), and application-level checks (balances, auth).

## B. Tooling round trip on synthetic data (`backup.sh` -> `restore.sh`)
Disposable cluster C (port 55483), database `billie_production`, roles billie_migrator and the two runtime roles,
synthetic tables `parents` (500 rows) and `kids` (2,000 rows, FK to parents). Environment: `BILLIE_PROD_BASE` and
`BILLIE_BACKUP_DIR` in scratch, `BILLIE_PROD_PG_PORT=55483`, `BILLIE_BACKUP_PGHOST`/`PGUSER` set to the scratch
socket and `postgres`, recipient = the backup key.

| Command | Result |
| --- | --- |
| `backup.sh run` | OK, 1.0 s; dump 16,116 bytes encrypted, 2 tables / 2,500 rows verified against a scratch restore |
| sha256 of ciphertext vs sidecar and manifest | `e6573d8de288...` matches |
| `restore.sh FILE --rehearse` | sha256 ok; decrypted with gpg-agent; scratch cluster 2 tables, 2,500 rows match the manifest; cluster removed |
| `restore.sh FILE --into-db rt_restored` | OK; match manifest; independent query: 500 parents, 2,000 kids, `kids_id_seq` 2000, 0 orphans |

## Findings
- `restore.sh` accepts only files named `production-<stamp>.dump.gpg` with a `production-<stamp>.manifest.json` beside
  them, so it cannot restore the Neon pre-migration file (`neon-production-...`, no manifest). The real backup was
  therefore restored with `pg_restore` directly (section A); the tooling was exercised only on synthetic data (section B).
  No tooling bug was found, so no code changed.
- Decryption works unattended with the agent-cached passphrase; a cron or launchd job running as another user will not
  have it (the tooling already supports `--plaintext-stdin` for that case).
