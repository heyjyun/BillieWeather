"""install: idempotent bootstrap of a fresh Mac from a git checkout.

Every step has a cheap check(); a step whose check passes is skipped, so a rerun resumes where the last one stopped.
Progress is also recorded in install.json ($BASE/state, or ~/.billie-production/ before the privileged setup has created
$BASE; override with BILLIE_PROD_INSTALL_STATE). Steps that need the owner (sudo, browser logins) are never attempted: the
exact command is printed and the run exits 4.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

from . import common as c
from . import doctor, services

BREW_FORMULAE = ["postgresql@18", "cloudflared", "gnupg", "mise", "tmux", "uv"]
OK, SKIPPED, PENDING, FAILED, DEFERRED = "done", "already-done", "pending-owner", "failed", "deferred"


def checkpoint_path() -> Path:
    if os.environ.get("BILLIE_PROD_INSTALL_STATE"):
        return Path(os.environ["BILLIE_PROD_INSTALL_STATE"])
    st = c.base() / "state"
    if st.is_dir() and os.access(str(st), os.W_OK):
        return st / "install.json"
    return Path.home() / ".billie-production" / "install.json"


def load_checkpoint() -> dict:
    try:
        return json.loads(checkpoint_path().read_text())
    except (OSError, ValueError):
        return {"format": 1, "steps": {}}


def save_checkpoint(cp: dict) -> None:
    p = checkpoint_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(cp, indent=2, sort_keys=True) + "\n")
    os.replace(str(tmp), str(p))


def _ok(*cmd) -> bool:
    r = c.run(list(cmd), timeout=60)
    return r is not None and r.returncode == 0


def node_version() -> str:
    for n in (".nvmrc", ".node-version"):
        f = c.REPO_ROOT / n
        if f.exists() and f.read_text().strip():
            return f.read_text().strip().lstrip("v")
    return "24"


def brew_missing() -> list:
    r = c.run(["brew", "list", "--formula", "-1"], timeout=60)
    have = set((r.stdout or "").split()) if r is not None and r.returncode == 0 else set()
    return [f for f in BREW_FORMULAE if f not in have]


def _step_homebrew(ctx):
    if shutil.which("brew"):
        return OK, "brew at " + shutil.which("brew"), []
    cmd = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
    return PENDING, "Homebrew is not installed (its installer asks for the admin password)", [cmd]


def _step_brew(ctx):
    miss = brew_missing() if shutil.which("brew") else list(BREW_FORMULAE)
    if not miss:
        return SKIPPED, "all of %s installed" % ", ".join(BREW_FORMULAE), []
    cmd = ["brew", "install"] + miss
    if not shutil.which("brew"):
        return DEFERRED, "needs Homebrew first", [" ".join(cmd)]
    if ctx.dry_run:
        ctx.say("  + (dry-run) " + " ".join(cmd))
        return OK, "would install " + ", ".join(miss), [" ".join(cmd)]
    r = c.run(cmd, ctx, capture=False)
    if r.returncode != 0:
        return FAILED, "brew install failed (exit %d)" % r.returncode, [" ".join(cmd)]
    return OK, "installed " + ", ".join(miss), [" ".join(cmd)]


def _mise_pins():
    pins = []
    rv = c.ruby_version()
    if rv:
        pins.append("ruby@" + rv)
    pins.append("node@" + node_version())
    return pins


def _step_mise(ctx):
    mise = c.mise_bin()
    if not mise:
        return DEFERRED, "mise not installed yet (brew step)", ["mise install " + " ".join(_mise_pins())]
    todo = [p for p in _mise_pins() if not c.out([mise, "where", p])]
    if not todo:
        return SKIPPED, "%s present" % ", ".join(_mise_pins()), []
    cmds = [[mise, "install", p] for p in todo]
    if ctx.dry_run:
        for cmd in cmds:
            ctx.say("  + (dry-run) " + " ".join(cmd))
        return OK, "would install " + ", ".join(todo), [" ".join(x) for x in cmds]
    for cmd in cmds:
        r = c.run(cmd, ctx, capture=False)
        if r.returncode != 0:
            return FAILED, "%s failed (exit %d)" % (" ".join(cmd), r.returncode), [" ".join(cmd)]
    return OK, "installed " + ", ".join(todo), [" ".join(x) for x in cmds]


def _venv_dir() -> Path:
    return c.base() / "runtime" / "identity-venv"


def _step_identity_venv(ctx):
    uv = shutil.which("uv")
    venv = _venv_dir()
    if (venv / "bin" / "uvicorn").exists():
        return SKIPPED, "identity venv at %s" % venv, []
    cmd = "UV_PROJECT_ENVIRONMENT=%s uv sync --frozen --no-dev --no-editable --python 3.13  (in services/identity-api)" % venv
    if not uv:
        return DEFERRED, "uv not installed yet (brew step)", [cmd]
    rt = c.base() / "runtime"
    probe = c.nearest_existing(rt)
    if not os.access(str(probe), os.W_OK):
        return DEFERRED, "%s is not writable until the privileged setup has run; `billie-production deploy` also builds it" % rt, [cmd]
    if ctx.dry_run:
        return OK, "would create " + str(venv), [cmd]
    rt.mkdir(parents=True, exist_ok=True)
    env = {"UV_PYTHON_INSTALL_DIR": str(rt / "python"), "UV_PROJECT_ENVIRONMENT": str(venv)}
    r = c.run([uv, "sync", "--frozen", "--no-dev", "--no-editable", "--python", "3.13"], ctx, env=env,
              cwd=str(c.REPO_ROOT / "services" / "identity-api"), capture=False)
    if r.returncode != 0:
        return FAILED, "uv sync failed (exit %d)" % r.returncode, [cmd]
    return OK, "created " + str(venv), [cmd]


def privileged_cmd() -> str:
    return "sudo %s" % (c.LOCAL_PROD_DIR / "bin" / "privileged-setup.sh")


def privileged_done() -> bool:
    return (not c.is_default_base()) or services.installed()


def _step_privileged(ctx):
    if not c.is_default_base():
        return SKIPPED, "scratch base %s (direct mode): no privileged setup needed" % c.base(), []
    if services.installed():
        return SKIPPED, "_billieprod and the LaunchDaemons exist", []
    return PENDING, "the one command that needs sudo (creates _billieprod, %s, LaunchDaemons, sudoers drop-in, power settings)" % c.base(), [privileged_cmd()]


def _stage_cluster_scripts() -> str:
    """The cluster account cannot read the owner's checkout (home directories are 0700), and no release is deployed
    yet at install time. Copy the few files cluster.sh needs into $BASE/runtime/bootstrap (group _billieprod)."""
    import shutil
    dest = c.base() / "runtime" / "bootstrap" / "ops" / "local-production"
    rels = ["database/cluster.sh"] + ["lib/billie_prod/" + f.name for f in sorted((c.LOCAL_PROD_DIR / "lib" / "billie_prod").glob("*.py"))]
    for rel in rels:
        src = c.LOCAL_PROD_DIR / rel
        tgt = dest / rel
        tgt.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(str(src), str(tgt))
        os.chmod(str(tgt), 0o750 if rel.endswith(".sh") else 0o640)
    for d in (dest, dest / "database", dest / "lib", dest / "lib" / "billie_prod"):
        os.chmod(str(d), 0o750)
    return str(dest / "database" / "cluster.sh")


def _step_cluster(ctx):
    pgdata = c.base() / "pgdata" / "PG_VERSION"
    try:
        initialised = pgdata.exists()
    except PermissionError:  # installed: pgdata is _billiepg 0700, the owner cannot look inside
        r = subprocess.run(["sudo", "-n", "-u", c.PG_USER, "test", "-f", str(pgdata)])
        initialised = r.returncode == 0
    if initialised:
        return SKIPPED, "cluster initialised", []
    if not privileged_done():
        return DEFERRED, "after the privileged setup", []
    script = str(c.LOCAL_PROD_DIR / "database" / "cluster.sh")
    if c.is_default_base() and not ctx.dry_run:
        script = _stage_cluster_scripts()
    acct = c.PG_USER  # the cluster account since the _billiepg/_billieprod split (4bb773fb)
    pre = ["sudo", "-n", "-u", acct, "env", "BILLIE_PROD_BASE=" + str(c.base())] if c.is_default_base() else []
    cmds = [pre + ["bash", script, "init"], pre + ["bash", script, "tune"]]
    shown = [" ".join(x) for x in cmds]
    if ctx.dry_run:
        for s in shown:
            ctx.say("  + (dry-run) " + s)
        return OK, "would initialise the PostgreSQL 18 cluster", shown
    for cmd in cmds:
        r = c.run(cmd, ctx, capture=False)
        if r.returncode != 0:
            return FAILED, "cluster.sh failed (exit %d)" % r.returncode, shown
    return OK, "cluster initialised", shown


def login_status() -> list:
    """The four unavoidable browser logins, with a cheap non-interactive check each."""
    home = Path.home()
    res = []
    gc = shutil.which("gcloud")
    acct = c.out(["gcloud", "auth", "list", "--filter=status:ACTIVE", "--format=value(account)"], timeout=30) if gc else ""
    res.append(("gcloud", bool(acct), "gcloud auth login && gcloud config set project billieweather"))
    ne = shutil.which("neonctl")
    ok = bool(ne) and _ok("neonctl", "me", "--output", "json")
    res.append(("neonctl", ok, "neonctl auth   (npm i -g neonctl, or: npx -y neonctl auth)"))
    wr = shutil.which("wrangler")
    if wr:
        who = c.run(["wrangler", "whoami"], timeout=60)
        ok = who is not None and who.returncode == 0 and "not authenticated" not in (who.stdout or "").lower()
    else:
        ok = any((home / p).exists() for p in ("Library/Preferences/.wrangler/config/default.toml", ".config/.wrangler/config/default.toml"))
    res.append(("wrangler", ok, "npx -y wrangler@4 login"))
    res.append(("cloudflared", (home / ".cloudflared" / "cert.pem").exists(), "cloudflared tunnel login"))
    return res


def _step_logins(ctx):
    missing = [(n, cmd) for n, ok, cmd in login_status() if not ok]
    if not missing:
        return SKIPPED, "gcloud, neonctl, wrangler and cloudflared are signed in", []
    return PENDING, "browser logins nobody can do for you: " + ", ".join(n for n, _ in missing), [cmd for _, cmd in missing]


def _step_doctor(ctx):
    res = doctor.collect()
    fails = [r for r in res if r["status"] == "fail"]
    warns = [r for r in res if r["status"] == "warn"]
    hw = [r for r in res if r["name"] in ("os",) and r["status"] == "fail"]
    if hw:
        return FAILED, "unsupported OS: " + hw[0]["detail"], []
    return OK, "%d checks, %d fail (expected before the steps below), %d warn" % (len(res), len(fails), len(warns)), []


STEPS = [
    ("preflight", "hardware and OS checks (doctor)", _step_doctor),
    ("homebrew", "Homebrew present", _step_homebrew),
    ("brew-packages", "Homebrew packages: " + ", ".join(BREW_FORMULAE), _step_brew),
    ("mise-runtimes", "ruby and node per repo pins (mise)", _step_mise),
    ("identity-venv", "identity-api virtualenv via uv", _step_identity_venv),
    ("privileged-setup", "one-time sudo setup", _step_privileged),
    ("postgres-cluster", "local PostgreSQL 18 cluster", _step_cluster),
    ("logins", "gcloud / neonctl / wrangler / cloudflared logins", _step_logins),
]


def run(ctx, args) -> int:
    cp = load_checkpoint()
    if getattr(args, "reset", False) and not ctx.dry_run:
        cp = {"format": 1, "steps": {}}
    skip = set(getattr(args, "skip", None) or [])
    ctx.say("install: checkout %s, base %s (%s)" % (c.REPO_ROOT, c.base(), "dry-run" if ctx.dry_run else "apply"))
    prior = [k for k, v in cp["steps"].items() if v.get("status") in (OK, SKIPPED)]
    if prior and not ctx.dry_run:
        ctx.say("resuming: previously completed %s (each is re-verified)" % ", ".join(prior))
    results, pending, failed = [], [], None
    for name, title, fn in STEPS:
        if name in skip:
            continue
        ctx.say("== %s: %s" % (name, title))
        try:
            status, detail, cmds = fn(ctx)
        except SystemExit as e:
            status, detail, cmds = FAILED, str(e), []
        ctx.say("   %s: %s" % (status, detail))
        for cmd in cmds:
            if status == PENDING:
                ctx.say("   run: " + cmd)
        rec = {"name": name, "status": status, "detail": detail, "commands": cmds}
        results.append(rec)
        if not ctx.dry_run:
            cp["steps"][name] = {"status": status, "detail": detail, "at": c.now_iso()}
            save_checkpoint(cp)
        if status == PENDING:
            pending.append(rec)
        if status == FAILED:
            failed = rec
            break
    if failed:
        ctx.say("install stopped at %s; fix the cause and rerun (completed steps are skipped)" % failed["name"])
    elif pending:
        ctx.say("\nNEXT (owner actions, in this order), then rerun `billie-production install`:")
        for rec in pending:
            for cmd in rec["commands"]:
                ctx.say("  %s" % cmd)
    else:
        ctx.say("\nNEXT: billie-production deploy --restart   |   billie-production configure   |   billie-production import <package>   (docs/campaigns/local-first-production/NEW_MAC.md)")
    ctx.emit({"dry_run": ctx.dry_run, "steps": results, "pending": [p["name"] for p in pending], "failed": failed and failed["name"]})
    if ctx.dry_run:
        return 0
    return 1 if failed else (4 if pending else 0)
