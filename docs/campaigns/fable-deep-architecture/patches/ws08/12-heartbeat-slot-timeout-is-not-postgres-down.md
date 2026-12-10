# 12 A large standby backlog makes the heartbeat report PostgreSQL down: healthy primary goes read-only and cannot recover (CONFIRMED, high, availability)

Files: ops/local-production/agent/billie_agent/agent.py:205-216 (`build_body`), db.py:64-66 (peek of the whole slot),
db.py:12 (statement_timeout 10 s).
`last_local_commit_lsn` peeks the slot to its end on every heartbeat, which decodes every pending change. Measured
on PostgreSQL 18.7 here: 500,000 pending row changes = 8.2 s, 2,000,000 = 28.3 s (measure_peek.py). Past roughly
600,000 the 10 s statement timeout fires, the generic `except` sets `health.postgres = false`, and the coordinator
counts the Mac as unhealthy: after 5 minutes `failover-readonly`, writes off. There is no way back by itself:
the seal needs the LSN, the compensating catch-up needs `local_head` (same peek, same timeout), the normal applier
is not allowed outside `normal`, and the heartbeat keeps saying postgres:false. The backlog appears exactly when
the standby path is already in trouble (Neon unreachable, budget back-off to 6 h, schema drift exit 4, a bulk
backfill), so a standby problem becomes a primary write outage. The peek also holds the slot ~10 of every 20 s.
Reproduced: test_sim_failback.py::test_G3 (2,000,000 pending changes: `postgres: False`, QueryCanceled; first seen with 700,000 after 15.6 s).
Fix: a timeout or a busy slot while reading LSNs omits the LSNs only (the coordinator already treats postgres:true
without LSNs as "position unknown, do not promote") and the agent leaves the slot alone for 5 minutes so the applier
can drain it. Any other error still reports postgres:false. Not fixed: `sync_sched.local_head` (compensating plan)
still needs the full peek, so promotion with such a backlog stays blocked (fail closed).

Reproduction (helper agent, preserved): `repro/agentA/` (`FD08_TREE=<tree with ops/> FD08_TMP=<scratch dir> pytest test_sim_failback.py test_sim_sync.py`, PostgreSQL 18). Results above are the helper's; not re-run in the pre-Fable triage.
