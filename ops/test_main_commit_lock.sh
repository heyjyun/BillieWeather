#!/usr/bin/env bash
# Tests of the ops/main-commit.sh lock (PWA-176). The lock is a kernel lock on an open file, so it ends with the
# process that holds it. Each case below failed, or could fail, with the directory lock it replaced:
#   - a holder that died between creating the lock and writing its pid blocked everyone for the whole wait;
#   - two waiters that both saw a dead holder could both remove "the stale lock", the second one removing the
#     first one's fresh lock, so two sessions held the lock at once;
#   - a recycled pid kept a dead holder's lock alive.
# Self-contained: a scratch repository under a temporary folder, deleted on exit. Never touches the real checkout.
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/.." && pwd)"
scratch="$(mktemp -d)"
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$scratch"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

git init -q "$scratch/repo"; cd "$scratch/repo"
git config user.email test@example.com; git config user.name "Lock Test"
mkdir -p ops; cp "$repo_root/ops/main-commit.sh" ops/main-commit.sh; chmod +x ops/main-commit.sh
echo one >one.txt; git add one.txt; git commit -q -m initial
state="$(git rev-parse --git-common-dir)/billie-coordination"; mkdir -p "$state"
mc() { ops/main-commit.sh "$@"; }
cat >"$scratch/bump" <<'SH'
#!/bin/sh
# Read, wait, write: two holders at once lose an update.
n=$(cat "$1" 2>/dev/null || echo 0); sleep 0.05; echo $((n + 1)) >"$1"
SH
chmod +x "$scratch/bump"
contend() {  # $1 number of concurrent lockers → prints the final counter
  local i pids=()
  rm -f "$scratch/counter"
  for i in $(seq 1 "$1"); do mc lock "s$i" -- "$scratch/bump" "$scratch/counter" & pids+=($!); done
  for i in "${pids[@]}"; do wait "$i" || fail "a locker failed"; done
  cat "$scratch/counter"
}

# 1. Mutual exclusion under contention.
[[ "$(contend 12)" == 12 ]] || fail "12 concurrent lockers lost an update: the lock was held twice"

# 2. A holder killed outright (SIGKILL: no exit trap runs) does not block the next session.
mc lock killed -- sleep 30 & holder=$!
for _ in $(seq 1 50); do [[ -s "$state/git.lock.holder" ]] && grep -q '^killed' "$state/git.lock.holder" && break; sleep 0.1; done
pkill -KILL -P "$holder" 2>/dev/null || true; kill -KILL "$holder" 2>/dev/null || true; wait "$holder" 2>/dev/null || true
start=$(date +%s)
BILLIE_LOCK_WAIT=10 mc lock next -- true || fail "the lock of a killed holder was not released"
(( $(date +%s) - start <= 3 )) || fail "taking the lock after a killed holder took $(( $(date +%s) - start )) s"

# 3. A directory lock left by an earlier version whose holder died before writing its pid: ignored, not waited for.
mkdir "$state/git.lock.d"
start=$(date +%s)
BILLIE_LOCK_WAIT=5 mc lock next -- true 2>"$scratch/err" || fail "an old lock directory without a pid blocked the lock: $(cat "$scratch/err")"
(( $(date +%s) - start <= 3 )) || fail "an old lock directory without a pid delayed the lock"
[[ ! -e "$state/git.lock.d" ]] || fail "the leftover lock directory was not cleared"

# 4. The reclaim race: many waiters meet an old lock directory with a dead holder at the same moment.
for round in 1 2 3 4 5; do
  mkdir "$state/git.lock.d"; echo 999999 >"$state/git.lock.d/pid"; echo ghost >"$state/git.lock.d/owner"
  [[ "$(contend 10)" == 10 ]] || fail "round $round: waiters reclaiming a dead holder's lock ended up holding it together"
done

# 5. A recycled pid: the old directory names a live process that is not this script. It is not waited for.
sleep 60 & other=$!
mkdir "$state/git.lock.d"; echo "$other" >"$state/git.lock.d/pid"; echo ghost >"$state/git.lock.d/owner"
BILLIE_LOCK_WAIT=5 mc lock next -- true 2>"$scratch/err" || fail "an unrelated live pid in an old lock directory blocked the lock: $(cat "$scratch/err")"
kill "$other" 2>/dev/null || true

# 6. A background process left behind by a command run under the lock does not keep the lock.
mc lock spawner -- sh -c 'sleep 20 >/dev/null 2>&1 &'
BILLIE_LOCK_WAIT=3 mc lock next -- true 2>"$scratch/err" || fail "a background child of a finished command still held the lock: $(cat "$scratch/err")"
# ... nor one left by a commit hook (the Development update is started this way).
mkdir -p .hooks; printf '#!/bin/sh\n(sleep 20 >/dev/null 2>&1 &)\nexit 0\n' >.hooks/post-commit; chmod +x .hooks/post-commit
git config core.hooksPath .hooks
echo two >one.txt; mc commit committer -m "second" one.txt >/dev/null || fail "commit through the wrapper failed"
BILLIE_LOCK_WAIT=3 mc lock next -- true 2>"$scratch/err" || fail "a background child of a commit hook still held the lock: $(cat "$scratch/err")"
git config --unset core.hooksPath

# 7. A live holder is waited for, and the refusal after the wait names it.
mc lock longrunner -- sleep 6 & holder=$!
for _ in $(seq 1 50); do grep -q '^longrunner' "$state/git.lock.holder" 2>/dev/null && break; sleep 0.1; done
if BILLIE_LOCK_WAIT=1 mc lock impatient -- true 2>"$scratch/err"; then fail "the lock was taken while another session held it"; fi
grep -q "lock held by longrunner" "$scratch/err" || fail "the refusal does not name the holder: $(cat "$scratch/err")"
BILLIE_LOCK_WAIT=15 mc lock patient -- true || fail "a waiter did not get the lock after the holder finished"
wait "$holder"

# 8. The session label reaches commands run under the lock (the pre-commit hook relies on it).
[[ "$(mc lock labelled -- sh -c 'echo "$BILLIE_SESSION"')" == labelled ]] || fail "BILLIE_SESSION was not exported"

echo "ok: main-commit lock test passed"
