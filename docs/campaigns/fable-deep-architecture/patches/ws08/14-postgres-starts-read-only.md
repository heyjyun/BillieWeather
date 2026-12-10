# 14 After a crash or power loss PostgreSQL comes back writable before any lease exists (CONFIRMED, medium; apply only with 13)

Files: ops/local-production/bin/run-service (postgres case), fence.py:167 (`ALTER SYSTEM RESET` is persistent).
FAILOVER_PROTOCOL.md 7.4 says the gate is closed by default after boot and that PostgreSQL enforces it. It does
not: an open gate is the absence of the setting in postgresql.auto.conf, which survives a crash. The cluster
restarts writable and stays so until the agent starts and closes it, and indefinitely if the agent cannot start
(bad config, missing venv). Edge writes are blocked in failover modes and Cloud cannot be promoted without a seal, so
this is not a two-writer path by itself; it removes the database-level guard exactly when no lease holder exists
(local jobs, psql, GET-side writes can commit after the lease expired).
Reproduced: test_sim_failback.py::test_G2 (immediate stop with the gate open, start through run-service: a runtime
role inserts with no agent action).
Fix: when a coordinator key is configured, `run-service postgres` writes `default_transaction_read_only = 'on'` into
postgresql.auto.conf before exec. The agent reopens on its next granted lease. Standalone (no key) is unchanged.
Requires patch 13: without it an agent that is already running would never notice the restart and never reopen.
Not covered: `database/cluster.sh start` (pg_ctl helper outside launchd).

Reproduction (helper agent, preserved): `repro/agentA/` (`FD08_TREE=<tree with ops/> FD08_TMP=<scratch dir> pytest test_sim_failback.py test_sim_sync.py`, PostgreSQL 18). Results above are the helper's; not re-run in the pre-Fable triage.
