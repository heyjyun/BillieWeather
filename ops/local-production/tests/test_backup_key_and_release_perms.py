"""billie-production backup-key (scratch base, real gpg, no sudo) and the deploy step that makes log/ and tmp/ writable."""
import contextlib
import io
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

LP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(LP / "lib"))
from billie_prod import backupkey, common as c, deploy  # noqa: E402


class Args:
    recipient = None


@unittest.skipUnless(shutil.which("gpg"), "needs gpg")
class BackupKey(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = Path(tempfile.mkdtemp(prefix="bk"))
        cls.owner = tempfile.mkdtemp(prefix="bko", dir="/tmp")
        os.chmod(cls.owner, 0o700)
        cls.saved = dict(os.environ)
        os.environ.update(BILLIE_PROD_BASE=str(cls.base), GNUPGHOME=cls.owner, BILLIE_BACKUP_CONFIG="/nonexistent")
        os.environ.pop("BILLIE_BACKUP_GPG_RECIPIENT", None)
        r = subprocess.run(["gpg", "--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--quick-generate-key",
                            "bk-test@example.invalid", "default", "default", "never"], capture_output=True)
        assert r.returncode == 0, r.stderr
        out = subprocess.run(["gpg", "--batch", "--with-colons", "--fingerprint", "bk-test@example.invalid"],
                             capture_output=True, text=True).stdout
        cls.fpr = [l.split(":")[9] for l in out.splitlines() if l.startswith("fpr:")][0]

    @classmethod
    def tearDownClass(cls):
        subprocess.run(["gpgconf", "--kill", "gpg-agent"], env=dict(os.environ, GNUPGHOME=cls.owner), capture_output=True)
        os.environ.clear()
        os.environ.update(cls.saved)
        shutil.rmtree(cls.base, ignore_errors=True)
        shutil.rmtree(cls.owner, ignore_errors=True)

    def run_cmd(self, recipient=None, dry=False):
        a = Args()
        a.recipient = recipient
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            rc = backupkey.run(c.Ctx(dry_run=dry), a)
        return rc, buf.getvalue()

    def test_1_dry_run_changes_nothing(self):
        rc, _ = self.run_cmd(self.fpr, dry=True)
        self.assertEqual(rc, 0)
        self.assertFalse((self.base / "state" / "gnupg").exists())

    def test_2_no_recipient_fails(self):
        rc, out = self.run_cmd()
        self.assertEqual(rc, 1)
        self.assertIn("no recipient", out)

    def test_3_installs_public_key_only_and_writes_env(self):
        rc, out = self.run_cmd(self.fpr)
        self.assertEqual(rc, 0, out)
        ring, envf = backupkey.paths()
        self.assertEqual(stat.S_IMODE(ring.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE(envf.stat().st_mode), 0o640)
        lines = envf.read_text().splitlines()
        self.assertIn("BILLIE_BACKUP_GPG_RECIPIENT=" + self.fpr, lines)
        self.assertIn("GNUPGHOME=" + str(ring), lines)
        sec = subprocess.run(["gpg", "--batch", "--list-secret-keys", "--with-colons"], env=dict(os.environ, GNUPGHOME=str(ring)),
                             capture_output=True, text=True).stdout
        self.assertEqual(sec.strip(), "")
        self.assertNotIn(self.fpr + "secret", out)
        # the file parses with the strict run-service parser
        r = subprocess.run([sys.executable, "-I", str(LP / "lib" / "billie_prod" / "envfile.py"), str(envf)], capture_output=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn(b"BILLIE_BACKUP_GPG_RECIPIENT=" + self.fpr.encode(), r.stdout)
        # repeatable
        self.assertEqual(self.run_cmd(self.fpr)[0], 0)

    def test_4_service_keyring_encrypts_but_cannot_decrypt(self):
        ring, _ = backupkey.paths()
        env = dict(os.environ, GNUPGHOME=str(ring))
        e = subprocess.run(["gpg", "--batch", "--trust-model", "always", "--encrypt", "--recipient", self.fpr], input=b"x", env=env, capture_output=True)
        self.assertEqual(e.returncode, 0)
        d = subprocess.run(["gpg", "--batch", "--decrypt"], input=e.stdout, env=env, capture_output=True)
        self.assertNotEqual(d.returncode, 0)

    def test_5_refuses_secret_material(self):
        sec = subprocess.run(["gpg", "--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--export-secret-keys", self.fpr],
                             capture_output=True).stdout
        self.assertTrue(backupkey.has_secret_packets(sec))
        pub = subprocess.run(["gpg", "--batch", "--export", self.fpr], capture_output=True).stdout
        self.assertFalse(backupkey.has_secret_packets(pub))
        orig = backupkey._gpg
        try:
            backupkey._gpg = lambda *a, **k: subprocess.CompletedProcess([], 0, stdout=sec, stderr=b"")
            with self.assertRaises(SystemExit):
                backupkey.public_export(self.fpr)
        finally:
            backupkey._gpg = orig

    def test_6_refuses_keyring_with_secret_key(self):
        ring, envf = backupkey.paths()
        env = dict(os.environ, GNUPGHOME=str(ring))
        r = subprocess.run(["gpg", "--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--quick-generate-key",
                            "stray@example.invalid", "default", "default", "never"], env=env, capture_output=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        rc, out = self.run_cmd(self.fpr)
        self.assertEqual(rc, 1)
        self.assertIn("secret key material", out)
        subprocess.run(["gpgconf", "--kill", "gpg-agent"], env=env, capture_output=True)

    def test_7_unknown_recipient(self):
        rc, out = self.run_cmd("nobody@example.invalid")
        self.assertEqual(rc, 1)
        self.assertIn("no public key", out)

    def test_8_env_line_quoting(self):
        self.assertEqual(backupkey.env_line("K", "abc/def"), "K=abc/def\n")
        self.assertEqual(backupkey.env_line("K", "a b"), "K='a b'\n")
        with self.assertRaises(SystemExit):
            backupkey.env_line("K", "a'b")


class ReleasePerms(unittest.TestCase):
    def test_log_and_tmp_group_writable_setgid(self):
        rel = Path(tempfile.mkdtemp(prefix="rp"))
        try:
            (rel / "log").mkdir(mode=0o750)
            (rel / "tmp").mkdir(mode=0o750)
            (rel / "log" / "avo.log").write_text("x")
            os.chmod(str(rel / "log" / "avo.log"), 0o640)
            (rel / "tmp" / "run.sh").write_text("x")
            os.chmod(str(rel / "tmp" / "run.sh"), 0o750)
            deploy.prepare_runtime_dirs(rel, gid=os.getgid())
            for n in deploy.RUNTIME_WRITABLE:
                st = (rel / n).stat()
                self.assertTrue(stat.S_ISDIR(st.st_mode), n)
                self.assertEqual(st.st_mode & 0o2070, 0o2070, n)
                self.assertEqual(st.st_gid, os.getgid())
            self.assertEqual(stat.S_IMODE((rel / "log" / "avo.log").stat().st_mode), 0o660)
            self.assertEqual(stat.S_IMODE((rel / "tmp" / "run.sh").stat().st_mode), 0o770)
            self.assertEqual((rel / "log").stat().st_mode & 0o007, 0)
            deploy.prepare_runtime_dirs(rel, gid=os.getgid())  # idempotent
            deploy.prepare_runtime_dirs(rel)  # auto gid: no service group on a scratch Mac, mode logic only
        finally:
            shutil.rmtree(rel, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
