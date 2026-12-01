# Backup and recovery

Production is protected by three independent layers. None of them ever writes to Production.

| Layer | What | Where | Retention | Verified by |
| --- | --- | --- | --- | --- |
| 1. Neon point-in-time restore | WAL history of branch `production` | Neon (same provider) | **7 days** (project `sparkling-sun-34139417`, set 2026-11-29) | restore drill below |
| 2. Daily logical backup | `pg_dump` custom format + manifest (table row counts, migration history) | MacBook `~/BillieWeather-Backups/production/daily/` (0700, files 0600). Optional encrypted second copy in `BILLIE_BACKUP_OFFSITE_DIR` | 30 days, newest 7 always kept | every run: full restore into a disposable socket-only PostgreSQL 18 cluster, row counts and both migration histories compared with the source |
| 3. Pre-migration restore point | `ops/release.sh` gates: backup → rehearse → Neon restore branch (`release_db.py restore-point`) → migrate | Neon branch `release-restore-<time>` + dump in `~/BillieWeather-Backups/production/` | until the next release is accepted | release gates (`gates.jsonl`) |

Layer 2 is separate from the primary database infrastructure: a Neon outage, account problem or branch
deletion does not affect it.

## Daily job

`ops/backup-daily.sh` (launchd `com.billieweather.prod-backup`, 03:30 local; a missed slot runs at the next wake).

```sh
ops/backup-daily.sh install-agent   # copies the tooling to ~/.billieweather-backup/bin and loads the job
ops/backup-daily.sh status          # exit 1 if no success in 26 h; warns if the latest backup is not encrypted
ops/backup-daily.sh drill           # decrypt the newest backup and verify it again by full restore
ops/backup-daily.sh key-setup       # OWNER, once, in Terminal: create the GPG backup key (see below)
```

- Read-only against Production: it calls `ops/release_db.py backup` (pinned direct endpoint, verify-full TLS,
  `default_transaction_read_only`) through the Neon CLI's OAuth session. No password is stored.
- Failure alert: a macOS notification ("BillieWeather backup", sound Basso), `last_result: failed` in
  `~/.billieweather-backup/status.json`, and details in `~/.billieweather-backup/logs/backup.log`.
  Notifications are local only. For an alert that leaves the Mac, schedule `ops/backup-daily.sh status`
  from a monitor you already use.
- Encryption: when `BILLIE_BACKUP_GPG_RECIPIENT` is set in `~/.billieweather-backup/config`, the verified dump is
  encrypted to that key, the plaintext is deleted, and the checksum of the plaintext is recorded so a
  later decryption can be checked. Off-site copies are written **only** when encrypted.
- Until the owner runs `key-setup`, backups are owner-only files (not encrypted) and `status` warns.

### Owner: create the backup key (one time, about 2 minutes)

```sh
cd ~/Documents/Developer/Developping/BillieWeather/billieweather
ops/backup-daily.sh key-setup
```

Choose a passphrase and keep it in your password manager. The command exports the private key to
`~/Desktop/billieweather-backup-key-<fingerprint>.asc`; put that file in your password manager (or on a USB
stick), then delete it from the Desktop. Without that copy, encrypted backups cannot be restored if the Mac
is lost. Optional off-site copy: add `BILLIE_BACKUP_OFFSITE_DIR="$HOME/Library/Mobile Documents/com~apple~CloudDocs/BillieWeather-Backups"`
to `~/.billieweather-backup/config` (iCloud Drive you already have; no new service).

## Restore procedures

Never restore over Production without the owner's explicit authorization for that restore. Always restore
into an isolated target first, check it, then decide.

### A. Inspect or recover data from a daily backup (local, no cloud)

```sh
ops/backup-daily.sh drill <file>           # proves the file restores and matches its manifest
```

For an unattended release rehearsal, GPG uses the local agent cache. If the gate reports that local
authorization is needed, run its printed command in the owner’s Terminal. The command selects the
current terminal for pinentry and redirects decrypted bytes to the shell’s null device. Passing
`--output /dev/null` to GPG can make it try to create `/dev/null.part`.

```sh
export GPG_TTY="$(tty)"
gpg-connect-agent updatestartuptty /bye >/dev/null
gpg --decrypt "$archive" >/dev/null     # set archive to the encrypted file named by the gate
```

After this succeeds, resume the failed gate with the same archive. Agent caching follows the owner’s
GPG settings and may expire between releases.

For a working copy you can query, decrypt (`gpg --output x.dump --decrypt x.dump.gpg`) and restore with
`pg_restore -f - x.dump | grep -v "SET (pg_attver=" | psql <empty local database>` (Neon dumps carry
`pg_attver` lines that vanilla PostgreSQL rejects). Compare with `PGTZ=UTC`.

### B. Point-in-time restore inside Neon (within 7 days)

1. Create a child branch at the timestamp (the CLI's `--parent-timestamp` is silently ignored; use the API):
   `neon api /projects/sparkling-sun-34139417/branches -X POST -d '{"branch":{"name":"restore-<time>","parent_id":"br-damp-sea-bd1swyfw","parent_timestamp":"<RFC3339>"}}'`
2. Re-harden roles on the new branch: Neon re-creates `billie_rails_runtime` / `billie_identity_runtime` as
   privileged on child branches. `neon roles delete <role> --branch <new>`, then re-run
   `ops/neon-release-provision.sql` (the marker may be absent on a pre-provision timestamp).
3. Verify it: row counts, `schema_migrations`, `identity.schema_migrations`, `billie:release:check` as the runtime role.
4. Cutover (owner-authorized only): point Render `DATABASE_URL` at the restored branch's runtime role, or use
   Neon's branch restore on `production` (protected: the owner must do it in the Console). Record the decision.

### C. Full loss of the Neon project

Create a new Neon project (owner), provision marker and roles with `ops/neon-release-provision.sql`, restore the
newest verified daily dump in one transaction, run the release checks, then repoint Render. Expected data loss:
up to 24 hours (since the last daily backup).

## Drills performed

| Date (UTC) | Drill | Result |
| --- | --- | --- |
| 2026-11-26 | Neon PITR child branch + role re-hardening (`restore-drill-20261126`) | passed (see `neon-runtime-role-branch-quirk`) |
| 2026-11-29 | release gates: dump → full restore → 12 migrations rehearsed | passed (`~/BillieWeather-Releases/audit/34d15e67…`) |
| 2026-11-30 04:33 | daily job, interactive: dump + full restore verification | passed: 67 tables, 176 rows, 172 Rails migrations |
| 2026-11-30 04:34 | encrypted path end to end with a throwaway key: encrypt, off-site copy, plaintext removed, decrypt drill, checksum match | passed (throwaway key and files deleted) |
| 2026-11-30 04:38 | daily job under launchd | passed after fixing the missing-locale start failure |
| 2026-11-30 | retention: 13 sets → newest 7 kept, older than 30 days removed | passed |
