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

    def test_explicit_branch_push_keeps_annotated_tags_local(self):
        sha = self.commit("notes.txt", "updated notes\n")
        self.git(self.work, "tag", "-a", "local-review", "-m", "local review", sha)
        self.git(self.work, "config", "push.followTags", "true")
        result = self.sync("push", "main")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.remote_main(), sha)
        self.assertEqual(self.git(self.origin, "tag", "--list"), "")

    def test_message_hook_accepts_an_ordinary_summary(self):
        message = self.work / ".git" / "COMMIT_EDITMSG"
        message.write_text("Update the synthetic forecast fixture\n")
        subprocess.run([str(HERE.parent / ".githooks" / "commit-msg"), str(message)], cwd=self.work,
                       env=self.env, check=True, capture_output=True, timeout=60)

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

    # --- the reviewed-exception list can never switch the guard off (it used to: grep or sed printing nothing on an
    # error read as "nothing to report") --------------------------------------------------------------------------

    def test_a_pattern_grep_refuses_stops_the_guard_instead_of_passing_everything(self):
        with open(self.work / "ops" / "git-sync.allow", "a") as out:
            out.write("([unclosed\n")
        self.git(self.work, "add", "ops/git-sync.allow")
        result = self.guard_staged("ordinary text\n")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("pattern this grep refuses", result.stdout + result.stderr)
        self.commit("a.txt", f'aws = "{FAKE_KEY}"\n')
        for mode in (["tree"], ["range", "origin/main..HEAD"]):
            result = subprocess.run(["bash", "ops/lib/secret-guard.sh", *mode], cwd=self.work, env=self.env,
                                    capture_output=True, text=True, timeout=60)
            self.assertNotEqual(result.returncode, 0, f"{mode[0]}: an invalid exception pattern let a credential through")
        self.assertNotEqual(self.sync("push", "main").returncode, 0)

    def test_a_forbidden_path_is_still_refused_with_an_invalid_exception_pattern(self):
        with open(self.work / "ops" / "git-sync.allow", "a") as out:
            out.write("([unclosed\n")
        (self.work / "secrets.yml").write_text("x: 1\n")
        self.git(self.work, "add", "secrets.yml")
        result = subprocess.run(["bash", "ops/lib/secret-guard.sh", "staged"], cwd=self.work, env=self.env,
                                capture_output=True, text=True, timeout=60)
        self.assertNotEqual(result.returncode, 0)

    def with_sed(self, body):
        """Puts a different `sed` first on PATH: the exception handling must not depend on which sed is installed
        (BSD on macOS, GNU on the Linux CI runner) or on sed working at all."""
        stub = self.bin / "sed"
        stub.write_text(f"#!/bin/sh\n{body}\n")
        stub.chmod(0o755)

    def test_exceptions_do_not_depend_on_sed(self):
        for name, body in (("sed that fails", "exit 1"), ("sed that changes nothing", "exec cat"),
                           ("sed that deletes everything", "cat >/dev/null")):
            with self.subTest(name):
                self.with_sed(body)
                alone = self.guard_staged(f"token = {ALLOWED_FIXTURE}\n")
                self.assertEqual(alone.returncode, 0, alone.stdout + alone.stderr)
                both = self.guard_staged(f"token = {ALLOWED_FIXTURE}; aws = \"{FAKE_KEY}\"\n")
                self.assertNotEqual(both.returncode, 0, "a real key next to a reviewed fixture was not reported")
                self.assertIn("looks like a credential", both.stdout)

    def test_an_exception_that_matches_twice_on_a_line_does_not_hide_a_key_between_them(self):
        result = self.guard_staged(f"a = {ALLOWED_FIXTURE}; aws = \"{FAKE_KEY}\"; b = {ALLOWED_FIXTURE}\n")
        self.assertNotEqual(result.returncode, 0)
        result = self.guard_staged(f"a = {ALLOWED_FIXTURE}; b = {ALLOWED_FIXTURE}\n")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_removing_an_exception_does_not_glue_the_remainder_into_a_new_match(self):
        # "AKIA" + fixture + 16 capitals would read as one key if the fixture were deleted without a separator.
        result = self.guard_staged(f"x = AKIA{ALLOWED_FIXTURE}QWERTYUIOPASDFGH\n")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    # --- pre-commit hook: the guard runs whatever state its file is in (PWA-177) --------------------------------

    def hooked(self):
        hooks = self.work / ".githooks"
        hooks.mkdir(exist_ok=True)
        shutil.copy(HERE.parent / ".githooks" / "pre-commit", hooks / "pre-commit")
        (hooks / "pre-commit").chmod(0o755)
        self.git(self.work, "config", "core.hooksPath", ".githooks")

    def try_commit(self, content):
        (self.work / "a.txt").write_text(content)
        self.git(self.work, "add", "a.txt")
        return subprocess.run(["git", "commit", "-q", "-m", "attempt"], cwd=self.work, env=self.env,
                              capture_output=True, text=True, timeout=60)

    def test_hook_refuses_a_secret_when_the_guard_is_not_executable(self):
        self.hooked()
        (self.work / "ops" / "lib" / "secret-guard.sh").chmod(0o644)
        result = self.try_commit(f'aws = "{FAKE_KEY}"\n')
        self.assertNotEqual(result.returncode, 0, "a guard without its executable bit was skipped")
        self.assertIn("looks like a credential", result.stdout + result.stderr)
        self.assertEqual(self.try_commit("harmless\n").returncode, 0)

    def test_hook_refuses_to_commit_when_the_guard_is_missing(self):
        self.hooked()
        (self.work / "ops" / "lib" / "secret-guard.sh").unlink()
        result = self.try_commit("harmless\n")
        self.assertNotEqual(result.returncode, 0, "a missing guard let the commit through unchecked")
        self.assertIn("secret-guard.sh is missing", result.stderr)


if __name__ == "__main__":
    unittest.main()
