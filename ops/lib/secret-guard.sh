#!/usr/bin/env bash
# Secret and private-data guard for the public BillieWeather repository. One set of rules, used by:
#   .githooks/pre-commit           ops/lib/secret-guard.sh staged         (every commit, including ops/main-commit.sh)
#   ops/git-sync.sh check|push     ops/lib/secret-guard.sh range <range>  (what a push would publish)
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

paths() {  # stdin: file names → prints refused ones
  grep -E "$FORBIDDEN" | grep -vE "$LEGACY_PATHS" | allow || true
}
lines() {  # stdin: unified diff → prints "<file>: <rule>" for each added line that looks like a credential
  awk '/^\+\+\+ b\//{f=substr($0,7); next} /^\+\+\+ /{next} /^\+/{print f "\t" NR ":" $0}' |
    while IFS=$'\t' read -r f l; do
      [[ "$f" == "$SELF_ALLOW" ]] && continue   # the reviewed exception list quotes the fixtures it allows
      printf '%s\n' "$l" | grep -qE "$SECRETS" || continue
      printf '%s\n' "$l" | allow | grep -q . || continue
      echo "$f: line looks like a credential (value not shown)"
    done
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
    r="${2:?range}"
    p="$(git diff --name-only --diff-filter=ACMR "$r" | paths)"
    c="$(git diff -U0 --no-color --no-ext-diff --diff-filter=ACMR "$r" | lines)"
    report "not publishable" "$p" "$c" ;;
  tree)
    p="$(git ls-files | paths)"
    c="$(git grep -nIE "$SECRETS" -- . 2>/dev/null | while IFS= read -r m; do
          f="${m%%:*}"; rest="${m#*:}"; n="${rest%%:*}"; printf '%s\t%s:+%s\n' "$f" "$n" "${rest#*:}"; done |
        while IFS=$'\t' read -r f l; do [[ "$f" == "$SELF_ALLOW" ]] && continue; printf '%s\n' "$l" | allow | grep -q . && echo "$f: line looks like a credential (value not shown)"; done || true)"
    report "tracked" "$p" "$c" ;;
  *) sed -n 2,7p "$0"; exit 2 ;;
esac
