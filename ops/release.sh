#!/usr/bin/env bash
# The one entry point for a BillieWeather Production + Stable release. Every stage is a gate: it records
# passed/failed with evidence in an audit folder, and refuses to run unless the stage before it passed for
# the same commit. Credentials come from the signed-in Neon/Render CLIs and are never printed.
#
#   ops/release.sh <stage> <commit> [options]
#
#   preflight      commit is on origin/main; Render fallback web on main with Auto-Deploy Off; pinned targets; tools
#   regression     the FULL regression of this exact commit (ops/release_regression.sh: clean export; Rails, Identity,
#                  ops, Vitest, tsc, cargo; fail closed). Needs preflight. deploy, verify-deploy and acceptance refuse
#                  to run until it has passed for the same commit (owner instruction 2026-12-06: Production was once
#                  deployed before the requested regression finished). Results: <audit>/regression.json
#   backup         Production identity, owner-only (or --recipient GPG) backup with manifest (always fresh;
#                  encrypting needs only the public key, so no GPG unlock)
#   rehearse       database releases: full restore of that backup into a disposable cluster + the exact
#                  migration procedure. Application releases (ops/release_policy.py classify: no schema,
#                  migration, data, grant or storage change since the last Production deploy) reuse a verified
#                  backup and rehearsal from the last 7 days instead: no decryption, no GPG unlock. Falls back
#                  to the full rehearsal when no such evidence exists. BILLIE_RELEASE_FULL_REHEARSAL=1 forces it.
#                  Policy: docs/operations/RELEASE_POLICY.md
#   migrate        Neon restore point, marker, Rails migrations, runtime roles (BILLIE_RELEASE_APPROVAL optional audit label)
#   deploy         Cloud Run Production (the live backend behind the Cloudflare Worker billie-prod-edge):
#                  BILLIE_CLOUD_RUN_SETTINGS from ops/cloud-run/activate_prod.py settings; image baselines are
#                  derived from the serving revisions unless BILLIE_CLOUD_RUN_{RAILS,IDENTITY}_IMAGE_COMMIT are set.
#                  Verified by identity, not HTTP 200: serving revision, 100% traffic, image digest + build-commit
#                  tag, public host answered by Cloud Run, live bundles byte-identical. Refuses without settings.
#   verify-deploy  read-only re-verification of the same identity checks for an already-deployed release (no
#                  rollout); its passed record satisfies the deploy requirement like a verified deploy does.
#   deploy-render-fallback
#                  Render web (a preserved fallback public traffic never reaches). Recorded under its own stage;
#                  it never satisfies `deploy`, so it can never be reported as a Production release.
#   identity       hosted Identity: https, /health, /v1/config (registration in the approved state from the reviewed
#                  manifest, `ops/production_features.py registration`; closed also probes a 403 registration_closed;
#                  required email verification, Postmark), CORS for the app, pinned in ops/release-targets.env.
#                  Create/deploy it first: POSTMARK_API_TOKEN=… MAIL_FROM=… ops/release_identity.py create --commit <sha>
#   acceptance     Web/backend Production smoke: health, auth boundaries, the Sign Up page in the approved registration
#                  state (closed: Private Beta page + direct POST /users refused 403; open: Identity sign-up), CORS,
#                  and the approved features in ops/production-features.json (live env + routes;
#                  ops/production_features.py), and administrator access (ops/admin_access.py). Needs only the
#                  Production chain (… deploy, identity), never Stable.
#   recovery       records the rollback path for backend and database (and the Stable app when this commit was
#                  installed); verifies backups exist
#
# Desktop Stable has its own chain, started after `identity`; it never blocks Web acceptance or recovery:
#   stable-build   ops/release-build.sh at the release tag (Production origins only, isolation scans)
#   install        ops/install-stable.sh --check, then install (backs up app + data first)
#   stable-acceptance  the installed app is this release (version, embedded commit, Production origins only,
#                  bundle scans) and a pre-install backup exists; records the app rollback command
#   status <commit>   every gate's result for that commit
#   classify <commit> database or application release, and why (no gate recorded)
#
# Audit: ~/BillieWeather-Releases/audit/<commit>/gates.jsonl (+ one log per stage). No secrets.
#
# Commit-pinned tooling: a stage never runs this checkout's scripts. The launcher (this file, as it is in the checkout)
# only exports ops/ and bin/ of the release commit with `git archive` into a private read-only folder, checks every
# exported file against the commit's blob, and re-executes ops/release.sh from that export. The export checks itself
# again before the stage and after it, and every gate records the tooling commit and tree. Other sessions edit this
# checkout all the time and `main` moves on: neither can change what a stage of an older commit executes. There is no
# switch that turns this off (docs/operations/RELEASE_POLICY.md, "Commit-pinned release tooling").
set -euo pipefail
{  # the whole file is parsed before anything runs, so an edit to the checkout's copy cannot change a running launcher
cd "$(dirname "$0")/.."
ROOT="$(pwd -P)"
die() { printf 'release: %s\n' "$*" >&2; exit 1; }
# Two gate chains share the Production chain up to `identity`:
#   Web/backend: preflight → backup → rehearse → migrate → deploy (or verify-deploy) → identity → acceptance → recovery
#   Desktop:     identity → stable-build → install → stable-acceptance
# deploy-render-fallback needs migrate and satisfies nothing; verify-deploy needs deploy.
previous_stage() {
  case "$1" in
    preflight) echo "" ;;
    backup | regression) echo preflight ;;
    rehearse) echo backup ;;
    migrate) echo rehearse ;;
    deploy | deploy-render-fallback) echo migrate ;;
    verify-deploy | identity) echo deploy ;;
    acceptance | stable-build) echo identity ;;
    recovery) echo acceptance ;;
    install) echo stable-build ;;
    stable-acceptance) echo install ;;
    *) return 1 ;;
  esac
}
# Stages that need the full regression of this exact commit to have passed (in addition to their predecessor).
# `migrate` is included: a Production schema change is irreversible, so it must not run ahead of a passing regression.
NEEDS_REGRESSION=" migrate deploy verify-deploy acceptance "
# Stages that need a verified Cloud Run Production release for this commit (not only their direct predecessor).
AFTER_PRODUCTION_DEPLOY=" identity acceptance recovery stable-build install stable-acceptance "
# A Production deploy is a passed `deploy` whose evidence is the Cloud Run release verification line.
PRODUCTION_DEPLOY_EVIDENCE="Cloud Run Production "
STAGE="${1:-}"; COMMIT="${2:-}"; shift 2 2>/dev/null || true
[[ -n "$STAGE" ]] || { sed -n 2,45p "$ROOT/ops/release.sh"; exit 2; }
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || die "give the full 40-character release commit"

# --- commit-pinned tooling ---------------------------------------------------------------------------------------
# $1 tooling root, $2 repository → prints up to 8 differences between <root>/{ops,bin} and COMMIT's trees (content by
# git blob hash, executable bit, files that are not in the commit, files that are missing); status 1 when there are any.
tooling_differences() {
  python3 -I - "$1" "$2" "$COMMIT" <<'PY'
import os, subprocess, sys
root, repo, commit = sys.argv[1:4]
def git(*args, data=None):
    return subprocess.run(["git", "-C", repo, *args], input=data, stdout=subprocess.PIPE, check=True).stdout
want = {}
for entry in git("ls-tree", "-r", "-z", commit, "--", "ops", "bin").split(b"\0"):
    if entry:
        meta, path = entry.split(b"\t", 1)
        mode, _kind, blob = meta.decode().split()
        want[os.fsdecode(path)] = (mode, blob)
have = []
for top in ("ops", "bin"):
    for folder, folders, files in os.walk(os.path.join(root, top)):
        links = [name for name in folders if os.path.islink(os.path.join(folder, name))]
        have += [os.path.relpath(os.path.join(folder, name), root) for name in files + links]
problems = [f"not in the commit: {p}" for p in sorted(set(have) - set(want))]
problems += [f"missing: {p}" for p in sorted(set(want) - set(have))]
common = sorted(set(have) & set(want))
regular = [p for p in common if not os.path.islink(os.path.join(root, p))]
hashes = git("hash-object", "--no-filters", "--stdin-paths",
             data="".join(os.path.join(root, p) + "\n" for p in regular).encode()).decode().split()
if len(hashes) != len(regular):
    problems.append("could not hash every tooling file")
for p, blob in zip(regular, hashes):
    mode, expected = want[p]
    if mode not in ("100644", "100755"):
        problems.append(f"type changed: {p}")
    elif blob != expected:
        problems.append(f"modified: {p}")
    elif (mode == "100755") != os.access(os.path.join(root, p), os.X_OK):
        problems.append(f"executable bit changed: {p}")
for p in common:
    full = os.path.join(root, p)
    if os.path.islink(full):
        mode, expected = want[p]
        blob = git("hash-object", "--no-filters", "--stdin", data=os.fsencode(os.readlink(full))).decode().strip()
        if mode != "120000" or blob != expected:
            problems.append(f"modified: {p}")
print("\n".join(problems[:8]))
sys.exit(1 if problems else 0)
PY
}
# Stages that change nothing in Production and build nothing. Only these may still run from the checkout, and only
# for a release commit that is older than commit-pinned tooling (its own ops/release.sh cannot run from an export),
# so a release that was in flight when pinning arrived can still be verified and closed. Decided by the commit's
# content alone; no variable or flag selects it.
UNPINNED_FOR_OLDER_COMMITS=" verify-deploy identity acceptance recovery stable-acceptance classify "
pin_tooling() {  # launcher: export, check, re-execute. Returns only for an older commit on a read-only stage.
  local pin differences launcher=differs dirty
  command git -C "$ROOT" cat-file -e "$COMMIT^{commit}" 2>/dev/null || die "unknown commit $COMMIT"
  pin="$(mktemp -d "${TMPDIR:-/tmp}/billie-release-tooling.XXXXXX")"
  # The archive is written to a file and then extracted, not piped: with pipefail, a tar that stops reading at the
  # end-of-archive marker can leave git archive with SIGPIPE, and the stage then refused to start for no reason
  # (seen as an intermittent "could not export" in the offline tests under load). Either step's error is shown.
  local archive_error
  if ! archive_error="$(command git -C "$ROOT" archive -o "$pin.tar" "$COMMIT" -- ops bin 2>&1 &&
                        tar -x -f "$pin.tar" -C "$pin" 2>&1)"; then
    rm -rf "$pin" "$pin.tar"
    die "could not export ops/ and bin/ of ${COMMIT:0:12}: $(printf '%s' "$archive_error" | tail -3 | tr '\n' ' ')"
  fi
  rm -f "$pin.tar"
  if ! grep -q 'BILLIE_RELEASE_PINNED_ROOT' "$pin/ops/release.sh" 2>/dev/null; then
    rm -rf "$pin"
    [[ "$UNPINNED_FOR_OLDER_COMMITS" == *" $STAGE "* ]] ||
      die "${COMMIT:0:12} is older than commit-pinned release tooling, so '$STAGE' cannot run for it: release a commit that contains the current ops/release.sh"
    dirty="$(command git -C "$ROOT" status --porcelain --untracked-files=all -- ops bin | head -5)"
    [[ -z "$dirty" ]] || die "uncommitted or untracked changes under ops/ or bin/ would run as part of '$STAGE' (commit or set them aside first):
$dirty"
    TOOLING="checkout at $(command git -C "$ROOT" rev-parse HEAD), not pinned (release commit is older than commit-pinned tooling; read-only stage)"
    return 0
  fi
  differences="$(tooling_differences "$pin" "$ROOT")" ||
    { rm -rf "$pin"; die "the exported tooling does not match ${COMMIT:0:12}; nothing was run:
$differences"; }
  command git -C "$ROOT" show "$COMMIT:ops/release.sh" | cmp -s - "$ROOT/ops/release.sh" && launcher=identical
  chmod -R a-w "$pin"
  exec env BILLIE_RELEASE_PINNED_ROOT="$pin" BILLIE_RELEASE_REPO="$ROOT" BILLIE_RELEASE_PINNED_COMMIT="$COMMIT" \
    BILLIE_RELEASE_LAUNCHER="$launcher" PYTHONDONTWRITEBYTECODE=1 "$pin/ops/release.sh" "$STAGE" "$COMMIT" "$@"
}
REPO="$ROOT"; PINNED=""; TOOLING=""
CA=""
cleanup() {
  [[ -z "$CA" ]] || rm -f "$CA"
  # The export removes itself (it is read-only, and only ever a folder this tool created with mktemp).
  if [[ -n "$PINNED" && "$(basename "$ROOT")" == billie-release-tooling.* && ! -e "$ROOT/.git" ]]; then
    cd /; chmod -R u+w "$ROOT" 2>/dev/null || true; rm -rf "$ROOT"
  fi
}
trap cleanup EXIT
if [[ -n "${BILLIE_RELEASE_PINNED_ROOT:-}" ]]; then
  # Running from an export. Nothing is taken on trust from the environment: this folder must be an export (never a
  # checkout), and every file in it must be the release commit's, or the stage does not start.
  [[ "$ROOT" == "$(cd "$BILLIE_RELEASE_PINNED_ROOT" 2>/dev/null && pwd -P)" && ! -e "$ROOT/.git" ]] ||
    die "BILLIE_RELEASE_PINNED_ROOT is set by ops/release.sh for its own export; never set it by hand"
  REPO="${BILLIE_RELEASE_REPO:-}"
  [[ -n "$REPO" && -e "$REPO/.git" ]] || die "BILLIE_RELEASE_REPO does not name the repository the tooling was exported from"
  [[ "${BILLIE_RELEASE_PINNED_COMMIT:-}" == "$COMMIT" ]] || die "this export was made for another commit"
  command git -C "$REPO" cat-file -e "$COMMIT^{commit}" 2>/dev/null || die "unknown commit $COMMIT"
  PINNED=1
  differences="$(tooling_differences "$ROOT" "$REPO")" || die "the pinned tooling does not match ${COMMIT:0:12}; nothing was run:
$differences"
  TOOLING="commit $COMMIT (ops tree $(command git -C "$REPO" rev-parse "$COMMIT:ops"), bin tree $(command git -C "$REPO" rev-parse "$COMMIT:bin")), exported and verified; launcher ${BILLIE_RELEASE_LAUNCHER:-unknown}"
  export PYTHONDONTWRITEBYTECODE=1
elif [[ "$STAGE" != status ]]; then
  pin_tooling "$@"
else
  command git -C "$ROOT" cat-file -e "$COMMIT^{commit}" 2>/dev/null || die "unknown commit $COMMIT"
fi
# Git always means the repository (history, refs, the checkout's HEAD), never the export, which has no .git.
git() { command git -C "$REPO" "$@"; }

# Variables that send a stage's records or targets somewhere else exist for the offline tests, which run every stage
# in a scratch repository against stub commands. A scratch repository has no `origin` (it could not pass preflight or
# be pushed); the project checkout always has one. So they are honoured only where `git remote` is empty, which this
# tool checks itself: in the project checkout a real stage always uses the real audit folder and the real targets.
SCRATCH_ONLY="BILLIE_RELEASE_AUDIT BILLIE_RELEASE_BACKUPS BILLIE_INSTALL_APP BILLIE_INSTALL_DATA BILLIE_INSTALL_BACKUPS BILLIE_RENDER_FALLBACK_URL"
if [[ -n "$(git remote)" ]]; then
  for name in $SCRATCH_ONLY; do
    [[ -z "${!name:-}" ]] || die "$name is only honoured in a scratch repository without a remote (offline tests); unset it for a release"
  done
fi
source ops/release-targets.env
AUDIT="${BILLIE_RELEASE_AUDIT:-$HOME/BillieWeather-Releases/audit}/$COMMIT"
mkdir -p "$AUDIT"; chmod 700 "$AUDIT" "$(dirname "$AUDIT")"
GATES="$AUDIT/gates.jsonl"; touch "$GATES"
BACKUPS="${BILLIE_RELEASE_BACKUPS:-$HOME/BillieWeather-Backups/production}"
export PATH="/opt/homebrew/opt/postgresql@18/bin:$PATH"
CA="$(mktemp -t billie-roots)"
security find-certificate -a -p /System/Library/Keychains/SystemRootCertificates.keychain >"$CA"
export SSL_CERT_FILE="$CA"

record() {  # $1 stage $2 passed|failed $3 evidence (one line, no secrets)
  printf '{"stage":"%s","result":"%s","at":"%s","operator":"%s","evidence":%s,"tooling":%s}\n' "$1" "$2" "$(date -u +%FT%TZ)" \
    "$(id -un)@$(scutil --get LocalHostName 2>/dev/null || hostname -s)" "$(printf '%s' "$3" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')" \
    "$(printf '%s' "$TOOLING" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')" >>"$GATES"
}
passed() { grep "\"stage\":\"$1\"" "$GATES" | tail -1 | grep -q '"result":"passed"'; }
last_evidence() { grep "\"stage\":\"$1\",\"result\":\"passed\"" "$GATES" | tail -1 | python3 -c 'import json,sys; print(json.loads(sys.stdin.read())["evidence"])'; }
# The backup file named by the backup gate (also inside evidence carried over from a tree-identical commit).
backup_file() { last_evidence backup | grep -oE '/[^ ;]+/production-[0-9TZ]+\.dump(\.gpg)?' | head -1; }
production_deployed() {  # the latest deploy/verify-deploy event passed with the Cloud Run identity verification
  grep -E '"stage":"(deploy|verify-deploy)"' "$GATES" | tail -1 | python3 -c '
import json, sys
line = sys.stdin.read().strip()
event = json.loads(line) if line else {}
sys.exit(not (event.get("result") == "passed" and event.get("evidence", "").startswith(sys.argv[1])))' "$PRODUCTION_DEPLOY_EVIDENCE"
}
require_previous() {
  local previous
  previous="$(previous_stage "$STAGE")" || die "unknown stage $STAGE"
  [[ -z "$previous" ]] && return 0
  passed "$previous" || die "gate '$previous' has not passed for ${COMMIT:0:12}"
  if [[ "$NEEDS_REGRESSION" == *" $STAGE "* ]]; then
    passed regression || die "gate 'regression' has not passed for ${COMMIT:0:12}: run ops/release.sh regression $COMMIT and wait for it to pass before $STAGE"
    python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(not (d.get("commit")==sys.argv[2] and d.get("passed") is True))' \
      "$AUDIT/regression.json" "$COMMIT" 2>/dev/null || die "regression.json for ${COMMIT:0:12} is missing or not a pass for this commit"
  fi
  if [[ "$AFTER_PRODUCTION_DEPLOY" == *" $STAGE "* ]] && ! production_deployed; then
    die "the last passed deploy for ${COMMIT:0:12} is not a verified Cloud Run Production release ($( (last_evidence deploy 2>/dev/null || true) | cut -c1-80)); run ops/release.sh deploy"
  fi
  return 0
}
http() { curl -s -o /dev/null --max-time 90 -w '%{http_code}' "$@"; }
run_stage() {  # runs the stage body, recording the result; output also kept in the stage log
  local log="$AUDIT/$STAGE.log" evidence out code
  out="$(mktemp -t billie-stage)"
  echo "== $(date -u +%FT%TZ) $STAGE ${COMMIT:0:12}" >>"$log"
  set +e
  (set -e; "stage_${STAGE//-/_}") >"$out" 2>&1
  code=$?
  set -e
  cat "$out" | tee -a "$log"; evidence="$(awk 'NF { last=$0 } END {print last}' "$out")"; rm -f "$out"
  # The export is private and read-only, so this cannot differ unless something went out of its way; if it does,
  # what ran is not what the audit names, and the gate fails whatever the stage itself reported.
  if [[ -n "$PINNED" ]] && ! out="$(tooling_differences "$ROOT" "$REPO")"; then
    code=1; evidence="the pinned tooling changed while $STAGE ran ($(printf '%s' "$out" | head -3 | tr '\n' ';')): this run is not evidence for ${COMMIT:0:12}"
    echo "$evidence" | tee -a "$log"
  fi
  if (( code == 0 )); then record "$STAGE" passed "$evidence"; echo "GATE $STAGE: PASSED — $evidence"
  else record "$STAGE" failed "$evidence"; echo "GATE $STAGE: FAILED — $evidence (log $log)"; exit 1; fi
}

stage_preflight() {
  git fetch -q origin main
  git merge-base --is-ancestor "$COMMIT" origin/main || { echo "commit is not on origin/main (push main first)"; return 1; }
  local service
  service="$(render services -o json | python3 -c '
import json,sys
for i in json.load(sys.stdin):
    s=i.get("service",i)
    if s.get("id")==sys.argv[1]: print(s.get("autoDeployTrigger"), s.get("branch"), s.get("suspended")); break' "$BILLIE_PROD_RENDER_WEB")"
  [[ "$service" == "off main not_suspended" ]] || { echo "Render web must be on main, Auto-Deploy off, not suspended (is: $service)"; return 1; }
  for tool in neon render psql pg_dump uv bundle; do command -v "$tool" >/dev/null || { echo "missing $tool"; return 1; }; done
  [[ "$(pg_dump --version | sed -E 's/[^0-9]*([0-9]+).*/\1/')" -ge 18 ]] || { echo "pg_dump must be 18+"; return 1; }
  [[ "$BILLIE_PROD_API_URL" == https://* ]] || { echo "BILLIE_PROD_API_URL must be https"; return 1; }
  local pending; pending="$(git ls-tree --name-only "$COMMIT" db/migrate/ | wc -l | tr -d ' ')"
  python3 -I ops/check_bundle_freshness.py "$COMMIT" || return 1
  echo "commit ${COMMIT:0:12} on origin/main ($(git log -1 --format=%s "$COMMIT" | cut -c1-60)); Render fallback web on main, Auto-Deploy off; $pending Rails migration files; tools ok; committed JS bundles fresh"
}

stage_regression() {
  ops/release_regression.sh "$COMMIT" "$AUDIT"
}

stage_backup() {
  local recipient="${BILLIE_BACKUP_RECIPIENT:-}"
  if [[ -z "$recipient" && -f "$HOME/.billieweather-backup/config" ]]; then
    source "$HOME/.billieweather-backup/config"
    recipient="${BILLIE_BACKUP_GPG_RECIPIENT:-}"
  fi
  local file; file="$(python3 ops/release_db.py backup "$BACKUPS" --recipient "$recipient" | tail -1)"
  [[ -f "$file" ]] || { echo "no backup file"; return 1; }
  echo "$file"
}

stage_rehearse() {
  local file kind evidence; file="$(backup_file)"
  kind="$(python3 -B ops/release_policy.py classify "$COMMIT")"
  echo "$kind"
  if [[ "$kind" == application* && "${BILLIE_RELEASE_FULL_REHEARSAL:-}" != 1 ]]; then
    if evidence="$(python3 -B ops/release_policy.py recovery-evidence)"; then
      python3 ops/release_db.py attest-application "$file" --commit "$COMMIT" --evidence "$evidence"
      echo "not required (application release): fresh encrypted backup $file; reused recovery evidence $(python3 -c 'import json,sys; e=json.loads(sys.argv[1]); print(e["backup"], "verified", e["verified_at"], "rehearsal", e["rehearsal"])' "$evidence")"
      return 0
    fi
    echo "no verified rehearsal in the last 7 days: running the full rehearsal"
  fi
  python3 ops/release_db.py verify-backup "$file"
  python3 ops/release_db.py rehearse "$file" --commit "$COMMIT"
  echo "verified and rehearsed: $file.verified.json, $file.rehearsal-${COMMIT:0:12}.json"
}

stage_migrate() {
  local approval="${BILLIE_RELEASE_APPROVAL:-auto-${COMMIT:0:12}}" file; file="$(backup_file)"
  python3 ops/release_db.py migrate --commit "$COMMIT" --approval "$approval" --backup "$file"
  echo "migrated: $file.production-${COMMIT:0:12}.json"
}

stage_deploy() {
  # Production is Cloud Run behind the Cloudflare Worker billie-prod-edge. There is no silent Render default:
  # without Cloud Run settings this refuses (Render is reachable only as deploy-render-fallback).
  [[ -z "${BILLIE_RELEASE_TARGET:-}" || "$BILLIE_RELEASE_TARGET" == cloud-run ]] || {
    echo "BILLIE_RELEASE_TARGET=$BILLIE_RELEASE_TARGET is not a Production target; Render is ops/release.sh deploy-render-fallback"
    return 1
  }
  [[ -n "${BILLIE_CLOUD_RUN_SETTINGS:-}" && -f "${BILLIE_CLOUD_RUN_SETTINGS:-}" ]] || {
    echo "Production deploys to Cloud Run: set BILLIE_CLOUD_RUN_SETTINGS (ops/cloud-run/activate_prod.py settings OUT); refusing, no Render fallback"
    return 1
  }
  # Same deterministic audit reference as stage_migrate, so deploy_prod.py matches the migration record.
  export BILLIE_RELEASE_APPROVAL="${BILLIE_RELEASE_APPROVAL:-auto-${COMMIT:0:12}}"
  local rails_base="${BILLIE_CLOUD_RUN_RAILS_IMAGE_COMMIT:-}" identity_base="${BILLIE_CLOUD_RUN_IDENTITY_IMAGE_COMMIT:-}" bases
  if [[ -z "$rails_base" || -z "$identity_base" ]]; then
    # The build commit of the image each service is serving now (its digest's registry tag), never assumed.
    bases="$(python3 -B ops/cloud-run/release_verify.py baselines "$COMMIT")" || { echo "could not derive image baselines: $bases"; return 1; }
    rails_base="${rails_base:-$(awk '$1=="rails"{print $2}' <<<"$bases")}"
    identity_base="${identity_base:-$(awk '$1=="identity"{print $2}' <<<"$bases")}"
  fi
  echo "image baselines: rails ${rails_base:0:12}, identity ${identity_base:0:12}"
  # Approved Production features (ops/production-features.json) must be in the settings before rollout.
  python3 -B ops/production_features.py settings "$BILLIE_CLOUD_RUN_SETTINGS" || return 1
  python3 -B ops/cloud-run/deploy_prod.py "$COMMIT" "$BILLIE_CLOUD_RUN_SETTINGS" \
    "$rails_base" "$identity_base" --audit "$(dirname "$AUDIT")"
}

stage_deploy_render_fallback() {
  # Render web is kept as a rollback path; public traffic goes to Cloud Run through the Worker. This records
  # under its own stage and is never a Production release.
  export BILLIE_RELEASE_APPROVAL="${BILLIE_RELEASE_APPROVAL:-auto-${COMMIT:0:12}}"
  python3 -B ops/release_db.py ensure-signing-key
  # infrastructure.py verifies the Production pins read-only (owner URL from the Neon CLI, never printed).
  DATABASE_URL_UNPOOLED="$(python3 -c 'import sys; sys.dont_write_bytecode=True; sys.path.insert(0,"ops"); import release_db; print(release_db.production_url())')" \
    BILLIE_DB_ENV=production BILLIE_DB_HOST=ep-raspy-sound-bdlg3br7.c-8.us-east-2.aws.neon.tech BILLIE_DB_NAME=neondb \
    BILLIE_DB_TARGET_ID=billieweather-production-sparkling-sun-34139417 \
    python3 -B ops/infrastructure.py deploy "$COMMIT"
  local up account render_url="${BILLIE_RENDER_FALLBACK_URL:-https://web-68wd.onrender.com}"
  up="$(http "$render_url/up")"; account="$(http "$render_url/api/client/v1/account")"
  [[ "$up" == 200 && "$account" == 401 ]] || { echo "after deploy: /up $up, /account $account"; return 1; }
  local live; live="$(render deploys list "$BILLIE_PROD_RENDER_WEB" -o json | python3 -c 'import json,sys; d=[r.get("deploy",r) for r in json.load(sys.stdin)]; l=[x for x in d if x["status"]=="live"]; print(l[0]["commit"]["id"] if l else "")')"
  [[ "$live" == "$COMMIT" ]] || { echo "Render live commit is $live"; return 1; }
  echo "Render fallback web live at ${COMMIT:0:12} (NOT Production: public traffic is served by Cloud Run)"
}

stage_verify_deploy() {
  # Read-only: re-verify that Cloud Run serves this release by identity (revision, traffic, digest, build commit,
  # public platform, public bundles), e.g. for a deploy recorded before 2026-12-05 without that evidence.
  python3 -B ops/cloud-run/release_verify.py verify "$COMMIT" "$AUDIT"
}

stage_identity() {
  [[ -n "$BILLIE_PROD_IDENTITY_URL" ]] || { echo "no Production Identity URL pinned in ops/release-targets.env"; return 1; }
  [[ "$BILLIE_PROD_IDENTITY_URL" == https://* ]] || { echo "Identity must be https"; return 1; }
  local health config cors registration refusal
  # Approved registration state from the reviewed manifest (owner policy 2026-12-05). Missing, partial or inconsistent
  # configuration exits non-zero here, so the gate fails instead of guessing.
  registration="$(python3 -B ops/production_features.py registration)" || { echo "$registration"; return 1; }
  health="$(http "$BILLIE_PROD_IDENTITY_URL/health")"
  config="$(curl -s --max-time 90 "$BILLIE_PROD_IDENTITY_URL/v1/config")"
  cors="$(curl -s -o /dev/null -w '%{http_code}' -X OPTIONS -H 'Origin: tauri://localhost' -H 'Access-Control-Request-Method: POST' "$BILLIE_PROD_IDENTITY_URL/v1/registrations")"
  python3 - "$config" "$registration" <<'PY' || return 1
import json, sys
try:
    c = json.loads(sys.argv[1] or "{}")
except ValueError:
    print("Identity config unreadable"); sys.exit(1)
if sys.argv[2] not in ("open", "closed"):
    print("approved registration state unknown"); sys.exit(1)
expected = (("registration_open", sys.argv[2] == "open"), ("email_verification", "required"), ("mail_delivery", "postmark"))
problems = [k for k, v in expected if type(c.get(k)) is not type(v) or c.get(k) != v]
if problems: print(f"Identity config does not match the approved state (registration {sys.argv[2]}): " + ", ".join(problems)); sys.exit(1)
PY
  [[ "$health" == 200 && "$cors" =~ ^2 ]] || { echo "Identity /health $health, CORS preflight $cors"; return 1; }
  if [[ "$registration" == closed ]]; then
    # Server-side refusal, probed only after /v1/config already reported registration closed: a closed Identity answers
    # 403 registration_closed before validating, hashing, storing or emailing anything (registration.py register).
    refusal="$(curl -s --max-time 90 -w $'\n%{http_code}' -X POST -H 'Content-Type: application/json' \
      --data '{"email":"release-gate@example.invalid","password":"release gate probe only"}' "$BILLIE_PROD_IDENTITY_URL/v1/registrations")"
    [[ "${refusal##*$'\n'}" == 403 && "$refusal" == *'"registration_closed"'* ]] ||
      { echo "Identity accepted or mis-answered a public registration while closed (${refusal##*$'\n'})"; return 1; }
  fi
  echo "Identity $BILLIE_PROD_IDENTITY_URL: /health 200, registration $registration (approved)$([[ "$registration" == closed ]] && echo ', public registration refused 403'), email verification required, Postmark delivery, app CORS ok"
}

stage_stable_build() {
  local tag; tag="$(git describe --tags --exact-match "$COMMIT" 2>/dev/null)" || { echo "tag the release commit (git tag -a v<version> $COMMIT)"; return 1; }
  [[ "$(git rev-parse HEAD)" == "$COMMIT" ]] || { echo "check out the release commit in a clean tree before building (HEAD is $(git rev-parse --short HEAD))"; return 1; }
  # The Stable build compiles the checkout itself, so this one stage runs there. release-build.sh refuses anything
  # but a clean tree (tracked and untracked) at HEAD, which is the release commit: its scripts are the commit's.
  # The same must still hold when the build ends, or the artifact is not evidence for this commit.
  "$REPO/ops/release-build.sh"
  [[ "$(git rev-parse HEAD)" == "$COMMIT" && -z "$(git status --porcelain)" ]] ||
    { echo "the checkout changed while Stable was building (HEAD $(git rev-parse --short HEAD), $(git status --porcelain | wc -l | tr -d ' ') changed paths): the build is not evidence for ${COMMIT:0:12}"; return 1; }
  echo "Stable $tag built in ${BILLIE_RELEASE_DIR:-$HOME/BillieWeather-Releases}/${tag#v}"
}

stage_install() {
  local tag dir; tag="$(git describe --tags --exact-match "$COMMIT")"; dir="${BILLIE_RELEASE_DIR:-$HOME/BillieWeather-Releases}/${tag#v}"
  ops/install-stable.sh --check "$dir"
  ops/install-stable.sh "$dir"
  echo "installed Stable ${tag#v} from $dir"
}

stage_stable_acceptance() {
  # Desktop-only record; Web acceptance never depends on it. Read-only: asks the installed binary for its
  # identity (--billie-identity opens no window, database or keychain) and scans the bundle.
  source ops/lib/stable-guard.sh
  local tag app backups backup version
  tag="$(git describe --tags --exact-match "$COMMIT")"
  app="${BILLIE_INSTALL_APP:-/Applications/BillieWeather.app}"
  backups="${BILLIE_INSTALL_BACKUPS:-$HOME/BillieWeather-Backups}"
  [[ -d "$app" ]] || { echo "no Stable app at $app"; return 1; }
  version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")"
  [[ "$version" == "${tag#v}" ]] || { echo "installed Stable is $version, not ${tag#v}"; return 1; }
  stable_check_identity "$app" "$COMMIT" "$BILLIE_PROD_API_URL" "$BILLIE_PROD_IDENTITY_URL" || return 1
  stable_scan_bundle "$app" || return 1
  backup="$(stable_latest_backup "$backups" || true)"
  [[ -n "$backup" ]] || { echo "no pre-install Stable backup in $backups"; return 1; }
  echo "Stable ${tag#v} installed at $app: embedded commit ${COMMIT:0:12}, Production origins only, bundle scans clean; rollback → ops/install-stable.sh --rollback $backup"
}

stage_acceptance() {
  local checks=() code
  code="$(http "$BILLIE_PROD_API_URL/up")"; checks+=("api /up $code"); [[ "$code" == 200 ]] || { echo "${checks[*]}"; return 1; }
  code="$(http "$BILLIE_PROD_API_URL/api/client/v1/account")"; checks+=("account no-token $code"); [[ "$code" == 401 ]] || { echo "${checks[*]}"; return 1; }
  code="$(http -H 'Authorization: Bearer invalid-token' "$BILLIE_PROD_API_URL/api/client/v1/account")"; checks+=("account bad-token $code"); [[ "$code" == 401 ]] || { echo "${checks[*]}"; return 1; }
  local signup_page registration jar token refusal
  # Approved registration state from the reviewed manifest (owner policy 2026-12-05); unverifiable configuration fails.
  registration="$(python3 -B ops/production_features.py registration)" || { echo "${checks[*]}; $registration"; return 1; }
  jar="$(mktemp -t billie-acceptance)"
  signup_page="$(curl --silent --show-error --max-time 90 -c "$jar" -b "$jar" -w $'\n%{http_code}' "$BILLIE_PROD_API_URL/users/sign_up")" || { rm -f "$jar"; return 1; }
  code="${signup_page##*$'\n'}"
  if [[ "$registration" == closed ]]; then
    # Private beta: the Sign Up page shows the closed state (Private Beta label, disabled locked Sign up button, trial
    # request link, existing Sign In link) and carries no registration form or Identity endpoint.
    checks+=("closed web sign-up $code")
    if [[ "$code" != 200 || "$signup_page" != *'id="registration-closed"'* || "$signup_page" != *'class="bw-auth-badge"'* ||
          "$signup_page" != *'bw-button-locked" disabled aria-disabled="true"'* ||
          "$signup_page" != *'href="mailto:yzhou63@chicagobooth.edu?subject=BillieWeather%20Trial%20Account%20Request"'* ||
          "$signup_page" != *'href="/users/sign_in"'* || "$signup_page" == *'<form data-register'* ||
          "$signup_page" == *'id="verified-registration"'* || "$signup_page" == *'data-identity='* ]]; then
      rm -f "$jar"; echo "${checks[*]} (expected the closed Private Beta Sign Up page)"; return 1
    fi
    # Unauthorized account creation is refused server-side by the registration gate itself: a direct Devise POST /users
    # with a valid CSRF token for this session must answer 403 with the closed page (not merely a CSRF 422).
    token="$(sed -n 's/.*<meta name="csrf-token" content="\([^"]*\)".*/\1/p' <<<"$signup_page" | head -1)"
    [[ -n "$token" ]] || { rm -f "$jar"; echo "${checks[*]} (no CSRF token: server-side refusal unverifiable)"; return 1; }
    refusal="$(curl --silent --max-time 90 -c "$jar" -b "$jar" -w $'\n%{http_code}' -X POST "$BILLIE_PROD_API_URL/users" \
      --data-urlencode "authenticity_token=$token" --data-urlencode "user[email]=release-gate@example.invalid")"
    rm -f "$jar"
    checks+=("direct POST /users ${refusal##*$'\n'}")
    [[ "${refusal##*$'\n'}" == 403 && "$refusal" == *'id="registration-closed"'* ]] ||
      { echo "${checks[*]} (expected 403 from the closed registration gate)"; return 1; }
  else
  rm -f "$jar"
  checks+=("verified web sign-up $code")
  if [[ "$code" != 200 || -z "$BILLIE_PROD_IDENTITY_URL" || "$signup_page" != *'id="verified-registration"'* ||
        "$signup_page" != *"data-identity=\"${BILLIE_PROD_IDENTITY_URL%/}\""* || "$signup_page" != *'<form data-register '* ||
        "$signup_page" != *'data-verify-email disabled'* ]]; then
    echo "${checks[*]} (expected Identity-backed verified registration)"
    return 1
  fi
  fi
  code="$(http -X OPTIONS -H 'Origin: tauri://localhost' -H 'Access-Control-Request-Method: POST' "$BILLIE_PROD_API_URL/api/client/v1/session")"; checks+=("api CORS $code"); [[ "$code" =~ ^2 ]] || { echo "${checks[*]}"; return 1; }
  code="$(http "$BILLIE_PROD_API_URL/api/client/v1/module_preferences")"; checks+=("module sync no-token $code"); [[ "$code" == 401 ]] || { echo "${checks[*]}"; return 1; }
  if [[ -n "$BILLIE_PROD_IDENTITY_URL" ]]; then
    code="$(http "$BILLIE_PROD_IDENTITY_URL/health")"; checks+=("identity /health $code"); [[ "$code" == 200 ]] || { echo "${checks[*]}"; return 1; }
  else
    checks+=("identity not deployed"); echo "${checks[*]}"; return 1
  fi
  # Feature-level acceptance: every approved feature is on in the serving revision and its routes exist.
  local features; features="$(python3 -B ops/production_features.py check "$BILLIE_PROD_API_URL")" || { echo "${checks[*]}; $features"; return 1; }
  checks+=("$features")
  # Administrator access (ops/admin_access.py, 2026-12-04 regression): the serving revision carries the reviewed
  # administrators, they exist as real accounts (read-only session), and signed-out and ordinary signed-in users
  # are refused on every admin page. /up 200 is not evidence that the admin area works.
  local admin; admin="$(python3 -B ops/admin_access.py check "$BILLIE_PROD_API_URL")" || { echo "${checks[*]}; $admin"; return 1; }
  checks+=("$admin")
  echo "${checks[*]}; account-level acceptance (register, verify, sign in/out, reset, sync) is recorded separately in docs/releases"
}

stage_recovery() {
  local file verified; file="$(backup_file)"
  verified="$file"
  if [[ ! -f "$file.verified.json" ]]; then  # application release: the reused, restore-verified backup
    verified="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["recovery_evidence"]["backup"])' "$file.rehearsal-${COMMIT:0:12}.json" 2>/dev/null || true)"
  fi
  [[ -f "$file" && -f "$verified.verified.json" ]] || { echo "verified backup missing"; return 1; }
  # Rollback target: the serving revisions this release replaced, from the verified rollout record or, after a
  # rollout that stopped part-way, from the record deploy_prod.py writes before its first PATCH.
  local previous="" record
  for record in "$AUDIT/cloud-run-release.json" "$AUDIT/cloud-run-previous.json"; do
    [[ -f "$record" ]] || continue
    previous="$(python3 -c 'import json,sys; p=json.load(open(sys.argv[1]))["previous"]; print(" ".join(k + "=" + s["revision"] for k, s in sorted(p.items()) if s.get("revision")))' "$record" 2>/dev/null || true)"
    [[ -n "$previous" ]] && break
  done
  # A traffic rollback also serves the old revision's environment (it can reopen registration or drop the reviewed
  # administrators), so the guidance is the compliance check first and update-traffic only on its COMPLIANT verdict
  # (docs/operations/ROLLBACK.md). Nothing here calls gcloud.
  local backend="backend → FIRST python3 -B ops/cloud-run/rollback_check.py check ${previous:-rails=<revision> identity=<revision> (previous serving revisions: rollback_check.py candidates)}; then by verdict per service: COMPLIANT → gcloud run services update-traffic billie-prod-<service> --project billieweather --region us-east5 --to-revisions=<revision>=100; REDEPLOY → in-place gcloud run services update billie-prod-<service> --image <that revision's image digest> (keeps the current environment), never update-traffic; REFUSED → do not roll back, roll forward with a fix; re-verify with rollback_check.py serving (docs/operations/ROLLBACK.md; schema is additive, older code runs on it)"
  # The app's rollback is part of this record only when this commit was installed as Stable; Web/backend
  # recovery never waits for a desktop install.
  local stable="Stable → not installed for this release (no app rollback; the desktop chain records its own in stable-acceptance)"
  passed install && stable="Stable → ops/install-stable.sh --rollback"
  echo "rollback: $backend; database → Neon restore point in $file.production-${COMMIT:0:12}.json or verified backup $verified (latest encrypted backup $file); $stable"
}

case "$STAGE" in
  classify) python3 -B ops/release_policy.py classify "$COMMIT" ;;
  status)
    [[ -s "$GATES" ]] || { echo "no gates recorded for $COMMIT"; exit 0; }
    python3 - "$GATES" <<'PY'
import json, sys
latest = {}
for line in open(sys.argv[1]):
    row = json.loads(line); latest[row["stage"]] = row
for stage in ["preflight","regression","backup","rehearse","migrate","deploy","verify-deploy","deploy-render-fallback","identity","acceptance","recovery","stable-build","install","stable-acceptance","annotation"]:
    row = latest.get(stage)
    print(f"{stage:22} {row['result'] if row else 'not run':8} {row['at'] if row else '':21} {(row or {}).get('evidence','')[:110]}")
PY
    ;;
  *) require_previous; run_stage ;;
esac
exit
}
