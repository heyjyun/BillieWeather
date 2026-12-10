#!/usr/bin/env bash
# Regression test for the file-claims hook added after the 2026-12-02 agent-governance incident
# (docs/audits/2026-12-02-agent-governance-categorizer-commit.md): a bare `git commit` that touches a
# path another session claims must be refused, while a commit through ops/main-commit.sh for the
# claiming session's own paths — or for any unclaimed path — must still succeed.
#
# Self-contained: builds a disposable scratch git repo under a temp dir and deletes it on exit.
# Does not touch the real BillieWeather checkout or its claims.tsv.
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/.." && pwd)"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }

git init -q "$scratch"
cd "$scratch"
git config user.email test@example.com
git config user.name "Claims Hook Test"
mkdir -p .githooks ops
cp "$repo_root/.githooks/pre-commit" .githooks/pre-commit
cp "$repo_root/ops/main-commit.sh" ops/main-commit.sh
chmod +x .githooks/pre-commit ops/main-commit.sh
git config core.hooksPath .githooks

echo one >one.txt
echo two >two.txt
git add one.txt two.txt
git commit -q -m "initial"

# Simulate another session (codex-example) claiming one.txt.
ops/main-commit.sh claim codex-example one.txt >/dev/null

# 1. A bare `git commit` touching the claimed path must be refused.
echo changed >one.txt
git add one.txt
if git commit -q -m "bypass attempt" 2>/tmp/claims-hook-test-err.$$; then
  fail "bare commit over a claimed path was allowed"
fi
grep -q "file-claims policy" /tmp/claims-hook-test-err.$$ || fail "rejection message missing expected text"
rm -f /tmp/claims-hook-test-err.$$
git reset -q HEAD -- one.txt
git checkout -q -- one.txt

# 2. A bare `git commit` touching only an unclaimed path must still succeed (no new friction).
echo changed >two.txt
git add two.txt
git commit -q -m "unclaimed path" || fail "commit over an unclaimed path was refused"

# 3. The claiming session, through the wrapper, must still be able to commit its own claimed path.
echo changed-again >one.txt
ops/main-commit.sh commit codex-example -m "claimed path via wrapper" one.txt ||
  fail "wrapper commit for the claim holder's own path was refused"

# 4. A different session must still be refused, even through the wrapper, for someone else's claim.
echo changed-once-more >one.txt
if ops/main-commit.sh commit someone-else -m "collision attempt" one.txt 2>/dev/null; then
  fail "wrapper allowed a different session to commit a path claimed by codex-example"
fi

# 5. Run from a subdirectory, the wrapper itself (hooks off, so only its own checks count) must still see
#    another session's claim and the migration-claim rule. Paths used to be normalised twice (sub/sub/x).
git config core.hooksPath /nonexistent-hooks
mkdir -p sub db/migrate
echo x >sub/x.txt; echo m >db/migrate/1_m.rb
git add sub/x.txt db/migrate/1_m.rb; git commit -q -m "subdir files"
ops/main-commit.sh claim codex-example sub/x.txt >/dev/null
echo changed >sub/x.txt
if (cd sub && ../ops/main-commit.sh commit someone-else -m "subdir collision" x.txt 2>/dev/null); then
  fail "wrapper run from a subdirectory committed a path claimed by another session"
fi
echo changed >db/migrate/1_m.rb
if (cd db && ../ops/main-commit.sh commit someone-else -m "migration without schema claim" migrate/1_m.rb 2>/dev/null); then
  fail "wrapper run from db/ committed a migration without a db/schema.rb claim"
fi
ops/main-commit.sh claim someone-else db/schema.rb >/dev/null
(cd db && ../ops/main-commit.sh commit someone-else -m "migration with schema claim" migrate/1_m.rb >/dev/null) ||
  fail "wrapper run from db/ refused a migration whose author holds the db/schema.rb claim"
git config core.hooksPath .githooks

echo "ok: claims hook test passed"
