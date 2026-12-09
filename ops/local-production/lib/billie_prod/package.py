"""export / import: encrypted migration package for moving local Production to another Mac (format version 1).

Package = one OpenPGP file (`billie-migration-<ts>.tar.gpg`) whose plaintext is a tar stream:

    CREDENTIALS.md                 what to re-fetch from Secret Manager and which logins are needed (no values)
    db/production.dump             pg_dump -Fc taken under one REPEATABLE READ snapshot, restore-verified at export time
    storage/...                    $BASE/storage
    services/...                   deploy state, LaunchDaemon plists, config defaults, secrets inventory (names only)
    checkpoints/sync.json          local replication slot + Neon applied LSN when known
    checkpoints/coordinator.json   write-ownership record (epoch) when a coordinator client exists
    secrets/...                    only with --include-secrets (encrypted with the rest)
    manifest.json                  LAST member: versions, table fingerprints, sha256 + size of every other member

Encryption: gpg public key (`--recipient`, default the backup recipient), or symmetric with a passphrase from a TTY
(`--symmetric`) or `--passphrase-file`. `--sign KEY` adds an OpenPGP signature that import can require. GnuPG's integrity
protection (MDC/AEAD) rejects ciphertext tampering; the manifest catches member-level changes inside a validly encrypted
package. Plaintext only ever exists transiently in a 0700 staging directory that is removed at the end.
See migration/FORMAT.md.
"""
from __future__ import annotations

import datetime
import getpass
import hashlib
import io
import json
import os
import platform
import shlex
import shutil
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import uuid
from pathlib import Path

from . import common as c
from . import deploy, ownership, services

sys.path.insert(0, str(c.LOCAL_PROD_DIR / "backup"))
import bkcommon as b  # noqa: E402

FORMAT_VERSION = 1
MAGIC = "billie-migration-package"
SYNC_CANDIDATES = ["sync-checkpoint.json", "sync-status.json", "sync.json", "agent/sync.json"]
COORD_CANDIDATES = ["coordinator.json", "ownership.json", "agent/lease.json", "agent/coordinator.json"]


def die(msg):
    raise SystemExit("billie-production: " + msg)


def account(svc: str) -> str:
    """Unix account that owns a service's files (postgres -> the cluster owner, rails -> the app account)."""
    return c.service_account(svc) if hasattr(c, "service_account") else c.SERVICE_USER


def svc_prefix(svc: str = "postgres") -> list:
    """Launchd mode: run as the account that owns the data. Scratch mode: the current user."""
    return ["sudo", "-n", "-u", account(svc)] if c.is_default_base() else []


class PPsql(b.Psql):
    """bkcommon.Psql that runs as the cluster owner in launchd mode."""

    def __init__(self, dbname):
        cmd = svc_prefix() + [b.tool("psql"), "-X", "-A", "-t", "-q", "-v", "ON_ERROR_STOP=1", "-h", b.SOCK, "-p", str(b.PORT), "-d", dbname]
        if b.SUPER:
            cmd += ["-U", b.SUPER]
        self.p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True,
                                  bufsize=1, env=dict(os.environ, PGOPTIONS="-c client_min_messages=warning"))


def pg_args(extra=()):
    a = ["-h", b.SOCK, "-p", str(b.PORT)]
    if b.SUPER:
        a += ["-U", b.SUPER]
    return a + list(extra)


# ---------------------------------------------------------------- crypto
class Crypto:
    def __init__(self, recipient="", passphrase=None, sign=None):
        self.recipient, self.passphrase, self.sign = recipient, passphrase, sign

    @property
    def mode(self):
        return "passphrase" if self.passphrase is not None else "public-key"

    def _pass_pipe(self):
        if self.passphrase is None:
            return None, [], ()
        r, w = os.pipe()
        os.write(w, self.passphrase.encode() + b"\n")
        os.close(w)
        return r, ["--pinentry-mode", "loopback", "--passphrase-fd", str(r)], (r,)

    def encrypt_cmd_args(self):
        a = ["--batch", "--yes", "--no-tty", "--compress-algo", "none"]
        if self.passphrase is not None:
            a += ["--symmetric", "--cipher-algo", "AES256"]
        else:
            a += ["--trust-model", "always", "--encrypt", "--recipient", self.recipient]
        if self.sign:
            a += ["--sign", "--local-user", self.sign]
        return a

    def encrypt_stream(self, write_plain, sink):
        """write_plain(fileobj) produces the tar bytes; `sink(chunk)` receives ciphertext. Returns nothing; raises on failure."""
        pr, pargs, pfds = self._pass_pipe()
        err = tempfile.TemporaryFile()
        p = subprocess.Popen(["gpg"] + self.encrypt_cmd_args() + pargs + ["--output", "-"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=err, pass_fds=pfds)
        if pr is not None:
            os.close(pr)

        def drain():
            for chunk in iter(lambda: p.stdout.read(1 << 20), b""):
                sink(chunk)
        th = threading.Thread(target=drain)
        th.start()
        try:
            write_plain(p.stdin)
        finally:
            try:
                p.stdin.close()
            except OSError:
                pass
            th.join()
            rc = p.wait()
        if rc != 0:
            err.seek(0)
            die("gpg encryption failed: " + err.read().decode("utf-8", "replace").strip()[-300:])

    def decrypt_stream(self, pkg: Path, consume):
        """consume(fileobj) reads plaintext. Returns the list of gpg status lines."""
        sr, sw = os.pipe()
        pr, pargs, pfds = self._pass_pipe()
        err = tempfile.TemporaryFile()
        p = subprocess.Popen(["gpg", "--batch", "--no-tty", "--status-fd", str(sw)] + pargs + ["--decrypt", str(pkg)],
                             stdout=subprocess.PIPE, stderr=err, pass_fds=(sw,) + tuple(pfds))
        os.close(sw)
        if pr is not None:
            os.close(pr)
        failure = None
        try:
            consume(p.stdout)
        except Exception as e:      # truncated/garbled plaintext: gpg's verdict below is the better message
            failure = e
        finally:
            while p.stdout.read(1 << 20):
                pass
            rc = p.wait()
        with os.fdopen(sr) as fh:
            status = fh.read().splitlines()
        if rc != 0 or not any("DECRYPTION_OKAY" in s for s in status):
            err.seek(0)
            die("decryption failed or the package was modified (%s)" % (err.read().decode("utf-8", "replace").strip().splitlines() or ["gpg exit %d" % rc])[-1][:200])
        if failure is not None:
            die("package content unreadable: %s" % failure)
        return status


def build_crypto(args, for_export: bool) -> Crypto:
    sign = getattr(args, "sign", None)
    pf = getattr(args, "passphrase_file", None)
    if pf:
        pw = Path(pf).read_text().rstrip("\r\n")
        if not pw:
            die("empty passphrase file")
        return Crypto(passphrase=pw, sign=sign)
    if getattr(args, "symmetric", False):
        if not sys.stdin.isatty():
            die("--symmetric reads the passphrase from a TTY; use --passphrase-file otherwise")
        pw = getpass.getpass("package passphrase: ")
        if for_export and getpass.getpass("repeat passphrase: ") != pw:
            die("passphrases differ")
        if not pw:
            die("empty passphrase")
        return Crypto(passphrase=pw, sign=sign)
    if for_export:
        rec = getattr(args, "recipient", None) or b.recipient()
        if not rec:
            die("no encryption chosen: pass --recipient KEY, --symmetric or --passphrase-file (no backup recipient is configured)")
        return Crypto(recipient=rec, sign=sign)
    return Crypto()      # public-key decrypt: gpg-agent / pinentry unlocks the secret key


# ---------------------------------------------------------------- export
class HashReader:
    def __init__(self, fh):
        self.fh, self.h, self.n = fh, hashlib.sha256(), 0

    def read(self, n=-1):
        d = self.fh.read(n)
        self.h.update(d)
        self.n += len(d)
        return d


def _versions(dump_server: str) -> dict:
    v = {"postgresql_server": dump_server, "macos": platform.mac_ver()[0], "python_cli": platform.python_version(),
         "ruby": c.ruby_version() or None}
    rt = c.base() / "runtime" / "ruby" / "bin" / "ruby"
    if rt.exists():
        v["ruby_runtime"] = c.out([str(rt), "-e", "print RUBY_VERSION"]) or None
    uv = c.base() / "runtime" / "identity-venv" / "bin" / "python"
    if uv.exists():
        v["python_identity"] = c.out([str(uv), "-c", "import platform;print(platform.python_version())"]) or None
    pgbin = c.pg_bin_dir()
    if pgbin:
        v["pg_dump"] = c.out([pgbin + "/pg_dump", "--version"])
    return v


def _read_state_json(cands):
    for rel in cands:
        f = c.base() / "state" / rel
        try:
            return rel, json.loads(f.read_text())
        except (OSError, ValueError):
            continue
    return None, None


def credentials_md(m: dict, include_secrets: bool) -> str:
    sec = json.loads((c.LOCAL_PROD_DIR / "migration" / "secrets.json").read_text())
    names = sorted({sec["prefix"] + e["secret"] for e in sec["env"]} | {sec["prefix"] + f["secret"] for f in sec["files"]})
    lines = ["# Credentials for the new Mac", "",
             "Package %s, created %s on %s." % (m["package_id"], m["created_at"], m["source"]["hostname"]), "",
             "This package %s secret values." % ("CONTAINS (inside the encryption) the" if include_secrets else "contains NO"), "",
             "## Re-fetch from Google Secret Manager (project `%s`)" % sec["project"], "",
             "Run `billie-production configure` on the new Mac after `gcloud auth login`. It reads these and writes `$BASE/secrets/*.env` (0640):", ""]
    lines += ["- `%s`" % n for n in names]
    lines += ["", "Not copied (the local database uses a passwordless URL plus `$BASE/state/pgpass`): "
              + ", ".join("`%s%s`" % (sec["prefix"], x["secret"]) for x in sec["not_copied"]) + ".", "",
              "## Never inside any package", "",
              "- The GPG **secret** key that decrypts daily backups (export it separately with `gpg --export-secret-keys`, store it offline).",
              "- Role passwords of the local PostgreSQL cluster: the new cluster generates its own in `$BASE/state/pgpass`.",
              "- Cloudflare Tunnel credentials unless `--include-secrets` was used: otherwise run `cloudflared tunnel login` and create or re-token the tunnel.", "",
              "## Logins on the new Mac", "",
              "`gcloud auth login`, `neonctl auth`, `npx -y wrangler@4 login`, `cloudflared tunnel login`.", ""]
    return "\n".join(lines)


def secrets_inventory() -> dict:
    inv = {}
    sd = c.base() / "secrets"
    if sd.is_dir():
        for f in sorted(sd.rglob("*")):
            if f.is_file():
                rel = str(f.relative_to(sd))
                names = []
                if f.suffix == ".env":
                    try:
                        names = sorted(l.split("=", 1)[0] for l in f.read_text().splitlines() if "=" in l and not l.lstrip().startswith("#"))
                    except OSError:
                        pass
                inv[rel] = names
    return inv


def default_output() -> Path:
    d = Path.home() / "BillieWeather-Migration"
    return d / ("billie-migration-%s.tar.gpg" % b.stamp())


def free_mb(p: Path) -> int:
    return shutil.disk_usage(str(c.nearest_existing(p))).free >> 20


def export(ctx, args) -> int:
    to = getattr(args, "to", None)
    out = None if to else Path(getattr(args, "output", None) or default_output())
    ssh_host = ssh_port = ssh_path = None
    if to:
        host, port = ownership.parse_ssh(to)
        ssh_host, ssh_port = host, port
        ssh_path = to[len("ssh://"):].split("/", 1)[1] if "/" in to[len("ssh://"):] else ""
        if not ssh_path:
            die("--to ssh://[user@]host[:port]/absolute/path/billie-migration.tar.gpg")
        ssh_path = "/" + ssh_path
    ctx.say("export: %s -> %s" % (c.base(), to or out))
    storage = c.base() / "storage"
    plan = ["fence this Mac first (failover --fence-local)" if args.fence else "no fencing (package is a point-in-time copy)",
            "pg_dump -Fc of %s under one snapshot, restore-verified in a scratch cluster%s" % (b.DB, " (skipped)" if args.skip_verify else ""),
            "storage: %s" % storage, "service definitions, versions, sync + coordinator checkpoints, CREDENTIALS.md",
            "secret VALUES %s" % ("INCLUDED (encrypted)" if args.include_secrets else "not included"),
            "encryption: %s" % ("passphrase" if (args.passphrase_file or args.symmetric) else "public key " + (args.recipient or b.recipient() or "(none configured)")),
            "delivery: " + ("ssh stream to %s:%s" % (ssh_host, ssh_path) if to else "file %s (0600)" % out)]
    for p in plan:
        ctx.say("  - " + p)
    if ctx.dry_run:
        if to:
            ctx.say("  + (dry-run) gpg ... | ssh %s%s 'umask 077; cat > %s.partial && mv %s.partial %s'" % (ssh_host, " -p " + ssh_port if ssh_port else "", ssh_path, ssh_path, ssh_path))
        ctx.emit({"dry_run": True, "plan": plan})
        return 0
    crypto = build_crypto(args, True)
    if crypto.mode == "public-key" and not b.gpg_fingerprint(crypto.recipient):
        die("GPG recipient %r not found in the keyring" % crypto.recipient)
    sess = None
    try:
        sess = PPsql(b.DB)
        sess.q("SELECT 1")
    except Exception as e:
        die("cannot reach the local Production database %s (%s). Start it: billie-production start postgres" % (b.DB, e))
    stage_parent = c.base() / "tmp"
    try:
        stage_parent.mkdir(parents=True, exist_ok=True)
        if not os.access(str(stage_parent), os.W_OK):
            raise OSError
    except OSError:
        stage_parent = Path(tempfile.gettempdir())
    size_mb = int(sess.q("SELECT pg_database_size(current_database())/1048576")[0])
    need = max(int(os.environ.get("BILLIE_MIGRATION_MIN_FREE_MB", "1024")), 2 * size_mb)
    if free_mb(stage_parent) < need:
        sess.close()
        die("not enough free disk for staging: need %d MB at %s" % (need, stage_parent))
    if args.fence:
        sess.close()
        try:
            ownership.fence_local(ctx)
        except ownership.OwnershipUnavailable as e:
            die("cannot fence: %s. Export without --fence is possible but the package then cannot be used with --take-ownership." % e)
        sess = PPsql(b.DB)
    stage = Path(tempfile.mkdtemp(prefix="export-", dir=str(stage_parent)))
    os.chmod(str(stage), 0o700)
    try:
        # 1. one snapshot: fingerprint + dump
        sess.q("BEGIN ISOLATION LEVEL REPEATABLE READ")
        snap = sess.q("SELECT pg_export_snapshot()")[0]
        server_version = sess.q("SHOW server_version")[0]
        wal_lsn = sess.q("SELECT pg_current_wal_lsn()::text")[0]
        slots = sess.q("SELECT slot_name || '|' || coalesce(confirmed_flush_lsn::text,'') FROM pg_replication_slots WHERE slot_type='logical'")
        ctx.say("  fingerprinting tables (snapshot %s)" % snap)
        fp = b.fingerprint(sess)
        (stage / "db").mkdir()
        dump = stage / "db" / "production.dump"
        ctx.say("  pg_dump")
        with open(str(dump), "wb") as fh:
            r = subprocess.run(svc_prefix() + [b.tool("pg_dump"), "-Fc", "--no-password", "--snapshot=" + snap] + pg_args(["-d", b.DB]),
                               stdout=fh, stderr=subprocess.PIPE)
        sess.q("ROLLBACK")
        sess.close()
        sess = None
        if r.returncode != 0:
            die("pg_dump failed: " + r.stderr.decode("utf-8", "replace").strip()[-300:])
        lst = subprocess.run([b.tool("pg_restore"), "--list", str(dump)], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        if lst.returncode != 0:
            die("pg_restore cannot read the new dump: " + lst.stderr.decode()[-200:])
        if not args.skip_verify:
            ctx.say("  verifying the dump by restoring it into a scratch cluster")
            sc = b.ScratchCluster(c.base() / "backups" / "scratch" if os.access(str(c.nearest_existing(c.base() / "backups")), os.W_OK) else Path(tempfile.gettempdir()))
            try:
                sc.start()
                with open(str(dump), "rb") as fh:
                    rr = subprocess.run(sc.restore_cmd(), stdin=fh, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                if rr.returncode != 0:
                    die("verification restore failed: " + rr.stderr.decode("utf-8", "replace").strip()[-300:])
                s2 = sc.session()
                try:
                    fp2 = b.fingerprint(s2)
                finally:
                    s2.close()
            finally:
                sc.cleanup()
            problems = b.compare(fp, fp2)
            if problems:
                die("dump verification FAILED: " + "; ".join(problems[:5]))
            ctx.say("  dump verified: %d tables, %d rows" % (len(fp["tables"]), sum(t["rows"] for t in fp["tables"].values())))
        # 2. metadata
        deploy_state = deploy.load_state()
        sync_rel, sync_state = _read_state_json(SYNC_CANDIDATES)
        coord = None
        try:
            cl = ownership.load_coordinator()
            coord = cl.status() if cl else None
        except Exception as e:      # a broken agent must not block a migration export
            coord = {"error": str(e)[:200]}
        if coord is None:
            _, coord = _read_state_json(COORD_CANDIDATES)
        coord_rec = {"record": coord, "available": coord is not None, "fenced_at_export": bool(args.fence),
                     "epoch": (coord or {}).get("epoch")}
        sync_rec = {"slots": [dict(zip(("slot", "confirmed_flush_lsn"), s.split("|", 1))) for s in slots], "source_wal_lsn_at_snapshot": wal_lsn,
                    "agent_status": sync_state, "agent_status_file": sync_rel, "default_slot_name": os.environ.get("BILLIE_SYNC_SLOT", "billie_neon_standby"),
                    "note": "LSNs belong to THIS cluster's WAL. The new cluster starts with a new slot; re-seed the Neon standby (sync setup/init) after import."}
        manifest = {"magic": MAGIC, "format_version": FORMAT_VERSION, "package_id": str(uuid.uuid4()), "created_at": c.now_iso(),
                    "source": {"hostname": socket.gethostname(), "base": str(c.base()), "release_sha": deploy_state.get("current"),
                               "previous_release_sha": deploy_state.get("previous"), "hardware": c.hardware(),
                               "versions": _versions(server_version)},
                    "database": {"name": b.DB, "member": "db/production.dump", "tables": fp["tables"], "constraints": fp["constraints"],
                                 "indexes": fp["indexes"], "sequences": fp["sequences"], "snapshot": snap},
                    "checkpoints": {"sync": sync_rec, "coordinator": coord_rec},
                    "includes_secrets": bool(args.include_secrets), "signed": bool(crypto.sign)}
        members = {}

        def write_plain(fh):
            tar = tarfile.open(fileobj=fh, mode="w|", format=tarfile.PAX_FORMAT)

            def add_bytes(name, data):
                ti = tarfile.TarInfo(name)
                ti.size, ti.mtime, ti.mode = len(data), int(datetime.datetime.now().timestamp()), 0o600
                tar.addfile(ti, io.BytesIO(data))
                members[name] = {"sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}

            def add_path(name, path):
                st = os.stat(str(path))
                ti = tarfile.TarInfo(name)
                ti.size, ti.mtime, ti.mode = st.st_size, int(st.st_mtime), 0o600
                with open(str(path), "rb") as src:
                    hr = HashReader(src)
                    tar.addfile(ti, hr)
                members[name] = {"sha256": hr.h.hexdigest(), "size": hr.n}

            add_bytes("CREDENTIALS.md", credentials_md(manifest, bool(args.include_secrets)).encode())
            add_path("db/production.dump", dump)
            add_bytes("services/deploy.json", json.dumps(deploy_state, indent=2, sort_keys=True).encode())
            add_bytes("services/secrets-inventory.json", json.dumps(secrets_inventory(), indent=2, sort_keys=True).encode())
            cfg = c.LOCAL_PROD_DIR / "config" / "production.env.example"
            if cfg.exists():
                add_bytes("services/production.env.example", cfg.read_bytes())
            for s in c.SERVICES:
                pl = Path(c.PLIST_DIR) / (c.LABEL_PREFIX + s + ".plist")
                if c.is_default_base() and pl.is_file():
                    try:
                        add_bytes("services/launchd/%s.plist" % (c.LABEL_PREFIX + s), pl.read_bytes())
                    except OSError:
                        pass
            add_bytes("checkpoints/sync.json", json.dumps(sync_rec, indent=2, sort_keys=True).encode())
            add_bytes("checkpoints/coordinator.json", json.dumps(coord_rec, indent=2, sort_keys=True).encode())
            nfiles = nbytes = skipped = 0
            if storage.is_dir():
                for root, dirs, files in os.walk(str(storage)):
                    dirs.sort()
                    for fn in sorted(files):
                        p = Path(root) / fn
                        if p.is_symlink() or not p.is_file():
                            skipped += 1
                            continue
                        add_path("storage/" + str(p.relative_to(storage)), p)
                        nfiles += 1
                        nbytes += members["storage/" + str(p.relative_to(storage))]["size"]
            manifest["storage"] = {"files": nfiles, "bytes": nbytes, "skipped_non_regular": skipped}
            if args.include_secrets:
                sd = c.base() / "secrets"
                if sd.is_dir():
                    for p in sorted(sd.rglob("*")):
                        if p.is_file() and not p.is_symlink():
                            add_path("secrets/" + str(p.relative_to(sd)), p)
            manifest["members"] = dict(members)
            data = json.dumps(manifest, indent=2, sort_keys=True).encode()
            ti = tarfile.TarInfo("manifest.json")
            ti.size, ti.mtime, ti.mode = len(data), int(datetime.datetime.now().timestamp()), 0o600
            tar.addfile(ti, io.BytesIO(data))
            tar.close()

        # 3. encrypt + deliver
        pkg_hash = hashlib.sha256()
        total = [0]
        proc = None
        partial = None
        if to:
            remote = "umask 077; cat > %s.partial && mv %s.partial %s" % (shlex.quote(ssh_path), shlex.quote(ssh_path), shlex.quote(ssh_path))
            proc = subprocess.Popen(["ssh"] + (["-p", ssh_port] if ssh_port else []) + [ssh_host, remote], stdin=subprocess.PIPE)
            sink_fh = proc.stdin
        else:
            if not out.parent.exists():
                out.parent.mkdir(parents=True, mode=0o700)
            partial = out.with_name(out.name + ".partial")
            sink_fh = os.fdopen(os.open(str(partial), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb")

        def sink(chunk):
            pkg_hash.update(chunk)
            total[0] += len(chunk)
            sink_fh.write(chunk)
        ctx.say("  encrypting (%s) and writing the package" % crypto.mode)
        try:
            crypto.encrypt_stream(write_plain, sink)
        except BaseException:
            sink_fh.close()
            if partial is not None and partial.exists():
                partial.unlink()
            if proc is not None:
                proc.wait()
            raise
        sink_fh.close()
        if proc is not None:
            if proc.wait() != 0:
                die("ssh delivery failed (exit %d); the remote .partial file may remain" % proc.returncode)
        else:
            os.replace(str(partial), str(out))
            (out.with_name(out.name + ".sha256")).write_text("%s  %s\n" % (pkg_hash.hexdigest(), out.name))
        ctx.say("export: done, %d bytes, sha256 %s" % (total[0], pkg_hash.hexdigest()))
        ctx.say("  verify on the receiving side with: import PACKAGE --expect-sha256 %s" % pkg_hash.hexdigest())
        ctx.log("export", package=manifest["package_id"], bytes=total[0], to=("ssh" if to else str(out)))
        ctx.emit({"ok": True, "package_id": manifest["package_id"], "sha256": pkg_hash.hexdigest(), "bytes": total[0], "path": str(out) if out else to})
        return 0
    finally:
        if sess is not None:
            sess.close()
        shutil.rmtree(str(stage), ignore_errors=True)


# ---------------------------------------------------------------- import
def safe_extract(fh, dest: Path) -> dict:
    """Stream-extract regular files and directories only; returns {member: (sha256, size)}."""
    seen = {}
    tar = tarfile.open(fileobj=fh, mode="r|")
    for ti in tar:
        name = ti.name
        parts = Path(name).parts
        if name.startswith("/") or ".." in parts or not parts:
            die("package member with an unsafe path: %r" % name)
        target = dest / name
        if ti.isdir():
            target.mkdir(parents=True, exist_ok=True)
            os.chmod(str(target), 0o700)
            continue
        if not ti.isreg():
            die("package member %r is not a regular file" % name)
        target.parent.mkdir(parents=True, exist_ok=True)
        h = hashlib.sha256()
        n = 0
        src = tar.extractfile(ti)
        with open(str(target), "wb") as out:
            for chunk in iter(lambda: src.read(1 << 20), b""):
                h.update(chunk)
                n += len(chunk)
                out.write(chunk)
        os.chmod(str(target), 0o600)
        seen[name] = (h.hexdigest(), n)
    return seen


def verify_manifest(dest: Path, seen: dict) -> dict:
    mf = dest / "manifest.json"
    if not mf.is_file():
        die("package has no manifest.json")
    try:
        m = json.loads(mf.read_text())
    except ValueError:
        die("manifest.json is not valid JSON")
    if m.get("magic") != MAGIC:
        die("not a BillieWeather migration package")
    if m.get("format_version") != FORMAT_VERSION:
        die("unsupported package format %r (this CLI reads format %d)" % (m.get("format_version"), FORMAT_VERSION))
    listed = m.get("members", {})
    bad = [n for n, e in listed.items() if seen.get(n) != (e["sha256"], e["size"])]
    missing = [n for n in listed if n not in seen]
    extra = [n for n in seen if n not in listed and n != "manifest.json"]
    if bad or missing or extra:
        die("integrity check FAILED: modified=%s missing=%s unexpected=%s" % (sorted(set(bad) - set(missing))[:5], missing[:5], extra[:5]))
    return m


def check_signature(status: list, args) -> str:
    good = [s.split() for s in status if "VALIDSIG" in s]
    fpr = good[0][2] if good and len(good[0]) > 2 else ""
    if getattr(args, "require_signature", False) or getattr(args, "signer", None):
        if not fpr:
            die("no valid signature on the package (--require-signature)")
        if getattr(args, "signer", None) and not fpr.upper().endswith(args.signer.upper().replace(" ", "")[-16:]):
            die("package signed by %s, expected %s" % (fpr, args.signer))
    return fpr


def running(svc: str) -> bool:
    if c.is_default_base():
        return bool(services._launchd_state(svc).get("pid"))
    return services._direct_pid(svc) is not None


def sha256_file(p: Path) -> str:
    return b.sha256_file(p)


def _tables_in(db: str) -> int:
    s = PPsql(db)
    try:
        return int(s.q("SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p') "
                       "AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_toast'")[0])
    finally:
        s.close()


def import_package(ctx, args) -> int:
    pkg = Path(args.package)
    if not pkg.is_file():
        die("no such package: %s" % pkg)
    if args.expect_sha256 and sha256_file(pkg) != args.expect_sha256.lower():
        die("package sha256 differs from --expect-sha256 (corrupted or substituted in transit)")
    ts = datetime.datetime.utcnow().strftime("%Y%m%d%H%M%S")
    live = b.DB
    new_db = "%s_import_%s" % (live, ts)
    old_db = "%s_old_%s" % (live, ts)
    ctx.say("import: %s into %s (database %s -> new %s)" % (pkg.name, c.base(), live, new_db))
    steps = ["decrypt + verify signature + verify manifest (sha256 of every member)",
             "refuse if the local cluster already holds a writable primary (override: --replace; the old database is renamed %s, never dropped)" % old_db,
             "restore db/production.dump into new database %s, compare tables/rows/md5 with the manifest" % new_db,
             "switch: rename %s -> %s; restore storage/; record checkpoints in state/import.json" % (new_db, live)]
    if args.take_ownership:
        steps.append("take write ownership (old Mac fenced first, coordinator claim), then start services")
    for s in steps:
        ctx.say("  - " + s)
    if ctx.dry_run:
        ctx.emit({"dry_run": True, "steps": steps})
        return 0
    crypto = build_crypto(args, False)
    parent = c.base() / "tmp"
    try:
        parent.mkdir(parents=True, exist_ok=True)
        if not os.access(str(parent), os.W_OK):
            raise OSError
    except OSError:
        parent = Path(tempfile.gettempdir())
    stage = Path(tempfile.mkdtemp(prefix="import-", dir=str(parent)))
    os.chmod(str(stage), 0o700)
    try:
        ctx.say("  decrypting")
        holder = {}
        status = crypto.decrypt_stream(pkg, lambda fh: holder.update(seen=safe_extract(fh, stage)))
        signer = check_signature(status, args)
        m = verify_manifest(stage, holder["seen"])
        ctx.say("  package %s from %s (release %s), %d members verified%s" % (m["package_id"], m["source"]["hostname"],
                (m["source"].get("release_sha") or "?")[:12], len(m["members"]), ", signed by " + signer if signer else ""))
        if args.verify_only:
            ctx.say("import: verify-only, nothing restored")
            ctx.emit({"ok": True, "verified": True, "package_id": m["package_id"]})
            return 0
        if args.take_ownership:
            if ownership.load_coordinator() is None:
                die("--take-ownership needs the coordinator client (Mac-agent workstream), which is not installed. Nothing was changed. "
                    "Import without --take-ownership to restore only; services stay stopped.")
        # ---- target cluster
        try:
            adm = PPsql("postgres")
            adm.q("SELECT 1")
        except Exception as e:
            die("local PostgreSQL cluster not reachable (%s): billie-production install, then start postgres" % e)
        try:
            exists = bool(adm.q("SELECT 1 FROM pg_database WHERE datname='%s'" % live))
            writable = False
            if exists:
                adm.close()
                adm = PPsql("postgres")
                n = _tables_in(live)
                recovering = adm.q("SELECT pg_is_in_recovery()")[0] == "t"
                writable = n > 0 and not recovering
            app_running = [s for s in ("rails", "identity") if running(s)]
            if (writable or app_running) and not args.replace:
                die("the local cluster already holds a writable primary (%s%s). Refusing. Use --replace to restore beside it "
                    "and swap (the current database is kept as %s_old_<ts>)." % ("database %s has data" % live if writable else "",
                                                                                 ("; running: " + ", ".join(app_running)) if app_running else "", live))
            adm.q("CREATE DATABASE %s OWNER billie_migrator TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'en_US.UTF-8' LC_CTYPE 'en_US.UTF-8'" % new_db)
            adm.q("REVOKE ALL ON DATABASE %s FROM PUBLIC" % new_db)
            adm.q("GRANT CONNECT ON DATABASE %s TO billie_rails_runtime, billie_identity_runtime, billie_migrator" % new_db)
        except SystemExit:
            adm.close()
            raise
        ctx.say("  restoring into %s" % new_db)
        with open(str(stage / "db" / "production.dump"), "rb") as fh:
            rr = subprocess.run(svc_prefix() + [b.tool("pg_restore"), "--exit-on-error", "--no-password"] + pg_args(["-d", new_db]),
                                stdin=fh, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        if rr.returncode != 0:
            adm.q("DROP DATABASE IF EXISTS %s" % new_db)
            adm.close()
            die("pg_restore failed: %s (the half-restored database was dropped; nothing else changed)" % rr.stderr.decode("utf-8", "replace").strip()[-300:])
        s = PPsql(new_db)
        try:
            fp = b.fingerprint(s)
        finally:
            s.close()
        src = {k: m["database"][k] for k in ("tables", "constraints", "indexes", "sequences")}
        problems = b.compare(src, fp)
        if problems:
            adm.close()
            die("restored database does NOT match the manifest (%s); left as %s for inspection, live database untouched" % ("; ".join(problems[:3]), new_db))
        ctx.say("  verified: %d tables, %d rows match the manifest" % (len(fp["tables"]), sum(t["rows"] for t in fp["tables"].values())))
        # ---- switch
        replaced = None
        if exists:
            ctx.say("  stopping application services")
            ns = argparse_ns(services=["rails", "identity", "worker", "scheduler", "agent"], disable=False)
            services.stop(ctx, ns)
            adm.q("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='%s' AND usename IN ('billie_rails_runtime','billie_identity_runtime')" % live)
            others = adm.q("SELECT count(*) FROM pg_stat_activity WHERE datname='%s' AND pid<>pg_backend_pid()" % live)[0]
            if others != "0":
                adm.close()
                die("other sessions still use %s; close them and rerun (restored copy kept as %s)" % (live, new_db))
            adm.q("ALTER DATABASE %s RENAME TO %s" % (live, old_db))
            replaced = old_db
        adm.q("ALTER DATABASE %s RENAME TO %s" % (new_db, live))
        adm.close()
        ctx.say("  database %s is now the imported data%s" % (live, "; previous kept as " + old_db if replaced else ""))
        # ---- storage
        sroot = c.base() / "storage"
        pre = svc_prefix("rails")
        has = (stage / "storage").is_dir()
        if sroot.is_dir() and any(sroot.iterdir()) and has:
            aside = c.base() / ("storage.old-" + ts)
            subprocess.run(pre + ["mv", str(sroot), str(aside)], check=True)
            ctx.say("  previous storage kept at %s" % aside)
        subprocess.run(pre + ["mkdir", "-p", str(sroot)], check=True)
        if has:
            tarc = subprocess.Popen(["tar", "-c", "-C", str(stage / "storage"), "."], stdout=subprocess.PIPE)
            tarx = subprocess.run(pre + ["tar", "-x", "-C", str(sroot)], stdin=tarc.stdout)
            tarc.stdout.close()
            if tarc.wait() != 0 or tarx.returncode != 0:
                die("restoring storage failed")
            ctx.say("  storage restored (%d files)" % m.get("storage", {}).get("files", 0))
        # ---- checkpoints
        rec = {"imported_at": c.now_iso(), "package_id": m["package_id"], "package_sha256": sha256_file(pkg), "source_host": m["source"]["hostname"],
               "release_sha": m["source"].get("release_sha"), "database": live, "previous_database": replaced, "signer": signer or None,
               "sync_checkpoint": m["checkpoints"]["sync"], "coordinator_checkpoint": m["checkpoints"]["coordinator"],
               "needs": ["billie-production deploy --sha %s" % (m["source"].get("release_sha") or "<sha>"), "billie-production configure",
                         "sync setup/seed for the Neon standby (new cluster, new slot)"]}
        sd = c.base() / "state"
        sd.mkdir(parents=True, exist_ok=True)
        (sd / "import.json").write_text(json.dumps(rec, indent=2, sort_keys=True) + "\n")
        shutil.copyfile(str(stage / "manifest.json"), str(sd / "imported-manifest.json"))
        ctx.log("import", package=m["package_id"], database=live)
        code = 0
        if args.take_ownership:
            try:
                res = ownership.take_ownership(ctx, args, m)
                rec["ownership"] = res
                (sd / "import.json").write_text(json.dumps(rec, indent=2, sort_keys=True) + "\n")
                ctx.say("  ownership claimed (epoch %s); starting services" % res.get("epoch"))
                services.start(ctx, argparse_ns(services=None))
            except ownership.OwnershipUnavailable as e:
                ctx.say("import: restored, but ownership NOT taken: %s. Services stay stopped." % e)
                code = 6
        if code == 0:
            ctx.say("import: done. Next: %s" % "; ".join(rec["needs"]))
        ctx.emit({"ok": code == 0, "database": live, "previous_database": replaced, "package_id": m["package_id"]})
        return code
    finally:
        shutil.rmtree(str(stage), ignore_errors=True)


class argparse_ns:
    def __init__(self, **kw):
        self.__dict__.update(kw)
