# 16 Scheduled job runs twice concurrently after an unclean agent restart (CONFIRMED, high for non-idempotent jobs)

File: ops/local-production/agent/billie_agent/jobs.py (JobRunner.__init__, tick, _start, _finish).
Jobs are started with `start_new_session=True`, so they survive the agent. The running job exists only in memory
(`self.proc`); jobs.json records `attempts` at start and `done` at finish. After SIGKILL / crash / OOM of the agent,
launchd restarts it, the new JobRunner sees period not done, attempts < 3, next_try 0 and starts the same job for the
same period and epoch while the first run is still working. The lease file is valid for both (same epoch). The new
agent also never terminates the orphan when the gate closes (only the DB fence and the pre-COMMIT lease check stop it).
Repro: t01/test_job_orphan.py (real JobRunner in a stand-in agent process, kill -9, restart).
  HEAD:    AGENT_DIR=<repo>/ops/local-production/agent  -> 2 failed  ("started again while the first run is still alive")
  patched: AGENT_DIR=t01/patched/ops/local-production/agent -> 2 passed; tests/test_agent_units.py + test_job_lease.py 31 passed.
Fix: jobs.json gets `running {name, period, epoch, pid, boot}` at start, removed at finish. While that process group
is alive in this boot, tick() starts nothing and terminates it (TERM, KILL after 30 s) when the gate closes, the epoch
changes or a failback blocks. When it is gone the period is retried after RETRY_S (outcome unknown, attempt counted).
Not covered: a job that finished successfully as an orphan is run once more for the same period (sequential, as before).

Reproduction (helper agent, preserved): `repro/agentB/t01/`. Results above are the helper's; not re-run in the pre-Fable triage.
