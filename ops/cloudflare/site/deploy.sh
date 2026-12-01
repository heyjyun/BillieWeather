#!/usr/bin/env bash
# Owner-run: publish the official website on https://billieweather.com (www 301s to the apex).
#   ops/cloudflare/site/deploy.sh                       dry run: build + checks + wrangler --dry-run + Cloudflare plan
#   ops/cloudflare/site/deploy.sh --apply [--public-only | --allow-draft-legal]
#   ops/cloudflare/site/deploy.sh --verify [STATE]      public HTTPS checks only (no token needed)
#   ops/cloudflare/site/deploy.sh --rollback STATE [--delete-worker]
#
# --apply needs BILLIE_RELEASE_APPROVAL (the owner's approval reference, as in ops/release.sh), plus
# CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_ZONE_ID in the environment. The token is passed
# to wrangler and Python only through the environment; it never appears in arguments, output or files.
#
# It builds the committed HEAD of main (git archive into a scratch directory, never the working tree),
# refuses unless site/legal-approved.json says the legal pages are approved (or --allow-draft-legal is
# given to publish them with their draft banner), records the current Cloudflare state in
# ~/BillieWeather-Releases/cloudflare/site-state-<UTC>.json (mode 0600), deletes only the apex/www
# A/AAAA/CNAME records that point at Porkbun URL forwarding (the billieweather-com.l.ink redirect),
# deploys the assets-only Worker with its two custom domains, installs the canonical redirect rule and
# verifies. A failed wrangler deploy rolls back automatically. Docs: docs/infrastructure/WEBSITE.md
set -euo pipefail
set +x
WRANGLER_VERSION="4.169.1"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
export SSL_CERT_FILE="${SSL_CERT_FILE:-/etc/ssl/cert.pem}"
export WRANGLER_SEND_METRICS=false
die() { printf 'deploy: %s\n' "$*" >&2; exit 1; }
site_py() { python3 -I "$HERE/website.py" "$@"; }

MODE=plan PUBLIC_ONLY=0 ALLOW_DRAFT=0 DELETE_WORKER=0 STATE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --plan|--dry-run) MODE=plan ;;
    --apply) MODE=apply ;;
    --verify) MODE=verify; [[ $# -gt 1 && "$2" != --* ]] && { STATE="$2"; shift; } ;;
    --rollback) MODE=rollback; [[ $# -gt 1 ]] || die "--rollback needs the state file"; STATE="$2"; shift ;;
    --public-only) PUBLIC_ONLY=1 ;;
    --allow-draft-legal) ALLOW_DRAFT=1 ;;
    --delete-worker) DELETE_WORKER=1 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) die "unknown argument $1" ;;
  esac
  shift
done

case "$MODE" in
  verify) exec python3 -I "$HERE/website.py" verify ${STATE:+"$STATE"} ;;
  rollback)
    [[ -f "$STATE" ]] || die "no state file $STATE"
    if [[ $DELETE_WORKER == 1 ]]; then site_py rollback "$STATE" --delete-worker; else site_py rollback "$STATE"; fi
    echo "check: curl -sI https://billieweather.com/ shows the previous redirect again"
    exit 0 ;;
esac

if [[ $MODE == apply ]]; then
  [[ -n "${BILLIE_RELEASE_APPROVAL:-}" ]] || die "set BILLIE_RELEASE_APPROVAL to the owner's approval reference"
  for v in CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID CLOUDFLARE_ZONE_ID; do
    [[ -n "${!v:-}" ]] || die "set $v (see docs/infrastructure/WEBSITE.md, token permissions)"
  done
fi
command -v node >/dev/null || die "node is required"
[[ "$(git -C "$ROOT" rev-parse --abbrev-ref HEAD)" == main ]] || die "run from main"
COMMIT="$(git -C "$ROOT" rev-parse HEAD)"
git -C "$ROOT" cat-file -e "$COMMIT:site/build.mjs" 2>/dev/null || die "site/ is not committed on main yet"
git -C "$ROOT" cat-file -e "$COMMIT:ops/cloudflare/site/wrangler.toml" 2>/dev/null || die "ops/cloudflare/site is not committed yet"
if [[ -n "$(git -C "$ROOT" status --porcelain -- site ops/cloudflare/site)" ]]; then
  echo "note: uncommitted changes under site/ or ops/cloudflare/site are NOT deployed; building ${COMMIT:0:12}"
fi

SCRATCH="$(mktemp -d "${TMPDIR:-/tmp}/billie-site.XXXXXX")"
trap 'rm -rf "$SCRATCH"' EXIT
# The build reads files outside site/ (design tokens, icons, docs/legal), so export the whole commit.
git -C "$ROOT" archive "$COMMIT" | tar -x -C "$SCRATCH"

# Legal approval gate (site/legal-approved.json, written by the owner once counsel signs off).
LEGAL="$SCRATCH/site/legal-approved.json"
PUBLIC_LEGAL=0
if [[ $PUBLIC_ONLY == 1 ]]; then
  # The informational edition omits account entry points; it carries the policies only once approved.
  if python3 -I -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1])).get("approved") is True else 1)' "$LEGAL" 2>/dev/null; then
    PUBLIC_LEGAL=1
    echo "public preview: approved legal documents included; account entry points omitted"
  else
    echo "public preview: omitting legal documents (not approved) and account entry points"
  fi
elif ! python3 -I - "$LEGAL" <<'PY'
import json, sys
try:
    data = json.load(open(sys.argv[1]))
except (OSError, ValueError) as error:
    sys.exit(f"legal: cannot read site/legal-approved.json ({error})")
if data.get("approved") is not True:
    sys.exit("legal: site/legal-approved.json is not approved (the privacy/terms pages carry the draft banner)")
print(f"legal: approved{' by ' + str(data['approved_by']) if data.get('approved_by') else ''}"
      f"{' on ' + str(data['approved_at']) if data.get('approved_at') else ''}")
PY
then
  if [[ $ALLOW_DRAFT == 1 ]]; then
    echo "legal: NOT approved; publishing with the draft banner because --allow-draft-legal was given"
  elif [[ $MODE == apply ]]; then
    die "refusing to publish unapproved legal pages; approve site/legal-approved.json or pass --allow-draft-legal"
  else
    echo "legal: not approved (an --apply would refuse without --allow-draft-legal)"
  fi
fi

echo "building site at ${COMMIT:0:12}"
if [[ $PUBLIC_ONLY == 1 ]]; then set -- --public-only; else set --; fi
(cd "$SCRATCH" && node site/build.mjs "$@")
DIST="$SCRATCH/site/dist"
[[ -d "$DIST" ]] || die "the build did not produce site/dist"
node "$SCRATCH/ops/cloudflare/site/check-dist.mjs" "$DIST" "$@"   # pages, _headers security policy, CSP fit

WRANGLER=(npx --yes "wrangler@$WRANGLER_VERSION")
(cd "$SCRATCH/ops/cloudflare/site" && "${WRANGLER[@]}" deploy --dry-run --outdir "$SCRATCH/wrangler-out")

if [[ $MODE == plan ]]; then
  if [[ -n "${CLOUDFLARE_API_TOKEN:-}" ]]; then site_py plan; else echo "set the Cloudflare variables to also see the live plan"; fi
  echo "dry run only; rerun with --apply (and BILLIE_RELEASE_APPROVAL) to publish"
  exit 0
fi

PREPARE_STATUS=0
if [[ $PUBLIC_LEGAL == 1 ]]; then set -- "$@" --public-legal; fi
PREPARE_OUT="$(site_py prepare --approval "$BILLIE_RELEASE_APPROVAL" --commit "$COMMIT" "$@")" || PREPARE_STATUS=$?
printf '%s\n' "$PREPARE_OUT"
STATE="$(printf '%s\n' "$PREPARE_OUT" | sed -n 's/^STATE //p')"
if [[ $PREPARE_STATUS != 0 ]]; then
  [[ -n "$STATE" ]] || die "prepare failed before anything changed"
  echo "prepare failed part-way; restoring the recorded records"
  site_py rollback "$STATE"
  die "prepare failed and was rolled back ($STATE)"
fi
[[ -f "$STATE" ]] || die "prepare did not report a state file"

if ! (cd "$SCRATCH/ops/cloudflare/site" && "${WRANGLER[@]}" deploy); then
  echo "wrangler deploy failed; rolling back"
  site_py rollback "$STATE"
  die "deploy failed and was rolled back ($STATE)"
fi

if ! site_py finish "$STATE"; then
  die "published but verification failed. Inspect, then roll back if needed: ops/cloudflare/site/deploy.sh --rollback $STATE"
fi
echo "published ${COMMIT:0:12} to https://billieweather.com (approval recorded in $STATE)"
echo "rollback: ops/cloudflare/site/deploy.sh --rollback $STATE"
