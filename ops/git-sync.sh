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
# $1 base commit, $2 head commit (both resolved SHAs) → checks exactly what pushing $2 over $1 publishes:
# every commit's own patch (secret-guard range mode) and every blob that is new in that range.
check() {
  local base="$1" head="$2" bad=0 commits type oid size f files
  commits="$(git rev-list --count "$base..$head")"
  (( commits > 0 )) || { echo "nothing new in $base..$head"; return 0; }
  ops/lib/secret-guard.sh range "$base..$head" || bad=1
  # Blobs as pushed (any commit in the range, even if a later commit deletes them), not working-tree files.
  while read -r type oid size f; do
    [[ "$type" == blob ]] && (( size > 5*1024*1024 )) || continue
    if git_sync_large_blob_allowed "$f" "$oid"; then
      echo "large file ($((size/1024/1024)) MB) allowlisted (exact path+blob match): $f"
    else
      echo "large file ($((size/1024/1024)) MB): ${f:-$oid}"; bad=1
    fi
  done < <(git rev-list --objects "$base..$head" |
           git cat-file --batch-check='%(objecttype) %(objectname) %(objectsize) %(rest)')
  if command -v gitleaks >/dev/null; then gitleaks git --no-banner --log-opts="$base..$head" . || bad=1; fi
  (( bad )) && return 1
  files="$(git diff --name-only --diff-filter=AM "$base" "$head" | grep -c . || true)"
  echo "clean: $commits commit(s), $files file(s) in $base..$head"
}
# $1 revision → its commit SHA, or die
commit_of() { git rev-parse -q --verify "$1^{commit}" || die "not a commit: $1"; }

case "${1:-status}" in
  status)
    git fetch --quiet origin 2>/dev/null || echo "(offline or not authenticated: showing last known remote state)"
    printf '%-32s %s\n' BRANCH "AHEAD/BEHIND origin"
    for b in $(git for-each-ref --format='%(refname:short)' refs/heads); do
      if git rev-parse -q --verify "origin/$b" >/dev/null; then ab="$(git rev-list --left-right --count "$b...origin/$b" | awk '{print "+"$1" -"$2}')"; else ab="not on GitHub"; fi
      printf '%-32s %s\n' "$b" "$ab"; done
    n="$(git status --porcelain | wc -l | tr -d ' ')"; echo "uncommitted changes in this checkout: $n" ;;
  check)
    r="${2:-origin/main..HEAD}"; [[ "$r" == *..* && "$r" != *...* ]] || die "check takes a range like origin/main..HEAD"
    from="${r%%..*}"; to="${r#*..}"
    from="$(commit_of "${from:-HEAD}")"; to="$(commit_of "${to:-HEAD}")"; check "$from" "$to" ;;
  push)
    # Resolve the tip once: exactly the commit that was checked is pushed, even if the branch moves meanwhile.
    b="${2:?branch}"; base="origin/$b"; git rev-parse -q --verify "$base" >/dev/null || base="origin/main"
    sha="$(commit_of "refs/heads/$b")"; base_sha="$(commit_of "$base")"
    git merge-base --is-ancestor "$base_sha" "$sha" || die "$b is not a fast-forward of $base; pull first"
    check "$base_sha" "$sha" || die "fix the findings first"
    git push --no-follow-tags origin "$sha:refs/heads/$b" ;;
  pull)
    [[ -z "$(git status --porcelain --untracked-files=no)" ]] || die "commit or set aside local changes first"
    before="$(git rev-parse HEAD)"
    git fetch origin && git merge --ff-only "origin/$(git branch --show-current)"
    ops/dev-services.sh check --since "$before" --restart-preview || die "Git pull completed; see the development runtime diagnostics above" ;;
  *) sed -n 2,7p "$0"; exit 2 ;;
esac
