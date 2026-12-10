# 11 A failback interrupted after the swap cannot be run again, and the Mac reports itself down (CONFIRMED, medium-high)

Files: ops/local-production/agent/billie_agent/failback.py:253-263 (step 4 peek), db.py:55-71 (`last_local_commit_lsn`).
Between `_swap` (step 7) and the slot drop (step 8) the slot `billie_neon_standby` still belongs to the renamed
database. If the run dies there, PostgreSQL refuses to decode that slot from the live database
(ObjectNotInPrerequisiteState). Two effects:
1. every heartbeat hits the error in `build_body`, sets `health.postgres = false`, so the coordinator sees local as
   unhealthy; after 5 minutes it aborts the failback and gives Cloud write ownership again (epoch +1);
2. a rerun of failback fails at step 4 with the same error, every time. Recovery needs manual slot surgery.
Reproduced: test_sim_failback.py::test_F2 (heartbeat body `postgres: False`, log `heartbeat-db-read-failed`).
Fix: `slot_info` reports whether the slot belongs to the current database. The heartbeat treats a foreign slot like
a missing one (LSNs omitted, postgres stays true). Failback step 4 skips the unapplied-commit check for a foreign
slot: the live database is then the earlier run's Neon copy and no lease was granted since (no `reconciled`), so it
has no local commit of its own; step 8 drops the slot by name as before.

Reproduction (helper agent, preserved): `repro/agentA/` (`FD08_TREE=<tree with ops/> FD08_TMP=<scratch dir> pytest test_sim_failback.py test_sim_sync.py`, PostgreSQL 18). Results above are the helper's; not re-run in the pre-Fable triage.
