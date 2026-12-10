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
mkdir -p .githooks ops/lib
cp "$repo_root/.githooks/pre-commit" .githooks/pre-commit
# The hook refuses to commit without the secret guard (PWA-177), so the scratch repository carries it too.
cp "$repo_root/ops/lib/secret-guard.sh" ops/lib/secret-guard.sh; cp "$repo_root/ops/git-sync.allow" ops/git-sync.allow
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
if git commit -q -m "bypass attempt" 2>"$scratch.err"; then
  fail "bare commit over a claimed path was allowed"
fi
grep -q "file-claims policy" "$scratch.err" || fail "rejection message missing expected text"
rm -f "$scratch.err"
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

# 6. `claim` and `release` normalise paths the same way `commit` does (WS04 hit this on 2026-12-10: a claim made
#    from services/identity-api with a path typed from the repository root was recorded as
#    services/identity-api/services/identity-api/..., and the real file stayed unclaimed).
claims="$(git rev-parse --git-common-dir)/billie-coordination/claims.tsv"
claimed() { awk -F'\t' -v p="$1" -v o="$2" '$1==p && $2==o {f=1} END {exit !f}' "$claims"; }
mkdir -p svc/api/app
echo a >svc/api/app/a.py; echo b >svc/api/app/b.py
git add svc; git commit -q -m "service files"
# 6a. From the subdirectory, a path relative to that directory is recorded once, repo-relative.
(cd svc/api && ../../ops/main-commit.sh claim ws-a app/a.py >/dev/null) || fail "claim from a subdirectory was refused"
claimed svc/api/app/a.py ws-a || fail "claim from a subdirectory was not recorded as svc/api/app/a.py"
# 6b. From the subdirectory, a path typed from the repository root is refused, and nothing doubled is recorded.
if (cd svc/api && ../../ops/main-commit.sh claim ws-a svc/api/app/b.py 2>"$scratch/err"); then
  fail "a root-relative path given inside a subdirectory was accepted (it would be recorded with the directory doubled)"
fi
grep -q "relative to the current directory" "$scratch/err" || fail "the doubled-prefix refusal does not explain itself"
! grep -q "svc/api/svc/api" "$claims" || fail "a doubled path was recorded"
# 6c. The same for a file that does not exist yet (claims are made before files are created).
if (cd svc/api && ../../ops/main-commit.sh claim ws-a svc/api/app/new.py 2>/dev/null); then
  fail "a root-relative path to a new file given inside a subdirectory was accepted"
fi
(cd svc/api && ../../ops/main-commit.sh claim ws-a app/new.py >/dev/null) || fail "claiming a new file from a subdirectory was refused"
claimed svc/api/app/new.py ws-a || fail "a new file claimed from a subdirectory was not recorded repo-relative"
# 6d. Paths outside the repository, and the repository itself, are refused.
for outside in /etc/passwd ../outside.txt svc/../../outside.txt . svc/..; do
  if ops/main-commit.sh claim ws-a "$outside" 2>/dev/null; then fail "claim accepted '$outside'"; fi
done
if (cd svc/api && ../../ops/main-commit.sh claim ws-a ../../../outside.txt 2>/dev/null); then fail "claim accepted a path above the repository"; fi
! grep -q "outside\|passwd" "$claims" || fail "an outside path was recorded"
# 6e. Every spelling of one path is the same claim: ./, //, a/../b, trailing slash, absolute.
ops/main-commit.sh claim ws-a "./svc//api/../api/app/b.py" >/dev/null || fail "a path with . and .. was refused"
claimed svc/api/app/b.py ws-a || fail "a path with . and .. was not recorded canonically"
if ops/main-commit.sh claim ws-b "$PWD/svc/api/app/b.py" 2>/dev/null; then fail "an absolute spelling slipped past another session's claim"; fi
if ops/main-commit.sh claim ws-b "sub/../svc/api/app/b.py" 2>/dev/null; then fail "an a/../b spelling slipped past another session's claim"; fi
if ops/main-commit.sh claim ws-b svc/ 2>/dev/null; then fail "a parent directory with a trailing slash slipped past a claim inside it"; fi
# 6f. commit: an a/../b spelling cannot commit a file another session claims (hooks off: the wrapper's own check).
git config core.hooksPath /nonexistent-hooks
echo changed >svc/api/app/b.py
if ops/main-commit.sh commit ws-b -m "dotdot collision" "sub/../svc/api/app/b.py" 2>/dev/null; then
  fail "wrapper committed a claimed file given as sub/../path"
fi
git checkout -q -- svc/api/app/b.py
git config core.hooksPath .githooks
# 6g. release: by the path as typed in a subdirectory, and by the exact string `claims` shows (legacy doubled claims).
(cd svc/api && ../../ops/main-commit.sh release ws-a app/a.py >/dev/null)
! claimed svc/api/app/a.py ws-a || fail "release from a subdirectory did not release the claim"
printf 'svc/api/svc/api/app/a.py\tws-a\t2026-12-10 12:00:00\n/etc/hosts\tws-a\t2026-12-10 12:00:00\n' >>"$claims"
(cd svc/api && ../../ops/main-commit.sh release ws-a svc/api/svc/api/app/a.py >/dev/null)
ops/main-commit.sh release ws-a /etc/hosts >/dev/null
! grep -q "svc/api/svc/api\|/etc/hosts" "$claims" || fail "a legacy doubled or outside claim could not be released by its listed path"
claimed svc/api/app/b.py ws-a || fail "releasing named paths released other claims too"
# 6h. A path with a space and a glob character is claimed and committed as one path.
mkdir -p "dir with space"; echo x >"dir with space/a [1].txt"; echo y >"dir with space/a 1.txt"
git add "dir with space"; git commit -q -m "odd names"
ops/main-commit.sh claim ws-a "dir with space/a [1].txt" >/dev/null || fail "a path with a space was refused"
claimed "dir with space/a [1].txt" ws-a || fail "a path with a space was not recorded whole"
echo changed >"dir with space/a [1].txt"; echo untouched-change >"dir with space/a 1.txt"
ops/main-commit.sh commit ws-a -m "odd name" "dir with space/a [1].txt" >/dev/null || fail "committing a path with a space and brackets failed"
[[ "$(git show --name-only --format= HEAD)" == "dir with space/a [1].txt" ]] || fail "the odd-name commit contains other paths: $(git show --name-only --format= HEAD)"
git checkout -q -- "dir with space/a 1.txt"

# 6i. Migrations (VL2-2): the db/schema.rb rule applies to the files a commit takes, however they are named.
ops/main-commit.sh release someone-else db/schema.rb >/dev/null
mkdir -p db/migrate; echo s >db/schema.rb; echo m >db/migrate/1_old.rb; git add db; git commit -q -m "db"
ops/main-commit.sh claim ws-a db/schema.rb >/dev/null
echo n >db/migrate/2_new.rb
git config core.hooksPath /nonexistent-hooks
for spelling in db db/ db/migrate db/migrate/ db/migrate/2_new.rb; do
  if ops/main-commit.sh commit ws-b -m "migration as $spelling" "$spelling" 2>/dev/null; then
    fail "wrapper committed a migration named as '$spelling' without the db/schema.rb claim"
  fi
done
if (cd db && ../ops/main-commit.sh commit ws-b -m "migration from db/" migrate 2>/dev/null); then
  fail "wrapper committed a migration named relative to db/"
fi
git config core.hooksPath .githooks
git add db/migrate/2_new.rb
if git commit -q -m "bare migration while db/schema.rb is claimed" 2>/dev/null; then
  fail "a bare commit added a migration while another session holds db/schema.rb"
fi
git reset -q -- db/migrate/2_new.rb
ops/main-commit.sh commit ws-a -m "migration by the schema holder" db/migrate >/dev/null || fail "the db/schema.rb holder could not commit its migration by directory"
[[ "$(git show --name-only --format= HEAD)" == "db/migrate/2_new.rb" ]] || fail "the holder's migration commit took other paths"

echo "ok: claims hook test passed"
