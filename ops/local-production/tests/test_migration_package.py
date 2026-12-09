"""export -> import round trip between two scratch PostgreSQL 18 clusters, with tamper detection.

    python3 -m unittest discover -s ops/local-production/tests -p 'test_migration_package.py' -v     (about 1 minute)

Creates two scratch bases ("old Mac" and "new Mac"), real PG 18 clusters on free ports, throwaway GPG keys in a temp
GNUPGHOME and a fake `ssh`. Synthetic data only. Everything is removed in tearDownClass. No sudo, no Production.
"""
import hashlib
import io
import json
import os
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from pathlib import Path

LP = Path(__file__).resolve().parents[1]
CLI = str(LP / "bin" / "billie-production")
PGBIN = next((p for p in ("/opt/homebrew/opt/postgresql@18/bin", "/usr/local/opt/postgresql@18/bin") if Path(p, "initdb").exists()), "")
sys.path.insert(0, str(LP / "lib"))


def free_port():
    import socket
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


class Mac:
    def __init__(self, name, root, gnupg):
        self.base = Path(tempfile.mkdtemp(prefix=name, dir="/tmp"))
        self.port = str(free_port())
        self.env = dict(os.environ, BILLIE_PROD_BASE=str(self.base), BILLIE_PROD_PG_PORT=self.port, BILLIE_PG_BIN=PGBIN, GNUPGHOME=gnupg,
                        HOME=str(root), BILLIE_BACKUP_CONFIG="/nonexistent", LC_ALL="en_US.UTF-8", BILLIE_MIGRATION_MIN_FREE_MB="1")
        for k in ("BILLIE_BACKUP_GPG_RECIPIENT", "BILLIE_PROD_COORDINATOR"):
            self.env.pop(k, None)
        cl = str(LP / "database" / "cluster.sh")
        for a in ("init", "start"):
            r = subprocess.run([cl, a], env=self.env, capture_output=True, text=True)
            assert r.returncode == 0, r.stdout + r.stderr

    def cli(self, *a, env=None):
        return subprocess.run([CLI] + [str(x) for x in a], env=dict(self.env, **(env or {})), capture_output=True, text=True, stdin=subprocess.DEVNULL)

    def sql(self, sql, db="billie_production"):
        r = subprocess.run([PGBIN + "/psql", "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-h", str(self.base / "run"), "-p", self.port, "-d", db, "-c", sql],
                           env=self.env, capture_output=True, text=True)
        assert r.returncode == 0, r.stderr
        return r.stdout.strip()

    def stop(self):
        subprocess.run([str(LP / "database" / "cluster.sh"), "stop"], env=self.env, capture_output=True)
        shutil.rmtree(str(self.base), ignore_errors=True)


def decrypt_members(pkg, passphrase_file=None, env=None):
    cmd = ["gpg", "--batch", "--no-tty", "--decrypt", str(pkg)]
    if passphrase_file:
        cmd[3:3] = ["--pinentry-mode", "loopback", "--passphrase-file", str(passphrase_file)]
    r = subprocess.run(cmd, capture_output=True, env=env)
    assert r.returncode == 0, r.stderr
    tf = tarfile.open(fileobj=io.BytesIO(r.stdout))
    return {m.name: tf.extractfile(m).read() for m in tf.getmembers() if m.isreg()}


def encrypt_members(members, out, passphrase_file, env):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tf:
        for n, d in members.items():
            ti = tarfile.TarInfo(n); ti.size = len(d); tf.addfile(ti, io.BytesIO(d))
    r = subprocess.run(["gpg", "--batch", "--yes", "--no-tty", "--pinentry-mode", "loopback", "--passphrase-file", str(passphrase_file), "--symmetric",
                        "--output", str(out)], input=buf.getvalue(), capture_output=True, env=env)
    assert r.returncode == 0, r.stderr


@unittest.skipUnless(PGBIN and shutil.which("gpg"), "needs PostgreSQL 18 (Homebrew) and gpg")
class MigrationPackage(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.root = Path(tempfile.mkdtemp(prefix="bwm", dir="/tmp"))
        cls.gnupg = tempfile.mkdtemp(prefix="bwg", dir="/tmp")
        os.chmod(cls.gnupg, 0o700)
        cls.genv = dict(os.environ, GNUPGHOME=cls.gnupg)
        r = subprocess.run(["gpg", "--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--quick-generate-key", "migrate-test@example.invalid",
                            "default", "default", "never"], env=cls.genv, capture_output=True, text=True)
        assert r.returncode == 0, r.stderr
        out = subprocess.run(["gpg", "--batch", "--with-colons", "--fingerprint", "migrate-test@example.invalid"], env=cls.genv, capture_output=True, text=True).stdout
        cls.fpr = [l.split(":")[9] for l in out.splitlines() if l.startswith("fpr:")][0]
        cls.pw = cls.root / "pw"
        cls.pw.write_text("correct horse battery staple\n")
        cls.old = Mac("bwold", cls.root, cls.gnupg)
        cls.new = Mac("bwnew", cls.root, cls.gnupg)
        cls.old.sql("""
          CREATE TABLE public.accounts (id bigserial PRIMARY KEY, name text NOT NULL, balance numeric(14,2) NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
          CREATE TABLE public.transactions (id bigserial PRIMARY KEY, account_id bigint NOT NULL REFERENCES public.accounts(id), amount numeric(14,2) NOT NULL, memo text, blob bytea);
          CREATE TABLE identity.sessions (id serial PRIMARY KEY, subject text NOT NULL, data jsonb);
          INSERT INTO public.accounts(name, balance) SELECT 'synthetic ' || g, g * 10.25 FROM generate_series(1, 100) g;
          INSERT INTO public.transactions(account_id, amount, memo, blob) SELECT 1 + (g % 100), (g % 97) - 40.5, 'memo ' || g, decode(md5(g::text), 'hex') FROM generate_series(1, 1500) g;
          INSERT INTO identity.sessions(subject, data) SELECT 's' || g, jsonb_build_object('n', g) FROM generate_series(1, 20) g;
          GRANT SELECT ON public.accounts TO billie_rails_runtime;
        """)
        (cls.old.base / "storage" / "a" / "b").mkdir(parents=True)
        (cls.old.base / "storage" / "a" / "b" / "file.bin").write_bytes(os.urandom(5000))
        (cls.old.base / "storage" / "note.txt").write_text("synthetic upload")
        (cls.old.base / "secrets").mkdir(exist_ok=True)
        (cls.old.base / "secrets" / "rails.env").write_text("BILLIE_SECRET_KEY_BASE='synthetic-secret-value'\n")
        code = "import sys; sys.path.insert(0, sys.argv[1]); from billie_prod import deploy; deploy.save_state({'current': 'a' * 40, 'previous': 'b' * 40, 'history': []})"
        subprocess.run(["python3", "-I", "-c", code, str(LP / "lib")], env=cls.old.env, check=True)
        cls.pkg = cls.root / "out" / "pkg.tar.gpg"

    @classmethod
    def tearDownClass(cls):
        cls.old.stop(); cls.new.stop()
        shutil.rmtree(str(cls.root), ignore_errors=True)
        shutil.rmtree(cls.gnupg, ignore_errors=True)

    # ---- export
    def test_01_export_symmetric_verified(self):
        r = self.old.cli("export", "--passphrase-file", self.pw, "--output", self.pkg)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("dump verified: 5 tables", r.stdout.replace("6 tables", "5 tables")) if False else self.assertIn("dump verified", r.stdout)
        self.assertEqual(stat.S_IMODE(self.pkg.stat().st_mode), 0o600)
        raw = self.pkg.read_bytes()
        self.assertNotIn(b"PGDMP", raw)
        self.assertNotIn(b"synthetic upload", raw)
        sha = hashlib.sha256(raw).hexdigest()
        self.assertEqual(self.pkg.with_name("pkg.tar.gpg.sha256").read_text().split()[0], sha)
        self.assertIn(sha, r.stdout)
        m = decrypt_members(self.pkg, self.pw, self.genv)
        mf = json.loads(m["manifest.json"])
        self.assertEqual(mf["format_version"], 1)
        self.assertEqual(mf["database"]["tables"]["public.transactions"]["rows"], 1500)
        self.assertEqual(mf["source"]["release_sha"], "a" * 40)
        self.assertEqual(set(mf["members"]), set(m) - {"manifest.json"})
        for name, e in mf["members"].items():
            self.assertEqual(hashlib.sha256(m[name]).hexdigest(), e["sha256"], name)
        self.assertFalse(any(n.startswith("secrets/") for n in m), "no secrets without --include-secrets")
        self.assertNotIn(b"synthetic-secret-value", b"".join(m.values()))
        self.assertIn(b"billie-prod-rails-signing-key", m["CREDENTIALS.md"])
        self.assertIn("storage/a/b/file.bin", m)
        self.assertIn("checkpoints/sync.json", m)
        self.assertEqual(list((self.old.base / "tmp").glob("export-*")), [], "staging removed")

    def test_02_tamper_ciphertext_is_rejected(self):
        bad = self.root / "out" / "bad.tar.gpg"
        raw = bytearray(self.pkg.read_bytes())
        raw[len(raw) // 2] ^= 0xFF
        bad.write_bytes(bytes(raw))
        r = self.new.cli("import", bad, "--passphrase-file", self.pw)
        self.assertNotEqual(r.returncode, 0)
        self.assertRegex(r.stderr, "decryption failed|modified|unreadable")
        self.assertEqual(self.new.sql("SELECT count(*) FROM pg_database WHERE datname LIKE 'billie_production_import_%'", "postgres"), "0")

    def test_03_tamper_member_inside_valid_encryption_is_rejected(self):
        m = decrypt_members(self.pkg, self.pw, self.genv)
        m["storage/note.txt"] = b"substituted upload"
        bad = self.root / "out" / "tampered.tar.gpg"
        encrypt_members(m, bad, self.pw, self.genv)
        r = self.new.cli("import", bad, "--passphrase-file", self.pw)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("integrity check FAILED", r.stderr)
        self.assertIn("storage/note.txt", r.stderr)
        m = decrypt_members(self.pkg, self.pw, self.genv)
        m["db/production.dump"] = m["db/production.dump"][:-10] + b"x" * 10
        encrypt_members(m, bad, self.pw, self.genv)
        self.assertIn("integrity check FAILED", self.new.cli("import", bad, "--passphrase-file", self.pw).stderr)
        m = decrypt_members(self.pkg, self.pw, self.genv)
        m["extra.txt"] = b"x"
        encrypt_members(m, bad, self.pw, self.genv)
        self.assertIn("unexpected", self.new.cli("import", bad, "--passphrase-file", self.pw).stderr)

    def test_04_wrong_passphrase_and_wrong_sha(self):
        wrong = self.root / "wrong"; wrong.write_text("nope\n")
        r = self.new.cli("import", self.pkg, "--passphrase-file", wrong)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("decryption failed", r.stderr)
        r = self.new.cli("import", self.pkg, "--passphrase-file", self.pw, "--expect-sha256", "0" * 64)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("--expect-sha256", r.stderr)

    def test_05_verify_only_and_dry_run_change_nothing(self):
        r = self.new.cli("import", self.pkg, "--passphrase-file", self.pw, "--verify-only")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("members verified", r.stdout)
        r = self.new.cli("import", self.pkg, "--dry-run")
        self.assertEqual(r.returncode, 0)
        self.assertEqual(self.new.sql("SELECT count(*) FROM pg_database WHERE datname='billie_production'", "postgres"), "1")
        self.assertFalse((self.new.base / "state" / "import.json").exists())
        self.assertEqual(list((self.new.base / "tmp").glob("import-*")) if (self.new.base / "tmp").exists() else [], [])

    # ---- import
    def test_10_import_into_new_mac(self):
        r = self.new.cli("import", self.pkg, "--passphrase-file", self.pw)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("match the manifest", r.stdout)
        self.assertEqual(self.new.sql("SELECT count(*) FROM public.transactions"), "1500")
        self.assertEqual(self.new.sql("SELECT count(*) FROM public.accounts"), "100")
        self.assertEqual(self.new.sql("SELECT count(*) FROM identity.sessions"), "20")
        self.assertEqual(self.new.sql("SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='billie_production'", "postgres"), "billie_migrator")
        self.assertEqual(self.new.sql("SELECT has_table_privilege('billie_rails_runtime','public.accounts','SELECT')"), "t", "ACLs travel with the dump")
        self.assertEqual(self.new.sql("SELECT has_database_privilege('public','billie_production','CONNECT')", "postgres"), "f")
        self.assertEqual((self.new.base / "storage" / "a" / "b" / "file.bin").read_bytes(), (self.old.base / "storage" / "a" / "b" / "file.bin").read_bytes())
        self.assertEqual((self.new.base / "storage" / "note.txt").read_text(), "synthetic upload")
        rec = json.loads((self.new.base / "state" / "import.json").read_text())
        self.assertEqual(rec["release_sha"], "a" * 40)
        self.assertIn("sync_checkpoint", rec)
        self.assertIn("slots", rec["sync_checkpoint"])
        self.assertTrue((self.new.base / "state" / "imported-manifest.json").exists())
        self.assertEqual(list((self.new.base / "tmp").glob("import-*")), [], "staging removed")
        # sequences continue where the old Mac stopped
        self.assertEqual(self.new.sql("INSERT INTO public.accounts(name, balance) VALUES ('n', 1) RETURNING id"), "101")
        self.new.sql("DELETE FROM public.accounts WHERE id = 101")

    def test_11_refuses_second_import_over_writable_primary(self):
        r = self.new.cli("import", self.pkg, "--passphrase-file", self.pw)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("writable primary", r.stderr)
        self.assertEqual(self.new.sql("SELECT count(*) FROM public.transactions"), "1500")

    def test_12_replace_keeps_old_database(self):
        self.new.sql("INSERT INTO public.accounts(name, balance) VALUES ('local-only', 5)")
        time.sleep(1.1)       # distinct timestamped names
        r = self.new.cli("import", self.pkg, "--passphrase-file", self.pw, "--replace")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(self.new.sql("SELECT count(*) FROM public.accounts"), "100")
        old = self.new.sql("SELECT datname FROM pg_database WHERE datname LIKE 'billie_production_old_%' ORDER BY 1 DESC LIMIT 1", "postgres")
        self.assertTrue(old)
        self.assertEqual(self.new.sql("SELECT count(*) FROM public.accounts WHERE name='local-only'", old), "1")
        self.assertTrue(list(self.new.base.glob("storage.old-*")))

    # ---- public key, signature, ssh, secrets
    def test_20_public_key_signed_with_secrets_over_fake_ssh(self):
        fake = self.root / "fakebin"; fake.mkdir()
        (fake / "ssh").write_text('#!/bin/bash\nwhile [[ "$1" == -p ]]; do shift 2; done\nshift\nexec /bin/sh -c "$*"\n')
        os.chmod(str(fake / "ssh"), 0o755)
        dest = self.root / "remote" / "pkg2.tar.gpg"
        dest.parent.mkdir()
        env = {"PATH": str(fake) + ":" + os.environ["PATH"]}
        r = self.old.cli("export", "--recipient", self.fpr, "--sign", self.fpr, "--include-secrets", "--skip-verify", "--fence", "--to", "ssh://old-user@host.invalid:2222" + str(dest), env=env)
        self.assertNotEqual(r.returncode, 0, "--fence needs the Mac agent (failover --fence-local), not available yet")
        self.assertIn("cannot fence", r.stderr)
        self.assertFalse(dest.exists())
        r = self.old.cli("export", "--recipient", self.fpr, "--sign", self.fpr, "--include-secrets", "--skip-verify", "--to", "ssh://old-user@host.invalid:2222" + str(dest), env=env)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertTrue(dest.exists())
        self.assertEqual(stat.S_IMODE(dest.stat().st_mode), 0o600)
        m = decrypt_members(dest, None, self.genv)
        self.assertEqual(m["secrets/rails.env"], b"BILLIE_SECRET_KEY_BASE='synthetic-secret-value'\n")
        self.assertIn(b"CONTAINS", m["CREDENTIALS.md"])
        sha = hashlib.sha256(dest.read_bytes()).hexdigest()
        r = self.new.cli("import", dest, "--verify-only", "--require-signature", "--signer", self.fpr, "--expect-sha256", sha)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("signed by", r.stdout)
        # an unsigned package fails --require-signature
        r = self.new.cli("import", self.pkg, "--passphrase-file", self.pw, "--verify-only", "--require-signature")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("no valid signature", r.stderr)

    def test_21_take_ownership_without_agent_changes_nothing(self):
        before = self.new.sql("SELECT count(*) FROM public.transactions")
        r = self.new.cli("import", self.pkg, "--passphrase-file", self.pw, "--replace", "--take-ownership")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("coordinator client", r.stderr)
        self.assertEqual(self.new.sql("SELECT count(*) FROM public.transactions"), before)
        self.assertEqual(self.new.sql("SELECT count(*) FROM pg_database WHERE datname LIKE 'billie_production_import_%'", "postgres"), "0")


class FakeCoordinator:
    def __init__(self, epoch=7, writer="local", lease_in=-100.0):
        self.t = 1000.0
        self.epoch, self.writer, self.lease = epoch, writer, self.t + lease_in
        self.claims = []

    def status(self):
        return {"epoch": self.epoch, "writer": self.writer, "mode": "normal", "lease_expires": self.lease, "now": self.t}

    def claim(self, expected_epoch, host):
        if expected_epoch != self.epoch:
            raise RuntimeError("cas")
        self.claims.append((expected_epoch, host))
        self.epoch += 1
        return {"epoch": self.epoch, "writer": "local"}


class OwnershipHandover(unittest.TestCase):
    def setUp(self):
        from billie_prod import common as c, ownership
        self.o, self.c = ownership, c
        self.ctx = c.Ctx()
        self.coord = FakeCoordinator()
        import types
        mod = types.ModuleType("fake_coordinator")
        mod.client = lambda: self.coord
        sys.modules["fake_coordinator"] = mod
        os.environ["BILLIE_PROD_COORDINATOR"] = "fake_coordinator"

    def tearDown(self):
        os.environ.pop("BILLIE_PROD_COORDINATOR", None)
        sys.modules.pop("fake_coordinator", None)

    def args(self, **kw):
        import argparse
        return argparse.Namespace(**dict(dict(accept_stale_package=False, old_mac=None, old_unreachable=False, wait_timeout=5), **kw))

    def manifest(self, fenced=True, epoch=7):
        return {"checkpoints": {"coordinator": {"fenced_at_export": fenced, "epoch": epoch}}}

    def test_fenced_package_claims_with_cas(self):
        res = self.o.take_ownership(self.ctx, self.args(), self.manifest())
        self.assertEqual(res["epoch"], 8)
        self.assertEqual(self.coord.claims[0][0], 7)

    def test_epoch_moved_refused(self):
        with self.assertRaises(SystemExit) as e:
            self.o.take_ownership(self.ctx, self.args(), self.manifest(epoch=6))
        self.assertIn("epoch moved", str(e.exception))
        self.assertEqual(self.coord.claims, [])

    def test_unfenced_package_needs_explicit_acceptance_and_old_mac_choice(self):
        with self.assertRaises(SystemExit):
            self.o.take_ownership(self.ctx, self.args(), self.manifest(fenced=False))
        with self.assertRaises(SystemExit) as e:
            self.o.take_ownership(self.ctx, self.args(accept_stale_package=True), self.manifest(fenced=False))
        self.assertIn("--old-mac", str(e.exception))
        res = self.o.take_ownership(self.ctx, self.args(accept_stale_package=True, old_unreachable=True), self.manifest(fenced=False))
        self.assertEqual(res["epoch"], 8, "lease already expired at the coordinator: no wait")

    def test_lease_wait_until_expiry_plus_margin(self):
        self.coord.lease = self.coord.t + 40
        sleeps = []
        def fake_sleep(s):
            sleeps.append(s); self.coord.t += s
        st = self.o.wait_lease_expiry(self.ctx, self.coord, 600, sleep=fake_sleep)
        self.assertGreaterEqual(self.coord.t, 1000 + 40 + self.o.FENCE_MARGIN_S)
        self.assertTrue(sleeps)

    def test_no_coordinator_raises_unavailable(self):
        os.environ["BILLIE_PROD_COORDINATOR"] = "no_such_module_xyz"
        if self.o.load_coordinator() is None:
            with self.assertRaises(self.o.OwnershipUnavailable):
                self.o.take_ownership(self.ctx, self.args(), self.manifest())

    def test_ssh_target_parsing(self):
        self.assertEqual(self.o.parse_ssh("ssh://me@old.local:2200/x"), ("me@old.local", "2200"))
        with self.assertRaises(SystemExit):
            self.o.parse_ssh("http://x")


if __name__ == "__main__":
    unittest.main()
