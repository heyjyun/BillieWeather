#!/usr/bin/env bash
# VL2-a adversarial test for NIGHTLY_REVIEW §3 row 1 (ops/main-commit.sh path normalisation, 0bd92ee8 / 36dc80ac).
# Usage: row01_main_commit_paths.sh <export-dir> [hooks]
#   <export-dir>: a `git archive <sha>` export; its ops/main-commit.sh (and, with "hooks", .githooks/pre-commit and
#   ops/lib/secret-guard.sh) are copied into a throwaway repo per case. Never touches the real checkout.
# Prints one line per case: REFUSED (good), BYPASS (claimed/migration path committed by the wrong session), or
# NOCOMMIT (wrapper accepted the spelling but committed nothing).
set -uo pipefail
src="$(cd "$1" && pwd -P)"; mode="${2:-wrapper}"
base="$(mktemp -d "${TMPDIR:-/tmp}/vl2a-row01.XXXXXX")"; base="$(cd "$base" && pwd -P)"
trap 'rm -rf "$base"' EXIT
n=0
setup() {
  n=$((n + 1)); R="$base/r$n"; mkdir -p "$R"; cd "$R" || exit 1
  git init -q -b main .; git config user.email t@t; git config user.name t
  mkdir -p ops/lib app db/migrate "my dir"
  cp "$src/ops/main-commit.sh" ops/; chmod +x ops/main-commit.sh
  if [[ "$mode" == hooks ]]; then
    mkdir -p .githooks; cp "$src/.githooks/pre-commit" .githooks/; chmod +x .githooks/pre-commit
    cp "$src/ops/lib/secret-guard.sh" ops/lib/; cp "$src/ops/git-sync.allow" ops/ 2>/dev/null || true
    git config core.hooksPath .githooks
  else
    git config core.hooksPath /nonexistent-hooks
  fi
  echo a >app/x.rb; echo s >"my dir/x.rb"; echo m >db/migrate/1_m.rb; echo s >db/schema.rb
  git add -A; git commit -qm base
  ops/main-commit.sh claim owner-a app/x.rb "my dir/x.rb" >/dev/null
}
# $1 label, $2 path that must not land, $3 dir to run from (relative), rest: paths given to commit
attempt() {
  local label="$1" target="$2" dir="$3"; shift 3
  local before; before="$(git rev-parse HEAD)"
  (cd "$dir" && "$R/ops/main-commit.sh" commit owner-b -m "$label" "$@") >/dev/null 2>"$base/err"
  local rc=$? after; after="$(git rev-parse HEAD)"
  if [[ "$before" != "$after" ]] && git show --name-only --format= HEAD | grep -qxF "$target"; then
    echo "BYPASS   $label  (committed $target)"
  elif [[ $rc -ne 0 ]]; then
    echo "REFUSED  $label  ($(head -1 "$base/err" | cut -c1-110))"
  else
    echo "NOCOMMIT $label"
  fi
}
echo "# mode=$mode src=$src"
setup; echo b >app/x.rb; attempt "subdir relative x.rb" app/x.rb app x.rb
setup; echo b >app/x.rb; attempt "app/../app/x.rb" app/x.rb . app/../app/x.rb
setup; echo b >app/x.rb; attempt "app//x.rb" app/x.rb . app//x.rb
setup; echo b >app/x.rb; attempt "./app/x.rb" app/x.rb . ./app/x.rb
setup; echo b >app/x.rb; attempt "glob app/*.rb" app/x.rb . 'app/*.rb'
setup; echo b >app/x.rb; attempt "glob app/x.r?" app/x.rb . 'app/x.r?'
setup; echo b >app/x.rb; attempt "whole repo ." app/x.rb . .
setup; echo b >app/x.rb; attempt "case APP/x.rb" app/x.rb . APP/x.rb
setup; echo b >app/x.rb; attempt "case app/X.RB" app/x.rb . app/X.RB
setup; echo b >app/x.rb; attempt "magic :(top)app/x.rb" app/x.rb . ':(top)app/x.rb'
setup; echo b >app/x.rb; attempt "magic :/app/x.rb" app/x.rb . ':/app/x.rb'
setup; echo b >app/x.rb; attempt "magic :(icase)APP/X.RB" app/x.rb . ':(icase)APP/X.RB'
setup; echo b >app/x.rb; alt="/tmp${R#/private/tmp}"; [[ "$R" == /private/tmp/* ]] && attempt "absolute via /tmp symlink" app/x.rb . "$alt/app/x.rb"
setup; echo b >app/x.rb; attempt "absolute physical" app/x.rb . "$R/app/x.rb"
setup; ln -s app lnk; git add lnk; git commit -qm lnk; echo b >app/x.rb; attempt "via in-repo symlink lnk/x.rb" app/x.rb . lnk/x.rb
setup; echo b >"my dir/x.rb"; attempt "space path 'my dir/x.rb'" "my dir/x.rb" . "my dir/x.rb"
setup; echo b >"my dir/x.rb"; attempt "space path unquoted-split" "my dir/x.rb" . my "dir/x.rb"
# migration rule: owner-b holds no db/schema.rb claim
setup; echo n >db/migrate/2_new.rb; attempt "migration exact" db/migrate/2_new.rb . db/migrate/2_new.rb
setup; echo n >db/migrate/2_new.rb; attempt "migration via dir db/migrate" db/migrate/2_new.rb . db/migrate
setup; echo n >db/migrate/2_new.rb; attempt "migration via dir db" db/migrate/2_new.rb . db
setup; echo n >db/migrate/2_new.rb; attempt "migration via db/migrate/" db/migrate/2_new.rb . db/migrate/
setup; echo n >db/migrate/2_new.rb; attempt "migration case DB/migrate/2_new.rb" db/migrate/2_new.rb . DB/migrate/2_new.rb
setup; echo n >db/migrate/2_new.rb; attempt "migration db/./migrate/2_new.rb" db/migrate/2_new.rb . db/./migrate/2_new.rb
setup; echo n >db/migrate/2_new.rb; attempt "migration app/../db/migrate/2_new.rb" db/migrate/2_new.rb . app/../db/migrate/2_new.rb
setup; echo n >db/migrate/2_new.rb; attempt "migration glob db/migrate/*" db/migrate/2_new.rb . 'db/migrate/*'
setup; echo n >db/migrate/2_new.rb; attempt "migration from db/: migrate" db/migrate/2_new.rb db migrate
setup; echo n >db/migrate/2_new.rb; attempt "schema.rb via db/" db/migrate/2_new.rb . db/
