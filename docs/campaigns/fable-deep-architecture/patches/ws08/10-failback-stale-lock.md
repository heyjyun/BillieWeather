# 10 failback.lock survives a killed failback and blocks every later run (CONFIRMED, medium, availability)

File: ops/local-production/agent/billie_agent/failback.py:211-228 (lock taken with O_EXCL, removed only in `finally`).
A failback that is SIGKILLed, OOM-killed or loses power never runs `finally`. The lock stays, so (a) every later
`billie-production failback` stops with "another failback holds ...", and (b) the agent keeps `blocked()` true:
no sync, no jobs, no backups, and the gate never opens even after a later lease. Cloud stays fenced read-only and the
coordinator stays in `failback` (or re-promotes Cloud after 5 minutes) until someone deletes the file by hand.
Reproduced: test_sim_failback.py::test_F1 (real failback.py, killed after the Neon copy; second run refused).
Fix: the lock records pid and boot id; a run that finds the lock takes it over only when that process no longer
exists in this boot (or the lock is from an earlier boot, or it is empty and older than 60 s). A live owner still
wins. Nothing else changes: the rerun does the whole reconciliation again from the fence step.

Reproduction (helper agent, preserved): `repro/agentA/` (`FD08_TREE=<tree with ops/> FD08_TMP=<scratch dir> pytest test_sim_failback.py test_sim_sync.py`, PostgreSQL 18). Results above are the helper's; not re-run in the pre-Fable triage.
