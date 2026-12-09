"""backup / restore dispatch (drop-in for cli._delegate).

backup:  runs backup/backup.sh as the cluster account (sudo -n -u _billiepg in launchd mode) from the deployed release
         (the cluster account cannot read the owner's checkout), with the owner's GPG *public* key imported into
         $BASE/state/gnupg. The cluster account can encrypt but never decrypt.
restore: the owner decrypts with their own keyring and gpg-agent (the secret key never leaves the owner's account);
         the plaintext pg_dump stream goes straight into backup/restore.sh --plaintext-stdin, which runs as the cluster
         account, checks the file's sha256 against its manifest first and then pg_restores and re-verifies. The
         ciphertext is read as the cluster account (`sudo -u _billiepg cat`), since backups/ is 0700 to that account.
         Nothing is written to disk in plaintext outside the 0700 scratch cluster (rehearsal) or the new database.
Scratch base (direct mode): the same pipeline runs without sudo as the current user.
"""
from __future__ import annotations

import os
import subprocess
import sys

from . import common as c
from . import services

PASS_ENV = ("BILLIE_PROD_PG_PORT", "BILLIE_PROD_DB_NAME", "BILLIE_BACKUP_RETENTION_DAYS", "BILLIE_BACKUP_MIN_FREE_MB",
            "BILLIE_PG_BIN", "BILLIE_BACKUP_DIR", "BILLIE_BACKUP_SCRATCH")


def _envs(extra=None) -> dict:
    envs = {"BILLIE_PROD_BASE": str(c.base())}
    for k in PASS_ENV:
        if os.environ.get(k):
            envs[k] = os.environ[k]
    envs.update(extra or {})
    return envs


def _plan(script: str, gpg_home: bool):
    """(prefix, script path, env dict) for running a backup/ script as the cluster account."""
    if not c.is_default_base():
        return [], str(c.LOCAL_PROD_DIR / script), _envs()
    extra = {"HOME": str(c.base() / "state")}
    if gpg_home:
        extra["GNUPGHOME"] = str(c.base() / "state" / "gnupg")
    envs = _envs(extra)
    pre = ["sudo", "-n", "-u", c.PG_USER, "env"] + ["%s=%s" % kv for kv in envs.items()]
    return pre, str(c.current_link() / "ops" / "local-production" / script), envs


def backup(rest, ctx) -> int:
    extra = list(rest) + (["--dry-run"] if ctx.dry_run else [])
    pre, script, envs = _plan("backup/backup.sh", gpg_home=True)
    if not pre:
        return subprocess.run(["bash", script] + extra, env=dict(os.environ, **envs)).returncode
    sys.path.insert(0, str(c.LOCAL_PROD_DIR / "backup"))
    import bkcommon
    rec = bkcommon.recipient()
    if rec:
        pre = pre + ["BILLIE_BACKUP_GPG_RECIPIENT=" + rec]
    shown = " ".join(pre + ["bash", script] + extra)
    if ctx.dry_run or not services.installed():
        ctx.say("%s+ %s" % ("(dry-run) " if ctx.dry_run else "(not set up; would run) ", shown))
        return 0 if ctx.dry_run else 4
    if rec:
        pub = subprocess.run(["gpg", "--batch", "--export", rec], stdout=subprocess.PIPE).stdout
        sudo = ["sudo", "-n", "-u", c.PG_USER]
        subprocess.run(sudo + ["mkdir", "-p", envs["GNUPGHOME"]], check=True)
        subprocess.run(sudo + ["chmod", "700", envs["GNUPGHOME"]], check=True)
        subprocess.run(pre + ["gpg", "--batch", "--import"], input=pub, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return subprocess.run(pre + ["bash", script] + extra).returncode


def restore(rest, ctx) -> int:
    rest = list(rest)
    files = [a for a in rest if not a.startswith("--")]
    pre, script, envs = _plan("backup/restore.sh", gpg_home=False)
    if not files or ctx.dry_run or "--dry-run" in rest:
        cmd = ["bash", script] + rest + (["--dry-run"] if ctx.dry_run and "--dry-run" not in rest else [])
        if pre and not services.installed():
            ctx.say("(not set up; would run) + " + " ".join(pre + cmd))
            return 4
        return subprocess.run(pre + cmd, env=dict(os.environ, **envs) if not pre else None).returncode
    f = os.path.abspath(files[0])
    rest[rest.index(files[0])] = f
    if pre and not services.installed():
        ctx.say("(not set up; would run) + %s cat %s | gpg --decrypt | %s"
                % (" ".join(pre[:5]), f, " ".join(pre + ["bash", script] + rest + ["--plaintext-stdin"])))
        return 4
    ctx.log("restore", file=f, args=rest)
    rcmd = pre + ["bash", script] + rest + ["--plaintext-stdin"]
    r = subprocess.Popen(rcmd, stdin=subprocess.PIPE, env=dict(os.environ, **envs) if not pre else None)
    if pre:
        src = subprocess.Popen(["sudo", "-n", "-u", c.PG_USER, "cat", f], stdout=subprocess.PIPE)
        src_out = src.stdout
    else:
        src, src_out = None, open(f, "rb")
    # the owner's own gpg: owner keyring and agent (never the cluster account's GNUPGHOME)
    genv = {k: v for k, v in os.environ.items() if not (k == "GNUPGHOME" and v.startswith(str(c.base())))}
    g = subprocess.Popen(["gpg", "--batch", "--decrypt"], stdin=src_out, stdout=r.stdin, stderr=subprocess.PIPE, env=genv)
    src_out.close()
    r.stdin.close()
    gerr = g.stderr.read().decode("utf-8", "replace")
    grc = g.wait()
    rrc = r.wait()
    if src is not None:
        src.wait()
    if grc != 0:
        ctx.say("decryption (owner gpg) failed: " + gerr.strip()[-300:])
    return rrc or (1 if grc != 0 else 0)
