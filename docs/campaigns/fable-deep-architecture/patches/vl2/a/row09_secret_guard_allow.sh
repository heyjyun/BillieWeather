#!/usr/bin/env bash
# VL2-a adversarial test for NIGHTLY_REVIEW §3 row 9 (allowlist strips only the matched text, d6709b22; b7f12f57).
# Usage: row09_secret_guard_allow.sh <export-dir>
# Copies the export's ops/lib/secret-guard.sh and ops/git-sync.allow into throwaway repos and runs staged, range and
# tree modes on synthetic credential-shaped values (built at run time so this file holds none). REFUSED = good.
set -uo pipefail
src="$(cd "$1" && pwd -P)"
base="$(mktemp -d "${TMPDIR:-/tmp}/vl2a-row09.XXXXXX")"; trap 'rm -rf "$base"' EXIT
key="gh""p_$(printf 'Q%.0s' {1..36})"                 # matches gh[pousr]_[A-Za-z0-9]{30,}
fixture='"sk-test-0123456789abcdef"'                  # allowlisted by "sk-test-0123456789[A-Za-z0-9]*"
n=0
run_case() {  # $1 label, $2 file name, $3 printf format for the file content
  local label="$1" name="$2" fmt="$3" r out rc
  n=$((n + 1)); r="$base/r$n"; mkdir -p "$r/ops/lib"; cd "$r" || exit 1
  git init -q -b main .; git config user.email t@t; git config user.name t; git config core.hooksPath /dev/null
  cp "$src/ops/lib/secret-guard.sh" ops/lib/; cp "$src/ops/git-sync.allow" ops/; echo seed >seed.txt
  git add -A; git commit -qm base; local b; b="$(git rev-parse HEAD)"
  printf "$fmt" "$key" >"$name"; git add -- "$name"
  for mode in staged range tree; do
    case "$mode" in
      staged) out="$(bash ops/lib/secret-guard.sh staged 2>&1)"; rc=$? ;;
      range) git commit -qm add; out="$(bash ops/lib/secret-guard.sh range "$b..HEAD" 2>&1)"; rc=$? ;;
      tree) out="$(bash ops/lib/secret-guard.sh tree 2>&1)"; rc=$? ;;
    esac
    if (( rc != 0 )); then printf 'REFUSED  %-6s %s\n' "$mode" "$label"; else printf 'PASSED!  %-6s %s  (%s)\n' "$mode" "$label" "$(echo "$out" | tail -1 | cut -c1-60)"; fi
  done
}
echo "# src=$src LANG=${LANG:-} LC_ALL=${LC_ALL:-} grep=$(command -v grep)"
run_case "control: key alone" a.txt 'token = "%s"\n'
run_case "fixture + key on one line" b.rb "x = $fixture; token = \"%s\"\n"
run_case "key on a line with a Latin-1 byte (\\\\xe9)" c.rb "# caf\351\ntoken = \"%s\" # caf\351\n"
run_case "key on a line with invalid UTF-8 (\\\\xff\\\\xfe)" d.rb "token = \"%s\" \377\376\n"
run_case "Latin-1 byte elsewhere in the file, key on a clean line" e.rb "# r\351sum\351\ntoken = \"%s\"\n"
run_case "key on a line starting with ++ (VL-4 c)" f.txt "++ %s\n"
run_case "key after a CR (CRLF file)" g.txt "a\r\ntoken = \"%s\"\r\n"
