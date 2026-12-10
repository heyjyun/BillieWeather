# 13 The agent keeps the lease but leaves the database read-only after anyone else closes the fence (CONFIRMED, high, availability)

File: ops/local-production/agent/billie_agent/agent.py:297-302 (`_fold`: with `gate_open` true a grant only calls
`fence.renew`, an UPDATE ... WHERE gate_open that changes nothing once the fence is closed, and rewrites
write-gate.json as open).
`gate_open` is the agent's memory, not the database state. If the fence is closed by anything but the agent thread
(the watchdog firing in the same half second as a late renewal, an orphaned watchdog of a killed agent while launchd
restarts the agent with its persisted lease, `billie-agent fence close`), the agent still believes the gate is open.
Every heartbeat is granted, the gate file says open, Rails accepts requests, and every write fails in PostgreSQL
(read-only transaction) until the agent is restarted. The coordinator sees a healthy Mac, so nothing fails over.
Reproduced: test_sim_failback.py::test_G1 (3 granted heartbeats after `fence.close`; database still read-only).
Fix: `build_body` already reads `fence.state` on every heartbeat; when it says read-only while `gate_open` is true,
the agent records the gate as closed, so the same heartbeat's grant takes the normal `open_gate` path (watchdog
deadline acknowledged first, as always). No write is allowed earlier than before: opening still needs a fresh grant.

Reproduction (helper agent, preserved): `repro/agentA/` (`FD08_TREE=<tree with ops/> FD08_TMP=<scratch dir> pytest test_sim_failback.py test_sim_sync.py`, PostgreSQL 18). Results above are the helper's; not re-run in the pre-Fable triage.
