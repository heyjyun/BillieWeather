"""Neon standby sync scheduler, Neon Free budget estimate and replication-slot monitoring.

* neon_sync.py run-once every BILLIE_SYNC_INTERVAL (1800 s), only while the coordinator says mode=normal,
  writer=local and this Mac holds a valid lease (lead security review: never in failover-readonly/-write/failback).
* Budget: compute seconds = wall time of each sync session + the 5-minute autosuspend tail (overlapping tails are
  counted once), times the endpoint's CU, against 100 CU-h/month; egress is a fixed per-session estimate against
  5 GB/month. When the used or projected month share exceeds 70 %, the interval doubles (up to 6 h) and the owner is
  notified; it halves again once below 50 %. Nothing ever upgrades the Neon plan.
* `verify` once a day (first session at or after BILLIE_SYNC_VERIFY_HOUR, local time), in the same session as a
  run-once so Neon is woken only once.
* Compensating sync (D2, FAILOVER_PROTOCOL.md 2a): while the coordinator says failover-readonly (writer none) and the
  local database is fenced and sealed, the same sessions run `neon_sync run-once --compensating --epoch E --seal-lsn S`
  every BILLIE_SYNC_COMP_INTERVAL (20 s, 300 s once caught up) so Neon can catch up to the seal. The session decides
  from the persisted coordinator answer, the live fence state and the sealed LSN, never from the scheduler's say-so,
  and fails closed on anything it cannot read. After every run it reads Neon (applied LSN, applier epoch/mode, write
  fence) and POSTs it to the coordinator (neon-report), which is how the coordinator learns that Neon caught up, or
  that something it cannot explain happened (D3). `reconcile` is the explicit step that clears a D3 incident.
* Slot: notify when wal_status != 'reserved', at 50 % / 80 % of max_slot_wal_keep_size, on growing lag; on 'lost'
  mark the standby stale (re-initialisation under a write freeze is required; no data is dropped automatically) and
  stop syncing. Schema drift (exit 4) is notified immediately, because WAL accumulates until the slot is lost.
"""
from __future__ import annotations

import calendar
import datetime
import json
import os
import subprocess
import sys
import time

from . import db, fence, util

COORD_MAX_AGE_S = 180                # persisted coordinator answer older than this is not trusted for compensating
COMP_INTERVAL_S = float(os.environ.get("BILLIE_SYNC_COMP_INTERVAL", "20"))
COMP_IDLE_INTERVAL_S = float(os.environ.get("BILLIE_SYNC_COMP_IDLE_INTERVAL", "300"))
EGRESS_PER_RUN = 256 * 1024          # estimate: fingerprint + state queries
EGRESS_PER_VERIFY = 2 * 2**20        # estimate: per-table digests


def month_key(t):
    return datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m")


def month_bounds(t):
    d = datetime.datetime.fromtimestamp(t, datetime.timezone.utc)
    start = datetime.datetime(d.year, d.month, 1, tzinfo=datetime.timezone.utc)
    days = calendar.monthrange(d.year, d.month)[1]
    return start.timestamp(), start.timestamp() + days * 86400


class NeonBudget:
    def __init__(self, path, cu=0.25, cu_hours=100.0, egress_bytes=5 * 2**30, tail_s=300):
        self.path, self.cu, self.cu_hours, self.egress_cap, self.tail = path, cu, cu_hours, egress_bytes, tail_s
        self.s = util.read_json(path, {}) or {}

    def _roll(self, now):
        if self.s.get("month") != month_key(now):
            self.s = {"month": month_key(now), "compute_s": 0.0, "egress_bytes": 0, "sessions": 0, "billed_until": 0.0}

    def add_session(self, start, end, egress_bytes):
        self._roll(end)
        billed_until = float(self.s.get("billed_until", 0.0))
        stop = end + self.tail
        begin = max(start, billed_until)
        self.s["compute_s"] = float(self.s.get("compute_s", 0.0)) + max(0.0, stop - begin)
        self.s["billed_until"] = max(billed_until, stop)
        self.s["egress_bytes"] = int(self.s.get("egress_bytes", 0)) + int(egress_bytes)
        self.s["sessions"] = int(self.s.get("sessions", 0)) + 1
        util.write_json(self.path, self.s)

    def cu_hours_used(self):
        return float(self.s.get("compute_s", 0.0)) / 3600.0 * self.cu

    def fractions(self, now, interval_s):
        """(used share, projected end-of-month share) of the tighter of the CU-hour and egress allowances."""
        self._roll(now)
        _, end = month_bounds(now)
        sessions = max(1, int(self.s.get("sessions", 0)))
        per_session_s = float(self.s.get("compute_s", 0.0)) / sessions if self.s.get("sessions") else self.tail + 30
        per_session_e = float(self.s.get("egress_bytes", 0)) / sessions if self.s.get("sessions") else EGRESS_PER_RUN
        remaining_sessions = max(0.0, end - now) / max(1, interval_s)
        cu_used = self.cu_hours_used() / self.cu_hours
        eg_used = float(self.s.get("egress_bytes", 0)) / self.egress_cap
        cu_proj = cu_used + remaining_sessions * min(per_session_s, interval_s) / 3600.0 * self.cu / self.cu_hours
        eg_proj = eg_used + remaining_sessions * per_session_e / self.egress_cap
        return max(cu_used, eg_used), max(cu_proj, eg_proj)


def next_interval(current, base, cap, used, projected, backoff=0.70):
    """Adaptive interval: double while above the back-off share, halve (not below base) once well below."""
    share = max(used, projected)
    if share > backoff:
        return min(cap, max(base, current) * 2), "backoff"
    if share < backoff - 0.2 and current > base:
        return max(base, current // 2), "recover"
    return current, "steady"


def slot_findings(info, lag_warn_bytes=512 * 2**20):
    """[(kind, severity, message, key)] for a slot_info() result."""
    out = []
    if info is None:
        return [("sync-slot-missing", "error", "replication slot for the Neon standby is missing", "missing")]
    ws = info.get("wal_status")
    if ws == "lost":
        out.append(("standby-stale", "critical", "replication slot WAL was removed (wal_status=lost); the Neon standby "
                    "is stale and must be re-initialised under a write freeze", "lost"))
    elif ws and ws != "reserved":
        out.append(("sync-slot-wal", "error" if ws == "unreserved" else "warning",
                    "replication slot wal_status=%s (WAL beyond max_wal_size is retained for the standby)" % ws, ws))
    keep = info.get("max_slot_wal_keep_bytes")
    ret = info.get("retained_bytes") or 0
    if keep:
        share = ret / float(keep)
        if share >= 0.8:
            out.append(("sync-slot-retention", "error", "slot retains %.0f%% of max_slot_wal_keep_size" % (share * 100), "80"))
        elif share >= 0.5:
            out.append(("sync-slot-retention", "warning", "slot retains %.0f%% of max_slot_wal_keep_size" % (share * 100), "50"))
    elif ret >= lag_warn_bytes:
        out.append(("sync-slot-retention", "warning", "slot retains %d MB of WAL" % (ret // 2**20), "abs"))
    return out


def _coord_answer(cfg, now=None):
    """The persisted coordinator answer (written by the agent on every heartbeat) with its age in seconds."""
    c = util.read_json(cfg.state / "coordinator.json", {}) or {}
    age = None
    try:
        at = datetime.datetime.fromisoformat(str(c.get("at")).replace("Z", "+00:00"))
        age = (time.time() if now is None else now) - at.timestamp()
    except (TypeError, ValueError):
        pass
    return c, age


def compensating_gate(cfg, now=None):
    """Cheap scheduler-side gate: True only while a fresh coordinator answer says failover-readonly / writer none and
    no failback reconciliation is running. The session re-checks everything (fence, seal) itself."""
    if (cfg.state / "failback.lock").exists():
        return False
    c, age = _coord_answer(cfg, now)
    return (c.get("mode") == "failover-readonly" and c.get("writer") == "none" and isinstance(c.get("epoch"), int)
            and age is not None and -30 <= age <= COORD_MAX_AGE_S)


def local_head(cfg):
    """Commit end LSN of the newest decodable local transaction (db.last_local_commit_lsn); None when unknown."""
    with db.connect(cfg.pg_dsn) as c:
        return db.last_local_commit_lsn(c, cfg.sync_slot, cfg.sync_publication)


def compensating_plan(cfg, now=None, seal_override=None):
    """Everything the compensating applier needs, or an error name (fail closed): the epoch the coordinator last told
    this Mac, and the seal LSN. Requires a fresh failover-readonly answer and a local database that is fenced
    read-only with no pre-fence backends left (fence.state sealed). The seal is the LSN this Mac reported to the
    coordinator (agent-status.json), so a commit that appeared after it is caught by the applier (exit 11); without
    one, the newest decodable local commit."""
    if (cfg.state / "failback.lock").exists():
        return {"error": "failback_running"}
    c, age = _coord_answer(cfg, now)
    if not (c.get("mode") == "failover-readonly" and c.get("writer") == "none" and isinstance(c.get("epoch"), int)):
        return {"error": "not_failover_readonly"}
    if age is None or not (-30 <= age <= COORD_MAX_AGE_S):
        return {"error": "coordinator_answer_stale"}
    try:
        fs = fence.state(cfg)
    except Exception as e:
        return {"error": "fence_unreadable", "detail": type(e).__name__}
    if not fs.get("sealed"):
        return {"error": "local_not_sealed"}
    try:
        head = local_head(cfg)
    except Exception as e:
        return {"error": "head_unreadable", "detail": type(e).__name__}
    if head is None:
        return {"error": "head_unknown"}
    reported = seal_override or (util.read_json(cfg.state / "agent-status.json", {}) or {}).get("sealed_lsn")
    return {"epoch": c["epoch"], "seal_lsn": reported or head, "head": head}


def _run_neon_sync(cfg, env, py, script, *args):
    p = subprocess.run([py, script] + list(args), env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                       universal_newlines=True, timeout=cfg.sync_timeout_s)
    lines = [l for l in p.stdout.strip().splitlines() if l.startswith("{")]
    try:
        res = json.loads(lines[-1]) if lines else {}
    except ValueError:
        res = {}
    res["rc"] = p.returncode
    if p.returncode not in (0, 4, 5):
        res["stderr_tail"] = p.stderr.strip()[-300:].replace(cfg.sync_target_url or "\0", "<target>")
    return res


def _control(cfg):
    from . import control
    if not cfg.coordinator_configured():
        return None
    return control.ControlClient(cfg.control_url, cfg.hmac_key, timeout=cfg.http_timeout_s)


def report_neon(cfg, client, epoch, facts, error=None):
    """POST neon-report: what Neon itself says (read by the applier session, not inferred from local state)."""
    if client is None or epoch is None or not facts:
        return {"sent": False}
    body = {"epoch": epoch, "applied_lsn": facts.get("applied_lsn"), "fence_epoch": facts.get("fence_epoch"),
            "fence_writer": facts.get("fence_writer"), "applied_epoch": facts.get("applied_epoch"),
            "applied_mode": facts.get("applied_mode")}
    if error:
        body["error"] = error
    body = {k: v for k, v in body.items() if v is not None}
    try:
        client.call("POST", "neon-report", body)
        return {"sent": True}
    except Exception as e:      # noqa: BLE001  the report is advisory for the coordinator; the next run repeats it
        return {"sent": False, "error": type(e).__name__, "status": getattr(e, "status", None)}


# ---------------------------------------------------------------- the sync session (runs as a child process)
def session(cfg, verify=False, py=None):
    """Pre-check Neon, run neon_sync run-once (and verify), print one JSON summary line. Exit code = run-once's.
    BILLIE_SYNC_MODE=compensating (set by the scheduler) selects the failover-readonly catch-up; the session
    re-derives everything it needs and refuses when it cannot (exit 9 for an unreadable plan)."""
    import psycopg
    started = time.time()
    out = {"started": util.iso(started)}
    mode = "compensating" if os.environ.get("BILLIE_SYNC_MODE") == "compensating" else "normal"
    out["mode"] = mode
    script = str(cfg.lp_dir / "sync" / "neon_sync.py")
    env = dict(os.environ, BILLIE_SYNC_SOURCE_URL=cfg.sync_source_url or cfg.pg_dsn,
               BILLIE_SYNC_TARGET_URL=cfg.sync_target_url, BILLIE_SYNC_SLOT=cfg.sync_slot,
               BILLIE_SYNC_PUBLICATION=cfg.sync_publication,
               PGOPTIONS="-c default_transaction_read_only=off")
    py = py or sys.executable
    run_args = ["run-once"]
    epoch = None
    if mode == "compensating":
        plan = compensating_plan(cfg)
        if "error" in plan:
            out.update(ok=False, error="compensating_" + plan["error"], detail=plan.get("detail"),
                       seconds=round(time.time() - started, 3))
            print(json.dumps(out))
            return 9
        epoch = plan["epoch"]
        out["plan"] = {"epoch": epoch, "seal_lsn": plan["seal_lsn"]}
        run_args += ["--compensating", "--epoch", str(epoch), "--seal-lsn", plan["seal_lsn"]]
    else:
        c, age = _coord_answer(cfg)
        if isinstance(c.get("epoch"), int) and age is not None and age <= COORD_MAX_AGE_S:
            epoch = c["epoch"]     # only reported; the normal-mode gate is the agent's valid lease plus writer != cloud
    try:
        with psycopg.connect(cfg.sync_target_url, connect_timeout=20, autocommit=True) as t:
            fence_row = None
            if t.execute("SELECT to_regclass('billie_release.write_fence')").fetchone()[0]:
                fence_row = t.execute("SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1").fetchone()
            out["neon_fence"] = {"epoch": fence_row[0], "writer": fence_row[1]} if fence_row else None
            ver = None
            if t.execute("SELECT to_regclass('public.schema_migrations')").fetchone()[0]:
                ver = t.execute("SELECT max(version) FROM public.schema_migrations").fetchone()[0]
            out["neon_schema_version"] = ver
    except Exception as e:
        out.update(ok=False, error="neon_unreachable", detail=type(e).__name__, seconds=round(time.time() - started, 3))
        print(json.dumps(out))
        return 7

    def neon_sync(*args):
        return _run_neon_sync(cfg, env, py, script, *args)

    if out["neon_fence"] and out["neon_fence"]["writer"] == "cloud":
        out.update(ok=False, error="neon_fenced_cloud", seconds=round(time.time() - started, 3))
        if epoch is not None:       # the coordinator must hear it: a cloud writer it never granted is an incident
            out["report"] = report_neon(cfg, _control(cfg), epoch, (neon_sync("facts") or {}).get("neon"),
                                        error="neon_fenced_cloud")
        print(json.dumps(out))
        return 6

    r = neon_sync(*run_args)
    out["run_once"] = r
    if verify and r["rc"] == 0:
        v = neon_sync("verify")
        if v["rc"] == 5:   # local writes between run-once and verify can cause a false mismatch: retry once
            out["run_once_retry"] = neon_sync(*run_args)
            v = neon_sync("verify")
        out["verify"] = v
    out["ok"] = r["rc"] == 0 and (not verify or out.get("verify", {}).get("rc") == 0)
    if mode == "compensating":
        seal = lsn_or_none(out["plan"]["seal_lsn"])
        applied = lsn_or_none(r.get("applied_lsn"))
        out["caught_up"] = bool(r["rc"] == 0 and seal is not None and applied is not None and applied >= seal)
    # Neon's own view for the coordinator, whatever the run said (a refused run is evidence too).
    if epoch is not None:
        facts = (neon_sync("facts") or {}).get("neon")
        out["report"] = report_neon(cfg, _control(cfg), epoch, facts, error=r.get("error") if r["rc"] != 0 else None)
    out["seconds"] = round(time.time() - started, 3)
    print(json.dumps(out, default=str))
    return r["rc"]


def lsn_or_none(text):
    try:
        return util.lsn_int(text)
    except Exception:       # noqa: BLE001
        return None


def reconcile(cfg, py=None):
    """The explicit, authenticated step that clears a D3 incident (FAILOVER_PROTOCOL.md 2b). Reads the open incident
    from the coordinator, catches Neon up to the verified local head (compensating run when failover-readonly),
    runs `neon_sync verify` (row counts and content hashes of every replicated table, local vs Neon), and POSTs the
    result to incident-clear. The coordinator re-checks it against its own record before lifting the block.
    Exit codes: 0 cleared / nothing to clear, 5 verify mismatch, 9 cannot run, 12 coordinator refused."""
    out = {"started": util.iso()}
    client = _control(cfg)
    if client is None or not cfg.sync_target_url:
        out.update(ok=False, error="not_configured")
        print(json.dumps(out)); return 9
    try:
        st = client.status()
    except Exception as e:      # noqa: BLE001
        out.update(ok=False, error="coordinator_unreachable", detail=type(e).__name__)
        print(json.dumps(out)); return 9
    inc = st.get("incident")
    if not inc:
        out.update(ok=True, cleared=False, note="no open incident")
        print(json.dumps(out)); return 0
    if st.get("mode") in ("failover-write", "failback"):
        out.update(ok=False, error="cloud_owns_writes", mode=st.get("mode"))
        print(json.dumps(out)); return 9
    epoch = st["epoch"]
    script = str(cfg.lp_dir / "sync" / "neon_sync.py")
    env = dict(os.environ, BILLIE_SYNC_SOURCE_URL=cfg.sync_source_url or cfg.pg_dsn,
               BILLIE_SYNC_TARGET_URL=cfg.sync_target_url, BILLIE_SYNC_SLOT=cfg.sync_slot,
               BILLIE_SYNC_PUBLICATION=cfg.sync_publication, PGOPTIONS="-c default_transaction_read_only=off")
    py = py or sys.executable
    try:
        head = local_head(cfg)
        sealed = fence.state(cfg).get("sealed")
    except Exception as e:      # noqa: BLE001
        out.update(ok=False, error="local_unreadable", detail=type(e).__name__)
        print(json.dumps(out)); return 9
    if head is None:
        out.update(ok=False, error="head_unknown")
        print(json.dumps(out)); return 9
    if st.get("mode") == "failover-readonly":
        if not sealed:
            out.update(ok=False, error="local_not_sealed")
            print(json.dumps(out)); return 9
        # The verified local head is the new seal: the operator is explicitly accepting what is in the sealed database.
        args = ["run-once", "--compensating", "--epoch", str(epoch), "--seal-lsn", head]
    else:
        args = ["run-once", "--epoch", str(epoch)]
    r = _run_neon_sync(cfg, env, py, script, *args)
    out["run_once"] = r
    if r["rc"] != 0:
        out.update(ok=False, error="catch_up_failed")
        print(json.dumps(out)); return r["rc"]
    v = _run_neon_sync(cfg, env, py, script, "verify")
    out["verify"] = {k: v.get(k) for k in ("rc", "ok", "tables", "rows", "mismatched")}
    if v["rc"] != 0:
        out.update(ok=False, error="verify_failed")
        print(json.dumps(out)); return 5 if v["rc"] == 5 else 9
    t_verified = time.time()
    body = {"epoch": epoch, "incident_id": inc["id"], "local_commit_lsn": head, "neon": v.get("neon") or {},
            "verify": {"ok": v.get("ok") is True, "tables": v.get("tables"), "rows": v.get("rows"),
                       "mismatched": v.get("mismatched") or [], "age_s": round(time.time() - t_verified, 1)}}
    body["neon"] = {k: val for k, val in body["neon"].items() if val is not None}
    try:
        res = client.call("POST", "incident-clear", body)
        out.update(ok=True, cleared=True, incident=inc.get("kind"), mode=res.get("mode"))
        print(json.dumps(out)); return 0
    except Exception as e:      # noqa: BLE001
        out.update(ok=False, error="coordinator_refused", status=getattr(e, "status", None), detail=getattr(e, "body", None))
        print(json.dumps(out, default=str)); return 12


class SyncScheduler:
    """Driven by the agent's main loop (tick every second). Runs sessions as child processes and polls them."""

    def __init__(self, cfg, notifier, log, allowed, session_cmd, clock=time.time):
        self.cfg, self.notify, self.log, self.allowed, self.session_cmd, self.clock = \
            cfg, notifier, log, allowed, session_cmd, clock
        self.path = cfg.state / "sync.json"
        self.s = util.read_json(self.path, {}) or {}
        self.s.setdefault("interval_s", cfg.sync_interval_s)
        self.budget = NeonBudget(cfg.state / "neon-budget.json", cfg.neon_cu, cfg.neon_cu_hours_month,
                                 cfg.neon_egress_bytes_month, cfg.neon_autosuspend_s)
        self.proc = None
        self.proc_started = 0.0
        self.proc_verify = False
        self.proc_mode = "normal"
        self.next_slot_check = 0.0

    def save(self):
        util.write_json(self.path, self.s)

    @property
    def stale(self):
        return bool(self.s.get("standby_stale"))

    def schema_ok(self):
        """standby_schema_ok for the heartbeat (FAILOVER_PROTOCOL.md 7.7): the last run-once found the Neon schema
        fingerprint equal to local, Neon's schema_migrations matches the Cloud Run release recorded in
        state/standby-release.json, and the standby is not stale."""
        if self.stale or self.s.get("last_rc") != 0:
            return False
        rel = util.read_json(self.cfg.standby_release_file, None)
        want = (rel or {}).get("schema_migrations_version")
        have = self.s.get("neon_schema_version")
        return bool(want) and have is not None and str(want) == str(have)

    def running(self):
        return self.proc is not None and self.proc.poll() is None

    def kill(self):
        if self.running():
            self.proc.terminate()

    def _verify_due(self, now):
        lt = time.localtime(now)
        today = time.strftime("%Y-%m-%d", lt)
        return lt.tm_hour >= self.cfg.verify_hour and self.s.get("last_verify_day") != today

    def tick(self, now=None):
        now = self.clock() if now is None else now
        if self.proc is not None:
            if self.proc.poll() is None:
                if now - self.proc_started > self.cfg.sync_timeout_s + 120:
                    self.proc.kill()
                return
            self._finish(now)
        if now >= self.next_slot_check:
            self.next_slot_check = now + 60
            self.check_slot()
        if not self.cfg.sync_target_url:
            self.s["status"] = "unconfigured"
            return
        if self.stale:
            self.s["status"] = "stale"
            return
        ok, why = self.allowed()
        mode = "normal"
        if not ok:
            if compensating_gate(self.cfg):
                mode = "compensating"       # D2: failover-readonly catch-up to the seal (the session re-checks it all)
            else:
                if self.s.get("status") != "paused:" + why:
                    self.s["status"] = "paused:" + why
                    self.log("sync-paused", reason=why)
                    self.save()
                return
        due = float(self.s.get("comp_next_due", 0) if mode == "compensating" else self.s.get("next_due", 0))
        if now < due:
            self.s["status"] = "idle"
            return
        self.proc_mode = mode
        self.proc_verify = mode == "normal" and self._verify_due(now)
        cmd = list(self.session_cmd) + (["--verify"] if self.proc_verify else [])
        self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True,
                                     env=dict(os.environ, BILLIE_SYNC_MODE=mode))
        self.proc_started = now
        self.s["status"] = "running"
        self.log("sync-start", verify=self.proc_verify, mode=mode)

    def _finish(self, now):
        out, err = self.proc.communicate()
        rc = self.proc.returncode
        self.proc = None
        lines = [l for l in (out or "").strip().splitlines() if l.startswith("{")]
        try:
            res = json.loads(lines[-1]) if lines else {}
        except ValueError:
            res = {}
        self.s["last_rc"] = rc
        self.s["last_run"] = util.iso(now)
        self.s["last_result"] = {k: res.get(k) for k in ("ok", "error", "seconds", "neon_fence")}
        if "neon_schema_version" in res:
            self.s["neon_schema_version"] = res["neon_schema_version"]
        ro = res.get("run_once") or {}
        if rc == 0:
            self.s["last_success"] = util.iso(now)
            self.s["last_success_unix"] = now
            if ro.get("applied_lsn"):
                self.s["applied_lsn"] = ro["applied_lsn"]
        if res.get("error") != "neon_unreachable" and not (res.get("error") or "").startswith("compensating_"):
            egress = EGRESS_PER_RUN + (EGRESS_PER_VERIFY if self.proc_verify else 0)
            self.budget.add_session(self.proc_started, now, egress)
        if rc == 4:
            self.notify.notify("sync-schema-drift", "Neon standby schema differs from local Production; the applier "
                               "stopped and WAL accumulates in the slot until it is fixed",
                               "critical", key="drift", tables=(ro.get("tables") or [])[:20])
        elif rc == 6:
            self.notify.notify("sync-neon-fenced", "Neon write fence says writer=cloud; the applier did not run",
                               "critical", key="fenced")
        elif rc == 9 and self.proc_mode == "compensating":
            self.notify.notify("sync-compensating-blocked", "compensating sync refused to run (%s); Neon stays behind and "
                               "Cloud promotion waits" % (res.get("error") or ro.get("error")), "error", key="9")
        elif rc == 9:
            self.notify.notify("sync-fence-unreadable", "Neon applier could not read the write fence (exit 9); nothing "
                               "was applied", "error", key="9n")
        elif rc == 10:
            self.notify.notify("sync-epoch-moved", "Neon write fence epoch is ahead of this Mac's epoch (exit 10); the "
                               "applier stopped", "critical", key="10")
        elif rc == 11:
            self.notify.notify("sync-beyond-seal", "a commit or applied LSN lies beyond the sealed LSN (exit 11); nothing "
                               "was applied and the coordinator opens an incident", "critical", key="11")
        elif rc == 7:
            self.notify.notify("sync-recopy-needed", "Neon applier found a row missing on the standby (exit 7); the "
                               "standby needs a re-copy under a write freeze", "critical", key="7")
        elif rc == 8:
            self.notify.notify("sync-lsn-regress", "Neon applier refused to move applied_lsn backwards (exit 8)",
                               "critical", key="8")
        elif rc != 0:
            self.notify.notify("sync-failed", "Neon sync session failed (rc %s, %s)" % (rc, res.get("error") or ro.get("error")),
                               "warning", key=str(rc))
        if self.proc_verify and rc == 0:
            v = res.get("verify") or {}
            if v.get("rc") == 0:
                self.s["last_verify_day"] = time.strftime("%Y-%m-%d", time.localtime(now))
                self.s["last_verify"] = {"ok": True, "tables": v.get("tables"), "rows": v.get("rows"), "at": util.iso(now)}
            else:
                self.s["last_verify"] = {"ok": False, "mismatched": (v.get("mismatched") or [])[:20], "at": util.iso(now)}
                self.s["last_verify_day"] = time.strftime("%Y-%m-%d", time.localtime(now))
                self.notify.notify("sync-verify-mismatch", "Neon standby verify found mismatched tables", "error",
                                   key="verify", tables=(v.get("mismatched") or [])[:20])
        if self.proc_mode == "compensating":
            # Catch-up cadence is its own; the normal interval, budget back-off and verify bookkeeping stay untouched.
            self.s["comp_next_due"] = now + (COMP_IDLE_INTERVAL_S if res.get("caught_up") else
                                             COMP_INTERVAL_S if rc == 0 else COMP_IDLE_INTERVAL_S)
            self.log("sync-done", rc=rc, mode="compensating", caught_up=res.get("caught_up"), seconds=res.get("seconds"))
            self.save()
            return
        used, proj = self.budget.fractions(now, self.s["interval_s"])
        new, why = next_interval(int(self.s["interval_s"]), self.cfg.sync_interval_s, self.cfg.sync_max_interval_s,
                                 used, proj, self.cfg.neon_budget_backoff)
        if new != self.s["interval_s"]:
            self.notify.notify("neon-budget", "Neon Free allowance at %.0f%% used / %.0f%% projected: sync interval %s -> %s s"
                               % (used * 100, proj * 100, self.s["interval_s"], new),
                               "warning" if why == "backoff" else "info", key="%s:%s" % (why, new))
            self.s["interval_s"] = new
        self.s["budget"] = {"cu_hours": round(self.budget.cu_hours_used(), 3), "used": round(used, 4),
                            "projected": round(proj, 4), "egress_bytes": self.budget.s.get("egress_bytes")}
        retry = min(300, self.s["interval_s"]) if rc not in (0, 4) else self.s["interval_s"]
        self.s["next_due"] = now + retry
        last_ok = float(self.s.get("last_success_unix") or 0)
        if last_ok and now - last_ok > 3 * self.s["interval_s"]:
            self.notify.notify("sync-lag", "Neon standby last synced %d min ago" % ((now - last_ok) // 60), "warning", key="age")
        self.log("sync-done", rc=rc, seconds=res.get("seconds"), applied_lsn=self.s.get("applied_lsn"),
                 interval_s=self.s["interval_s"])
        self.save()

    def check_slot(self):
        try:
            with db.connect(self.cfg.pg_dsn) as c:
                info = db.slot_info(c, self.cfg.sync_slot)
        except Exception as e:
            self.log("slot-check-failed", error=type(e).__name__)
            return None
        if info is None and not self.cfg.sync_target_url:
            return None     # sync not set up yet
        self.s["slot"] = info
        for kind, sev, msg, key in slot_findings(info):
            self.notify.notify(kind, msg, sev, key=key)
            if kind == "standby-stale" and not self.stale:
                self.s["standby_stale"] = True
                self.s["stale_since"] = util.iso()
                self.log("standby-stale")
        self.save()
        return info


def main(argv=None):
    """python -m billie_agent.sync_sched reconcile   (the explicit D3 incident clearing step)"""
    from . import config
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv[:1] == ["reconcile"]:
        return reconcile(config.Config())
    print(main.__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main())
