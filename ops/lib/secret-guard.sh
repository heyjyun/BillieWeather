#!/usr/bin/env bash
# Secret and private-data guard for the public BillieWeather repository. One set of rules, used by:
#   .githooks/pre-commit           ops/lib/secret-guard.sh staged         (every commit, including ops/main-commit.sh)
#   ops/git-sync.sh check|push     ops/lib/secret-guard.sh range <range>  (what a push would publish, commit by commit)
#   .github/workflows/secret-scan  ops/lib/secret-guard.sh range|tree     (CI, so the public repo is checked too)
#   by hand                        ops/lib/secret-guard.sh tree           (every tracked file as it is now)
#
# The repository is public. Encrypted credential files are refused as well: encryption does not make a credential
# file publishable (a leaked key elsewhere turns it into plaintext). Real credentials live outside the checkout:
# Development BAIE keys in ~/.billieweather-dev/baie (key in ~/.config/billieweather/development/baie), Production
# keys in Google Secret Manager (docs/security/CREDENTIALS.md).
#
# Findings print the file and rule, never the matched value. Reviewed exceptions: ops/git-sync.allow (extended
# regular expressions; path rules match the path, content rules match "<n>:+<added line>").
# This is a safeguard, not the security boundary: never put a secret in the tree in the first place.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

# Paths that never belong on GitHub, whatever .gitignore says.
FORBIDDEN='(\.(db|sqlite3?|db-wal|db-shm|bak|dmg|p12|p8|pfx|pem|key|keychain|mobileprovision|enc|gpg|age|kdbx|jks|keystore|ppk|tfstate)$)|(^|/)\.env(\..+)?$|(^|/)(master\.key|credentials\.json|device-identity\.json|secrets\.ya?ml|id_rsa|id_ed25519|id_ecdsa)$|(^|/)[^/]*(service[-_]?account|sa[-_]key)[^/]*\.json$|(^|/)(target|node_modules|dist|coverage|log|tmp)/|(^|/)Statements?/|\.app/'
# Content that looks like a credential or a real connection string.
SECRETS='(sk-(proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|GOCSPX-[A-Za-z0-9_-]{20,}|npg_[A-Za-z0-9]{10,}|postgres(ql)?://[^ "'"'"'@/]+:[^ "'"'"'@/]+@|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|xox[baprs]-[A-Za-z0-9-]{10,}|[rs]k_live_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|"type": *"service_account"|(POSTMARK_API_TOKEN|OPENAI_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|CLOUDFLARE_API_TOKEN|RAILS_MASTER_KEY|BILLIE_SECRET_KEY_BASE|SECRET_KEY_BASE|BAIE_S[123]_[A-Z]+_API_KEY)=[^ $"'"'"'<{}]{16,})'
# Tracked before this guard existed and reviewed (2026-11-30); a change to them is still checked.
LEGACY_PATHS='^(log/\.keep|tmp/\.keep|coverage/README\.txt|\.env\.example|billieforecast/\.env\.example|services/identity-api/\.env\.example|ops/env/[^/]+\.env\.example|packages/design-tokens/dist/.*)$'

SELF_ALLOW=ops/git-sync.allow
ALLOW="$(grep -vE '^(#|$)' ops/git-sync.allow 2>/dev/null || true)"
allow() { if [[ -n "$ALLOW" ]]; then grep -vE -f <(printf '%s\n' "$ALLOW") || true; else cat; fi; }
# A pattern the regular-expression engine refuses must stop the guard, not switch it off: grep would print nothing,
# and "nothing matched" reads as "nothing to report" (one bad line in ops/git-sync.allow used to pass everything).
if [[ -n "$ALLOW" ]]; then
  while IFS= read -r a; do
    rc=0; printf 'x\n' | grep -E -e "$a" >/dev/null 2>&1 || rc=$?
    (( rc <= 1 )) || { echo "secret-guard: ops/git-sync.allow has a pattern this grep refuses (nothing was checked): $a" >&2; exit 2; }
  done <<<"$ALLOW"
fi
# Content exceptions remove only the text they match, never the whole line: a line that holds a reviewed fixture
# and a real key still reports the key. The matched text comes from `grep -oE`, the same engine and syntax that
# finds the credentials, on macOS and on the Linux CI runner alike (this used to go through `sed -E`, a second
# engine whose behaviour on GNU was never checked); each match is then cut out literally and replaced by a space,
# which keeps the remainder from joining into a new match. Prints the line without its reviewed text; if the
# exceptions cannot be applied, prints the line unchanged, so the finding is reported.
unallowed() {  # $1 line
  local l="$1" found piece rc=0
  if [[ -n "$ALLOW" ]]; then
    found="$(printf '%s\n' "$l" | grep -oE -f <(printf '%s\n' "$ALLOW"))" || rc=$?
    if (( rc == 0 )); then
      while IFS= read -r piece; do [[ -z "$piece" ]] || l="${l//"$piece"/ }"; done <<<"$found"
    fi
  fi
  printf '%s\n' "$l"
}

paths() {  # stdin: file names → prints refused ones
  grep -E "$FORBIDDEN" | grep -vE "$LEGACY_PATHS" | allow || true
}
lines() {  # stdin: unified diff → prints "<file>: <rule>" for each added line that looks like a credential
  awk '/^\+\+\+ b\//{f=substr($0,7); next} /^\+\+\+ /{next} /^\+/{print f "\t" NR ":" $0}' |
    { grep -E "$SECRETS" || true; } | unreviewed
}
unreviewed() {  # stdin: "<file>\t<n>:+<line>" candidates → "<file>: <rule>" unless only reviewed exceptions matched
  while IFS=$'\t' read -r f l; do
    [[ "$f" == "$SELF_ALLOW" ]] && continue   # the reviewed exception list quotes the fixtures it allows
    unallowed "$l" | grep -qE "$SECRETS" || continue
    echo "$f: line looks like a credential (value not shown)"
  done
}
commit_diff() {  # $1 commit, then git diff options → that commit's own changes (against its first parent)
  local k="$1"; shift
  if git rev-parse -q --verify "$k^1^{commit}" >/dev/null; then git diff "$@" "$k^1" "$k"
  else git diff-tree --root -r --no-commit-id "$@" "$k"; fi
}
report() {  # $1 label, $2 path findings, $3 content findings
  local bad=0
  [[ -z "$2" ]] || { printf '%s\n' "$2" | sed 's/^/  /'; echo "^ $1: data, keys, encrypted credentials or build output"; bad=1; }
  [[ -z "$3" ]] || { printf '%s\n' "$3" | sort -u | head -20 | sed 's/^/  /'; echo "^ $1: looks like a credential"; bad=1; }
  return $bad
}

case "${1:-}" in
  staged)
    p="$(git diff --cached --name-only --diff-filter=ACMR | paths)"
    c="$(git diff --cached -U0 --no-color --no-ext-diff --diff-filter=ACMR | lines)"
    report "commit refused" "$p" "$c" || {
      echo "Remove the file or value, keep secrets outside the checkout (docs/security/CREDENTIALS.md)." >&2
      echo "A reviewed false positive goes in ops/git-sync.allow." >&2; exit 1; } ;;
  range)
    # Every commit's own patch, not the end-to-end diff: a value added in one commit and removed in a later one
    # is still published in history.
    r="${2:?range}"
    commits="$(git rev-list --reverse "$r")"
    p="$(for k in $commits; do commit_diff "$k" --name-only --diff-filter=ACMR; done | paths | sort -u)"
    c="$(for k in $commits; do commit_diff "$k" -U0 --no-color --no-ext-diff --diff-filter=ACMR; done | lines)"
    report "not publishable" "$p" "$c" ;;
  tree)
    p="$(git ls-files | paths)"
    c="$(git grep -nIE "$SECRETS" -- . 2>/dev/null | while IFS= read -r m; do
          f="${m%%:*}"; rest="${m#*:}"; n="${rest%%:*}"; printf '%s\t%s:+%s\n' "$f" "$n" "${rest#*:}"; done |
        unreviewed || true)"
    report "tracked" "$p" "$c" ;;
  *) sed -n 2,7p "$0"; exit 2 ;;
esac
