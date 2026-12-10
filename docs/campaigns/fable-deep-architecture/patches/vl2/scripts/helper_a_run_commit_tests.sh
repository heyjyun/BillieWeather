#!/usr/bin/env bash
# Export each commit, make a throwaway repo, run its tests; log per commit. Deletes each export afterwards.
set -u
S=/private/tmp/claude-501/s/392641121415/scratchpad/fdv2/a
REPO=/Users/jyunzhou/Documents/Developing/BillieWeather
export TMPDIR=$S/tmp; mkdir -p "$TMPDIR" "$S/logs"
PYT="uv run --python 3.13 --with pytest pytest -q -p no:cacheprovider"
run() {  # $1 sha, rest: test commands (strings)
  local c="$1"; shift; local d="$S/x-$c" log="$S/logs/$c.log"
  rm -rf "$d"; mkdir -p "$d"; git -C "$REPO" archive "$c" | tar -x -C "$d"
  (cd "$d" && git init -q -b main && git add -A && git -c user.name=t -c user.email=t@t commit -qm base) >/dev/null 2>&1
  : >"$log"
  for t in "$@"; do
    echo "=== $t" >>"$log"
    (cd "$d" && mise exec -- bash -c "$t") >>"$log" 2>&1; echo "=== rc=$? :: $t" >>"$log"
  done
  rm -rf "$d"
}
case "${1:-}" in
  36dc80ac) run 36dc80acdee2ffa861ea217b2b233d02bd2778b3 "bash ops/test_main_commit_claims_hook.sh" ;;
  6118abb6) run 6118abb60890df4937809e27cb7e23660d85abbd "bash ops/test_main_commit_lock.sh" "bash ops/test_main_commit_claims_hook.sh" ;;
  b7f12f57) run b7f12f57 "$PYT ops/test_git_sync.py" "bash ops/test_main_commit_claims_hook.sh" ;;
  fe2b88b8) run fe2b88b8 "$PYT ops/test_dev_update.py ops/test_migration_safety.py" ;;
  24e2a292) run 24e2a292 "$PYT ops/test_release_pinned.py ops/test_release_targets.py ops/test_release_recovery.py ops/test_release_registration_gates.py ops/test_release_policy.py ops/test_stable_backups.py" ;;
  85fe44a1) run 85fe44a1 "$PYT ops/test_release_db_migrate.py ops/test_release_targets.py ops/test_release_pinned.py ops/test_release_recovery.py ops/test_release_registration_gates.py ops/test_release_policy.py" ;;
  5f7d0016) run 5f7d0016 "$PYT ops/test_release_pinned.py ops/test_release_targets.py ops/test_migration_safety.py ops/test_dev_update.py" ;;
  f5c7a77e) run f5c7a77e "$PYT ops/test_dev_update.py ops/test_migration_safety.py" ;;
  da04d69f) run da04d69f "bash ops/test_agent_run.sh" ;;
  full) run "$2" "$PYT ops/test_*.py ops/cloud-run" 'f=0; for t in ops/test_*.sh; do bash "$t" >/dev/null 2>&1 && echo "ok $t" || { echo "FAIL $t"; f=1; }; done; exit $f' "cd ops/cloudflare && mise exec node -- node --test 2>&1 | tail -12" ;;
esac
