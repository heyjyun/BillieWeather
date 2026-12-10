#!/usr/bin/env bash
# Secret and private-data guard for the public BillieWeather repository. One set of rules, used by:
#   .githooks/pre-commit           ops/lib/secret-guard.sh staged          (every commit, including ops/main-commit.sh)
#   .githooks/commit-msg           ops/lib/secret-guard.sh message <file>  (the commit message)
#   ops/git-sync.sh check|push     ops/lib/secret-guard.sh range <base>..<tip>  (what a push would publish, per commit)
#   .github/workflows/secret-scan  ops/lib/secret-guard.sh range|tree      (CI, so the public repo is checked too)
#   by hand                        ops/lib/secret-guard.sh tree            (every tracked file, as staged now)
#
# The repository is public. Encrypted credential files are refused as well: encryption does not make a credential
# file publishable (a leaked key elsewhere turns it into plaintext). Real credentials live outside the checkout:
# Development BAIE keys in ~/.billieweather-dev/baie (key in ~/.config/billieweather/development/baie), Production
# keys in Google Secret Manager (docs/security/CREDENTIALS.md).
#
# What is scanned (VL-4): the full bytes of every blob a commit adds or changes (added, modified and type-changed
# files, binary files and files marked -diff included, so nothing depends on how `git diff` renders a line), every
# path read NUL-separated and unquoted (non-ASCII names are matched like any other), and in range mode every commit
# object (message, author, committer) as well.
#
# Findings print the file and rule, never the matched value. Reviewed exceptions: ops/git-sync.allow (extended
# regular expressions; path rules match the path, content rules match "<n>:+<line>"). The exception list in force is
# always the COMMITTED one from before the change: HEAD for staged/message/tree, the range's base for range. A change
# to the list therefore never certifies itself, and an uncommitted edit changes nothing. The list's own lines get no
# exemption (write fixtures as s[k]-..., AKIA[A]...), and a list that matches the empty string or a generic
# credential or data-file shape is refused wherever it appears.
# This is a safeguard, not the security boundary: never put a secret in the tree in the first place.
set -euo pipefail
export LC_ALL=C   # bytes, not characters: invalid UTF-8 or Latin-1 never stops a match, ranges stay ASCII
cd "$(git rev-parse --show-toplevel)"

# Paths that never belong on GitHub, whatever .gitignore says.
FORBIDDEN='(\.(db|sqlite3?|db-wal|db-shm|bak|dmg|p12|p8|pfx|pem|key|keychain|mobileprovision|enc|gpg|age|kdbx|jks|keystore|ppk|tfstate)$)|(^|/)\.env(\..+)?$|(^|/)(master\.key|credentials\.json|device-identity\.json|secrets\.ya?ml|id_rsa|id_ed25519|id_ecdsa)$|(^|/)[^/]*(service[-_]?account|sa[-_]key)[^/]*\.json$|(^|/)(target|node_modules|dist|coverage|log|tmp)/|(^|/)Statements?/|\.app/'
# Content that looks like a credential or a real connection string.
SECRETS='(sk-(proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|GOCSPX-[A-Za-z0-9_-]{20,}|npg_[A-Za-z0-9]{10,}|postgres(ql)?://[^ "'"'"'@/]+:[^ "'"'"'@/]+@|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|xox[baprs]-[A-Za-z0-9-]{10,}|[rs]k_live_[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|"type": *"service_account"|(POSTMARK_API_TOKEN|OPENAI_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|CLOUDFLARE_API_TOKEN|RAILS_MASTER_KEY|BILLIE_SECRET_KEY_BASE|SECRET_KEY_BASE|BAIE_S[123]_[A-Z]+_API_KEY)=[^ $"'"'"'<{}]{16,})'
# Tracked before this guard existed and reviewed (2026-11-30); a change to them is still checked.
LEGACY_PATHS='^(log/\.keep|tmp/\.keep|coverage/README\.txt|\.env\.example|billieforecast/\.env\.example|services/identity-api/\.env\.example|ops/env/[^/]+\.env\.example|packages/design-tokens/dist/.*)$'
SELF_ALLOW=ops/git-sync.allow
# Shapes no reviewed exception may match (assembled so this file does not match SECRETS itself): an exception that
# matches one of these would hide real credentials or data files, not one reviewed fixture.
PROBES="$(printf '%s\n' "1:+aws = AKIA""QWERTYUIOPASDFGH" "1:+key = \"sk-proj-""Zx9Qw8Er7Ty6Ui5Op4As3Df2\"" \
  "1:+-----BEGIN ""PRIVATE KEY-----" "1:+url = postgres://""someone:hunter2@db.example.invalid/app" \
  "1:+OPENAI_API_KEY""=Zx9Qw8Er7Ty6Ui5Op4As3Df2" "ledger.sqlite3" "data/prod.db" ".env" "Statements/2026-01.csv" \
  "config/master.key")"

die2() { echo "secret-guard: $*" >&2; exit 2; }
WORK="$(mktemp -d "${TMPDIR:-/tmp}/secret-guard.XXXXXX")"; trap 'rm -rf "$WORK"' EXIT
NONCE="SG$$x$RANDOM$RANDOM$RANDOM"   # object separator in the cat-file stream; content cannot predict it

# $1 allowlist text → problems with it, one per line (entry numbers only: an entry may itself hold a secret).
allow_problems() {
  local a i=0 rc
  while IFS= read -r a; do
    i=$((i + 1)); [[ -n "$a" && "$a" != \#* ]] || continue
    rc=0; printf 'x\n' | grep -E -e "$a" >/dev/null 2>&1 || rc=$?
    if (( rc > 1 )); then echo "entry on line $i is a pattern this grep refuses"; continue; fi
    if printf '\n' | grep -qE -e "$a" || printf '%s\n' "$PROBES" | grep -qE -e "$a"; then
      echo "entry on line $i is too broad (matches the empty string, a generic credential or a data file)"; fi
  done <<<"$1"
}
# The committed exception list in force: $1 commit (empty → none, e.g. before the first commit).
load_allow() {
  ALLOW=""
  [[ -n "${1:-}" ]] || return 0
  local raw="" bad
  if [[ -n "$(git ls-tree "$1" -- "$SELF_ALLOW")" ]]; then
    raw="$(git cat-file blob "$1:$SELF_ALLOW")" || die2 "cannot read $SELF_ALLOW at $1"
    ALLOW="$(printf '%s\n' "$raw" | grep -vE '^(#|$)' || true)"
  fi
  # A pattern the engine refuses, or one that matches everything, must stop the guard, not switch it off: grep would
  # print nothing, and "nothing matched" reads as "nothing to report".
  bad="$(allow_problems "$raw")"
  [[ -z "$bad" ]] || die2 "ops/git-sync.allow at ${1:0:12} cannot be used (nothing was checked): $(printf '%s; ' "$bad")"
}
allow() { if [[ -n "$ALLOW" ]]; then grep -vE -f <(printf '%s\n' "$ALLOW") || true; else cat; fi; }
# Content exceptions remove only the text they match, never the whole line: a line that holds a reviewed fixture
# and a real key still reports the key. The matched text comes from `grep -oE`, the same engine that finds the
# credentials; each match is cut out literally and replaced by a space, so the remainder cannot join into a new
# match. Prints the line without its reviewed text; if the exceptions cannot be applied, prints it unchanged.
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
unreviewed() {  # stdin: "<file>\t<n>:+<line>" candidates → "<file>: <rule>" unless only reviewed exceptions matched
  while IFS=$'\t' read -r f l; do
    unallowed "$l" | grep -qE "$SECRETS" || continue
    echo "$f: line looks like a credential (value not shown)"
  done
}

# Collected objects to scan: $WORK/objects (one id per line) and $WORK/names ("<id>\t<label>"), plus $WORK/paths
# (NUL-separated paths to check against FORBIDDEN).
: >"$WORK/objects"; : >"$WORK/names"; : >"$WORK/paths"; : >"$WORK/allowblobs"
add_object() {  # $1 id, $2 label for findings
  local label="${2//$'\t'/?}"; label="${label//$'\n'/?}"
  printf '%s\n' "$1" >>"$WORK/objects"; printf '%s\t%s\n' "$1" "$label" >>"$WORK/names"
}
# stdin: `git diff --raw -z --no-renames --no-abbrev` output → records every path and blob that is not deleted.
# Added, modified and type-changed entries alike (a symlink replaced by a file is a T), never a filter list.
collect_raw() {
  local meta path omode nmode osha nsha st
  while IFS= read -r -d '' meta && IFS= read -r -d '' path; do
    read -r omode nmode osha nsha st <<<"${meta#:}"
    [[ "$st" == D* ]] && continue
    printf '%s\0' "$path" >>"$WORK/paths"
    [[ "$nmode" == 160000 ]] && continue           # submodule link: a commit id, not content
    [[ "$nsha" =~ ^0+$ ]] && die2 "unexpected entry without an object id: $path"
    add_object "$nsha" "$path"
    [[ "$path" == "$SELF_ALLOW" ]] && printf '%s\n' "$nsha" >>"$WORK/allowblobs"
  done
  return 0
}
collect_index() {  # every tracked path and blob as staged now
  local meta path mode sha
  while IFS= read -r -d '' meta; do
    path="${meta#*$'\t'}"; read -r mode sha _ <<<"${meta%%$'\t'*}"
    printf '%s\0' "$path" >>"$WORK/paths"
    [[ "$mode" == 160000 ]] && continue
    add_object "$sha" "$path"
    if [[ "$path" == "$SELF_ALLOW" ]]; then printf '%s\n' "$sha" >>"$WORK/allowblobs"; fi
  done < <(git ls-files -s -z)
}

paths_found() {  # → refused paths, one per line
  local p
  while IFS= read -r -d '' p; do
    if [[ "$p" == *$'\n'* ]]; then printf '%s\n' "${p//$'\n'/?} (a path with a line break)"; continue; fi
    printf '%s\n' "$p"
  done <"$WORK/paths" | { grep -E "$FORBIDDEN" || true; } | { grep -vE "$LEGACY_PATHS" || true; } | allow | sort -u
}
content_found() {  # scans the raw bytes of every collected object once → "<label>: <rule>" findings
  [[ -s "$WORK/objects" ]] || return 0
  awk '!seen[$0]++' "$WORK/objects" >"$WORK/objects.u"
  # One cat-file stream; each object starts with a "<nonce> <id>" line that grep keeps, so a finding's stream line
  # number becomes "<object>, line n". NUL becomes a space (a credential never contains one); -a reads binary as text.
  git cat-file --batch="$NONCE %(objectname)" <"$WORK/objects.u" | tr '\0' ' ' |
    { grep -naE -e "^$NONCE [0-9a-f]+\$" -e "$SECRETS" || [[ $? == 1 ]]; } >"$WORK/hits" ||
    die2 "could not read the objects to scan (nothing was checked)"
  awk -F'\t' -v nonce="$NONCE" -v names="$WORK/names" '
    BEGIN { while ((getline l < names) > 0) { i = index(l, "\t"); id = substr(l, 1, i - 1); if (!(id in label)) label[id] = substr(l, i + 1) } }
    { c = index($0, ":"); n = substr($0, 1, c - 1) + 0; text = substr($0, c + 1)
      if (substr(text, 1, length(nonce) + 1) == nonce " ") { cur = substr(text, length(nonce) + 2); base = n; next }
      printf "%s\t%d:+%s\n", label[cur], n - base, text }' "$WORK/hits" | unreviewed
}
allowlist_found() {  # every version of the exception list this change introduces must be usable
  local b p
  [[ -s "$WORK/allowblobs" ]] || return 0
  for b in $(awk '!seen[$0]++' "$WORK/allowblobs"); do
    p="$(allow_problems "$(git cat-file blob "$b")")" || die2 "cannot read $SELF_ALLOW blob $b"
    [[ -z "$p" ]] || printf '%s\n' "$p" | sed "s|^|$SELF_ALLOW: |"
  done
}
report() {  # $1 label, $2 path findings, $3 content findings
  local bad=0
  [[ -z "$2" ]] || { printf '%s\n' "$2" | sed 's/^/  /'; echo "^ $1: data, keys, encrypted credentials or build output"; bad=1; }
  [[ -z "$3" ]] || { printf '%s\n' "$3" | sort -u | head -20 | sed 's/^/  /'; echo "^ $1: looks like a credential"; bad=1; }
  return $bad
}
head_commit() { git rev-parse -q --verify 'HEAD^{commit}' || true; }

case "${1:-}" in
  staged)
    h="$(head_commit)"; load_allow "$h"
    if [[ -n "$h" ]]; then git diff-index --cached -r -z --no-renames --no-abbrev "$h" | collect_raw
    else collect_index; fi
    p="$(paths_found)"; c="$(content_found)" || die2 "content scan failed (nothing was checked)"
    a="$(allowlist_found)"; c="$(printf '%s\n%s\n' "$c" "$a" | grep . || true)"
    report "commit refused" "$p" "$c" || {
      echo "Remove the file or value, keep secrets outside the checkout (docs/security/CREDENTIALS.md)." >&2
      echo "A reviewed false positive goes in ops/git-sync.allow, committed on its own before the change it allows." >&2
      exit 1; } ;;
  message)
    f="${2:?message file}"; [[ -r "$f" ]] || die2 "cannot read the commit message"
    load_allow "$(head_commit)"
    c="$(tr '\0' ' ' <"$f" | { grep -naE "$SECRETS" || true; } | while IFS= read -r m; do
          printf 'commit message\t%s:+%s\n' "${m%%:*}" "${m#*:}"; done | unreviewed)"
    report "commit refused" "" "$c" || exit 1 ;;
  range)
    # Every commit's own changes, not the end-to-end diff: a value added in one commit and removed in a later one is
    # still published in history. The exception list is the base's: what is already published and reviewed.
    r="${2:?range}"; [[ "$r" == ?*..?* && "$r" != *...* ]] || die2 "range must be <base>..<tip>"
    base="$(git rev-parse -q --verify "${r%%..*}^{commit}")" || die2 "not a commit: ${r%%..*}"
    tip="$(git rev-parse -q --verify "${r#*..}^{commit}")" || die2 "not a commit: ${r#*..}"
    load_allow "$base"
    commits="$(git rev-list --reverse "$base..$tip")"
    for k in $commits; do
      if git rev-parse -q --verify "$k^1^{commit}" >/dev/null; then
        git diff-tree -r -z --no-renames --no-abbrev "$k^1" "$k" | collect_raw
      else git diff-tree --root -r -z --no-renames --no-abbrev --no-commit-id "$k" | collect_raw; fi
      add_object "$k" "commit ${k:0:12} (message, author or committer)"
    done
    if [[ -n "$(git diff --name-only "$base" "$tip" -- "$SELF_ALLOW")" ]]; then
      echo "note: $SELF_ALLOW changes in $base..$tip; this scan uses the version at ${base:0:12}, new entries apply once published" >&2
    fi
    p="$(paths_found)"; c="$(content_found)" || die2 "content scan failed (nothing was checked)"
    a="$(allowlist_found)"; c="$(printf '%s\n%s\n' "$c" "$a" | grep . || true)"
    report "not publishable" "$p" "$c" ;;
  tree)
    load_allow "$(head_commit)"; collect_index
    p="$(paths_found)"; c="$(content_found)" || die2 "content scan failed (nothing was checked)"
    a="$(allowlist_found)"; c="$(printf '%s\n%s\n' "$c" "$a" | grep . || true)"
    report "tracked" "$p" "$c" ;;
  *) sed -n 2,7p "$0"; exit 2 ;;
esac
