"""deploy / rollback: release directories with an atomic releases/current symlink.

Deploy runs as the owner. releases/ and runtime/ are owner-owned (service read-only); the switchable symlink is
releases/current (renamed atomically inside releases/); deploy state is control/deploy.json (owner-only, 0700), so no
service account can steer a rollback. Release ids are validated as 40-hex directories directly inside releases/."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from . import common as c
from . import schema_compat, services

KEEP_RELEASES = 3


SHA_RE = re.compile(r"[0-9a-f]{40}")


def _state_path() -> Path: return c.control_dir() / "deploy.json"


def ensure_control_dir() -> Path:
    """Owner-only directory for deploy state (and the migrator credentials). Refuses one owned by someone else."""
    d = c.control_dir()
    d.mkdir(mode=0o700, parents=True, exist_ok=True)
    st = os.lstat(str(d))
    if not os.path.isdir(str(d)) or os.path.islink(str(d)) or st.st_uid != os.getuid():
        raise SystemExit("%s must be a directory owned by the deploying user" % d)
    os.chmod(str(d), 0o700)
    return d


def valid_release(sha) -> Path:
    """releases/<sha> for a 40-hex id whose resolved path is a real directory directly inside releases/, else None."""
    if not isinstance(sha, str) or not SHA_RE.fullmatch(sha):
        return None
    rd = c.releases_dir()
    p = rd / sha
    try:
        if p.is_symlink() or not p.is_dir() or p.resolve().parent != rd.resolve():
            return None
        rel = json.loads((p / "RELEASE").read_text())
    except (OSError, ValueError):
        return None
    return p if rel.get("sha") == sha else None


def load_state() -> dict:
    empty = {"current": None, "previous": None, "history": []}
    try:
        st = json.loads(_state_path().read_text())
    except (OSError, ValueError):
        return empty
    if not isinstance(st, dict):
        return empty
    for k in ("current", "previous"):
        if st.get(k) is not None and not (isinstance(st[k], str) and SHA_RE.fullmatch(st[k])):
            st[k] = None
    st["history"] = [h for h in st.get("history") or [] if isinstance(h, str) and SHA_RE.fullmatch(h)]
    return st


def save_state(st: dict) -> None:
    ensure_control_dir()
    p = _state_path()
    tmp = p.with_name(".deploy.json.%d" % os.getpid())
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(json.dumps(st, indent=2, sort_keys=True))
    os.replace(str(tmp), str(p))


def resolve_sha(ref: str) -> str:
    r = c.run(["git", "-C", str(c.REPO_ROOT), "rev-parse", "--verify", ref + "^{commit}"])
    sha = (r.stdout or "").strip()
    if r.returncode != 0 or not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise SystemExit("cannot resolve %r to a commit in %s" % (ref, c.REPO_ROOT))
    return sha


def _swap_current(target: Path) -> None:
    """Atomically point releases/current at target (rename within releases/, which the owner owns)."""
    rd = c.releases_dir()
    if target.resolve().parent != rd.resolve():
        raise SystemExit("refusing to switch to %s: not inside %s" % (target, rd))
    cur = c.current_link()
    if cur.exists() and not cur.is_symlink():
        raise SystemExit("%s exists and is not a symlink; refusing to replace" % cur)
    tmp = rd / (".current.new.%d" % os.getpid())
    if tmp.is_symlink() or tmp.exists():
        tmp.unlink()
    os.symlink(target.name, str(tmp))   # relative: releases/current -> <sha>
    os.replace(str(tmp), str(cur))      # atomic rename over the old symlink
    _ensure_compat_link()


def _ensure_compat_link() -> None:
    """$BASE/current -> releases/current. In launchd mode privileged-setup.sh creates it (root-owned $BASE);
    in a scratch base the owner creates it. An old-style symlink straight at a release is replaced."""
    compat = c.base() / "current"
    want = "releases/current"
    try:
        if compat.is_symlink() and os.readlink(str(compat)) == want:
            return
        if compat.exists() and not compat.is_symlink():
            return
        if not os.access(str(c.base()), os.W_OK):
            return
        tmp = c.base() / (".current.compat.%d" % os.getpid())
        if tmp.is_symlink():
            tmp.unlink()
        os.symlink(want, str(tmp))
        os.replace(str(tmp), str(compat))
    except OSError:
        pass


# ---------------------------------------------------------------- schema gate (owner decision D5)
def migrator_env():
    """(database URL, PGPASSFILE) of the owner-side migrator; the password never appears in the URL."""
    port = os.environ.get("BILLIE_PROD_PG_PORT", "5433")
    db = os.environ.get("BILLIE_PROD_DB_NAME", "billie_production")
    pgpass = c.migrator_pgpass() if hasattr(c, "migrator_pgpass") else c.base() / "state" / "pgpass"
    return "postgresql://billie_migrator@127.0.0.1:%s/%s" % (port, db), str(pgpass)


def schema_cli(args, standby=False, timeout=120):
    """Run schema_compat.py with the deployed identity venv python (psycopg 3). Returns (rc, json or None).
    rc 4 with no JSON means the check could not run (no venv, no database): unverifiable."""
    py = c.base() / "runtime" / "identity-venv" / "bin" / "python"
    if not py.exists():
        return 4, None
    url, pgpass = migrator_env()
    env = dict(os.environ, BILLIE_SCHEMA_LOCAL_URL=url, PGPASSFILE=pgpass, PGCONNECT_TIMEOUT="10")
    if not standby:
        env.pop("BILLIE_SYNC_TARGET_URL", None)
        env.pop("BILLIE_SCHEMA_STANDBY_URL", None)
    try:
        r = subprocess.run([str(py), "-I", str(Path(schema_compat.__file__))] + list(args), env=env, stdout=subprocess.PIPE,
                           stderr=subprocess.DEVNULL, universal_newlines=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired):
        return 4, None
    try:
        return r.returncode, json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        return 4, None


def _expected(ref, release_dir=None):
    """Expected schema of a release: its own directory when that has migrations (what actually deploys, also for a
    composed release whose id is not a commit), else the commit."""
    d = release_dir if release_dir is not None else c.base() / "releases" / ref
    from_dir = schema_compat.expected_from_dir(d) if d.is_dir() and not d.is_symlink() else None
    if from_dir and from_dir["complete"]:
        return from_dir
    from_git = schema_compat.expected_from_git(ref)      # a partial archive (--archive-path) carries no migrations
    return from_git if from_git["complete"] or from_dir is None else from_dir


def schema_gate(ctx, sha, current, release_dir=None):
    """Refuse to switch to a release whose migrations the local database does not have. Deploy never runs migrations
    (`upgrade` does), so the new code would start against a schema it does not expect. Returns the gate record.
    Unverifiable (no database or venv yet) is refused only when the release brings migrations the current one lacks."""
    exp = _expected(sha, release_dir)
    if not exp["complete"]:
        raise SystemExit("schema gate: cannot read the migrations of %s (%s); refusing to switch" % (sha[:12], "; ".join(exp["problems"])))
    rec = {"expected_rails_max": exp["rails"]["max"], "expected_identity_max": exp["identity"]["max"], "status": "unverified"}
    rc, got = schema_cli(["snapshot", "--versions"])
    applied = (got or {}).get("versions") if rc in (0, 4) and isinstance(got, dict) else None
    if applied and applied.get("rails") and applied.get("identity"):
        missing = {"rails": sorted(set(exp["versions"]["rails"]) - set(applied["rails"])),
                   "identity": sorted(set(exp["versions"]["identity"]) - set(applied["identity"]))}
        if missing["rails"] or missing["identity"]:
            raise SystemExit("schema gate: %s expects %d Rails and %d Identity migrations the local database lacks (%s); run "
                             "`billie-production upgrade --sha %s` (it migrates local and the standby together)" % (
                                 sha[:12], len(missing["rails"]), len(missing["identity"]),
                                 ", ".join((missing["rails"] + missing["identity"])[:3]), sha))
        rec["status"] = "applied"
        return rec
    new = None
    if current and current != sha:
        old = _expected(current)
        if old["complete"]:
            new = (set(exp["versions"]["rails"]) - set(old["versions"]["rails"])) | (set(exp["versions"]["identity"]) - set(old["versions"]["identity"]))
    if new:
        raise SystemExit("schema gate: %s brings %d new migrations and the local database cannot be read to confirm they are applied; "
                         "refusing to switch (unverifiable is not compatible)" % (sha[:12], len(new)))
    ctx.say("   schema gate: database not readable; release adds no migrations over the current one, continuing (unverified)")
    return rec


def _step(ctx, st_steps, name, fn):
    ctx.say("== %s" % name)
    ctx.log("deploy-step", step=name)
    if ctx.dry_run:
        st_steps.append({"step": name, "status": "planned"})
        return
    fn()
    st_steps.append({"step": name, "status": "done"})


def _ruby_env(release: Path) -> dict:
    rt = c.base() / "runtime"
    pgbin = c.pg_bin_dir()
    return {"PATH": "%s/ruby/bin:%s" % (rt, os.environ.get("PATH", "")), "BUNDLE_PATH": str(rt / "bundle"),
            "BUNDLE_GEMFILE": str(release / "Gemfile"), "BUNDLE_WITHOUT": "development:test",
            "BUNDLE_DEPLOYMENT": "true", "BUNDLE_BUILD__PG": "--with-pg-config=%s/pg_config" % pgbin if pgbin else "",
            "GEM_HOME": "", "GEM_PATH": ""}


def _install_ruby(ctx):
    rt = c.base() / "runtime"
    dst = rt / "ruby"
    rv = c.ruby_version()
    mise = c.mise_bin()
    if (dst / "bin" / "ruby").exists() and c.out([str(dst / "bin" / "ruby"), "-e", "print RUBY_VERSION"]) == rv:
        return
    src = c.out([mise, "where", "ruby@" + rv]) if mise else ""
    if not src:
        raise SystemExit("ruby %s not installed (mise install ruby@%s)" % (rv, rv))
    # The service user cannot read the owner's home, so the interpreter is copied into the runtime directory.
    tmp = rt / "ruby.partial"
    shutil.rmtree(str(tmp), ignore_errors=True)
    subprocess.run(["rsync", "-a", src.rstrip("/") + "/", str(tmp) + "/"], check=True)
    got = c.out([str(tmp / "bin" / "ruby"), "-e", "print RUBY_VERSION"])
    if got != rv:
        raise SystemExit("copied ruby does not run (%r); keep ruby under mise and set BILLIE_PROD_RUBY_BIN" % got)
    shutil.rmtree(str(dst), ignore_errors=True)
    os.rename(str(tmp), str(dst))


def _deps(ctx, release: Path, skip_assets: bool):
    rt = c.base() / "runtime"
    rt.mkdir(parents=True, exist_ok=True)
    _install_ruby(ctx)
    env = _ruby_env(release)
    r = c.run([str(rt / "ruby/bin/bundle"), "install", "--jobs", "3"], ctx, env=env, cwd=str(release), capture=False)
    if r.returncode != 0:
        raise SystemExit("bundle install failed")
    uv = shutil.which("uv")
    if not uv:
        raise SystemExit("uv not found (brew install uv)")
    ienv = {"UV_PYTHON_INSTALL_DIR": str(rt / "python"), "UV_PROJECT_ENVIRONMENT": str(rt / "identity-venv")}
    r = c.run([uv, "sync", "--frozen", "--no-dev", "--no-editable", "--python", "3.13"], ctx, env=ienv,
              cwd=str(release / "services" / "identity-api"), capture=False)
    if r.returncode != 0:
        raise SystemExit("identity venv sync failed")
    if not skip_assets:
        mise = c.mise_bin()
        if not mise:
            raise SystemExit("mise (node) needed for assets; use --skip-assets only if precompiled")
        node_env = dict(env, DATABASE_URL="postgresql://127.0.0.1:1/billie_asset_build", BILLIE_ASSET_BUILD="1",
                        SECRET_KEY_BASE_DUMMY="1", SPROCKETS_NO_EXPORT_CONCURRENT="1", RAILS_ENV="production")
        for cmd in (["yarn", "install", "--immutable"], [str(rt / "ruby/bin/bundle"), "exec", "rails", "assets:precompile"]):
            r = c.run([mise, "exec", "node@24", "--"] + cmd, ctx, env=node_env, cwd=str(release), capture=False)
            if r.returncode != 0:
                raise SystemExit("asset build failed: " + " ".join(cmd))


def prepared_release(path) -> dict:
    """RELEASE of a directory prepared by ops/local-production/release/compose.py (id = git tree id, 40-hex). The
    directory is copied verbatim; nothing is resolved against the repository, so the id need not be a commit."""
    d = Path(path).resolve()
    try:
        meta = json.loads((d / "RELEASE").read_text())
    except (OSError, ValueError):
        raise SystemExit("%s has no readable RELEASE file" % d)
    if not (isinstance(meta, dict) and isinstance(meta.get("sha"), str) and SHA_RE.fullmatch(meta["sha"])):
        raise SystemExit("%s/RELEASE must carry a 40-hex sha" % d)
    if d.name != meta["sha"]:
        raise SystemExit("directory name %s must equal RELEASE sha %s" % (d.name, meta["sha"]))
    return meta


RUNTIME_WRITABLE = ("log", "tmp", "tmp/pids", "tmp/cache", "tmp/sockets")


def _service_gid():
    try:
        import grp
        return grp.getgrnam(c.SERVICE_USER).gr_gid
    except (ImportError, KeyError):
        return None


def _group_writable(path: str, gid) -> None:
    if os.path.islink(path):
        return
    if gid is not None:
        os.chown(path, -1, gid)
    m = os.stat(path).st_mode
    if os.path.isdir(path):
        os.chmod(path, m | 0o2070)  # g+rwx, setgid: new files inherit the group
    else:
        os.chmod(path, m | 0o060 | (0o010 if m & 0o100 else 0))  # g+rw, g+x where the owner can execute


def prepare_runtime_dirs(rel: Path, gid="auto") -> None:
    """Make the release's writable directories usable by the service account (Rails runs as _billieprod, the release is
    owned by the deploying owner): group = service group, g+rwX, setgid on directories. gid "auto" looks the group up
    (a scratch base without the account skips the chgrp but keeps the mode logic; tests pass their own gid)."""
    gid = _service_gid() if gid == "auto" else gid
    for name in RUNTIME_WRITABLE:
        (rel / name).mkdir(parents=True, exist_ok=True)
    for name in ("log", "tmp"):
        _group_writable(str(rel / name), gid)
        for root, dirs, files in os.walk(str(rel / name)):
            for n in dirs + files:
                _group_writable(os.path.join(root, n), gid)


def deploy(ctx, args) -> int:
    from_dir = getattr(args, "from_dir", None)
    prepared = prepared_release(from_dir) if from_dir else None
    sha = prepared["sha"] if prepared else resolve_sha(args.sha or "HEAD")
    base = c.base()
    rel = base / "releases" / sha
    steps = []
    st = load_state()
    ctx.say("deploy %s -> %s (%s)" % (sha[:12], base, "dry-run" if ctx.dry_run else "apply"))
    if not ctx.dry_run:
        for d in ("releases", "runtime"):
            (base / d).mkdir(parents=True, exist_ok=True)
        ensure_control_dir()

    def archive():
        if rel.exists():
            return
        part = base / "releases" / (sha + ".partial")
        shutil.rmtree(str(part), ignore_errors=True)
        if prepared:
            shutil.copytree(str(Path(from_dir).resolve()), str(part), symlinks=True)
            (part / "RELEASE").write_text(json.dumps(dict(prepared, deployed_at=c.now_iso()), indent=2, sort_keys=True) + "\n")
            subprocess.run(["chmod", "-R", "u+rwX,g+rX,o-rwx", str(part)], check=True)
            os.rename(str(part), str(rel))
            return
        part.mkdir(parents=True)
        cmd = ["git", "-C", str(c.REPO_ROOT), "archive", sha] + (args.archive_path or [])
        g = subprocess.Popen(cmd, stdout=subprocess.PIPE)
        t = subprocess.run(["tar", "-x", "-C", str(part)], stdin=g.stdout)
        g.stdout.close()
        if g.wait() != 0 or t.returncode != 0:
            shutil.rmtree(str(part), ignore_errors=True)
            raise SystemExit("git archive failed")
        (part / "RELEASE").write_text(json.dumps({"sha": sha, "deployed_at": c.now_iso()}) + "\n")
        subprocess.run(["chmod", "-R", "u+rwX,g+rX,o-rwx", str(part)], check=True)
        os.rename(str(part), str(rel))

    _step(ctx, steps, ("copy prepared release into releases/" if prepared else "archive commit into releases/") + sha[:12], archive)
    if not args.skip_deps:
        _step(ctx, steps, "install ruby, gems, identity venv" + ("" if args.skip_assets else ", assets"),
              lambda: _deps(ctx, rel, args.skip_assets))
    else:
        ctx.say("== dependencies skipped (--skip-deps)")

    _step(ctx, steps, "release log/ and tmp/ writable by the service group", lambda: prepare_runtime_dirs(rel))

    gate = {}

    def schema_step():
        gate.update(schema_gate(ctx, sha, st.get("current"), rel))
        ctx.say("   schema gate: %s (expects rails %s, identity %s)" % (gate["status"], gate["expected_rails_max"], gate["expected_identity_max"]))

    _step(ctx, steps, "schema gate: the release's migrations are applied locally (no migrations run here)", schema_step)

    def switch():
        prev = st.get("current")
        _swap_current(rel)
        if prev != sha:
            st["previous"] = prev
        st["current"] = sha
        st["history"] = ([h for h in st.get("history", []) if h != sha] + [sha])[-20:]
        st["deployed_at"] = c.now_iso()
        st["schema_gate"] = dict(gate)
        save_state(st)

    _step(ctx, steps, "atomic switch of current -> " + sha[:12] + " (previous kept for rollback)", switch)

    def prune():
        keep = {st.get("current"), st.get("previous"), "current"}
        order = [h for h in reversed(st.get("history", []))]
        for h in order[:KEEP_RELEASES]:
            keep.add(h)
        rd = base / "releases"
        for d in rd.iterdir():
            if not d.is_symlink() and d.is_dir() and d.name not in keep and SHA_RE.fullmatch(d.name):
                shutil.rmtree(str(d), ignore_errors=True)
                ctx.log("release-pruned", release=d.name)

    _step(ctx, steps, "prune old releases (keep %d, current and previous always)" % KEEP_RELEASES, prune)
    if args.restart:
        ctx.say("== restart services")
        services.restart(ctx, argparse_ns(services=None))
    ctx.emit({"sha": sha, "dry_run": ctx.dry_run, "steps": steps})
    ctx.log("deploy", sha=sha)
    return 0


class argparse_ns:
    def __init__(self, **kw): self.__dict__.update(kw)


def rollback(ctx, args) -> int:
    st = load_state()
    prev, cur = st.get("previous"), st.get("current")
    target = valid_release(prev)
    if target is None:
        ctx.say("no valid previous release to roll back to (need a 40-hex id with releases/<id>/RELEASE)")
        return 1
    ctx.say("rollback %s -> %s" % ((cur or "?")[:12], prev[:12]))
    if ctx.dry_run:
        return 0
    _swap_current(target)
    st["current"], st["previous"] = prev, cur
    st["rolled_back_at"] = c.now_iso()
    save_state(st)
    ctx.log("rollback", to=prev, frm=cur)
    if args.restart:
        services.restart(ctx, argparse_ns(services=None))
    ctx.emit({"current": prev, "previous": cur})
    return 0
