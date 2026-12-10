#!/usr/bin/env python3
"""Catch a stale committed JS bundle before it ships (root cause of 8a12e2c0 and 1928c840: a source
fix landed on main, but the hand-built public/*.js artifact wasn't rebuilt, so Production kept
serving the pre-fix bundle while every test against source passed; the same gap independently let
the whole committed `public/reports-studio.*` bundle go missing — see docs/progress/REPORTS_2.md,
e28b6d04 — because nothing rebuilt-and-diffed it either).

Rebuilds each bundle in clients/universal/scripts/build-overview.mjs, plus the Reports Studio bundle
(scripts/build-reports.mjs, a whole directory tree with content-hashed chunk names rather than one
named file), from <commit> inside an isolated git-archive scratch copy (never the shared working tree
another session may be editing; see AGENTS.md "Testing without a QA environment") and diffs the result
against the committed bytes.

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

# Reports Studio is not a single named file: build-reports.mjs always writes the whole entry + its
# content-hashed code-split chunks + the bundled font. Checked by snapshotting every file under these
# paths, rebuilding, and comparing the whole set (so a changed, added, or removed chunk is caught, not
# just a changed public/reports-studio.js).
REPORTS_BUNDLE_PATHS = ["public/reports-studio.js", "public/reports-studio.css", "public/reports-studio/"]


def run(cmd, **kw):
    subprocess.run(cmd, check=True, **kw)


def snapshot_reports_bundle(scratch):
    """{relative path: bytes} for every file currently under REPORTS_BUNDLE_PATHS in `scratch`."""
    files = {}
    for rel in REPORTS_BUNDLE_PATHS:
        abs_path = os.path.join(scratch, rel)
        if rel.endswith("/"):
            if not os.path.isdir(abs_path):
                continue
            for dirpath, _dirnames, filenames in os.walk(abs_path):
                for name in filenames:
                    full = os.path.join(dirpath, name)
                    files[os.path.relpath(full, scratch)] = open(full, "rb").read()
        elif os.path.exists(abs_path):
            files[rel] = open(abs_path, "rb").read()
    return files


def main():
    commit = sys.argv[1] if len(sys.argv) > 1 else "HEAD"
    # From ops/release.sh's commit-pinned export (no .git there) the repository is the one release.sh names.
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    repo = os.environ.get("BILLIE_RELEASE_REPO", "") if not os.path.exists(os.path.join(here, ".git")) else ""
    repo = repo or subprocess.run(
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

        reports_before = snapshot_reports_bundle(scratch)
        # Keyed on the build script, not on the bundle: a commit whose bundle went missing entirely (the
        # Web Reports page then 404s its script) must fail here, not be skipped as "nothing to check".
        # Only commits from before Reports Studio existed (no build script) skip this.
        if os.path.exists(os.path.join(scratch, "clients/universal/scripts/build-reports.mjs")):
            missing = [rel for rel in REPORTS_BUNDLE_PATHS if not os.path.exists(os.path.join(scratch, rel))]
            if missing:
                stale.append("public/reports-studio.* missing from the commit (" + ", ".join(missing) + ")")
            result = subprocess.run(
                ["node", "clients/universal/scripts/build-reports.mjs"],
                cwd=scratch, capture_output=True, text=True,
            )
            if result.returncode != 0:
                print(f"rebuilding public/reports-studio.* failed:\n{result.stderr}")
                return 1
            reports_after = snapshot_reports_bundle(scratch)
            if not missing and reports_before != reports_after:
                for rel in sorted(set(reports_before) | set(reports_after)):
                    a, b = reports_before.get(rel), reports_after.get(rel)
                    if a == b:
                        continue
                    if a is None or b is None:
                        print(f"  reports-studio diff: {rel} {'added by rebuild' if a is None else 'not produced by rebuild'}")
                        continue
                    i = next((k for k in range(min(len(a), len(b))) if a[k] != b[k]), min(len(a), len(b)))
                    print(f"  reports-studio diff: {rel} differs at byte {i} (committed {len(a)}B, rebuilt {len(b)}B)\n"
                          f"    committed: {a[max(0, i - 60):i + 60]!r}\n    rebuilt:   {b[max(0, i - 60):i + 60]!r}")
                stale.append("public/reports-studio.* (" + ", ".join(REPORTS_BUNDLE_PATHS) + ")")

        if stale:
            print(
                "stale committed bundle(s) at "
                f"{commit[:12]}: {', '.join(stale)}. Rebuild each `public/*.js` bundle with "
                "`node clients/universal/scripts/build-overview.mjs <path>`, rebuild Reports Studio with "
                "`node clients/universal/scripts/build-reports.mjs`, and commit the result before releasing."
            )
            return 1

        print(f"all committed bundles match a fresh build from source at {commit[:12]}")
        return 0


if __name__ == "__main__":
    sys.exit(main())
