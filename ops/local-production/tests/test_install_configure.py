"""install / configure / uninstall tests with fake brew, mise, uv, gcloud on PATH (no network, no sudo, no Production).

    python3 -m unittest discover -s ops/local-production/tests -p 'test_install_*.py' -v
"""
import json
import os
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

LP = Path(__file__).resolve().parents[1]
CLI = str(LP / "bin" / "billie-production")


def write_exe(path, text):
    Path(path).write_text("#!/bin/bash\n" + text)
    os.chmod(str(path), 0o755)


class Fake:
    """A scratch world: base, HOME, fake tools whose state lives in files."""

    def __init__(self):
        self.root = Path(tempfile.mkdtemp(prefix="bwi"))
        self.base = self.root / "base"
        self.home = self.root / "home"
        self.bin = self.root / "bin"
        self.st = self.root / "fake-state"
        for d in (self.home, self.bin, self.st):
            d.mkdir()
        (self.home / ".cloudflared").mkdir()
        (self.home / ".cloudflared" / "cert.pem").write_text("x")
        s = str(self.st)
        write_exe(self.bin / "brew", 'echo "brew $*" >> %s/calls\nif [[ "$1" == list ]]; then cat %s/brew.installed 2>/dev/null; exit 0; fi\n'
                  'if [[ "$1" == install ]]; then shift; for p in "$@"; do echo $p >> %s/brew.installed; done; fi\n' % (s, s, s))
        write_exe(self.bin / "mise", 'echo "mise $*" >> %s/calls\nif [[ "$1" == where ]]; then [[ -f %s/mise.$2 ]] && echo /fake/$2; exit 0; fi\n'
                  'if [[ "$1" == install ]]; then touch %s/mise.$2; fi\n' % (s, s, s))
        write_exe(self.bin / "uv", 'echo "uv $*" >> %s/calls\nif [[ "$1" == sync ]]; then mkdir -p "$UV_PROJECT_ENVIRONMENT/bin"; touch "$UV_PROJECT_ENVIRONMENT/bin/uvicorn"; fi\n' % s)
        write_exe(self.bin / "gcloud", 'if [[ "$1" == auth ]]; then echo owner@example.invalid; exit 0; fi\n'
                  'echo "gcloud $*" >> %s/gcloud.calls\n'
                  'if [[ "$1 $2 $3" == "secrets versions access" ]]; then\n'
                  '  name="${5#--secret=}"\n'
                  '  case "$name" in\n'
                  '    billie-prod-openai-api-key|billie-prod-openai-model|billie-prod-baie-s1-gemini-api-key|billie-prod-baie-s2-gemini-api-key) echo "NOT_FOUND" >&2; exit 1;;\n'
                  '    billie-prod-identity-google-assertion-key) printf -- "line-one synthetic value\\nline \\"two\\" with \\$dollar and \x27quotes\x27\\nline three";;\n'
                  '    billie-prod-rails-signing-key) [[ -f %s/fail-signing ]] && { echo "PERMISSION_DENIED" >&2; exit 1; }; printf "SECRETVALUE-$name";;\n'
                  '    *) printf "SECRETVALUE-$name";;\n'
                  '  esac\nfi\n' % (s, s))
        write_exe(self.bin / "neonctl", "exit 0\n")
        write_exe(self.bin / "wrangler", 'echo "You are logged in"\n')
        self.env = dict(os.environ, PATH=str(self.bin) + ":" + os.environ["PATH"], HOME=str(self.home), BILLIE_PROD_BASE=str(self.base),
                        BILLIE_PROD_INSTALL_STATE="", LC_ALL="en_US.UTF-8")
        self.env.pop("BILLIE_PROD_INSTALL_STATE")

    def cli(self, *a, env=None, stdin=subprocess.DEVNULL):
        e = dict(self.env, **(env or {}))
        return subprocess.run([CLI] + list(a), env=e, capture_output=True, text=True, stdin=stdin)

    def calls(self):
        f = self.st / "calls"
        return f.read_text().splitlines() if f.exists() else []

    def close(self):
        shutil.rmtree(str(self.root), ignore_errors=True)


class InstallTests(unittest.TestCase):
    def setUp(self):
        self.w = Fake()

    def tearDown(self):
        self.w.close()

    def test_dry_run_prints_brew_command_and_is_idempotent(self):
        a = self.w.cli("install", "--dry-run")
        b = self.w.cli("install", "--dry-run")
        self.assertEqual(a.returncode, 0, a.stderr)
        self.assertIn("brew install postgresql@18 cloudflared gnupg mise tmux uv", a.stdout)
        self.assertIn("mise install ruby@", a.stdout)
        self.assertEqual(a.stdout, b.stdout, "two dry runs print the same plan")
        self.assertFalse(self.w.base.exists(), "dry-run creates nothing in BASE")
        self.assertEqual([c for c in self.w.calls() if "install" in c], [], "dry-run never installs")
        self.assertFalse((self.w.home / ".billie-production").exists())

    def test_apply_twice_resumes_without_reinstalling(self):
        a = self.w.cli("install", "--skip", "postgres-cluster")
        self.assertIn(a.returncode, (0, 4), a.stdout + a.stderr)
        self.assertEqual(len([c for c in self.w.calls() if c.startswith("brew install")]), 1)
        self.assertEqual(len([c for c in self.w.calls() if c.startswith("mise install")]), 2)   # ruby + node
        self.assertTrue((self.w.base / "runtime" / "identity-venv" / "bin" / "uvicorn").exists())
        cp = json.loads((self.w.home / ".billie-production" / "install.json").read_text())
        self.assertEqual(cp["steps"]["brew-packages"]["status"], "done")
        n_before = len(self.w.calls())
        b = self.w.cli("install", "--skip", "postgres-cluster")
        self.assertEqual(b.returncode, a.returncode)
        self.assertIn("resuming", b.stdout)
        self.assertEqual([c for c in self.w.calls()[n_before:] if " install" in c or " sync" in c], [], "second run changes nothing")
        cp = json.loads((self.w.home / ".billie-production" / "install.json").read_text())
        self.assertEqual(cp["steps"]["brew-packages"]["status"], "already-done")
        self.assertEqual(cp["steps"]["mise-runtimes"]["status"], "already-done")
        self.assertEqual(a.returncode, 0, "everything signed in with the fakes: " + a.stdout)

    def test_missing_logins_are_listed_with_exact_commands(self):
        (self.w.home / ".cloudflared" / "cert.pem").unlink()
        write_exe(self.w.bin / "gcloud", "exit 0\n")
        r = self.w.cli("install", "--skip", "postgres-cluster")
        self.assertEqual(r.returncode, 4, r.stdout)
        for cmd in ("gcloud auth login", "cloudflared tunnel login"):
            self.assertIn(cmd, r.stdout)

    def test_default_base_names_the_single_sudo_command(self):
        env = dict(self.w.env)
        env.pop("BILLIE_PROD_BASE")
        r = subprocess.run([CLI, "install", "--dry-run", "--skip", "postgres-cluster"], env=env, capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)
        if "already-done: _billieprod and the LaunchDaemons exist" in r.stdout:
            self.skipTest("this host already ran the privileged setup, so install no longer names the sudo command")
        self.assertIn("sudo %s" % (LP / "bin" / "privileged-setup.sh"), r.stdout)
        self.assertNotIn("/Users/", r.stdout.replace(str(LP.parents[1]), ""), "no hardcoded home paths")


class ConfigureTests(unittest.TestCase):
    def setUp(self):
        self.w = Fake()

    def tearDown(self):
        self.w.close()

    def test_dry_run_lists_names_only_and_never_calls_gcloud(self):
        r = self.w.cli("configure", "--dry-run")
        self.assertEqual(r.returncode, 0, r.stderr)
        for n in ("billie-prod-rails-signing-key", "billie-prod-ai-primary-key", "billie-prod-identity-hmac-key", "billie-prod-origin-auth-secret",
                  "billie-prod-google-oauth-client-id", "billie-prod-postmark-token", "billie-prod-baie-s3-gemini-api-key", "billie-prod-gemini-api-key"):
            self.assertIn(n, r.stdout)
        self.assertFalse((self.w.st / "gcloud.calls").exists())
        self.assertFalse(self.w.base.exists())

    def test_writes_0640_files_values_not_printed(self):
        r = self.w.cli("configure")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertNotIn("SECRETVALUE", r.stdout + r.stderr)
        sd = self.w.base / "secrets"
        for f in ("rails.env", "identity.env", "shared.env", "local-database.env", "files.env", "files/baie-s3/key", "files/baie-registry/registry.json"):
            p = sd / f
            self.assertTrue(p.exists(), f)
            self.assertEqual(stat.S_IMODE(p.stat().st_mode), 0o640, f)
        self.assertFalse((sd / "files" / "baie-s1" / "key").exists(), "optional and absent upstream")
        self.assertIn("optional secrets absent", r.stdout)
        # the files really are bash-sourceable and round-trip multi-line values with quotes
        out = subprocess.run(["bash", "-c", 'set -a; . "$1"; printf %s "$GOOGLE_ASSERTION_PRIVATE_KEY"', "_", str(sd / "identity.env")], capture_output=True, text=True).stdout
        self.assertEqual(out, "line-one synthetic value\nline \"two\" with $dollar and 'quotes'\nline three")
        out = subprocess.run(["bash", "-c", 'set -a; . "$1"; printf %s "$BILLIE_SECRET_KEY_BASE"', "_", str(sd / "rails.env")], capture_output=True, text=True).stdout
        self.assertEqual(out, "SECRETVALUE-billie-prod-rails-signing-key")
        self.assertEqual((sd / "files" / "baie-s3" / "key").read_text(), "SECRETVALUE-billie-prod-baie-s3-gemini-api-key")
        local = (sd / "local-database.env").read_text()
        self.assertIn("RAILS_DATABASE_URL=postgresql://billie_rails_runtime@127.0.0.1:", local)
        for line in local.splitlines():
            if "DATABASE_URL" in line:
                self.assertNotIn(":", line.split("//", 1)[1].split("@", 1)[0], "no password in the URL")
        rec = json.loads((self.w.base / "control" / "configure.json").read_text())
        self.assertNotIn("SECRETVALUE", json.dumps(rec))
        self.assertEqual(rec["status"]["billie-prod-openai-api-key"], "missing-optional")

    def test_missing_required_secret_writes_nothing(self):
        (self.w.st / "fail-signing").write_text("1")
        r = self.w.cli("configure")
        self.assertEqual(r.returncode, 1)
        self.assertIn("nothing written", r.stdout)
        self.assertFalse((self.w.base / "secrets").exists())
        r = self.w.cli("configure", "--allow-partial")
        self.assertEqual(r.returncode, 0)
        self.assertFalse(any("BILLIE_SECRET_KEY_BASE" in l for l in (self.w.base / "secrets" / "rails.env").read_text().splitlines()))


class UninstallTests(unittest.TestCase):
    def setUp(self):
        self.w = Fake()
        for d in ("pgdata", "storage", "secrets", "state", "releases", "backups/daily"):
            (self.w.base / d).mkdir(parents=True)
        (self.w.base / "backups" / "daily" / "b.dump.gpg").write_text("x")
        (self.w.base / "storage" / "f").write_text("x")

    def tearDown(self):
        self.w.close()

    def test_default_keeps_data(self):
        r = self.w.cli("uninstall")
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertTrue((self.w.base / "pgdata").is_dir() and (self.w.base / "storage" / "f").exists())
        self.assertIn("all data kept", r.stdout)

    def test_purge_needs_typed_confirmation_and_never_touches_backups(self):
        r = self.w.cli("uninstall", "--purge-data")        # no TTY, no --confirm
        self.assertEqual(r.returncode, 2)
        r = self.w.cli("uninstall", "--purge-data", "--confirm", "yes")
        self.assertEqual(r.returncode, 2)
        self.assertTrue((self.w.base / "pgdata").is_dir())
        import socket
        r = self.w.cli("uninstall", "--purge-data", "--confirm", "delete billie production data on %s" % socket.gethostname())
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        for d in ("pgdata", "storage", "secrets", "state", "releases"):
            self.assertFalse((self.w.base / d).exists(), d)
        self.assertTrue((self.w.base / "backups" / "daily" / "b.dump.gpg").exists())

    def test_dry_run_changes_nothing(self):
        r = self.w.cli("uninstall", "--purge-data", "--dry-run")
        self.assertEqual(r.returncode, 0)
        self.assertTrue((self.w.base / "pgdata").is_dir())


if __name__ == "__main__":
    unittest.main()
