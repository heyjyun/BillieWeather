"""Schema identity and standby compatibility (owner decision D5). Standalone: stdlib only at import time.

A database's schema identity is three things:
  rails        every version in public.schema_migrations (count, max, sha256 of the sorted list)
  identity     every version in identity.schema_migrations (the Identity API's SQL migration names)
  fingerprint  neon_sync.fingerprint(): sha256 of (table, column, type) over the replicated schemas
               (public, identity, billie_release; the standby-only write fence and billie_standby are excluded)
The `id` is a short digest of those three. A deployable image carries only its migrations, so its expected identity is
the two version lists (`expected_from_git`, or the same digests read from GET /up/schema and GET /health).

Rule (deliberately conservative): two schemas are compatible only when they are EQUAL. A standby that is behind, ahead
or diverged is never compatible, and anything that cannot be read or compared is `unverifiable`, which is also not
compatible. The relation is still classified (`standby-behind`, `standby-ahead`, `diverged`) so a human or the upgrade
plan can see why. There is no "tolerated additive difference" mode: neon_sync refuses to apply to a standby whose
fingerprint differs anyway (exit 4), so a lagging standby cannot be both compatible and in sync.

Used by deploy, upgrade, the agent heartbeat, failback and the CLI at the bottom (needs psycopg 3: run it with the
identity venv python):
  schema_compat.py snapshot [--versions]  local identity (env BILLIE_SCHEMA_LOCAL_URL or BILLIE_SYNC_SOURCE_URL)
  schema_compat.py compare [--expected-sha S [--identity-sha S2]]
                                          local vs standby (BILLIE_SCHEMA_STANDBY_URL or BILLIE_SYNC_TARGET_URL) and,
                                          with --expected-sha, vs the migrations at that commit
  schema_compat.py expected --sha S       the expected identity of an image built from commit S
  schema_compat.py record-cloud --rails-image-commit A --identity-image-commit B [--state-dir D]
                                          write state/standby-release.json after the owner deployed Cloud Run
Exit codes: 0 compatible, 3 incompatible, 4 unverifiable. URLs are never printed.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

SCHEMA_ID_VERSION = 1
LP_DIR = Path(__file__).resolve().parents[2]            # ops/local-production
REPO_ROOT = LP_DIR.parents[1]
RAILS_MIGRATIONS = "db/migrate"
IDENTITY_MIGRATIONS = "services/identity-api/identity_api/migrations"
RAILS_FILE = re.compile(r"(\d+)_[_a-z0-9]*\.?[_a-z0-9]*\.rb\Z")   # Rails MigrationFilenameRegexp; engine copies are name.engine.rb


# ---------------------------------------------------------------- version lists
def digest(versions) -> str:
    return hashlib.sha256("\n".join(sorted(str(v) for v in versions)).encode()).hexdigest()


def summarize(versions) -> dict:
    vs = sorted(str(v) for v in versions)
    return {"count": len(vs), "max": vs[-1] if vs else None, "digest": digest(vs)}


def _short(*parts) -> str:
    return hashlib.sha256("|".join(str(p) for p in parts).encode()).hexdigest()[:16]


# ---------------------------------------------------------------- reading a database (psycopg-like connection)
def load_neon_sync(sync_dir=None):
    """neon_sync.py by path (it is a script, not a package). Needs psycopg, imported by neon_sync itself."""
    path = Path(sync_dir or LP_DIR / "sync") / "neon_sync.py"
    spec = importlib.util.spec_from_file_location("neon_sync_schema_compat", str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _versions(conn, table):
    if conn.execute("SELECT to_regclass(%s)", (table,)).fetchone()[0] is None:
        return None
    return [str(r[0]) for r in conn.execute("SELECT version FROM " + table).fetchall()]


def snapshot(conn, ns=None, with_versions=False) -> dict:
    """Schema identity of the database behind `conn`. Never raises for a missing table; `complete` says whether every
    part could be read, `problems` why not. `ns` is the neon_sync module (loaded on demand)."""
    problems = []
    out = {"v": SCHEMA_ID_VERSION, "rails": None, "identity": None, "fingerprint": None, "tables": None}
    vers = {}
    for key, table in (("rails", "public.schema_migrations"), ("identity", "identity.schema_migrations")):
        try:
            got = _versions(conn, table)
        except Exception as e:
            got = None
            problems.append("%s unreadable (%s)" % (table, type(e).__name__))
        else:
            if got is None:
                problems.append("%s missing" % table)
            elif not got:
                problems.append("%s is empty" % table)
                got = None
        if got is not None:
            out[key] = summarize(got)
            vers[key] = got
    try:
        ns = ns or load_neon_sync()
        fp, tables = ns.fingerprint(conn)
        out["fingerprint"], out["tables"] = fp, len(tables)
        if not tables:
            problems.append("no replicated tables")
            out["fingerprint"] = None
    except Exception as e:
        problems.append("fingerprint unavailable (%s)" % type(e).__name__)
    out["problems"] = problems
    out["complete"] = not problems
    out["id"] = _short(out["rails"]["digest"], out["identity"]["digest"], out["fingerprint"]) if out["complete"] else None
    if with_versions:
        out["versions"] = vers
    return out


def brief(snap) -> dict:
    """The compact form for the heartbeat and logs: no version lists, no secrets."""
    if not snap:
        return {"id": None, "complete": False}
    f = lambda k: (snap.get(k) or {})
    return {"id": snap.get("id"), "complete": bool(snap.get("complete")), "rails_max": f("rails").get("max"),
            "rails_count": f("rails").get("count"), "rails_digest": f("rails").get("digest"),
            "identity_max": f("identity").get("max"), "identity_count": f("identity").get("count"),
            "identity_digest": f("identity").get("digest"), "fingerprint": snap.get("fingerprint"),
            "problems": list(snap.get("problems") or [])[:4]}


# ---------------------------------------------------------------- what an image expects
def _git(repo, *args):
    p = subprocess.run(["git", "-C", str(repo or REPO_ROOT)] + list(args), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                       universal_newlines=True)
    return p.stdout if p.returncode == 0 else None


def migration_versions_at(sha, repo=None):
    """(rails versions, identity migration names) of the migrations at commit `sha`, or (None, None) if unreadable."""
    r = _git(repo, "ls-tree", "-r", "--name-only", sha, "--", RAILS_MIGRATIONS, IDENTITY_MIGRATIONS)
    if r is None:
        return None, None
    rails, ident = [], []
    for path in r.splitlines():
        name = path.rsplit("/", 1)[-1]
        if path.startswith(RAILS_MIGRATIONS + "/"):
            m = RAILS_FILE.fullmatch(name)
            if m:
                rails.append(m.group(1))
        elif path.startswith(IDENTITY_MIGRATIONS + "/") and name.endswith(".sql"):
            ident.append(name[:-4])
    return rails, ident


def migration_versions_in_dir(root):
    root = Path(root)
    rails = [m.group(1) for p in (root / RAILS_MIGRATIONS).glob("*.rb") for m in [RAILS_FILE.fullmatch(p.name)] if m]
    ident = [p.name[:-4] for p in (root / IDENTITY_MIGRATIONS).glob("*.sql")]
    return rails, ident


def expected_from_versions(rails, ident, source) -> dict:
    out = {"v": SCHEMA_ID_VERSION, "source": source, "rails": None, "identity": None, "fingerprint": None, "problems": []}
    if rails:
        out["rails"] = summarize(rails)
    else:
        out["problems"].append("no Rails migrations found (%s)" % source)
    if ident:
        out["identity"] = summarize(ident)
    else:
        out["problems"].append("no Identity migrations found (%s)" % source)
    out["complete"] = not out["problems"]
    out["versions"] = {"rails": sorted(rails or []), "identity": sorted(ident or [])}
    return out


def expected_from_dir(root) -> dict:
    """The schema a prepared release directory (releases/<id>) expects, read from its own migration files."""
    rails, ident = migration_versions_in_dir(root)
    return expected_from_versions(rails, ident, "dir:%s" % Path(root).name[:12])


def expected_from_git(sha, repo=None, identity_sha=None) -> dict:
    """The schema a Cloud Run image built from `sha` expects (Identity may come from a different commit)."""
    rails, _ = migration_versions_at(sha, repo)
    _, ident = migration_versions_at(identity_sha or sha, repo)
    exp = expected_from_versions(rails, ident, "git:%s" % str(sha)[:12])
    if rails is None or ident is None:
        exp["problems"].append("cannot read migrations at %s" % str(sha)[:12])
        exp["complete"] = False
    return exp


def _fetch_json(url, timeout=8.0):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(urllib.request.Request(url, headers={"accept": "application/json"}), timeout=timeout) as r:
        return json.loads(r.read(65536).decode())


def expected_from_urls(rails_base=None, identity_base=None, fetch=_fetch_json) -> dict:
    """What a RUNNING deployment says it expects: GET <rails>/up/schema and GET <identity>/health (digests only)."""
    out = {"v": SCHEMA_ID_VERSION, "source": "url", "rails": None, "identity": None, "fingerprint": None, "problems": []}
    for key, base, path, pick in (("rails", rails_base, "/up/schema", lambda b: b.get("rails")),
                                  ("identity", identity_base, "/health", lambda b: b.get("schema"))):
        if not base:
            out["problems"].append("%s url not given" % key)
            continue
        try:
            s = pick(fetch(base.rstrip("/") + path))
            if not isinstance(s, dict) or not s.get("digest") or not isinstance(s.get("count"), int):
                raise ValueError("no schema field")
            out[key] = {"count": s["count"], "max": s.get("max"), "digest": s["digest"]}
        except Exception as e:
            out["problems"].append("%s schema endpoint unreadable (%s)" % (key, type(e).__name__))
    out["complete"] = not out["problems"]
    return out


# ---------------------------------------------------------------- comparison
def _relation(a_versions, b_versions):
    a, b = set(a_versions), set(b_versions)
    if a == b:
        return "equal"
    if b < a:
        return "behind"          # b lacks migrations a has
    if a < b:
        return "ahead"
    return "diverged"


def compare(local, other, other_name="standby", fingerprint=True) -> dict:
    """Is `other` (standby or image expectation) compatible with `local`? ok only for equal; never raises.
    relation: equal | standby-behind | standby-ahead | diverged | unverifiable."""
    reasons = []
    for name, s in (("local", local), (other_name, other)):
        if not s or not s.get("complete"):
            why = "; ".join((s or {}).get("problems") or ["no data"])
            reasons.append("%s schema not verifiable: %s" % (name, why))
    if reasons:
        return {"ok": False, "relation": "unverifiable", "reasons": reasons}
    rel = []
    for key in ("rails", "identity"):
        a, b = local[key], other[key]
        if a["digest"] == b["digest"]:
            rel.append("equal")
            continue
        la, lb = (local.get("versions") or {}).get(key), (other.get("versions") or {}).get(key)
        r = _relation(la, lb) if la is not None and lb is not None else None
        if r == "behind":
            rel.append("standby-behind")
            reasons.append("%s migrations: %s lacks %d that local has" % (key, other_name, a["count"] - b["count"]))
        elif r == "ahead":
            rel.append("standby-ahead")
            reasons.append("%s migrations: %s has %d that local lacks" % (key, other_name, b["count"] - a["count"]))
        else:
            rel.append("diverged")
            reasons.append("%s migrations differ (local %s@%s, %s %s@%s)" % (
                key, a["count"], a["max"], other_name, b["count"], b["max"]))
    if fingerprint:
        if other.get("fingerprint") is None or local.get("fingerprint") is None:
            return {"ok": False, "relation": "unverifiable", "reasons": reasons + ["structural fingerprint missing"]}
        if local["fingerprint"] != other["fingerprint"]:
            rel.append("diverged")
            reasons.append("structural fingerprint differs (replicated tables)")
    kinds = set(rel)
    if kinds == {"equal"}:
        relation = "equal"
    elif "diverged" in kinds or len(kinds - {"equal"}) > 1:
        relation = "diverged"
    else:
        relation = (kinds - {"equal"}).pop()
    return {"ok": relation == "equal", "relation": relation, "reasons": reasons}


# ---------------------------------------------------------------- the Cloud Run revision record
def standby_release_record(rails_sha, identity_sha, repo=None) -> dict:
    """Content of state/standby-release.json for Cloud Run images built from these commits. The agent's schema gate
    needs both digests; sync_sched.schema_ok reads schema_migrations_version."""
    exp = expected_from_git(rails_sha, repo, identity_sha)
    if not exp["complete"]:
        raise ValueError("cannot compute the expected schema: " + "; ".join(exp["problems"]))
    return {"v": SCHEMA_ID_VERSION, "rails_image_commit": rails_sha, "identity_image_commit": identity_sha,
            "schema_migrations_version": exp["rails"]["max"], "rails_count": exp["rails"]["count"],
            "rails_digest": exp["rails"]["digest"], "identity_version": exp["identity"]["max"],
            "identity_count": exp["identity"]["count"], "identity_digest": exp["identity"]["digest"]}


def read_standby_release(path):
    try:
        rec = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None
    return rec if isinstance(rec, dict) else None


def expected_from_record(rec) -> dict:
    out = {"v": SCHEMA_ID_VERSION, "source": "standby-release.json", "rails": None, "identity": None, "fingerprint": None,
           "problems": []}
    for key, d, c, m in (("rails", "rails_digest", "rails_count", "schema_migrations_version"),
                         ("identity", "identity_digest", "identity_count", "identity_version")):
        if rec and rec.get(d) and isinstance(rec.get(c), int):
            out[key] = {"count": rec[c], "max": rec.get(m), "digest": rec[d]}
        else:
            out["problems"].append("standby-release.json has no %s digest" % key)
    out["complete"] = not out["problems"]
    return out


def write_standby_release(state_dir, rails_sha, identity_sha, repo=None) -> Path:
    rec = standby_release_record(rails_sha, identity_sha, repo)
    d = Path(state_dir)
    d.mkdir(parents=True, exist_ok=True)
    path = d / "standby-release.json"
    tmp = d / (".standby-release.%d.tmp" % os.getpid())
    tmp.write_text(json.dumps(rec, indent=2, sort_keys=True) + "\n")
    os.replace(str(tmp), str(path))
    return path


# ---------------------------------------------------------------- migrations versus the standby
def gate_migrations(safety, has_migrations, standby_plan) -> list:
    """Refusal reasons for an upgrade that would switch the release (always refused, `--reviewed` does not lift them).
    safety: {"rails": {"verdict"}, "identity": {"verdict"}} (verdicts none | additive | review | unchecked).
    standby_plan: True when the upgrade also applies the same migrations to the Neon standby (--neon)."""
    why = []
    for k, v in safety.items():
        if v.get("verdict") == "unchecked":
            why.append("%s migrations could not be checked (%s): compatibility is unverifiable" % (k, v.get("reason") or "unchecked"))
    if has_migrations and not standby_plan:
        why.append("migrations would change the local schema with no plan to apply the same migrations to the Neon "
                   "standby (add --neon; `ops/release.sh migrate` is a no-op where they are already applied): the standby would diverge")
    return why


def _connect(url_vars):
    for v in url_vars:
        if os.environ.get(v):
            import psycopg
            opts = "-c TimeZone=UTC -c DateStyle=ISO,MDY -c IntervalStyle=postgres -c extra_float_digits=1"
            return psycopg.connect(os.environ[v], options=opts, connect_timeout=20, autocommit=True)
    return None


def main(argv=None) -> int:
    import argparse
    p = argparse.ArgumentParser(prog="schema_compat")
    sub = p.add_subparsers(dest="cmd", required=True)
    sn = sub.add_parser("snapshot")
    sn.add_argument("--versions", action="store_true", help="include the applied version lists")
    c = sub.add_parser("compare")
    c.add_argument("--expected-sha")
    c.add_argument("--identity-sha")
    c.add_argument("--no-standby", action="store_true")
    e = sub.add_parser("expected")
    e.add_argument("--sha", required=True)
    e.add_argument("--identity-sha")
    r = sub.add_parser("record-cloud")
    r.add_argument("--rails-image-commit", required=True)
    r.add_argument("--identity-image-commit", required=True)
    r.add_argument("--state-dir", default=os.path.join(os.environ.get("BILLIE_PROD_BASE", "/Library/BillieWeather/production"), "state"))
    a = p.parse_args(argv)
    local_vars, standby_vars = ("BILLIE_SCHEMA_LOCAL_URL", "BILLIE_SYNC_SOURCE_URL"), ("BILLIE_SCHEMA_STANDBY_URL", "BILLIE_SYNC_TARGET_URL")

    def emit(obj, code):
        print(json.dumps(obj, sort_keys=True))
        return code
    if a.cmd == "expected":
        x = expected_from_git(a.sha, identity_sha=a.identity_sha)
        x.pop("versions", None)
        return emit(x, 0 if x["complete"] else 4)
    if a.cmd == "record-cloud":
        try:
            path = write_standby_release(a.state_dir, a.rails_image_commit, a.identity_image_commit)
        except ValueError as ex:
            return emit({"ok": False, "error": str(ex)}, 4)
        return emit({"ok": True, "path": str(path)}, 0)
    try:
        lc = _connect(local_vars)
    except Exception as ex:
        return emit({"ok": False, "relation": "unverifiable", "reasons": ["local database unreachable (%s)" % type(ex).__name__]}, 4)
    if lc is None:
        return emit({"ok": False, "relation": "unverifiable", "reasons": ["no local database URL in the environment"]}, 4)
    with lc:
        ns = load_neon_sync()
        local = snapshot(lc, ns, with_versions=True)
    if a.cmd == "snapshot":
        out = brief(local)
        if a.versions:
            out["versions"] = local.get("versions", {})
        return emit(out, 0 if local["complete"] else 4)
    results = {"local": brief(local)}
    worst = 0
    if a.expected_sha:
        exp = expected_from_git(a.expected_sha, identity_sha=a.identity_sha)
        results["image"] = compare(local, exp, "image", fingerprint=False)
        worst = max(worst, 0 if results["image"]["ok"] else (4 if results["image"]["relation"] == "unverifiable" else 3))
    if not a.no_standby:
        try:
            sc = _connect(standby_vars)
        except Exception as ex:
            sc, results["standby"] = None, {"ok": False, "relation": "unverifiable", "reasons": ["standby unreachable (%s)" % type(ex).__name__]}
        else:
            if sc is None:
                results["standby"] = {"ok": False, "relation": "unverifiable", "reasons": ["no standby database URL in the environment"]}
        if sc is not None:
            with sc:
                results["standby"] = compare(local, snapshot(sc, ns, with_versions=True), "standby")
        worst = max(worst, 0 if results["standby"]["ok"] else (4 if results["standby"]["relation"] == "unverifiable" else 3))
    results["ok"] = worst == 0
    return emit(results, worst)


if __name__ == "__main__":
    sys.exit(main())
