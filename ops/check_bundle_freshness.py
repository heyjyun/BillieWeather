#!/usr/bin/env python3
"""Catch a stale committed JS bundle before it ships (root cause of 8a12e2c0 and 1928c840: a source
fix landed on main, but the hand-built public/*.js artifact wasn't rebuilt, so Production kept
serving the pre-fix bundle while every test against source passed).

Rebuilds each bundle in clients/universal/scripts/build-overview.mjs from <commit> inside an
isolated git-archive scratch copy (never the shared working tree another session may be editing;
see AGENTS.md "Testing without a QA environment") and diffs the result against the committed bytes.

Usage: ops/check_bundle_freshness.py [<commit>]   (defaults to HEAD)
"""
import os
import subprocess
import sys
import tempfile

BUNDLES = [
    "public/financial-overview.js",
    "public/accounts-table.js",
    "public/recurring-bills.js",
    "public/categories.js",
    "public/insights.js",
    "public/budgets.js",
]


def run(cmd, **kw):
    subprocess.run(cmd, check=True, **kw)


def main():
    commit = sys.argv[1] if len(sys.argv) > 1 else "HEAD"
    repo = subprocess.run(
        ["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True, check=True
    ).stdout.strip()

    with tempfile.TemporaryDirectory(prefix="billie-bundle-freshness-") as scratch:
        archive = subprocess.Popen(["git", "archive", commit], cwd=repo, stdout=subprocess.PIPE)
        run(["tar", "-x", "-C", scratch], stdin=archive.stdout)
        archive.stdout.close()
        if archive.wait() != 0:
            print(f"git archive {commit} failed")
            return 1

        # Reuse node_modules already installed in the real checkout (read-only symlinks) instead
        # of an `npm install` here, so this never touches the network or the shared working tree.
        for rel in ("clients/universal/node_modules", "node_modules"):
            src = os.path.join(repo, rel)
            dst = os.path.join(scratch, rel)
            if os.path.isdir(src) and not os.path.exists(dst):
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                os.symlink(src, dst)

        missing_deps = [
            rel for rel in ("clients/universal/node_modules", "node_modules")
            if not os.path.isdir(os.path.join(scratch, rel))
        ]
        if missing_deps:
            print(f"dependencies not installed in the real checkout ({', '.join(missing_deps)}); "
                  "run `npm install` (root) and `cd clients/universal && npm install` first")
            return 1

        stale = []
        for bundle in BUNDLES:
            committed_path = os.path.join(scratch, bundle)
            if not os.path.exists(committed_path):
                continue  # bundle not present at this commit; nothing to check
            before = open(committed_path, "rb").read()
            result = subprocess.run(
                ["node", "clients/universal/scripts/build-overview.mjs", bundle],
                cwd=scratch, capture_output=True, text=True,
            )
            if result.returncode != 0:
                print(f"rebuilding {bundle} failed:\n{result.stderr}")
                return 1
            after = open(committed_path, "rb").read()
            if before != after:
                stale.append(bundle)

        if stale:
            print(
                "stale committed bundle(s) at "
                f"{commit[:12]}: {', '.join(stale)}. Rebuild with "
                "`node clients/universal/scripts/build-overview.mjs <path>` for each and commit "
                "the result before releasing."
            )
            return 1

        print(f"all committed bundles match a fresh build from source at {commit[:12]}")
        return 0


if __name__ == "__main__":
    sys.exit(main())
