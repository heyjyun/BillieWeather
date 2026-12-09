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
from . import services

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


def deploy(ctx, args) -> int:
    sha = resolve_sha(args.sha or "HEAD")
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

    _step(ctx, steps, "archive commit into releases/" + sha[:12], archive)
    if not args.skip_deps:
        _step(ctx, steps, "install ruby, gems, identity venv" + ("" if args.skip_assets else ", assets"),
              lambda: _deps(ctx, rel, args.skip_assets))
    else:
        ctx.say("== dependencies skipped (--skip-deps)")

    def switch():
        prev = st.get("current")
        _swap_current(rel)
        if prev != sha:
            st["previous"] = prev
        st["current"] = sha
        st["history"] = ([h for h in st.get("history", []) if h != sha] + [sha])[-20:]
        st["deployed_at"] = c.now_iso()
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
