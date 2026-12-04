#!/usr/bin/env bash
# Safe Git synchronization between the two Macs through GitHub.
#   ops/git-sync.sh status            what is ahead/behind on every branch; uncommitted work
#   ops/git-sync.sh check [range]     scan what would be pushed for secrets, data and build output
#   ops/git-sync.sh push <branch>     check, then push that one branch (never --force, never tags implicitly)
#   ops/git-sync.sh pull              fetch and fast-forward the current branch only
# Pushing needs the owner's authorization and `gh auth login` on that Mac.
set -euo pipefail
cd "$(dirname "$0")/.."
die() { printf 'git-sync: %s\n' "$*" >&2; exit 1; }

# Exact-path + exact-blob allowlist for the 5MB size gate below: ops/lib/git-sync-guard.sh.
source ops/lib/git-sync-guard.sh

# Secret and private-data rules are shared with the pre-commit hook and CI: ops/lib/secret-guard.sh.
check() {
  local range="$1" bad=0 files head
  files="$(git diff --name-only --diff-filter=AM "$range" 2>/dev/null || true)"
  [[ -n "$files" ]] || { echo "nothing new in $range"; return 0; }
  ops/lib/secret-guard.sh range "$range" || bad=1
  head="${range#*..}"
  while read -r f; do
    [[ -f "$f" ]] || continue
    s=$(stat -f %z "$f")
    if (( s > 5*1024*1024 )); then
      if git_sync_large_file_allowed "$f" "$head"; then
        echo "large file ($((s/1024/1024)) MB) allowlisted (exact path+blob match): $f"
      else
        echo "large file ($((s/1024/1024)) MB): $f"; bad=1
      fi
    fi
  done <<<"$files"
  if command -v gitleaks >/dev/null; then gitleaks git --no-banner --log-opts="$range" . || bad=1; fi
  (( bad )) && return 1; echo "clean: $(echo "$files" | wc -l | tr -d ' ') file(s) in $range"
}

case "${1:-status}" in
  status)
    git fetch --quiet origin 2>/dev/null || echo "(offline or not authenticated: showing last known remote state)"
    printf '%-32s %s\n' BRANCH "AHEAD/BEHIND origin"
    for b in $(git for-each-ref --format='%(refname:short)' refs/heads); do
      if git rev-parse -q --verify "origin/$b" >/dev/null; then ab="$(git rev-list --left-right --count "$b...origin/$b" | awk '{print "+"$1" -"$2}')"; else ab="not on GitHub"; fi
      printf '%-32s %s\n' "$b" "$ab"; done
    n="$(git status --porcelain | wc -l | tr -d ' ')"; echo "uncommitted changes in this checkout: $n" ;;
  check) check "${2:-origin/main..HEAD}" ;;
  push)
    b="${2:?branch}"; base="origin/$b"; git rev-parse -q --verify "$base" >/dev/null || base="origin/main"
    check "$base..$b" || die "fix the findings first"
    git push origin "$b:$b" ;;
  pull)
    [[ -z "$(git status --porcelain --untracked-files=no)" ]] || die "commit or set aside local changes first"
    before="$(git rev-parse HEAD)"
    git fetch origin && git merge --ff-only "origin/$(git branch --show-current)"
    ops/dev-services.sh check --since "$before" --restart-preview || die "Git pull completed; see the development runtime diagnostics above" ;;
  *) sed -n 2,7p "$0"; exit 2 ;;
esac
