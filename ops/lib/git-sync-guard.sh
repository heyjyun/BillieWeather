# Exact-path + exact-blob allowlist for ops/git-sync.sh's large-file (>5MB) gate. Sourced by
# ops/git-sync.sh and by test/lib/git_sync_guard_test.rb. An entry only applies when BOTH the
# literal path and the file's current git blob OID match, so it can never silently cover a
# rename, a re-encode, or a different file swapped in at the same path. Add entries only on
# explicit owner authorization, one "path<TAB>blob-oid" pair per line, with the reason above it.
#
# Not an associative array: this repo runs on macOS's stock /bin/bash 3.2, which predates
# `declare -A` (bash 4+). Covered by test/lib/git_sync_guard_test.rb.

# Reports 2.0 export engine's bundled OFL-licensed Noto Sans CJK report-font subset
# (packages/reporting/assets/fonts/{OFL.txt,README.md}); owner-authorized exception, see
# docs/releases/2026-12-04-release-agent-closeout-handoff.md §4, resolution path 3.
# The same font, byte-identical (same blob, stored once by Git), as served by the built Web Reports
# Studio bundle (e28b6d04): covered by the same owner authorization for this specific font asset.
LARGE_FILE_ALLOWLIST='packages/reporting/assets/fonts/NotoSansCJK-Report-Regular.ttf	449ee32aefb69bc373557387e9df9e2d44dbd5b9
public/reports-studio/fonts/NotoSansCJK-Report-Regular.ttf	449ee32aefb69bc373557387e9df9e2d44dbd5b9'

# $1 path $2 git ref to resolve the blob at (the "new" side of a diff range, e.g. HEAD) →
# exit 0 when that exact path+blob is allowlisted, 1 otherwise.
git_sync_large_file_allowed() {
  git_sync_large_blob_allowed "$1" "$(git rev-parse "$2:$1" 2>/dev/null)"
}

# $1 path $2 blob OID (as pushed, from `git rev-list --objects`) → exit 0 when that exact pair is allowlisted.
git_sync_large_blob_allowed() {
  local f="$1" oid="$2" path blob
  [[ -n "$oid" ]] || return 1
  while IFS=$'\t' read -r path blob; do
    [[ -n "$path" && "$path" == "$f" ]] || continue
    [[ -n "$blob" && "$blob" == "$oid" ]] && return 0
  done <<<"$LARGE_FILE_ALLOWLIST"
  return 1
}
