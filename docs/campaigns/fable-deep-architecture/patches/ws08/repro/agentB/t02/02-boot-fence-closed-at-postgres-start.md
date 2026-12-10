# 02 PostgreSQL comes back writable after power loss / crash with the gate open (CONFIRMED, high)

Files: ops/local-production/agent/billie_agent/fence.py:167 (open_gate: ALTER SYSTEM RESET, persisted in
postgresql.auto.conf), bin/run-service:123-128 (postgres started with no fence), privileged-setup.sh (all LaunchDaemons
RunAtLoad, no order). FAILOVER_PROTOCOL.md 7.4 says "the gate is closed by default after boot"; that is only true once
agent.startup() has run close_fence(). Until then, or for as long as the agent cannot start (bad config, missing
python/psycopg, crash loop), the runtime roles can commit with no lease, no watchdog and an expired coordinator lease.
Rails/identity web requests are gated only by the database (the lease file gates jobs, not requests).
Repro: t02/test_boot_fence.py (real fence.open_gate, SIGKILL the postmaster, start again through the real
run-service; no agent code runs): HEAD 1 failed ("DID NOT RAISE ReadOnlySqlTransaction": the INSERT commits).
Fix (3 files): run-service writes `default_transaction_read_only = 'on'` into postgresql.auto.conf before every
postmaster start (skipped when a server already answers on the port); fence.read_only(); the agent's granted-heartbeat
path reopens the gate when it holds a valid lease but PostgreSQL was restarted fenced (otherwise a postgres restart
under a live agent would stay read-only for as long as the lease is renewed: t02/test_agent_reopen.py, fails on HEAD
state + boot fence, passes patched). Patched: 4 passed. Cost: after any postgres restart writes resume at the next
granted heartbeat (<= BILLIE_AGENT_HEARTBEAT_MS, 20 s). `database/cluster.sh start` (pg_ctl, unsupervised) is not fenced.
