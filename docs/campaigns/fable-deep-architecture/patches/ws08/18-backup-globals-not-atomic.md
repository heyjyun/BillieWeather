# 18 Backup reports "passed" with missing or truncated globals; offsite then uploads the truncated file (CONFIRMED with a MOCKED gpg, low-medium)

File: ops/local-production/backup/backup.py:233-242. The roles dump is encrypted straight to its final name and a
pg_dumpall or gpg failure only sets `gfile = None`: status "passed", manifest `globals_file: null`, no notification.
If gpg left partial output, daily/ holds all four files, so offsite.py:262 treats the set as complete and uploads the
truncated globals with --no-clobber (never replaced). If nothing was left, the set is "incomplete" for offsite, which
then reports "passed" on an older set while the newest verified backup never leaves the Mac.
Repro: t06/test_globals.py (real backup.py and offsite.py, scratch cluster, mock gpg failing after 100 bytes, fake
gcloud directory): HEAD 1 failed ("truncated globals left under the final name ... backup rc 0, status passed").
Fix: globals go to *.partial and are renamed only on success; a failure fails the backup (status failed + the
existing notification), and a globals file is removed when the run fails later. Real gpg may remove its output on
failure; that half is unverified here (no gpg installed), the "passed without globals" half does not depend on it.

Reproduction (helper agent, preserved): `repro/agentB/t06/` (mocked gpg). Not re-run in the pre-Fable triage.
