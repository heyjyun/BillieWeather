#!/usr/bin/env python3
"""Cutover readiness: read-only checks, each PASS / FAIL / BLOCKED.

    readiness.py [--json] [--offline] [--neon-read] [--phase pre|post] [--base DIR] [--release-id TREE]

PASS     the check was evaluated and holds.
FAIL     evaluated and wrong, or something that should exist is broken. Fix before cutover.
BLOCKED  cannot be evaluated or cannot hold yet because an earlier step (usually the owner's one-time sudo privileged-setup.sh,
         or a login) has not happened. Not a defect, but a cutover cannot start while anything is BLOCKED.
Exit status: 0 all PASS, 1 any FAIL, 3 no FAIL but some BLOCKED.

Nothing is changed, no secret value is read into output (secrets are checked by variable NAME only), and Neon is not contacted unless
--neon-read is given (read-only SELECTs through BILLIE_SYNC_TARGET_URL, never printed). --offline skips gcloud/cloudflared/HTTP."""
from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
LP = HERE.parent
SERVICE_USER, PG_USER = "_billieprod", "_billiepg"
DEFAULT_BASE = "/Library/BillieWeather/production"
PROJECT = "billieweather"
SLOT = os.environ.get("BILLIE_SYNC_SLOT", "billie_neon_standby")
PG_BINS = ["/opt/homebrew/opt/postgresql@18/bin", "/usr/local/opt/postgresql@18/bin"]
SECRET_FILES = {"rails.env": None, "identity.env": None, "shared.env": None}
OFFLINE = "offline mode"


class Ctx:
    def __init__(self, base: Path, offline: bool, neon_read: bool, release_id: str, phase: str = "pre"):
        self.phase = phase
        self.base, self.offline, self.neon_read, self.release_id = base, offline, neon_read, release_id
        self.port = os.environ.get("BILLIE_PROD_PG_PORT", "5433")
        self.db = os.environ.get("BILLIE_PROD_DB_NAME", "billie_production")
        self.results = {}

    def pgbin(self):
        for d in PG_BINS:
            if (Path(d) / "psql").exists():
                return d
        return None


def run(cmd, timeout=20, env=None):
    try:
        r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, timeout=timeout,
                           env=env)
        return r.returncode, r.stdout.strip(), r.stderr.strip()
    except (OSError, subprocess.TimeoutExpired) as e:
        return 127, "", type(e).__name__


def user_exists(name):
    return run(["id", name])[0] == 0


def psql(ctx, sql, user="billie_migrator"):
    """Read-only query as the migrator through control/migrator.pgpass; returns (rc, stdout, why)."""
    pg = ctx.pgbin()
    pgpass = ctx.base / "control" / "migrator.pgpass"
    if not pg:
        return 127, "", "PostgreSQL 18 client not installed"
    if not pgpass.exists():
        return 127, "", "control/migrator.pgpass missing (billie-production db-credentials)"
    env = dict(os.environ, PGPASSFILE=str(pgpass), PGCONNECT_TIMEOUT="5", PGOPTIONS="-c default_transaction_read_only=on")
    rc, out, err = run([pg + "/psql", "-X", "-At", "-h", "127.0.0.1", "-p", ctx.port, "-U", user, "-d", ctx.db, "-c", sql], env=env)
    return rc, out, err.splitlines()[-1][:160] if err else ""


def db_up(ctx):
    pg = ctx.pgbin()
    if not pg:
        return False
    return run([pg + "/pg_isready", "-h", "127.0.0.1", "-p", ctx.port, "-t", "3"])[0] == 0


# ---- checks: each returns (status, detail) ----------------------------------------------------------------------------------

def check_privileged(ctx):
    missing = []
    for u in (SERVICE_USER, PG_USER):
        if not user_exists(u):
            missing.append("user " + u)
    if not ctx.base.is_dir():
        missing.append("directory " + str(ctx.base))
    plists = [p for p in ("postgres", "rails", "identity", "tunnel", "agent")
              if not Path("/Library/LaunchDaemons/com.billieweather.prod.%s.plist" % p).exists()]
    if plists and str(ctx.base) == DEFAULT_BASE:
        missing.append("LaunchDaemons: " + ",".join(plists))
    if str(ctx.base) == DEFAULT_BASE and not Path("/etc/sudoers.d/billieweather-production").exists():
        missing.append("sudoers drop-in")
    if missing:
        return "BLOCKED", "owner step pending: sudo ops/local-production/bin/privileged-setup.sh (missing: %s)" % "; ".join(missing)
    rc, out, _ = run(["sudo", "-n", "-l", "-U", os.environ.get("USER", ""), "/bin/launchctl", "print", "system/com.billieweather.prod.rails"])
    if rc != 0:
        return "FAIL", "setup present but passwordless sudo for the labelled launchctl commands does not work"
    return "PASS", "accounts, %s, LaunchDaemons and sudoers present" % ctx.base


def check_cluster(ctx):
    if ctx.results["privileged"][0] != "PASS":
        return "BLOCKED", "needs the privileged setup (cluster runs as %s)" % PG_USER
    if not db_up(ctx):
        return "FAIL", "nothing answers on 127.0.0.1:%s (billie-production start postgres)" % ctx.port
    rc, out, why = psql(ctx, "SELECT environment||'|'||coalesce(target_id,'')||'|'||pg_is_in_recovery() FROM billie_release.target WHERE singleton")
    if rc != 0:
        return "FAIL", "cluster up on %s but the marker is unreadable: %s" % (ctx.port, why)
    env, tid, rec = (out.split("|") + ["", "", ""])[:3]
    if env != "production" or len(tid) < 12 or rec != "false":
        return "FAIL", "marker environment=%r target_id length=%d in_recovery=%s" % (env, len(tid), rec)
    return "PASS", "port %s, marker environment=production target_id=%s..., not in recovery" % (ctx.port, tid[:6])


def release_dir(ctx):
    cur = ctx.base / "releases" / "current"
    try:
        target = cur.resolve()
        rel = json.loads((target / "RELEASE").read_text())
        return target, rel
    except (OSError, ValueError):
        return None, None


def check_release(ctx):
    target, rel = release_dir(ctx)
    if target is None:
        return "BLOCKED", "no release deployed (billie-production deploy --from-dir <composite>)"
    sha = rel.get("sha", "")
    if not re.fullmatch(r"[0-9a-f]{40}", sha) or target.name != sha:
        return "FAIL", "releases/current -> %s with RELEASE sha %r" % (target.name, sha[:12])
    if ctx.release_id and sha != ctx.release_id:
        return "FAIL", "deployed %s but the cutover release is %s" % (sha[:12], ctx.release_id[:12])
    if not rel.get("base"):
        return "FAIL", "RELEASE has no base: not a composite release"
    return "PASS", "%s (base %s, %d overlay(s)); runtime/ruby %s, identity venv %s" % (
        sha[:12], rel["base"][:8], len(rel.get("overlays", [])),
        "present" if (ctx.base / "runtime/ruby/bin/ruby").exists() else "MISSING",
        "present" if (ctx.base / "runtime/identity-venv/bin/python").exists() else "MISSING")


def env_names(path):
    names = set()
    try:
        for line in path.read_text().splitlines():
            m = re.match(r"\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.+)", line)
            if m and m.group(2).strip() not in ("''", '""'):
                names.add(m.group(1))
    except OSError:
        return None
    return names


def check_secrets(ctx):
    sd = ctx.base / "secrets"
    if not sd.is_dir():
        return "BLOCKED", "%s missing (needs privileged setup, then billie-production configure)" % sd
    m = json.loads((LP / "migration" / "secrets.json").read_text())
    missing, unreadable = [], []
    for e in m["env"]:
        if not e["required"]:
            continue
        names = env_names(sd / e["file"])
        if names is None:
            unreadable.append(e["file"])
        elif e["var"] not in names:
            missing.append(e["var"])
    for f in ("db/rails.pgpass", "db/identity.pgpass"):
        if not (sd / f).exists():
            missing.append(f)
    if unreadable:
        return "BLOCKED", "not configured yet: %s (billie-production configure)" % ", ".join(sorted(set(unreadable)))
    if missing:
        return "FAIL", "required entries absent (names only): %s" % ", ".join(missing)
    return "PASS", "all %d required variables and both DB password files present (values not read into output)" % sum(1 for e in m["env"] if e["required"])


def check_public_env(ctx):
    f = ctx.base / "secrets" / "production-public.env"
    if not (ctx.base / "secrets").is_dir():
        return "BLOCKED", "%s missing (needs privileged setup)" % (ctx.base / "secrets")
    names = env_names(f)
    if names is None:
        return "BLOCKED", "secrets/production-public.env not written yet (cutover/public_env.py --out)"
    vals = {}
    for line in f.read_text().splitlines():
        m = re.match(r"([A-Z_]+)='(.*)'\Z", line)
        if m:
            vals[m.group(1)] = m.group(2)
    need = {"BILLIE_DB_PROVIDER": "local-production", "BILLIE_DB_ENV": "production", "BILLIE_DB_HOST": "127.0.0.1"}
    bad = [k for k, v in need.items() if vals.get(k) != v]
    if not vals.get("BILLIE_DB_TARGET_ID"):
        bad.append("BILLIE_DB_TARGET_ID")
    if bad:
        return "FAIL", "production-public.env has wrong/missing: %s" % ", ".join(bad)
    return "PASS", "%d public variables; database target = local-production on 127.0.0.1 (target id is the Neon marker's)" % len(vals)


def check_backups(ctx):
    st = ctx.base / "state" / "backup-status.json"
    pre = Path.home() / "BillieWeather-Backups" / "production" / "premigration"
    if not st.exists():
        pm = sorted(pre.glob("*.gpg")) if pre.is_dir() else []
        return "BLOCKED", "no local backup run yet (state/backup-status.json); only the pre-migration encrypted dump exists (%d file(s))" % len(pm)
    try:
        d = json.loads(st.read_text())
    except (OSError, ValueError):
        return "FAIL", "backup-status.json unreadable"
    ok = d.get("last_success_at")
    if d.get("last_result") != "passed" or not ok:
        return "FAIL", "last backup result=%s error=%s%s" % (d.get("last_result"), str(d.get("last_error", ""))[:80],
                                                         " (run `billie-production backup-key`)" if "recipient" in str(d.get("last_error", "")) else "")
    try:
        fmt = "%Y%m%dT%H%M%SZ" if "-" not in ok else "%Y-%m-%dT%H:%M:%SZ"   # backup.py writes the compact stamp
        age = (datetime.datetime.now(datetime.timezone.utc) - datetime.datetime.strptime(ok, fmt).replace(tzinfo=datetime.timezone.utc)).total_seconds() / 3600
    except ValueError:
        return "FAIL", "unparseable last_success_at"
    if age > 26:
        return "FAIL", "last verified backup is %.1f h old (limit 26 h)" % age
    return "PASS", "last restore-verified backup %.1f h ago" % age


def check_offsite(ctx):
    """Newest restore-verified daily backup exists offsite (md5/size equal, sidecar sha256 checked), verified within 26 h."""
    p = Path(os.environ.get("BILLIE_OFFSITE_STATE") or str(Path.home() / "Library" / "Application Support" / "BillieWeather" / "offsite-status.json"))
    if not p.exists():
        return "BLOCKED", "no offsite run yet (%s); run `billie-production offsite install-agent`" % p
    try:
        d = json.loads(p.read_text())
        chk = datetime.datetime.strptime(d["checked_at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=datetime.timezone.utc)
        bk = datetime.datetime.strptime(d["newest_set_stamp"], "%Y%m%dT%H%M%SZ").replace(tzinfo=datetime.timezone.utc)
    except (OSError, ValueError, KeyError, TypeError):
        return "FAIL", "offsite-status.json unreadable or incomplete"
    now = datetime.datetime.now(datetime.timezone.utc)
    if d.get("last_result") != "passed" or not d.get("newest_set_offsite_ok"):
        return "FAIL", "last offsite run result=%s error=%s" % (d.get("last_result"), str(d.get("last_error", ""))[:80])
    if (now - chk).total_seconds() / 3600 > 26:
        return "FAIL", "offsite verification is %.1f h old (limit 26 h)" % ((now - chk).total_seconds() / 3600)
    age = (now - bk).total_seconds() / 3600
    if age > 26:
        return "FAIL", "newest offsite backup is %.1f h old (limit 26 h)" % age
    return "PASS", "newest backup %s offsite with matching checksums, backup %.1f h old" % (d.get("newest_set"), age)


def composite_schema_version(ctx):
    """Version line of db/schema.rb in the deployed release (or the checkout when none is deployed)."""
    target, _ = release_dir(ctx)
    for p in ([target / "db" / "schema.rb"] if target else []) + [LP.parents[1] / "db" / "schema.rb"]:
        try:
            m = re.search(r"define\(version: ([0-9_]+)\)", p.read_text())
            if m:
                return m.group(1).replace("_", ""), p
        except OSError:
            pass
    return None, None


def check_schema(ctx):
    target, rel = release_dir(ctx)
    if target is None:
        return "BLOCKED", "no release deployed, so there is no schema to compare"
    base_ver = None
    if rel.get("base"):
        rc, out, _ = run(["git", "-C", str(LP.parents[1]), "show", rel["base"] + ":db/schema.rb"])
        m = re.search(r"define\(version: ([0-9_]+)\)", out) if rc == 0 else None
        base_ver = m.group(1).replace("_", "") if m else None
    ver, _ = composite_schema_version(ctx)
    schema_flag = (rel.get("schema_identical_to_base") or {}).get("paths", {})
    if not ver or (base_ver and ver != base_ver) or not schema_flag or not all(schema_flag.values()):
        return "FAIL", "release schema version %s vs base %s; RELEASE schema flags %s" % (ver, base_ver, schema_flag)
    if ctx.results["cluster"][0] != "PASS":
        return "BLOCKED", "release schema is the base's (%s); local database not readable yet to compare" % ver
    rc, out, why = psql(ctx, "SELECT max(version) FROM public.schema_migrations")
    if rc != 0:
        return "FAIL", "cannot read local schema_migrations: %s" % why
    if out != ver:
        return "FAIL", "local database at %s but the release schema is %s" % (out, ver)
    return "PASS", "release = base schema %s = local database%s" % (ver, "" if not ctx.neon_read else "; Neon compared by neon_sync.py")


def check_slot(ctx):
    if ctx.results["cluster"][0] != "PASS":
        return "BLOCKED", "local cluster not up"
    rc, out, why = psql(ctx, "SELECT slot_name||'|'||active||'|'||coalesce(wal_status,'')||'|'||coalesce(confirmed_flush_lsn::text,'') "
                              "FROM pg_replication_slots WHERE slot_name = '%s'" % SLOT)
    if rc != 0:
        return "FAIL", "cannot query slots: %s" % why
    if not out:
        return "BLOCKED", "slot %s not created yet (created by neon_sync.py setup inside the write freeze, after the data copy plan)" % SLOT
    _, active, wal, lsn = (out.split("|") + ["", "", "", ""])[:4]
    if wal not in ("reserved", "extended"):
        return "FAIL", "slot %s wal_status=%s (lost or unreserved)" % (SLOT, wal)
    return "PASS", "slot %s present, wal_status=%s, confirmed_flush_lsn=%s" % (SLOT, wal, lsn)


def check_tunnel(ctx):
    notes = []
    cred_local = (ctx.base / "secrets" / "cloudflared" / "config.yml").exists()
    cred_home = list((Path.home() / ".cloudflared").glob("*.json"))
    if ctx.offline:
        return "BLOCKED", OFFLINE
    rc, out, err = run(["cloudflared", "tunnel", "list", "--output", "json"], timeout=30)
    if rc != 0:
        return "BLOCKED", "cloudflared tunnel list failed (cloudflared tunnel login?): %s" % err[-80:]
    try:
        tunnels = [t for t in json.loads(out or "[]") if t.get("name") == "billie-prod-local" and str(t.get("deleted_at") or "0001").startswith("0001")]
    except ValueError:
        return "FAIL", "unparseable tunnel list"
    if not tunnels:
        return "FAIL", "tunnel billie-prod-local does not exist"
    conns = len(tunnels[0].get("connections") or [])
    rc, out, _ = run(["gcloud", "secrets", "describe", "billie-prod-tunnel-credentials", "--project=" + PROJECT, "--format=value(name)"], timeout=30)
    gsm = rc == 0 and bool(out)
    if not gsm:
        return "FAIL", "Secret Manager billie-prod-tunnel-credentials missing or unreadable"
    if not cred_local:
        return "BLOCKED", "tunnel exists (%d active connection(s)), credentials in Secret Manager; $BASE/secrets/cloudflared/config.yml not written yet (configure/install)" % conns
    return "PASS", "tunnel billie-prod-local exists, %d connection(s), local config.yml present, credentials in Secret Manager" % conns


def http_get(url, headers=None, timeout=15):
    try:
        req = urllib.request.Request(url, headers=dict({"User-Agent": "billie-readiness"}, **(headers or {})))
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers)
    except Exception as e:  # noqa: BLE001
        return None, {"error": type(e).__name__}


def check_coordinator(ctx):
    if ctx.offline:
        return "BLOCKED", OFFLINE
    st, h = http_get("https://api.billieweather.com/up")
    if st != 200:
        return "FAIL", "public https://api.billieweather.com/up -> %s" % (st or h.get("error"))
    platform = "cloud-run" if any(k.lower() == "x-cloud-trace-context" for k in h) else "unknown"
    cs, _ = http_get("https://api.billieweather.com/__billie/edge/v1/status")
    if cs == 404:
        return "BLOCKED", "Worker answers (/up 200 via %s) but runs in legacy mode: coordinator control API 404 (Durable Object/primary origins not deployed)" % platform
    if cs == 401:
        return "PASS", "Worker answers, control API present (401 without signature), /up 200 via %s" % platform
    return "FAIL", "unexpected control API status %s" % cs


def check_scheduler(ctx):
    if ctx.offline:
        return "BLOCKED", OFFLINE
    rc, out, err = run(["gcloud", "scheduler", "jobs", "list", "--project=" + PROJECT, "--location=us-east4", "--format=json"], timeout=40)
    if rc != 0:
        return "BLOCKED", "gcloud scheduler list failed (gcloud auth login?): %s" % err[-80:]
    jobs = json.loads(out or "[]")
    states = {j["name"].rsplit("/", 1)[-1]: j.get("state") for j in jobs}
    running = sorted(k for k, v in states.items() if v != "PAUSED")
    paused = sorted(k for k, v in states.items() if v == "PAUSED")
    if ctx.phase == "post":
        if running:
            return "FAIL", "local Production owns the jobs but still ENABLED in Cloud Scheduler (double execution): %s" % ", ".join(running)
        return "PASS", "%d job(s), all PAUSED: %s" % (len(states), ", ".join(paused))
    # pre-cutover: Cloud Run is still Production, so its live schedules are expected to run; owner decision 8 keeps the paused ones paused.
    return "PASS", "pre-cutover: ENABLED (Cloud Run still owns them; cutover step 'pause scheduler' pauses them): %s; PAUSED (stay paused): %s" % (
        ", ".join(running) or "none", ", ".join(paused) or "none")


def check_fence(ctx):
    if not ctx.neon_read:
        return "BLOCKED", "not evaluated: Neon is not contacted unless --neon-read (read-only SELECT via BILLIE_SYNC_TARGET_URL)"
    url = os.environ.get("BILLIE_SYNC_TARGET_URL")
    if not url or not ctx.pgbin():
        return "BLOCKED", "BILLIE_SYNC_TARGET_URL (Neon direct, read-only use) not in the environment"
    env = dict(os.environ, PGCONNECT_TIMEOUT="10", PGOPTIONS="-c default_transaction_read_only=on")
    rc, out, err = run([ctx.pgbin() + "/psql", "-X", "-At", url, "-c",
                        "SELECT epoch||'|'||writer FROM billie_release.write_fence WHERE id = 1"], timeout=30, env=env)
    if rc != 0:
        return "FAIL", "write_fence not readable on Neon (apply sync/fence.sql as the owner role): %s" % err.splitlines()[-1][:80] if err else "unreadable"
    return "PASS", "billie_release.write_fence present, epoch|writer = %s" % out


CHECKS = [
    ("privileged", "privileged setup (_billieprod/_billiepg, /Library/BillieWeather, LaunchDaemons, sudoers)", check_privileged),
    ("cluster", "local PostgreSQL 18 on 127.0.0.1:5433 with production marker", check_cluster),
    ("release", "composite release deployed", check_release),
    ("secrets", "secrets configured (names only)", check_secrets),
    ("public_env", "non-secret production config for the Mac (production-public.env)", check_public_env),
    ("backups", "backups verified (last restore-verified run < 26 h)", check_backups),
    ("offsite", "newest verified backup offsite (gs bucket, < 26 h)", check_offsite),
    ("schema", "schema compat (release = base schema = local DB)", check_schema),
    ("slot", "Neon sync replication slot on local primary", check_slot),
    ("tunnel", "tunnel billie-prod-local and credentials", check_tunnel),
    ("coordinator", "edge Worker / coordinator reachable", check_coordinator),
    ("scheduler", "Cloud Scheduler jobs PAUSED", check_scheduler),
    ("fence", "Neon write-fence table billie_release.write_fence", check_fence),
]


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--offline", action="store_true")
    ap.add_argument("--neon-read", action="store_true")
    ap.add_argument("--base", default=os.environ.get("BILLIE_PROD_BASE", DEFAULT_BASE))
    ap.add_argument("--phase", choices=("pre", "post"), default="pre", help="post: after the edge flip, Cloud Scheduler jobs must all be PAUSED")
    ap.add_argument("--release-id", default=None, help="expected release tree id (default: expected_tree of release/overlay.json)")
    a = ap.parse_args(argv)
    rid = a.release_id
    if rid is None:
        try:
            rid = json.loads((LP / "release" / "overlay.json").read_text()).get("expected_tree", "")
        except (OSError, ValueError):
            rid = ""
    ctx = Ctx(Path(a.base), a.offline, a.neon_read, rid, a.phase)
    rows = []
    for key, title, fn in CHECKS:
        try:
            st, detail = fn(ctx)
        except Exception as e:  # noqa: BLE001
            st, detail = "FAIL", "check crashed: %s: %s" % (type(e).__name__, str(e)[:100])
        ctx.results[key] = (st, detail)
        rows.append({"check": key, "title": title, "status": st, "detail": detail})
    counts = {s: sum(1 for r in rows if r["status"] == s) for s in ("PASS", "FAIL", "BLOCKED")}
    code = 1 if counts["FAIL"] else (3 if counts["BLOCKED"] else 0)
    if a.json:
        print(json.dumps({"checked_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                          "release_id": rid, "base": str(ctx.base), "counts": counts, "checks": rows, "ready": code == 0}, indent=2))
    else:
        print("cutover readiness (base %s, release %s)" % (ctx.base, rid[:12] or "any"))
        for r in rows:
            print("[%-7s] %-12s %s" % (r["status"], r["check"], r["detail"]))
        print("PASS %d  FAIL %d  BLOCKED %d  ->  %s" % (counts["PASS"], counts["FAIL"], counts["BLOCKED"],
              "READY" if code == 0 else ("NOT READY (failures)" if code == 1 else "NOT READY (blocked on earlier steps)")))
    return code


if __name__ == "__main__":
    sys.exit(main())
