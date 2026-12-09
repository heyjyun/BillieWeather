"""The agent: lease + heartbeat thread, write fence, watchdog, and a scheduler loop (sync, backups, monitoring,
jobs, notifications). See MAC_AGENT.md."""
from __future__ import annotations

import datetime
import os
import signal
import sys
import threading
import time
import urllib.request
import importlib.util
from pathlib import Path

from . import control as ctl
from . import db, fence, jobs, monitor, notify, sync_sched, util
from .lease import Lease
from .watchdog import WatchdogHandle


def http_ok(url, timeout=2.0) -> bool:
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(urllib.request.Request(url, method="GET"), timeout=timeout) as r:
            return r.status == 200
    except Exception:
        return False


def _load_schema_compat(cfg):
    """lib/billie_prod/schema_compat.py by path (standalone module; the agent does not import the CLI package)."""
    path = Path(cfg.lp_dir) / "lib" / "billie_prod" / "schema_compat.py"
    spec = importlib.util.spec_from_file_location("billie_schema_compat", str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class SchemaWatch:
    """Local schema identity for the heartbeat and the local half of `standby_schema_ok` (owner decision D5).

    The identity is read from the local database at most every `ttl` seconds. It must EQUAL what the deployed Cloud
    Run revision expects (state/standby-release.json: Rails and Identity migration digests, written by
    `schema_compat.py record-cloud` after the owner deploys). A missing record, an unreadable database or any
    difference is not compatible: the verdict is only `ok` when everything was verified and equal. The Neon side
    (structural fingerprint equal, Neon's migrations equal to the image) is attested by the sync scheduler's
    `schema_ok()`; the agent ANDs both."""

    def __init__(self, cfg, log, ttl=60.0, clock=time.monotonic):
        self.cfg, self.log, self.ttl, self.clock = cfg, log, ttl, clock
        self.sc = _load_schema_compat(cfg)
        self.ns = None
        self.snap = None
        self.at = None

    def local(self):
        now = self.clock()
        if self.at is not None and now - self.at < self.ttl:
            return self.snap
        try:
            if self.ns is None:
                self.ns = self.sc.load_neon_sync(Path(self.cfg.lp_dir) / "sync")
            with db.connect(self.cfg.pg_dsn, rw=False) as c:
                self.snap = self.sc.snapshot(c, self.ns, with_versions=False)
        except Exception as e:
            self.log("schema-snapshot-failed", error=type(e).__name__)
            self.snap = {"complete": False, "id": None, "problems": ["local schema unreadable (%s)" % type(e).__name__]}
        self.at = now
        return self.snap

    def verdict(self):
        snap = self.local()
        rec = self.sc.read_standby_release(self.cfg.standby_release_file)
        if rec is None:
            return {"ok": False, "relation": "unverifiable", "reasons": ["no Cloud Run release record (standby-release.json)"]}
        return self.sc.compare(snap, self.sc.expected_from_record(rec), "cloud-image", fingerprint=False)


class Agent:
    def __init__(self, cfg, log=None, control=None, notifier=None, watchdog_cmd=None, session_cmd=None,
                 backup_cmd=None, job_cmd=None, health_fn=None, enable_scheduler=True):
        self.cfg = cfg
        cfg.state.mkdir(parents=True, exist_ok=True)
        self.log = log or util.Log(cfg.logs)
        self.notifier = notifier or notify.Notifier(cfg.state, self.log, cfg.osascript)
        self.control = control or ctl.ControlClient(cfg.control_url, cfg.hmac_key, cfg.state / "control.json",
                                                    timeout=cfg.http_timeout_s)
        self.lease = Lease(cfg.lease_safety_ms / 1000.0, cfg.state / "lease.json")
        self.lead = cfg.fence_lead_ms / 1000.0
        self.lock = threading.RLock()
        self.stop_ev = threading.Event()
        self.gate_open = None             # True / False / None (unknown: database unreachable)
        self.sealed_lsn = None
        self.coord = util.read_json(cfg.state / "coordinator.json", {}) or {}
        self.hb_failures = 0
        self.last_close_try = 0.0
        self.health_fn = health_fn or self._health
        py = cfg.python or sys.executable
        entry = str(cfg.lp_dir / "agent" / "billie-agent")
        self.watchdog_cmd = watchdog_cmd or [py, "-I", entry, "watchdog"]
        self.wd = None
        self.enable_scheduler = enable_scheduler
        self.sync = sync_sched.SyncScheduler(cfg, self.notifier, self.log, self.sync_allowed,
                                             session_cmd or [py, "-I", entry, "sync-session"])
        self.backup = monitor.BackupScheduler(cfg, self.notifier, self.log,
                                              backup_cmd or ["/bin/bash", str(cfg.lp_dir / "backup" / "backup.sh"), "run"])
        self.jobs = jobs.JobRunner(cfg, self.notifier, self.log,
                                   job_cmd or (lambda name: ["/bin/bash", str(cfg.lp_dir / "services.d" / "job"), name]),
                                   self.gate_info)
        self.schema = SchemaWatch(cfg, self.log)
        self.threads = []

    # ---------------------------------------------------------------- shared views
    def blocked(self):
        """A failback reconciliation is running: no sync, jobs, backups or gate opening."""
        return (self.cfg.state / "failback.lock").exists()

    def gate_info(self):
        with self.lock:
            ok = self.gate_open is True and self.lease.valid(self.lead)
            return ok, self.lease.epoch, max(0.0, self.lease.remaining() - self.lead)

    def sync_allowed(self):
        with self.lock:
            c = self.coord
            if self.blocked():
                return False, "failback"
            if c.get("mode") != "normal" or c.get("writer") != "local":
                return False, "mode=%s writer=%s" % (c.get("mode"), c.get("writer"))
            if not self.lease.valid(self.lead) or self.gate_open is not True:
                return False, "no-lease"
            return True, ""

    # ---------------------------------------------------------------- fence
    def _watchdog_start(self, deadline):
        if not self.cfg.watchdog:
            return
        cmd = list(self.watchdog_cmd) + (["--deadline", repr(deadline)] if deadline is not None else [])
        self.wd = WatchdogHandle(cmd, log=self.log).start()

    def _watchdog_set(self, deadline) -> bool:
        if not self.cfg.watchdog:
            return True
        if self.wd is not None and self.wd.set_deadline(deadline):
            return True
        self.log("watchdog-restart")
        if self.wd is not None:
            try:
                self.wd.proc.kill()
            except OSError:
                pass
        self._watchdog_start(deadline)
        time.sleep(0.2)
        return self.wd.set_deadline(deadline)

    def close_fence(self, reason):
        # D4: background jobs lose authority before the database fence closes (idempotent, never raises).
        self.jobs.revoke_lease(reason, epoch=self.lease.epoch)
        with self.lock:
            self.last_close_try = util.mono()
            try:
                res = fence.close(self.cfg, reason, log=self.log)
                self.gate_open = False
                return res
            except Exception as e:
                self.gate_open = None
                self.log("fence-close-failed", error="%s: %s" % (type(e).__name__, str(e)[:200]))
                self.notifier.notify("fence-close-failed", "could not close the local write fence: %s" % type(e).__name__,
                                     "critical", key=type(e).__name__)
                return None

    def enforce(self):
        """Close the gate when the lease is about to run out (deadline - fence lead)."""
        with self.lock:
            if self.gate_open is False or self.lease.valid(self.lead):
                return
            if util.mono() - self.last_close_try < 1.0:
                return
            was_open = self.gate_open
        res = self.close_fence("lease expiring without renewal")
        if res and was_open:
            self.notifier.notify("write-gate-closed", "local Production is read-only: the write lease could not be "
                                 "renewed", "error", key="lease")

    # ---------------------------------------------------------------- heartbeat
    def _health(self):
        return {"rails": http_ok(self.cfg.health_urls["rails"]), "identity": http_ok(self.cfg.health_urls["identity"]),
                "postgres": db.ping(self.cfg.pg_dsn)}

    def build_body(self, renew=True):
        health = self.health_fn()
        body = {"renew": bool(renew), "standby_schema_ok": False, "health": health}
        # D5: promotion needs compatibility that was VERIFIED. The sync scheduler attests the Neon side; the local
        # schema must also equal what the Cloud Run revision expects. No postgres, no record, any difference: false.
        sync_ok = self.sync.schema_ok()
        if health.get("postgres"):
            verdict = self.schema.verdict()
            body["standby_schema_ok"] = bool(sync_ok and verdict["ok"])
            body["schema"] = dict(self.sc_brief(), relation=verdict["relation"])
        sealed = None
        if health.get("postgres"):
            try:
                fs = fence.state(self.cfg)                 # fence state first, then the LSN (read after the fence)
                sealed = fs["sealed"]
                if not self.sync.running():
                    with db.connect(self.cfg.pg_dsn) as c:
                        commit = db.last_local_commit_lsn(c, self.cfg.sync_slot, self.cfg.sync_publication)
                        applied = db.applied_lsn_local(c, self.cfg.sync_slot)
                    if commit and applied:
                        body["last_local_commit_lsn"] = commit
                        body["neon_applied_lsn"] = applied
            except Exception as e:
                self.log("heartbeat-db-read-failed", error=type(e).__name__)
                body.pop("last_local_commit_lsn", None)
                body.pop("neon_applied_lsn", None)
                health["postgres"] = False
        with self.lock:
            if sealed is None:
                sealed = self.gate_open is False and self.sealed_lsn is not None
            body["writable"] = not sealed
            lsn = body.get("last_local_commit_lsn")
            if sealed and lsn:
                if self.sealed_lsn is None:
                    self.sealed_lsn = lsn
                elif util.lsn_int(lsn) > util.lsn_int(self.sealed_lsn):
                    # A published commit after the seal: the fence leaked. Report the truth and alert.
                    self.notifier.notify("seal-violation", "a commit appeared after the seal (%s > %s)" % (lsn, self.sealed_lsn),
                                         "critical", key=lsn)
                    self.log("seal-violation", sealed_lsn=self.sealed_lsn, lsn=lsn)
                    self.sealed_lsn = lsn
        return body

    def sc_brief(self):
        return self.schema.sc.brief(self.schema.local())

    def heartbeat_once(self, renew=True):
        body = self.build_body(renew)
        with self.lock:
            budget = self.lease.remaining() - self.lead - 0.5 if self.gate_open else self.cfg.http_timeout_s
        timeout = max(1.0, min(self.cfg.http_timeout_s, budget))
        t_send = util.mono()
        try:
            ans = self.control.heartbeat(body, timeout=timeout)
        except ctl.ControlError as e:
            self.hb_failures += 1
            self.log("heartbeat-failed", status=e.status, reason=e.reason, failures=self.hb_failures,
                     lease_remaining=round(self.lease.remaining(), 1))
            if self.hb_failures == 3:
                self.notifier.notify("coordinator-unreachable", "heartbeats to the edge coordinator are failing (%s)" % e.reason,
                                     "warning", key=str(e.status))
            self._write_status(body, None)
            return None
        self.hb_failures = 0
        self._fold(t_send, ans, renew)
        # D4: publish (or withdraw) the job lease file right away instead of on the next scheduler pass.
        self.jobs.sync_lease(force=True)
        self._write_status(body, ans)
        return ans

    def _fold(self, t_send, ans, renew):
        prev_mode = self.coord.get("mode")
        with self.lock:
            decision = self.lease.on_answer(t_send, ans)
            self.coord = {k: ans.get(k) for k in ("epoch", "writer", "mode", "lease_granted", "reconcile_required",
                                                    "server_time", "lease_expires")}
            self.coord["at"] = util.iso()
            util.write_json(self.cfg.state / "coordinator.json", self.coord)
        if prev_mode and prev_mode != ans.get("mode"):
            sev = "info" if ans.get("mode") == "normal" else "critical"
            self.notifier.notify("coordinator-mode", "coordinator mode %s -> %s (epoch %s)" % (prev_mode, ans.get("mode"), ans.get("epoch")),
                                 sev, key="%s:%s" % (ans.get("mode"), ans.get("epoch")))
        if ans.get("reconcile_required"):
            self.notifier.notify("failback-required", "Cloud wrote during failover; run `billie-production failback`",
                                 "error", key=str(ans.get("epoch")))
        if decision == "stale-epoch":
            self.notifier.notify("coordinator-epoch", "coordinator answered with an older epoch than this Mac accepted",
                                 "critical", key=str(ans.get("epoch")))
        if decision != "grant":
            self._watchdog_set(None)
            with self.lock:
                need = self.gate_open is not False
            if need:
                self.close_fence("coordinator did not grant the lease (%s, mode %s)" % (decision, ans.get("mode")))
            return
        with self.lock:
            deadline = self.lease.deadline
            epoch = self.lease.epoch
        if not self._watchdog_set(deadline):
            self.log("watchdog-unavailable")
            self.close_fence("watchdog unavailable")
            return
        remaining = self.lease.remaining()
        deadline_unix = time.time() + remaining
        with self.lock:
            if not renew or self.blocked():
                return
            if self.gate_open is True:
                try:
                    fence.renew(self.cfg, epoch, remaining - self.lead, deadline_unix=deadline_unix - self.lead)
                except Exception as e:
                    self.log("fence-renew-failed", error=type(e).__name__)
                return
            if not self.lease.valid(self.lead + 2.0):
                return
            try:
                fence.open_gate(self.cfg, epoch, remaining - self.lead, log=self.log, deadline_unix=deadline_unix - self.lead)
                self.gate_open = True
                self.sealed_lsn = None
            except Exception as e:
                self.log("fence-open-failed", error="%s: %s" % (type(e).__name__, str(e)[:200]))

    def _write_status(self, body, ans):
        with self.lock:
            st = {"at": util.iso(), "gate_open": self.gate_open, "lease_epoch": self.lease.epoch,
                  "lease_remaining_s": round(max(0.0, self.lease.remaining()), 1), "sealed_lsn": self.sealed_lsn,
                  "heartbeat_failures": self.hb_failures, "coordinator": self.coord,
                  "last_body": {k: v for k, v in body.items()}, "sync": {k: self.sync.s.get(k) for k in (
                      "status", "interval_s", "last_success", "applied_lsn", "standby_stale", "budget", "last_verify")},
                  "standby_schema_ok": body.get("standby_schema_ok"), "pid": os.getpid()}
        try:
            util.write_json(self.cfg.state / "agent-status.json", st, mode=0o644)
        except OSError:
            pass

    # ---------------------------------------------------------------- loops
    def lease_loop(self):
        next_hb = 0.0
        while not self.stop_ev.is_set():
            self.enforce()
            now = util.mono()
            if now >= next_hb:
                next_hb = now + self.cfg.heartbeat_ms / 1000.0
                try:
                    self.heartbeat_once()
                except Exception as e:  # never let the lease thread die
                    self.log("heartbeat-error", error="%s: %s" % (type(e).__name__, str(e)[:200]))
                self.enforce()
            self.stop_ev.wait(self.cfg.tick_s)

    def scheduler_loop(self):
        next_mon = 0.0
        next_deliver = 0.0
        last_digest_day = None
        sample = None
        while not self.stop_ev.is_set():
            now = time.time()
            try:
                blocked = self.blocked()
                self.sync.tick(now)
                self.jobs.tick(blocked=blocked, now=now)
                if now >= next_mon:
                    next_mon = now + self.cfg.monitor_interval_s
                    sample = monitor.sample(self.cfg)
                    for kind, sev, msg, key in monitor.findings(self.cfg, sample):
                        self.notifier.notify(kind, msg, sev, key=key)
                    util.write_json(self.cfg.state / "monitor.json", dict(sample, at=util.iso()), mode=0o644)
                if sample is not None:
                    self.backup.tick(sample, blocked=blocked, now=now)
                if now >= next_deliver:
                    next_deliver = now + 30
                    self.notifier.deliver_pending()
                    today = datetime.datetime.now(datetime.timezone.utc).date()
                    if last_digest_day != today:
                        self.notifier.digest(today - datetime.timedelta(days=1))
                        last_digest_day = today
            except Exception as e:
                self.log("scheduler-error", error="%s: %s" % (type(e).__name__, str(e)[:200]))
            self.stop_ev.wait(1.0)

    def startup(self):
        """Gate closed by default after boot. A lease persisted by a previous agent process in this boot is honoured
        until its deadline (the watchdog gets that deadline)."""
        keep = self.lease.valid(self.lead + 1.0)
        open_now = False
        if keep:
            try:
                open_now = not fence.state(self.cfg)["read_only"]
            except Exception:
                open_now = False
        if keep and open_now:
            self.gate_open = True
            self._watchdog_start(self.lease.deadline)
            self.log("agent-start", gate="open (persisted lease)", epoch=self.lease.epoch,
                     remaining_s=round(self.lease.remaining(), 1))
        else:
            self.lease.revoke()
            self.close_fence("agent start")
            self._watchdog_start(None)
            self.log("agent-start", gate="closed")
        if not self.cfg.coordinator_configured():
            self.notifier.notify("coordinator-unconfigured", "no COORDINATOR_HMAC_KEY: local Production stays read-only",
                                 "warning", key="key")

    def start(self):
        self.startup()
        t = threading.Thread(target=self.lease_loop, name="lease", daemon=True)
        t.start()
        self.threads.append(t)
        if self.enable_scheduler:
            s = threading.Thread(target=self.scheduler_loop, name="scheduler", daemon=True)
            s.start()
            self.threads.append(s)
        return self

    def shutdown(self, seal=True):
        """Planned stop (FAILOVER_PROTOCOL.md 7.9): close the gate, send a sealing heartbeat (renew:false), stop."""
        self.stop_ev.set()
        for t in self.threads:
            t.join(timeout=15)
        self.jobs.stop("agent stopping")
        self.sync.kill()
        self.close_fence("agent stopping")
        if seal and self.cfg.coordinator_configured():
            try:
                self.heartbeat_once(renew=False)
            except Exception as e:
                self.log("final-heartbeat-failed", error=type(e).__name__)
        if self.wd is not None:
            self.wd.stop()
        self.log("agent-stop")


def run_forever(cfg):
    agent = Agent(cfg)
    done = threading.Event()

    def on_signal(signum, _frame):
        done.set()

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)
    agent.start()
    rc = 0
    while not done.is_set():
        done.wait(1.0)
        if not all(t.is_alive() for t in agent.threads):
            agent.log("thread-died")
            rc = 1          # non-zero: launchd (KeepAlive SuccessfulExit=false) restarts the agent
            break
    agent.shutdown()
    return rc
