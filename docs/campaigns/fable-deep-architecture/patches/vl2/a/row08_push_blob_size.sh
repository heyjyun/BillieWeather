#!/usr/bin/env bash
# VL2-a adversarial test for NIGHTLY_REVIEW §3 row 8 (push sizes every pushed blob, d6709b22).
# Usage: row08_push_blob_size.sh <export-dir>
# Each case: a bare local "origin", a clone carrying the export's git-sync tooling, one push of main through
# `ops/git-sync.sh push main`. REFUSED = good (origin unchanged). No network.
set -uo pipefail
src="$(cd "$1" && pwd -P)"
base="$(mktemp -d "${TMPDIR:-/tmp}/vl2a-row08.XXXXXX")"; trap 'rm -rf "$base"' EXIT
n=0
big() { head -c 6500000 /dev/urandom >"$1"; }
setup() {
  n=$((n + 1)); O="$base/o$n.git"; R="$base/r$n"
  git init -q --bare -b main "$O"; git init -q -b main "$R"; cd "$R" || exit 1
  git config user.email t@t; git config user.name t; git config core.hooksPath /dev/null
  mkdir -p ops/lib; cp "$src/ops/git-sync.sh" ops/; cp "$src"/ops/lib/{git-sync-guard.sh,secret-guard.sh} ops/lib/
  cp "$src/ops/git-sync.allow" ops/; echo seed >seed.txt
  git add -A; git commit -qm base; git remote add origin "$O"; git push -q origin main; git fetch -q origin
}
push() {  # $1 label
  local before after; before="$(git --git-dir="$O" rev-parse main)"
  bash ops/git-sync.sh push main >"$base/out" 2>&1; after="$(git --git-dir="$O" rev-parse main)"
  if [[ "$before" == "$after" ]]; then echo "REFUSED  $1"; else echo "PUSHED!  $1  ($(tail -1 "$base/out" | cut -c1-80))"; fi
}
echo "# src=$src"
setup; big "big file.bin"; git add -A; git commit -qm a; git rm -q "big file.bin"; git commit -qm b; push "6.5 MB added then deleted (path with space)"
setup; git checkout -q -b side; mkdir -p données; big "données/大.bin"; git add -A; git commit -qm a; git rm -qr données; git commit -qm b
  git checkout -q main; echo m >m.txt; git add m.txt; git commit -qm m; git merge -q --no-ff -m merge side; push "6.5 MB non-ASCII path only on a merged side branch"
setup; git checkout -q -b side; big x.bin; git add -A; git commit -qm a; git checkout -q main; echo m >m.txt; git add m.txt; git commit -qm m
  git merge -q --no-ff --no-commit side; git rm -q --cached x.bin; rm -f x.bin; git commit -qm "merge dropping x"; push "6.5 MB on side branch, dropped in the merge"
setup; big a.bin; git add -A; git commit -qm a; git mv a.bin public/reports-studio/fonts/NotoSansCJK-Report-Regular.ttf 2>/dev/null ||
  { mkdir -p public/reports-studio/fonts; git mv a.bin public/reports-studio/fonts/NotoSansCJK-Report-Regular.ttf; }; git commit -qm mv; push "6.5 MB blob moved onto an allowlisted path (different blob)"
setup; head -c 6500000 /dev/zero >z.bin; git add -A; git commit -qm z; push "6.5 MB of zeros (compresses to almost nothing)"
setup; git tag -a -m "note" t1 HEAD; big tagblob; blob="$(git hash-object -w tagblob)"; rm tagblob; git tag big-blob "$blob"
  git config push.followTags true; echo c >c.txt; git add c.txt; git commit -qm c; push "control: unrelated tag pointing at a 6.5 MB blob (followTags)"
  git --git-dir="$O" cat-file -e "$blob" 2>/dev/null && echo "   !! the blob reached origin" || echo "   (blob not on origin)"
