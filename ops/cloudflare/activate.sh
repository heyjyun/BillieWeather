#!/usr/bin/env bash
# Owner-run: route api./id.billieweather.com through the edge Worker to Cloud Run Production.
#   ops/cloudflare/activate.sh                      dry run (reads Cloudflare and Cloud Run, changes nothing)
#   ops/cloudflare/activate.sh --apply [--init-origin-secret]
#   ops/cloudflare/activate.sh --verify             public HTTPS checks only
#   ops/cloudflare/activate.sh --rollback <state-file>
# Needs CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_ZONE_ID in the environment (not for --verify).
# The token is sent only in an HTTPS header from Python; it never appears in arguments, output or files.
set -euo pipefail
set +x
cd "$(dirname "$0")"
export SSL_CERT_FILE="${SSL_CERT_FILE:-/etc/ssl/cert.pem}"
exec python3 -I activate.py "$@"
