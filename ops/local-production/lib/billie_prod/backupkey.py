"""backup-key: give the agent account (_billiepg) the owner's backup *public* key, so scheduled backups can encrypt.

The agent and `billie-production backup` run as the cluster account, whose HOME is /var/empty: it has neither the owner's
~/.billieweather-backup/config nor a GnuPG home. This command (owner, repeatable, idempotent):

  1. resolves the recipient (--recipient, $BILLIE_BACKUP_GPG_RECIPIENT or ~/.billieweather-backup/config) to a fingerprint;
  2. exports ONLY the public key (`gpg --export`, never --export-secret-*) and refuses if the export contains any secret
     key packet;
  3. (re)imports it into $BASE/state/gnupg (owner _billiepg, 0700), created as the cluster account (sudo -n -u
     _billiepg in launchd mode), and refuses if that keyring holds any secret key;
  4. writes $BASE/secrets/backup.env atomically (0640, owner:_billieprod) with BILLIE_BACKUP_GPG_RECIPIENT=<fingerprint> and
     GNUPGHOME=<keyring>; run-service loads it through envfile.py;
  5. verifies by encrypting a test message as the cluster account. The cluster account can encrypt, never decrypt.

Scratch base: the same steps run as the current user without sudo.
"""
from __future__ import annotations

import os
import subprocess
import sys

from . import common as c

KEYRING = "gnupg"
SECRET_PACKETS = (":secret key packet:", ":secret sub key packet:")


def paths():
    return c.base() / "state" / KEYRING, c.base() / "secrets" / "backup.env"


def _bkcommon():
    sys.path.insert(0, str(c.LOCAL_PROD_DIR / "backup"))
    import bkcommon
    return bkcommon


def _sudo() -> list:
    return ["sudo", "-n", "-u", c.PG_USER] if c.is_default_base() else []


def _gpg(args, home=None, input=None, sudo=False, owner_env=None):
    """Run gpg. sudo=True: as the cluster account with GNUPGHOME=home. Otherwise as the current user with `home` (when
    given) or the owner's own keyring."""
    cmd = list(args)
    env = None
    if sudo and c.is_default_base():
        cmd = _sudo() + ["env", "HOME=%s" % (c.base() / "state"), "GNUPGHOME=%s" % home, "gpg", "--batch"] + cmd
    else:
        env = dict(os.environ)
        if home is not None:
            env["GNUPGHOME"] = str(home)
        cmd = ["gpg", "--batch"] + cmd
    return subprocess.run(cmd, input=input, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def has_secret_packets(blob: bytes) -> bool:
    r = subprocess.run(["gpg", "--batch", "--list-packets"], input=blob, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    out = r.stdout.decode("utf-8", "replace")
    return r.returncode != 0 or any(p in out for p in SECRET_PACKETS)


def public_export(fpr: str) -> bytes:
    pub = _gpg(["--export", fpr]).stdout
    if not pub:
        raise SystemExit("backup-key: no public key for %s in the owner's keyring" % fpr)
    if has_secret_packets(pub):
        raise SystemExit("backup-key: refusing: the export for %s carries secret key material" % fpr)
    return pub


def env_line(k: str, v: str) -> str:
    if v and not any(ch in v for ch in " \t$`;|&<>()'\"\\\n#"):
        return "%s=%s\n" % (k, v)
    if "'" in v or "\n" in v:
        raise SystemExit("backup-key: %s contains characters that cannot be written safely" % k)
    return "%s='%s'\n" % (k, v)


def write_env(path, body: str, gid="auto") -> None:
    if gid == "auto":
        try:
            import grp
            gid = grp.getgrnam(c.SERVICE_USER).gr_gid
        except (ImportError, KeyError):
            gid = None
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(".%s.%d" % (path.name, os.getpid()))
    if tmp.is_symlink() or tmp.exists():
        tmp.unlink()
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "w") as fh:
            fh.write(body)
        if gid is not None:
            os.chown(str(tmp), -1, gid)
        os.chmod(str(tmp), 0o640)
        os.replace(str(tmp), str(path))
    finally:
        if tmp.exists():
            tmp.unlink()


def run(ctx, args=None) -> int:
    bk = _bkcommon()
    rec = (getattr(args, "recipient", None) or bk.recipient()).strip()
    ring, envfile = paths()
    if not rec:
        ctx.say("backup-key: no recipient (pass --recipient, set BILLIE_BACKUP_GPG_RECIPIENT or ~/.billieweather-backup/config)")
        return 1
    fpr = bk.gpg_fingerprint(rec)
    if not fpr:
        ctx.say("backup-key: recipient %r has no public key in the owner's keyring" % rec)
        return 1
    ctx.say("backup-key: recipient %s -> keyring %s, config %s" % (fpr[-16:], ring, envfile))
    if ctx.dry_run:
        ctx.say("(dry-run) would export the public key only, import it as %s, write %s (0640), test-encrypt" %
                (c.PG_USER if c.is_default_base() else "the current user", envfile))
        return 0
    pub = public_export(fpr)
    sudo = _sudo()
    for cmd in (["mkdir", "-p", str(ring)], ["chmod", "700", str(ring)]):
        if subprocess.run(sudo + cmd).returncode != 0:
            ctx.say("backup-key: could not prepare %s" % ring)
            return 1
    imp = _gpg(["--import"], ring, input=pub, sudo=True)
    if imp.returncode != 0:
        ctx.say("backup-key: import failed: %s" % imp.stderr.decode("utf-8", "replace").strip()[-200:])
        return 1
    sec = _gpg(["--list-secret-keys", "--with-colons"], ring, sudo=True)
    if sec.stdout.strip():
        ctx.say("backup-key: refusing: %s holds secret key material (remove it; the service keyring must be public-only)" % ring)
        return 1
    write_env(envfile, env_line("BILLIE_BACKUP_GPG_RECIPIENT", fpr) + env_line("GNUPGHOME", str(ring)))
    t = _gpg(["--yes", "--trust-model", "always", "--encrypt", "--recipient", fpr], ring, input=b"billie backup-key test", sudo=True)
    if t.returncode != 0 or not t.stdout:
        ctx.say("backup-key: test encryption as the cluster account failed: %s" % t.stderr.decode("utf-8", "replace").strip()[-200:])
        return 1
    dec = _gpg(["--decrypt"], ring, input=t.stdout, sudo=True)
    if dec.returncode == 0:
        ctx.say("backup-key: the service keyring can DECRYPT; refusing (it must be public-only)")
        return 1
    ctx.log("backup-key", fingerprint=fpr, keyring=str(ring), env=str(envfile))
    ctx.emit({"ok": True, "fingerprint": fpr, "keyring": str(ring), "env_file": str(envfile)})
    ctx.say("backup-key: public key installed for %s; test encryption as the cluster account OK" % (c.PG_USER if c.is_default_base() else "the current user"))
    return 0
