"""db-credentials: one libpq password file per database role, written by the owner; SCRAM verifiers to the cluster.

    secrets/db/rails.pgpass      billie_rails_runtime only       owner:_billieprod 0640   (Rails, workers)
    secrets/db/identity.pgpass   billie_identity_runtime only    owner:_billieprod 0640   (Identity API)
    control/migrator.pgpass      billie_migrator only            owner 0600 in the owner-only control/ (deploy, upgrade)

Passwords are generated once (48 hex chars) and reused on later runs unless --rotate. Only SCRAM-SHA-256 verifiers are
sent to `database/cluster.sh set-passwords`, which runs as the cluster account (sudo -n -u _billiepg in launchd mode),
so no plaintext password reaches the server, a log, a command line or the environment. Nothing is printed.
Files are written first, then the verifiers are applied: an interrupted run converges when repeated.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import secrets
import subprocess
from pathlib import Path

from . import common as c

FILES = {"rails": "billie_rails_runtime", "identity": "billie_identity_runtime"}
MIGRATOR = "billie_migrator"
HOSTS = ("127.0.0.1", "localhost")
ITERATIONS = 4096


def scram_verifier(password: str, salt: bytes = None, iterations: int = ITERATIONS) -> str:
    """PostgreSQL SCRAM-SHA-256 verifier (the rolpassword format), RFC 5802/7677."""
    salt = salt or secrets.token_bytes(16)
    salted = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    client_key = hmac.new(salted, b"Client Key", hashlib.sha256).digest()
    stored_key = hashlib.sha256(client_key).digest()
    server_key = hmac.new(salted, b"Server Key", hashlib.sha256).digest()
    b64 = lambda b: base64.b64encode(b).decode("ascii")  # noqa: E731
    return "SCRAM-SHA-256$%d:%s$%s:%s" % (iterations, b64(salt), b64(stored_key), b64(server_key))


def _existing(path: Path, role: str) -> str:
    try:
        for line in path.read_text().splitlines():
            parts = line.split(":")
            if len(parts) == 5 and parts[3] == role and len(parts[4]) >= 32 and all(ch in "0123456789abcdef" for ch in parts[4]):
                return parts[4]
    except OSError:
        pass
    return ""


def _service_gid():
    try:
        import grp
        return grp.getgrnam(c.SERVICE_USER).gr_gid
    except (ImportError, KeyError):
        return None


def _write(path: Path, body: str, mode: int, gid=None) -> None:
    tmp = path.with_name(".%s.%d" % (path.name, os.getpid()))
    if tmp.is_symlink() or tmp.exists():
        tmp.unlink()
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "w") as fh:
            fh.write(body)
        if gid is not None:
            os.chown(str(tmp), -1, gid)
        os.chmod(str(tmp), mode)
        os.replace(str(tmp), str(path))
    finally:
        if tmp.exists():
            tmp.unlink()


def _owned_dir(d: Path, mode: int, gid=None) -> None:
    d.mkdir(parents=True, exist_ok=True)
    st = os.lstat(str(d))
    if os.path.islink(str(d)) or st.st_uid != os.getuid():
        raise SystemExit("%s must be a directory owned by the owner (uid %d)" % (d, os.getuid()))
    if gid is not None and st.st_gid != gid:
        os.chown(str(d), -1, gid)
    os.chmod(str(d), mode)


def cluster_cmd() -> list:
    """cluster.sh set-passwords as the cluster account. Launchd mode uses the deployed release (the cluster account
    cannot read the owner's checkout)."""
    if c.is_default_base():
        script = c.current_link() / "ops" / "local-production" / "database" / "cluster.sh"
        if not script.exists():  # before the first deploy: the staged bootstrap copy (install step postgres-cluster)
            from . import install
            script = Path(install._stage_cluster_scripts())
        env = ["env", "BILLIE_PROD_BASE=%s" % c.base()]
        for k in ("BILLIE_PROD_PG_PORT", "BILLIE_PG_BIN"):
            if os.environ.get(k):
                env.append("%s=%s" % (k, os.environ[k]))
        return ["sudo", "-n", "-u", c.PG_USER] + env + ["bash", str(script), "set-passwords"]
    return ["bash", str(c.LOCAL_PROD_DIR / "database" / "cluster.sh"), "set-passwords"]


def run(ctx, args=None) -> int:
    rotate = bool(getattr(args, "rotate", False))
    port = os.environ.get("BILLIE_PROD_PG_PORT", "5433")
    creds, control = c.db_credentials_dir(), c.control_dir()
    targets = [(creds / (name + ".pgpass"), role, 0o640) for name, role in FILES.items()] + [(c.migrator_pgpass(), MIGRATOR, 0o600)]
    ctx.say("db-credentials: %s; %s" % (", ".join("%s -> %s" % (r, p) for p, r, _ in targets), "rotate" if rotate else "reuse existing"))
    cmd = cluster_cmd()
    if ctx.dry_run:
        ctx.say("+ (dry-run) " + " ".join(cmd) + "   (stdin: role:SCRAM verifier lines)")
        return 0
    gid = _service_gid()
    _owned_dir(control, 0o700)
    (c.base() / "secrets").mkdir(parents=True, exist_ok=True)
    _owned_dir(creds, 0o2750 if gid is not None else 0o750, gid)
    lines = []
    for path, role, mode in targets:
        pw = "" if rotate else _existing(path, role)
        pw = pw or secrets.token_hex(24)
        body = "".join("%s:%s:*:%s:%s\n" % (h, port, role, pw) for h in HOSTS)
        _write(path, body, mode, gid if mode == 0o640 else None)
        lines.append("%s:%s\n" % (role, scram_verifier(pw)))
    r = subprocess.run(cmd, input="".join(lines), universal_newlines=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    lines.clear()
    if r.returncode != 0:
        ctx.say("db-credentials: cluster.sh set-passwords failed (exit %d): %s" % (r.returncode, (r.stdout or "").strip()[-300:]))
        return 1
    ctx.log("db-credentials", files=[str(p) for p, _, _ in targets], rotated=rotate)
    ctx.emit({"ok": True, "files": [str(p) for p, _, _ in targets]})
    ctx.say("db-credentials: written (not printed); verifiers applied")
    return 0
