"""A stand-in agent process: the real JobRunner ticking once a second (what agent.scheduler_loop does)."""
import os, sys, time, types
from pathlib import Path
sys.path.insert(0, os.environ["AGENT_DIR"])
from billie_agent import jobs
base = Path(sys.argv[1])
cfg = types.SimpleNamespace(base=base, state=base / "state", logs=base / "logs", jobs=["fx"], jobs_enabled=True, job_min_lease_s=30)
gate = lambda: (not (base / "gate-closed").exists(), 7, 120.0)
log = lambda ev, **k: open(str(base / "agent-events.log"), "a").write("%s %s\n" % (ev, k))
class N:
    def notify(self, *a, **k): pass
r = jobs.JobRunner(cfg, N(), log, lambda name: [sys.executable, str(Path(__file__).with_name("fake_job.py")), str(base)], gate)
now = float(sys.argv[2])          # a fixed wall clock inside the hour, after minute 7 (fx is due)
print("ready", flush=True)
while True:
    r.tick(now=now); now += 1; time.sleep(0.2)
