#!/usr/bin/env bash
# Offline test of ops/agent-run.sh (PWA-178): how a run is classified, and when recover resumes a task.
# Runs a copy of the script in a scratch repository with a scratch HOME and stub claude, caffeinate and tmux
# (MOCKED); no Claude session is started. Usage: bash ops/test_agent_run.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/billie-agent-run-test.XXXXXX")"
trap 'rm -rf "$T"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

export HOME="$T/home"; mkdir -p "$HOME/.billieweather-dev" "$T/bin" "$T/repo/ops"
echo devbox >"$HOME/.billieweather-dev/role"
cp "$HERE/agent-run.sh" "$T/repo/ops/agent-run.sh"
git -C "$T/repo" init -q -b main
git -C "$T/repo" -c user.name=t -c user.email=t@localhost.invalid -c commit.gpgsign=false -c core.hooksPath=/dev/null \
  commit -q --allow-empty -m base
# claude prints whatever the test put in $T/reply and exits with $T/rc; tmux records new-session calls.
cat >"$T/bin/claude" <<EOF
#!/bin/sh
cat "$T/reply"; exit "\$(cat "$T/rc")"
EOF
printf '#!/bin/sh\nwhile [ "${1#-}" != "$1" ]; do shift; done\nexec "$@"\n' >"$T/bin/caffeinate"
cat >"$T/bin/tmux" <<EOF
#!/bin/sh
case "\$1" in has-session) exit 1 ;; new-session) echo "\$@" >>"$T/tmux-calls" ;; esac
EOF
chmod +x "$T/bin/"*
export PATH="$T/bin:$PATH"
AG="$HOME/.billieweather-dev/agents"

run() {  # $1 rc, $2 reply → prints the state
  printf '%s' "$1" >"$T/rc"; printf '%s\n' "$2" >"$T/reply"
  rm -rf "$AG/t"; mkdir -p "$AG/t"; echo 00000000-0000-0000-0000-000000000000 >"$AG/t/session"; echo task >"$AG/t/prompt.md"
  "$T/repo/ops/agent-run.sh" _run t first >/dev/null
  cat "$AG/t/state"
}
expect() { local got; got="$(run "$2" "$3")"; [[ "$got" == "$1" ]] || fail "$4: expected $1, got $got"; echo "ok: $4"; }

expect done 0 '{"type":"result","subtype":"success","is_error":false,"result":"Fixed the HTTP 429 retry and the overloaded queue."}' \
  "a successful run whose text mentions 429 and overloaded is done"
expect done 0 '{"type":"result","subtype":"success","is_error":false,"result":"Explained the rate limit settings."}' \
  "a successful run that talks about rate limits is done"
expect limited 1 '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"Claude AI usage limit reached|1765400000"}' \
  "an error result about the usage limit is limited"
expect limited 1 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}' \
  "an overloaded error without a result object is limited"
expect limited 1 'API Error: 429 rate_limit_error' "a bare 429 error is limited"
expect interrupted 1 '{"type":"result","subtype":"error_max_turns","is_error":true,"result":"max turns after 4290 tokens"}' \
  "an error that only contains 429 inside a number is interrupted"
expect interrupted 0 '{"type":"result","subtype":"success","is_error":true,"result":"failed"}' "is_error true is not done"
expect interrupted 137 'Killed' "a killed run is interrupted"

# recover: due tasks resume although another session has uncommitted work; a merge in progress stops it.
rm -rf "$AG/t"; mkdir -p "$AG/t"; echo interrupted >"$AG/t/state"; echo 0 >"$AG/t/next_try"; echo 1 >"$AG/t/attempts"
echo "someone else's edit" >"$T/repo/other.txt"; git -C "$T/repo" add other.txt   # uncommitted, staged by another session
"$T/repo/ops/agent-run.sh" recover >/dev/null
grep -q "billie-t" "$T/tmux-calls" 2>/dev/null || fail "recover did not resume while another session had uncommitted work"
echo "ok: recover resumes a due task while other sessions have uncommitted work"
rm -f "$T/tmux-calls"
touch "$(git -C "$T/repo" rev-parse --absolute-git-dir)/MERGE_HEAD"
"$T/repo/ops/agent-run.sh" recover >/dev/null
[[ ! -e "$T/tmux-calls" ]] || fail "recover resumed during a merge"
grep -q "merge, rebase or cherry-pick is in progress" "$AG/t/log" || fail "the reason was not logged"
echo "ok: recover leaves a task alone while a merge is in progress"
echo "agent-run tests passed"
