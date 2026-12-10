# 03 Legacy daily backup fails unattended at verification (N-H2, CONFIRMED by code path and a MOCKED gpg)

File: `ops/backup-daily.sh` (held by WS12). Related: PWA-171 (retire the legacy job).

`run` encrypts the Neon dump to the backup key (public key: no passphrase needed) and then runs
`release_db.py verify-backup`, which DECRYPTS it with the passphrase-protected secret key (`key-setup`: "passphrase via
pinentry"). Under launchd stdin is not a terminal, so `release_db.plain_archive` adds `--pinentry-mode error`; unless
gpg-agent still caches the passphrase (GnuPG default-cache-ttl 600 s, max 7200 s) decryption fails with NO_PIN_ENTRY,
`verify-backup` raises "GPG needs local authorization", and the run alerts "verification restore failed" after making
a full Production dump. So every 03:30 run fails unless the owner decrypted something within the cache window.

Reproduced here with a mocked gpg (no gpg on this Mac): `release_db.plain_archive` with stdin not a TTY calls
`gpg --batch --status-fd 2 --pinentry-mode error --decrypt` and raises the authorization error; `backup-daily.sh run`
(HEAD) dumps first and fails at verification. The new local-first backup (`ops/local-production/backup/backup.py`)
does not have this problem: it tees the plaintext stream into `pg_restore` for verification and never decrypts.

Fix: probe the key before any dump when not on a terminal (encrypt a short string to the recipient and decrypt it with
`--pinentry-mode error`); if that fails, alert with an actionable message ("run it in a Terminal, or retire this legacy
job (PWA-171)"). Patched run under the same mock: refuses before calling `release_db.py backup`. The real fix is the
owner decision in WS08.md (retire the legacy job, or verify by tee like backup.py).
