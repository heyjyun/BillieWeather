#!/usr/bin/env python3
"""Offsite copy of the encrypted daily Production backups (owner LaunchAgent; stdlib only, python 3.9+).

    offsite.py run [--backup]    upload every complete daily set that is not offsite yet, verify, write the status file
    offsite.py status            print the status file (exit 1 when stale or failed)
    offsite.py install-agent     copy this script to ~/Library/Application Support/BillieWeather/offsite/ and load the LaunchAgent
    offsite.py uninstall-agent   unload the LaunchAgent (the files and the bucket are left alone)

Why the owner account: _billiepg/_billieprod have no gcloud credentials, the owner has, and sudoers lets the owner run commands as
_billiepg. Ciphertext is read with `sudo -n -u _billiepg cat` (backups/ is 0700 to that account), hashed while it is staged in a
0700 temp file, uploaded with `gcloud storage cp --no-clobber`, and the object's md5 is compared with the local one. The sha256 of the
dump must equal the sidecar before it is uploaded, and is stored as custom metadata. Nothing is ever deleted or overwritten, locally
or in the bucket (bucket lifecycle expires objects). The launchd agent runs hourly; `--backup` first runs the daily backup when the
last verified one is older than 22 h. The backup is read-only against the database (one REPEATABLE READ dump), so it is safe to run
whichever side holds the write lease.

Environment (all optional): BILLIE_PROD_BASE, BILLIE_OFFSITE_BUCKET, BILLIE_OFFSITE_PREFIX (daily), BILLIE_OFFSITE_GCLOUD,
BILLIE_OFFSITE_SUDO (default "sudo -n -u _billiepg"; empty = read as the current user, for tests), BILLIE_OFFSITE_STATE,
BILLIE_OFFSITE_BACKUP_CMD (override the backup command, for tests), BILLIE_OFFSITE_BACKUP_MAX_AGE_H (22).
"""
from __future__ import annotations

import base64
import datetime
import fcntl
import hashlib
import json
import os
import plistlib
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

LABEL = "com.billieweather.prod.offsite"
DEFAULT_BASE = "/Library/BillieWeather/production"
DEFAULT_BUCKET = "gs://billieweather-prod-backups-offsite-575127624994"
APP_DIR = Path.home() / "Library" / "Application Support" / "BillieWeather"
SET_RE = re.compile(r"^(production-\d{8}T\d{6}Z)\.(dump\.gpg|globals\.sql\.gpg|manifest\.json|sha256)$")
EXTS = ("dump.gpg", "globals.sql.gpg", "manifest.json", "sha256")
STAMP = "%Y%m%dT%H%M%SZ"


def env(k, d=""):
    return os.environ.get(k, d)


def base() -> Path:
    return Path(env("BILLIE_PROD_BASE", DEFAULT_BASE))


def daily_dir() -> Path:
    return base() / "backups" / "daily"


def sudo_prefix():
    s = os.environ.get("BILLIE_OFFSITE_SUDO")
    return shlex.split("sudo -n -u _billiepg" if s is None else s)


def bucket_url() -> str:
    b = env("BILLIE_OFFSITE_BUCKET", DEFAULT_BUCKET).rstrip("/")
    return b if b.startswith("gs://") else "gs://" + b


def prefix() -> str:
    return env("BILLIE_OFFSITE_PREFIX", "daily").strip("/")


def gcloud() -> str:
    return env("BILLIE_OFFSITE_GCLOUD") or shutil.which("gcloud") or "/opt/homebrew/bin/gcloud"


def state_path() -> Path:
    return Path(env("BILLIE_OFFSITE_STATE") or str(APP_DIR / "offsite-status.json"))


def now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def stamp(t=None) -> str:
    return (t or now()).strftime("%Y-%m-%dT%H:%M:%SZ")


def sh(cmd, **kw):
    return subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **kw)


def list_daily():
    r = sh(sudo_prefix() + ["ls", "-1", str(daily_dir())])
    if r.returncode != 0:
        raise RuntimeError("cannot list %s (rc %d)" % (daily_dir(), r.returncode))
    sets = {}
    for name in r.stdout.decode().split():
        m = SET_RE.match(name)
        if m:
            sets.setdefault(m.group(1), set()).add(m.group(2))
    return sets


def cat_to(name: str, out_path: Path):
    """Copy a ciphertext file to out_path as the owner; return (sha256, md5_b64, size)."""
    h, m, n = hashlib.sha256(), hashlib.md5(), 0
    p = subprocess.Popen(sudo_prefix() + ["cat", str(daily_dir() / name)], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    with open(str(out_path), "wb") as f:
        for chunk in iter(lambda: p.stdout.read(1 << 20), b""):
            h.update(chunk), m.update(chunk), f.write(chunk)
            n += len(chunk)
    err = p.stderr.read()
    if p.wait() != 0:
        raise RuntimeError("read %s failed: %s" % (name, err.decode("utf-8", "replace")[-120:]))
    return h.hexdigest(), base64.b64encode(m.digest()).decode(), n


def remote_describe(name: str):
    """dict(md5, size, sha256 metadata) or None when the object does not exist."""
    r = sh([gcloud(), "storage", "objects", "describe", "%s/%s/%s" % (bucket_url(), prefix(), name), "--format=json"])
    if r.returncode != 0:
        err = r.stderr.decode("utf-8", "replace")
        if "not found" in err.lower() or "404" in err or "No URLs matched" in err:
            return None
        raise RuntimeError("describe %s failed: %s" % (name, err.strip()[-160:]))
    d = json.loads(r.stdout.decode() or "{}")
    md = d.get("metadata") or d.get("custom_fields") or {}
    return {"md5": d.get("md5_hash") or d.get("md5Hash"), "size": int(d.get("size", -1)), "sha256": md.get("sha256")}


def upload(path: Path, name: str, sha256: str):
    r = sh([gcloud(), "storage", "cp", "--no-clobber", "--custom-metadata=sha256=" + sha256, str(path),
            "%s/%s/%s" % (bucket_url(), prefix(), name)])
    if r.returncode != 0:
        raise RuntimeError("upload %s failed: %s" % (name, r.stderr.decode("utf-8", "replace").strip()[-160:]))


def process_set(sid: str, tmp: Path):
    """Verify/upload one complete set. Returns dict(files=..., uploaded=[...], ok=bool, error=str)."""
    out = {"set": sid, "objects": {}, "uploaded": [], "ok": False, "error": None}
    side = None
    for ext in ("sha256", "manifest.json", "dump.gpg", "globals.sql.gpg"):   # sidecar first: it is the reference for the dump
        name = "%s.%s" % (sid, ext)
        local = tmp / name
        sha, md5, size = cat_to(name, local)
        if ext == "sha256":
            side = local.read_text().split()[0] if local.read_text().strip() else ""
        if ext == "manifest.json":
            mf = json.loads(local.read_text())
            if not (mf.get("verified") or {}).get("ok"):
                raise RuntimeError("%s: manifest says the backup was not restore-verified" % sid)
        if ext == "dump.gpg" and sha != side:
            raise RuntimeError("%s: dump sha256 differs from its sidecar; not uploading" % name)
        rem = remote_describe(name)
        if rem is None:
            upload(local, name, sha)
            out["uploaded"].append(name)
            rem = remote_describe(name)
            if rem is None:
                raise RuntimeError("%s not visible after upload" % name)
        if rem["md5"] != md5 or rem["size"] != size:
            raise RuntimeError("%s: offsite object differs from the local file (md5/size); not overwritten" % name)
        if rem.get("sha256") and rem["sha256"] != sha:
            raise RuntimeError("%s: offsite sha256 metadata differs" % name)
        out["objects"][name] = {"sha256": sha, "size": size, "verified_by": "md5+size" + ("+sha256-metadata" if rem.get("sha256") else "")}
        local.unlink()
    out["ok"] = True
    return out


def read_backup_status():
    r = sh(sudo_prefix() + ["cat", str(base() / "state" / "backup-status.json")])
    try:
        return json.loads(r.stdout.decode()) if r.returncode == 0 else {}
    except ValueError:
        return {}


def backup_age_h(st):
    ok = st.get("last_success_at")
    try:
        return (now() - datetime.datetime.strptime(ok, STAMP).replace(tzinfo=datetime.timezone.utc)).total_seconds() / 3600
    except (TypeError, ValueError):
        return None


def recipient():
    try:
        for line in (Path.home() / ".billieweather-backup" / "config").read_text().splitlines():
            if line.startswith("BILLIE_BACKUP_GPG_RECIPIENT="):
                return line.split("=", 1)[1].strip().strip("'\"")
    except OSError:
        pass
    return ""


def run_backup():
    custom = env("BILLIE_OFFSITE_BACKUP_CMD")
    if custom:
        return sh(shlex.split(custom)).returncode
    b = base()
    e = {"BILLIE_PROD_BASE": str(b), "HOME": str(b / "state"), "GNUPGHOME": str(b / "state" / "gnupg")}
    for k in ("BILLIE_PROD_PG_PORT", "BILLIE_PROD_DB_NAME", "BILLIE_BACKUP_RETENTION_DAYS"):
        if os.environ.get(k):
            e[k] = os.environ[k]
    rec = recipient()
    if not rec:
        raise RuntimeError("no GPG recipient in ~/.billieweather-backup/config; refusing to back up")
    e["BILLIE_BACKUP_GPG_RECIPIENT"] = rec
    pre = sudo_prefix() + ["env"] + ["%s=%s" % kv for kv in e.items()]
    pub = sh(["gpg", "--batch", "--export", rec]).stdout
    sh(sudo_prefix() + ["mkdir", "-p", e["GNUPGHOME"]])
    sh(sudo_prefix() + ["chmod", "700", e["GNUPGHOME"]])
    subprocess.run(pre + ["gpg", "--batch", "--import"], input=pub, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    script = b / "releases" / "current" / "ops" / "local-production" / "backup" / "backup.sh"
    return subprocess.run(pre + ["bash", str(script)]).returncode


def write_state(d):
    p = state_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(d, indent=2, sort_keys=True) + "\n")
    os.replace(str(tmp), str(p))


def notify(kind, msg):
    d = state_path().parent / "notifications"
    d.mkdir(parents=True, exist_ok=True)
    (d / ("%s-%s.json" % (now().strftime(STAMP), kind))).write_text(json.dumps({"kind": kind, "message": msg, "at": stamp()}) + "\n")


def cmd_run(do_backup: bool) -> int:
    state_path().parent.mkdir(parents=True, exist_ok=True)
    lock = open(str(state_path().parent / "offsite.lock"), "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print("offsite: another run holds the lock", file=sys.stderr)
        return 0
    prev = {}
    try:
        prev = json.loads(state_path().read_text())
    except (OSError, ValueError):
        pass
    st = {"checked_at": stamp(), "bucket": bucket_url(), "prefix": prefix(), "last_result": "failed", "last_error": None,
          "backup_attempted": False, "backup_rc": None, "sets": {}, "newest_set": None, "newest_set_offsite_ok": False,
          "newest_set_stamp": None, "last_success_at": prev.get("last_success_at"), "uploaded": []}
    rc = 0
    tmp = Path(tempfile.mkdtemp(prefix="offsite-"))
    os.chmod(str(tmp), 0o700)
    try:
        if do_backup:
            age = backup_age_h(read_backup_status())
            if age is None or age > float(env("BILLIE_OFFSITE_BACKUP_MAX_AGE_H", "22")):
                st["backup_attempted"] = True
                st["backup_rc"] = run_backup()
                if st["backup_rc"] != 0:
                    st["last_error"] = "backup exited %s (see the backup notifications under %s/state/notifications)" % (st["backup_rc"], base())
                    rc = 1
        complete = sorted(s for s, e in list_daily().items() if set(EXTS) <= e)
        for sid in complete:
            try:
                r = process_set(sid, tmp)
            except Exception as e:  # noqa: BLE001
                st["sets"][sid] = {"ok": False, "error": str(e)[:240]}
                st["last_error"] = st["last_error"] or str(e)[:240]
                rc = 1
                continue
            st["uploaded"] += r["uploaded"]
            st["sets"][sid] = {"ok": True, "uploaded": r["uploaded"], "objects": r["objects"]}
        if complete:
            newest = complete[-1]
            st["newest_set"] = newest
            st["newest_set_stamp"] = newest.split("-", 1)[1]
            st["newest_set_offsite_ok"] = bool(st["sets"].get(newest, {}).get("ok"))
            if st["newest_set_offsite_ok"]:
                st["newest_set_sha256"] = st["sets"][newest]["objects"]["%s.dump.gpg" % newest]["sha256"]
        else:
            st["last_error"] = st["last_error"] or "no complete daily backup set found"
            rc = 1
    except Exception as e:  # noqa: BLE001
        st["last_error"] = str(e)[:240]
        rc = 1
    finally:
        shutil.rmtree(str(tmp), True)
    if rc == 0 and st["newest_set_offsite_ok"]:
        st["last_result"] = "passed"
        st["last_success_at"] = st["checked_at"]
    elif rc == 0:
        rc = 1
    write_state(st)
    if rc != 0:
        notify("offsite-failed", st["last_error"] or "newest set not offsite")
    print("offsite: %s newest=%s uploaded=%d" % (st["last_result"], st["newest_set"], len(st["uploaded"])))
    return rc


def cmd_status() -> int:
    try:
        d = json.loads(state_path().read_text())
    except (OSError, ValueError):
        print("offsite: no status file at %s" % state_path(), file=sys.stderr)
        return 1
    print(json.dumps({k: d.get(k) for k in ("checked_at", "last_result", "last_error", "newest_set", "newest_set_offsite_ok", "last_success_at")}, indent=2))
    return 0 if d.get("last_result") == "passed" else 1


def cmd_install_agent() -> int:
    dest = APP_DIR / "offsite"
    dest.mkdir(parents=True, exist_ok=True)
    target = dest / "offsite.py"
    shutil.copyfile(__file__, str(target))
    os.chmod(str(target), 0o755)
    logs = Path.home() / "Library" / "Logs" / "BillieWeather"
    logs.mkdir(parents=True, exist_ok=True)
    plist = {
        "Label": LABEL,
        "ProgramArguments": [sys.executable, str(target), "run", "--backup"],
        "EnvironmentVariables": {"PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", "HOME": str(Path.home())},
        "StartInterval": 3600,
        "RunAtLoad": True,
        "ProcessType": "Background",
        "StandardOutPath": str(logs / "offsite.log"),
        "StandardErrorPath": str(logs / "offsite.log"),
    }
    pl = Path.home() / "Library" / "LaunchAgents" / (LABEL + ".plist")
    pl.parent.mkdir(parents=True, exist_ok=True)
    with open(str(pl), "wb") as f:
        plistlib.dump(plist, f)
    uid = str(os.getuid())
    sh(["launchctl", "bootout", "gui/%s/%s" % (uid, LABEL)])
    r = sh(["launchctl", "bootstrap", "gui/" + uid, str(pl)])
    if r.returncode != 0:
        print("launchctl bootstrap failed: %s" % r.stderr.decode().strip(), file=sys.stderr)
        return 1
    print("offsite agent %s loaded (script %s)" % (LABEL, target))
    return 0


def cmd_uninstall_agent() -> int:
    sh(["launchctl", "bootout", "gui/%d/%s" % (os.getuid(), LABEL)])
    print("offsite agent unloaded; %s left in place" % (Path.home() / "Library" / "LaunchAgents" / (LABEL + ".plist")))
    return 0


def main(argv=None) -> int:
    a = list(sys.argv[1:] if argv is None else argv)
    c = a[0] if a else "status"
    if c == "run":
        return cmd_run("--backup" in a)
    if c == "status":
        return cmd_status()
    if c == "install-agent":
        return cmd_install_agent()
    if c == "uninstall-agent":
        return cmd_uninstall_agent()
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
