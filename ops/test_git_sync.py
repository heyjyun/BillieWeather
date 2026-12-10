"""Offline tests of ops/git-sync.sh push/check and ops/lib/secret-guard.sh: python3 -m pytest ops/test_git_sync.py

Each test copies the scripts into a scratch Git repository whose "origin" is a local bare repository, and puts a
stub `gitleaks` first on PATH. No network, no GitHub, no real checkout state. Credential-shaped values are built at
run time so this file never contains one."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
# A credential-shaped value (AWS access key id format), assembled so the source line does not match the guard.
FAKE_KEY = "AKIA" + "QWERTYUIOPASDFGH"
# A reviewed fixture from ops/git-sync.allow.
ALLOWED_FIXTURE = '"sk-test-' + '0123456789abcdef"'


class GitSyncTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        (self.tmp / "gitconfig").write_text("")
        self.env = {**os.environ, "PATH": f"{self.bin}:{os.environ['PATH']}",
                    "GIT_CONFIG_GLOBAL": str(self.tmp / "gitconfig"), "GIT_CONFIG_NOSYSTEM": "1",
                    "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid",
                    "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"}
        self.gitleaks("exit 0")
        self.origin = self.tmp / "origin.git"
        self.git(self.tmp, "init", "-q", "--bare", "-b", "main", str(self.origin))
        self.work = self.tmp / "work"
        (self.work / "ops" / "lib").mkdir(parents=True)
        shutil.copy(HERE / "git-sync.sh", self.work / "ops" / "git-sync.sh")
        shutil.copy(HERE / "git-sync.allow", self.work / "ops" / "git-sync.allow")
        for lib in ("secret-guard.sh", "git-sync-guard.sh"):
            shutil.copy(HERE / "lib" / lib, self.work / "ops" / "lib" / lib)
        self.git(self.work, "init", "-q", "-b", "main")
        self.git(self.work, "remote", "add", "origin", str(self.origin))
        self.commit("README.md", "hello\n")
        self.git(self.work, "push", "-q", "origin", "main")
        self.git(self.work, "fetch", "-q", "origin")

    def gitleaks(self, body):
        stub = self.bin / "gitleaks"
        stub.write_text(f"#!/bin/sh\n{body}\n")
        stub.chmod(0o755)

    def git(self, cwd, *args):
        return subprocess.run(["git", *args], cwd=cwd, env=self.env, check=True, capture_output=True,
                              text=True).stdout.strip()

    def commit(self, name, content, message="change"):
        path = self.work / name
        if content is None:
            path.unlink()
        elif isinstance(content, bytes):
            path.write_bytes(content)
        else:
            path.write_text(content)
        self.git(self.work, "add", "-A")
        self.git(self.work, "commit", "-q", "--no-verify", "-m", message)
        return self.git(self.work, "rev-parse", "HEAD")

    def sync(self, *args):
        return subprocess.run(["bash", str(self.work / "ops" / "git-sync.sh"), *args], cwd=self.work, env=self.env,
                              capture_output=True, text=True, timeout=120)

    def remote_main(self):
        return self.git(self.origin, "rev-parse", "refs/heads/main")

    def test_clean_push_publishes_the_checked_commit(self):
        sha = self.commit("notes.txt", "nothing secret\n")
        result = self.sync("push", "main")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.remote_main(), sha)

    def test_secret_added_then_removed_across_two_commits_is_refused(self):
        before = self.remote_main()
        self.commit("config.txt", f"aws = {FAKE_KEY}\n", "add key")
        self.commit("config.txt", "aws = (from the environment)\n", "remove key")
        result = self.sync("push", "main")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("config.txt: line looks like a credential", result.stdout)
        self.assertNotIn(FAKE_KEY, result.stdout + result.stderr)
        self.assertEqual(self.remote_main(), before, "nothing may be pushed")

    def test_forbidden_file_added_then_deleted_is_refused(self):
        self.commit("prod.sqlite3", "data\n")
        self.commit("prod.sqlite3", None)
        result = self.sync("check", "origin/main..HEAD")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("prod.sqlite3", result.stdout)

    def test_pushed_sha_is_the_scanned_sha_even_if_the_branch_moves_during_the_check(self):
        scanned = self.commit("notes.txt", "fine\n")
        # The check's last step (gitleaks) commits a secret on main, as another session could meanwhile.
        self.gitleaks(f"cd '{self.work}' && printf 'k = {FAKE_KEY}\\n' > late.txt && git add late.txt "
                      "&& git commit -q --no-verify -m late && exit 0")
        result = self.sync("push", "main")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.remote_main(), scanned)
        self.assertNotEqual(self.git(self.work, "rev-parse", "main"), scanned, "the late commit exists locally")
        self.assertIn(scanned, result.stdout, "the check names the exact commit it scanned")

    def test_large_blob_is_checked_as_pushed_not_from_the_working_tree(self):
        before = self.remote_main()
        self.commit("big.bin", b"\0" * (6 * 1024 * 1024), "big")
        self.commit("big.bin", None, "drop big")
        result = self.sync("push", "main")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("large file (6 MB): big.bin", result.stdout)
        self.assertEqual(self.remote_main(), before)

    def test_non_fast_forward_is_refused(self):
        other = self.tmp / "other"
        self.git(self.tmp, "clone", "-q", str(self.origin), str(other))
        (other / "x.txt").write_text("x\n")
        self.git(other, "add", "x.txt")
        self.git(other, "commit", "-q", "--no-verify", "-m", "other")
        self.git(other, "push", "-q", "origin", "main")
        remote = self.remote_main()
        self.git(self.work, "fetch", "-q", "origin")
        self.commit("notes.txt", "diverged\n")
        result = self.sync("push", "main")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("not a fast-forward", result.stderr)
        self.assertEqual(self.remote_main(), remote)

    def guard_staged(self, content):
        (self.work / "a.txt").write_text(content)
        self.git(self.work, "add", "a.txt")
        return subprocess.run(["bash", "ops/lib/secret-guard.sh", "staged"], cwd=self.work, env=self.env,
                              capture_output=True, text=True, timeout=60)

    def test_allowlisted_fixture_alone_passes(self):
        result = self.guard_staged(f"token = {ALLOWED_FIXTURE}\n")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_allowlisted_fixture_does_not_hide_a_real_key_on_the_same_line(self):
        result = self.guard_staged(f"token = {ALLOWED_FIXTURE}; aws = \"{FAKE_KEY}\"\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("a.txt: line looks like a credential", result.stdout)

    def test_tree_mode_also_rechecks_the_rest_of_an_allowlisted_line(self):
        self.commit("a.txt", f"token = {ALLOWED_FIXTURE}; aws = \"{FAKE_KEY}\"\n")
        result = subprocess.run(["bash", "ops/lib/secret-guard.sh", "tree"], cwd=self.work, env=self.env,
                                capture_output=True, text=True, timeout=60)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("a.txt: line looks like a credential", result.stdout)


if __name__ == "__main__":
    unittest.main()
