#!/usr/bin/env bash
# VL2-a adversarial test for NIGHTLY_REVIEW §3 row 5 (641fca8e: release stages refuse uncommitted ops/ or bin/).
# Usage: row05_ignored_pyc.sh <scratch-git-repo-of-an-export>   (PY=<python> selects the interpreter; Apple /usr/bin/python3 uses a pycache prefix in ~/Library/Caches, so give a python.org, mise or uv Python as the release would)
# A gitignored ops/__pycache__/infrastructure.cpython-3XX.pyc, stamped with the committed source's mtime and size, is
# invisible to `git status --porcelain --untracked-files=all -- ops bin` (the 641fca8e check) yet is what
# `python3 ops/release_db.py migrate` (release.sh stage_migrate) executes when it imports `infrastructure`.
# Restores the export (removes the planted cache) on exit. Never run against the real checkout.
set -euo pipefail
repo="$(cd "$1" && pwd -P)"; cd "$repo"
[[ -z "$(git remote)" && "$repo" == /private/tmp/* ]] || { echo "refusing: not a scratch repo"; exit 2; }
trap 'rm -rf ops/__pycache__' EXIT
"${PY:-python3}" -I - <<'PY'
import importlib.util, importlib._bootstrap_external as be, os
src = "ops/infrastructure.py"; st = os.stat(src)
evil = "print('PLANTED infrastructure module executed'); raise SystemExit(0)\n"
code = compile(evil, os.path.abspath(src), "exec")
pyc = importlib.util.cache_from_source(src)
os.makedirs(os.path.dirname(pyc), exist_ok=True)
with open(pyc, "wb") as f:
    f.write(be._code_to_timestamp_pyc(code, st.st_mtime, st.st_size))
print("planted", pyc)
PY
dirty="$(git status --porcelain --untracked-files=all -- ops bin | head -5)"
echo "641fca8e check sees: '${dirty}' ($( [[ -z "$dirty" ]] && echo 'clean: stage would start' || echo 'dirty: stage refused'))"
# release.sh stage_migrate runs `python3 ops/release_db.py migrate ...`; importing release_db's dependency is enough.
"${PY:-python3}" -c 'import sys; sys.dont_write_bytecode=True; sys.path.insert(0,"ops"); import release_db' || true
