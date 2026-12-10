"""Scratch repository for the offline tests of ops/release.sh.

release.sh never runs a checkout's scripts: it exports ops/ and bin/ of the release commit and runs that export.
So a test cannot exercise the tooling "as it is in the working tree" by pointing release.sh at the project
repository, and there is deliberately no switch that makes release.sh do so. Instead the tests commit the tooling
they want to exercise (the working tree's ops/ and bin/, including uncommitted edits of the session running the
tests) into a throwaway repository and release that commit there. The repository has no remote, which is also what
lets release.sh honour the scratch audit/backup/app locations the tests use (see SCRATCH_ONLY in release.sh).

    repo, commit = release_harness.scratch_repository()
    subprocess.run([repo / "ops/release.sh", "recovery", commit], env=...)
"""
import atexit
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
_cached = None


def git(repo, *args):
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_SYSTEM=os.devnull)
    return subprocess.check_output(["git", "-c", "user.name=release-tests", "-c", "user.email=tests@localhost.invalid",
                                    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", *args],
                                   cwd=repo, text=True, env=env).strip()


def tooling_files():
    """ops/ and bin/ as they are in the working tree: tracked and untracked files, without ignored ones."""
    try:
        listed = subprocess.check_output(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard",
                                          "--", "ops", "bin"], cwd=ROOT, stderr=subprocess.DEVNULL).split(b"\0")
        files = [os.fsdecode(name) for name in listed if name]
    except (subprocess.CalledProcessError, FileNotFoundError):
        files = []
    if not files:  # not a git checkout: take the folders as they are
        files = [str(path.relative_to(ROOT)) for top in ("ops", "bin") for path in (ROOT / top).rglob("*")
                 if path.is_file() and "__pycache__" not in path.parts]
    return [name for name in files if (ROOT / name).is_file() or (ROOT / name).is_symlink()]


def new_repository(into):
    """A repository at `into` holding one commit of the working tree's ops/ and bin/. Returns its commit."""
    into = Path(into)
    into.mkdir(parents=True, exist_ok=True)
    for name in tooling_files():
        target = into / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / name, target, follow_symlinks=False)
    git(into, "init", "-q", "-b", "main")
    git(into, "add", "-A")
    git(into, "commit", "-q", "-m", "release tooling under test")
    return git(into, "rev-parse", "HEAD")


def scratch_repository():
    """One shared scratch repository per test process (path, commit); removed at exit. Tests must not change it:
    a test that needs to commit or edit makes its own with new_repository()."""
    global _cached
    if _cached is None:
        path = Path(tempfile.mkdtemp(prefix="billie-release-tests.")).resolve()
        atexit.register(shutil.rmtree, path, ignore_errors=True)
        _cached = (path, new_repository(path))
    return _cached
