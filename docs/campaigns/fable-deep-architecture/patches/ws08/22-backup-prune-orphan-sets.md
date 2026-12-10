# 22 Orphan backup dumps are never pruned (PWA-172 item 2, CONFIRMED)

Files: `ops/local-production/backup/backup.py` (`prune`), new `ops/local-production/tests/test_backup_prune_orphans.py`.

A run that dies between renaming `production-<ts>.dump.gpg` and writing its manifest leaves a dump with no manifest.
`prune()` listed manifests only, so the orphan stayed forever and `restore.py` refuses it. Fix: orphan dumps are
unverified sets and are removed once past retention like any other; the newest verified set is still never removed.
Test (no PostgreSQL or gpg): HEAD fails (`removed == []`), patched passes.

Not patched: (3) manifests are not authenticated (signing needs a key on the unattended host: same custody question as
PWA-166); (4) restore of the pre-migration `neon-production-*.dump.gpg` (already documented in BACKUP_RESTORE_VERIFY.md).
