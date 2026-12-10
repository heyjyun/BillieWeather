"""fd08/agentB finding 01. The agent dies without a clean stop (SIGKILL, crash, launchd restart after 'thread-died' is
clean, but OOM/kill -9 is not) while a scheduled job runs. Jobs are started with start_new_session=True, so the job
survives. The restarted agent must not start the same job again while the first one is still running, and must still
be able to terminate it when the gate closes.

AGENT_DIR=<repo>/ops/local-production/agent  (HEAD: fails)   AGENT_DIR=<patched copy>  (passes)
"""
import os, signal, subprocess, sys, tempfile, time
from pathlib import Path
HERE = Path(__file__).parent
NOW = "1797001800"   # 2026-12-11T17:50:00Z: minute 50 >= 7, fx is due


def spawn(base):
    p = subprocess.Popen([sys.executable, str(HERE / "runner_proc.py"), str(base), NOW], stdout=subprocess.PIPE, env=dict(os.environ))
    assert p.stdout.readline().strip() == b"ready"
    return p


def runs(base):
    try:
        return (base / "job-runs.log").read_text().splitlines()
    except OSError:
        return []


def wait_for(fn, t=15):
    end = time.time() + t
    while time.time() < end:
        if fn():
            return True
        time.sleep(0.1)
    return False


def alive(pid):
    try:
        os.kill(pid, 0); return True
    except OSError:
        return False


def test_restarted_agent_does_not_run_the_job_twice_concurrently():
    base = Path(tempfile.mkdtemp(prefix="orphan-", dir=str(HERE)))
    a1 = spawn(base)
    a2 = None
    try:
        assert wait_for(lambda: len(runs(base)) == 1)
        job1 = int(runs(base)[0].split()[1])
        a1.kill(); a1.wait()                       # agent SIGKILLed mid-job
        assert alive(job1), "the job is in its own session and survives the agent"
        a2 = spawn(base)                           # launchd KeepAlive restarts the agent
        time.sleep(2.5)                            # ~12 scheduler ticks while job1 is still working
        starts = [l for l in runs(base) if l.startswith("start")]
        assert alive(job1)
        assert len(starts) == 1, "same job, same period started again while the first run is still alive: %r" % starts
    finally:
        for p in (a1, a2):
            if p and p.poll() is None:
                p.kill(); p.wait()
        time.sleep(0.2)
        for l in runs(base):
            if l.startswith("start"):
                try: os.kill(int(l.split()[1]), signal.SIGKILL)
                except OSError: pass


def test_restarted_agent_terminates_the_orphan_when_the_gate_closes():
    base = Path(tempfile.mkdtemp(prefix="orphan-", dir=str(HERE)))
    os.environ["FAKE_JOB_S"] = "30"
    a1 = spawn(base)
    a2 = None
    try:
        assert wait_for(lambda: len(runs(base)) == 1)
        job1 = int(runs(base)[0].split()[1])
        a1.kill(); a1.wait()
        a2 = spawn(base)
        time.sleep(1)
        (base / "gate-closed").write_text("x")     # lease lost: JobRunner.tick must stop a running job
        assert wait_for(lambda: not alive(job1), 8), "orphan job still running 8 s after the gate closed"
    finally:
        os.environ.pop("FAKE_JOB_S", None)
        for p in (a1, a2):
            if p and p.poll() is None:
                p.kill(); p.wait()
        for l in runs(base):
            if l.startswith("start"):
                try: os.kill(int(l.split()[1]), signal.SIGKILL)
                except OSError: pass
