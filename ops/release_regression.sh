#!/usr/bin/env bash
# Full release regression for one exact commit (owner instruction 2026-12-06: Production must never be deployed
# before the full regression of the release commit has finished and passed). Called by `ops/release.sh regression`;
# can also be run by hand:  ops/release_regression.sh <full sha> <audit dir>
#
# The commit is exported with `git archive` into a scratch directory, so uncommitted work from any session is never
# tested. The export gets
#   - a throwaway local git repository (one commit of exactly the exported files, no remote, deleted afterwards),
#     because some suites inspect the repository (release-script tests, the git-sync large-file guard). It is not a
#     branch or worktree of the project repository;
#   - APFS clones (cp -c) of the checkout's node_modules, never symlinks (pdf.js resolves its worker through the real
#     path), and only when the commit's lockfiles are byte-identical to the checkout's, otherwise it fails closed;
#   - built JS/CSS assets, a fresh Rails test database (TEST_ENV_NUMBER), and a disposable PostgreSQL 18 cluster
#     for Identity on a free local socket.
# Suites: Rails (bin/rails test), Identity (pytest), ops Python (pytest), client Vitest, tsc --noEmit, cargo test.
# Fail closed: a suite that fails, cannot start, or reports no tests fails the regression. There is no allowlist.
# Results: <audit dir>/regression.json and one log per suite. The last line printed is the gate evidence.
set -euo pipefail
cd "$(dirname "$0")/.."
# Started by ops/release.sh this file runs from the commit-pinned export (no .git there); the repository and the
# installed dependencies (node_modules, the Identity virtualenv, the cargo cache) are the checkout's. The suites
# below test their own scratch repository, so they must not inherit the outer release's pinning variables.
if [[ ! -e .git && -n "${BILLIE_RELEASE_REPO:-}" ]]; then cd "$BILLIE_RELEASE_REPO"; fi
unset BILLIE_RELEASE_PINNED_ROOT BILLIE_RELEASE_REPO BILLIE_RELEASE_PINNED_COMMIT BILLIE_RELEASE_LAUNCHER
ROOT="$PWD"
COMMIT="${1:-}"; AUDIT="${2:-}"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ && -n "$AUDIT" && -d "$AUDIT" ]] || { echo "usage: ops/release_regression.sh <full sha> <audit dir>"; exit 2; }
git cat-file -e "$COMMIT^{commit}" || { echo "unknown commit $COMMIT"; exit 1; }
RUBY_BIN="${BILLIE_RUBY_BIN:-$HOME/.local/share/mise/installs/ruby/$(git show "$COMMIT:.ruby-version" 2>/dev/null | tr -d '[:space:]' || echo 4.0.10)/bin}"
PGBIN="${BILLIE_PG18_BIN:-/opt/homebrew/opt/postgresql@18/bin}"
PY="$ROOT/services/identity-api/.venv/bin/python"
# Node is pinned like Ruby: the commit's .nvmrc (24.x). A newer Node on PATH (Homebrew 26 here) defines its own global
# localStorage, which hides jsdom's, and ~490 Vitest tests then fail with "Cannot read properties of undefined".
NODE_VERSION="$(git show "$COMMIT:.nvmrc" 2>/dev/null | tr -d '[:space:]v' || true)"
NODE_BIN="${BILLIE_NODE_BIN:-$HOME/.local/share/mise/installs/node/${NODE_VERSION:-24.15.0}/bin}"
[[ -x "$RUBY_BIN/ruby" ]] || { echo "regression: Ruby for $COMMIT not found at $RUBY_BIN"; exit 1; }
[[ -x "$NODE_BIN/node" ]] || { echo "regression: Node ${NODE_VERSION:-?} for $COMMIT not found at $NODE_BIN (mise install node@${NODE_VERSION:-24.15.0})"; exit 1; }
export PATH="$NODE_BIN:$PATH"
command -v redis-server >/dev/null || { echo "regression: redis-server is required (brew install redis)"; exit 1; }
[[ -x "$PGBIN/initdb" ]] || { echo "regression: PostgreSQL 18 tools not found at $PGBIN"; exit 1; }
[[ -x "$PY" ]] && "$PY" -c 'import pytest' 2>/dev/null || { echo "regression: services/identity-api/.venv with pytest is required (uv sync --frozen)"; exit 1; }

# JavaScript and Python dependencies are cloned from the checkout, so their lockfiles must be exactly the commit's.
# Ruby gems are resolved from the shared gem store by the commit's own Gemfile.lock (checked with bundle check below).
for lock in yarn.lock clients/universal/package-lock.json services/identity-api/uv.lock; do
  [[ -f "$lock" ]] || continue
  git show "$COMMIT:$lock" | cmp -s - "$lock" || { echo "regression: $lock in the checkout differs from $COMMIT; install that commit's dependencies first"; exit 1; }
done

TAG="$(printf '%s' "$COMMIT" | cut -c1-10)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/billie-regression-$TAG.XXXXXX")"
SRC="$WORK/src"; PGDATA="$WORK/pg"; PGPORT=""
export TEST_ENV_NUMBER="_regr_$TAG" RAILS_ENV=test
cleanup() {
  [[ -f "$WORK/redis.pid" ]] && kill "$(cat "$WORK/redis.pid")" 2>/dev/null || true
  [[ -n "$PGPORT" ]] && "$PGBIN/pg_ctl" -D "$PGDATA/data" stop -m fast >/dev/null 2>&1 || true
  if [[ -d "$SRC" ]]; then (cd "$SRC" && PATH="$RUBY_BIN:$PATH" bin/rails db:drop >/dev/null 2>&1) || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT
mkdir -p "$SRC"
# Written to a file, then extracted: a pipe under pipefail can fail when tar stops reading at the end-of-archive
# marker and git archive gets SIGPIPE (see pin_tooling in ops/release.sh).
git archive -o "$WORK/source.tar" "$COMMIT" && tar -x -f "$WORK/source.tar" -C "$SRC" && rm -f "$WORK/source.tar"
(cd "$SRC" && git init -q && git add -A && git -c user.name=billie-regression -c user.email=regression@localhost.invalid \
  -c commit.gpgsign=false commit -qm "regression export of $COMMIT" --no-verify)
(cd "$SRC" && PATH="$RUBY_BIN:$PATH" bundle check >/dev/null) ||
  { echo "regression: gems for $COMMIT's Gemfile.lock are not installed (run bundle install for that lockfile)"; exit 1; }
cp -Rc node_modules "$SRC/node_modules"
[[ -d clients/universal/node_modules ]] && cp -Rc clients/universal/node_modules "$SRC/clients/universal/node_modules"

declare -a NAMES=() CODES=() SUMMARIES=()
suite() {  # $1 name, $2 summary regex (grep -E on the log), rest: command run in a subshell
  local name="$1" pattern="$2"; shift 2
  local log="$AUDIT/regression-$name.log" code summary
  echo "== $(date -u +%FT%TZ) $name" >"$log"
  set +e; ( "$@" ) >>"$log" 2>&1; code=$?; set -e
  summary="$(sed 's/\x1b\[[0-9;]*m//g' "$log" | grep -aE "$pattern" | tail -1 | tr -s ' ' | cut -c1-160)"
  [[ -n "$summary" ]] || { summary="no test summary found"; (( code == 0 )) && code=97; }
  NAMES+=("$name"); CODES+=("$code"); SUMMARIES+=("$summary")
  printf '%-9s exit %-3s %s\n' "$name" "$code" "$summary"
}

rails_suite() {
  cd "$SRC"; export PATH="$RUBY_BIN:$PATH"
  # Admin and Sidekiq routes need Redis. A disposable redis-server on a free port, so the result never depends on
  # whether another session happens to run one on 6379 (2 errors on f3031b84 when none did).
  local redis_port; redis_port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
  redis-server --port "$redis_port" --bind 127.0.0.1 --save "" --appendonly no --daemonize yes \
    --pidfile "$WORK/redis.pid" --dir "$WORK" --logfile "$WORK/redis.log"
  export REDIS_URL="redis://127.0.0.1:$redis_port/0"
  yarn build && yarn build:css
  bin/rails db:test:prepare
  bin/rails test
}
identity_suite() {
  PGPORT="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
  mkdir -p "$PGDATA"
  "$PGBIN/initdb" -D "$PGDATA/data" -U postgres --auth=trust >/dev/null
  "$PGBIN/pg_ctl" -D "$PGDATA/data" -o "-k $PGDATA -p $PGPORT -c listen_addresses=''" -l "$PGDATA/log" start >/dev/null
  echo "$PGPORT" >"$WORK/pgport"
  cd "$SRC/services/identity-api"
  IDENTITY_TEST_DATABASE_URL="postgresql://postgres@/billieweather_identity_test?host=$PGDATA&port=$PGPORT" \
    "$PY" -m pytest -p no:cacheprovider -p no:warnings tests
}
ops_suite() { cd "$SRC"; "$PY" -m pytest -p no:cacheprovider -p no:warnings ops/test_*.py ops/cloud-run/; }
vitest_suite() { cd "$SRC/clients/universal"; npx vitest run; }
tsc_suite() { cd "$SRC/clients/universal"; npx tsc --noEmit && echo "tsc --noEmit: 0 errors"; }
cargo_suite() {
  cd "$SRC/clients/universal/src-tauri"
  local target="${BILLIE_REGRESSION_CARGO_TARGET:-$ROOT/clients/universal/src-tauri/target}" rc=0 totals
  export CARGO_TARGET_DIR="$target"
  # The target directory is reused between runs for speed, but the build scripts of the local crates record
  # absolute paths inside the previous (already deleted) export, so the next run failed with "failed to read
  # plugin permissions". Rebuild only those crates; registry dependencies stay cached.
  cargo clean -p billieweather -p tauri-plugin-billie-ocr -p tauri-plugin-billie-speech -p tauri-plugin-sql || rc=$?
  (( rc == 0 )) && { cargo test || rc=$?; }
  # Fail closed: the exit code is cargo's (the summary echo below used to mask it), and no test results is a failure.
  totals="$(grep -hE '^test result' "$AUDIT/regression-cargo.log" | awk '{p+=$4; f+=$6} END {if (NR) print p" passed, "f" failed"}')"
  [[ -n "$totals" ]] || { (( rc != 0 )) || rc=97; totals="no test results"; }
  echo "cargo totals: $totals"
  return "$rc"
}

suite rails    '[0-9]+ tests, [0-9]+ assertions'          rails_suite
suite identity '[0-9]+ (passed|failed)'                    identity_suite
PGPORT="$(cat "$WORK/pgport" 2>/dev/null || true)"
suite ops      '[0-9]+ (passed|failed)'                    ops_suite
suite vitest   'Tests +[0-9]+'                             vitest_suite
suite tsc      'tsc --noEmit: 0 errors|error TS'           tsc_suite
suite cargo    'cargo totals:'                             cargo_suite

failed=()
for i in "${!NAMES[@]}"; do (( CODES[i] == 0 )) || failed+=("${NAMES[i]}"); done
python3 - "$AUDIT/regression.json" "$COMMIT" "${#NAMES[@]}" "${NAMES[@]}" "${CODES[@]}" "${SUMMARIES[@]}" <<'PY'
import json, sys, datetime
path, commit, n = sys.argv[1], sys.argv[2], int(sys.argv[3])
rest = sys.argv[4:]
names, codes, summaries = rest[:n], rest[n:2 * n], rest[2 * n:3 * n]
suites = {name: {"exit": int(code), "summary": summary} for name, code, summary in zip(names, codes, summaries)}
json.dump({"commit": commit, "finished": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
           "passed": all(s["exit"] == 0 for s in suites.values()), "suites": suites}, open(path, "w"), indent=2)
PY
summary="$(for i in "${!NAMES[@]}"; do printf '%s: %s; ' "${NAMES[i]}" "${SUMMARIES[i]}"; done)"
if (( ${#failed[@]} )); then
  echo "regression FAILED for ${COMMIT:0:12} (${failed[*]}): $summary"
  exit 1
fi
echo "regression passed for ${COMMIT:0:12} (clean export; rails, identity, ops, vitest, tsc, cargo): $summary"
