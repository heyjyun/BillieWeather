#!/usr/bin/env bash
# Store a Google OAuth "Web application" client in Google Secret Manager without printing it.
#
#   ops/google-oauth-store.sh dev|prod ~/Downloads/client_secret_XXXX.json
#
# The JSON is the file Google Cloud Console offers ("Download JSON") when the client is created. This script
#   1. checks it is a Web client of project 575127624994 with the redirect URIs this environment needs,
#   2. adds new versions of billie-<env>-google-oauth-client-id and billie-<env>-google-oauth-client-secret
#      (values go to gcloud on stdin; nothing is echoed or logged), and
#   3. deletes the downloaded file.
# Development and Production must be two different clients; the script refuses to store the same client ID
# in both. See docs/infrastructure/GOOGLE_SIGN_IN.md.
set -euo pipefail
env="${1:-}"; file="${2:-}"
[[ "$env" == dev || "$env" == prod ]] && [[ -f "$file" ]] || { sed -n 2,13p "$0"; exit 2; }
PROJECT=billieweather
other=$([[ "$env" == prod ]] && echo dev || echo prod)

python3 -I - "$env" "$file" <<'PY'
import json, sys
env, path = sys.argv[1], sys.argv[2]
data = json.load(open(path)).get("web")
if not isinstance(data, dict):
    sys.exit("not a Web application client (expected a top-level \"web\" object)")
if not str(data.get("client_id", "")).startswith("575127624994-") or not data.get("client_secret"):
    sys.exit("client_id is not from project 575127624994, or the secret is missing")
need = {
    "dev": ["http://localhost:3000/users/auth/google_oauth2/callback", "http://localhost:8100/v1/google/callback"],
    "prod": ["https://api.billieweather.com/users/auth/google_oauth2/callback",
             "https://id.billieweather.com/v1/google/callback"],
}[env]
have = set(data.get("redirect_uris") or [])
missing = [u for u in need if u not in have]
if missing:
    print("warning: redirect URIs missing from this client (add them in the Console):", *missing, sep="\n  ", file=sys.stderr)
forbidden = "localhost" if env == "prod" else "billieweather.com"
if any(forbidden in u for u in have):
    sys.exit(f"{env} client lists a {forbidden} redirect URI; Development and Production must stay separate")
PY

field() { python3 -I -c 'import json,sys; sys.stdout.write(json.load(open(sys.argv[1]))["web"][sys.argv[2]])' "$file" "$1"; }
other_id="$(gcloud secrets versions access latest --secret="billie-$other-google-oauth-client-id" --project=$PROJECT 2>/dev/null || true)"
if [[ -n "$other_id" && "$other_id" == "$(field client_id)" ]]; then
  echo "refused: this client is already stored for $other; create a separate client for $env" >&2; exit 1
fi
field client_id | gcloud secrets versions add "billie-$env-google-oauth-client-id" --project=$PROJECT --data-file=- --format='value(name)' | sed 's#.*/versions/#client id version #'
field client_secret | gcloud secrets versions add "billie-$env-google-oauth-client-secret" --project=$PROJECT --data-file=- --format='value(name)' | sed 's#.*/versions/#client secret version #'
rm -P "$file" 2>/dev/null || rm -f "$file"
echo "stored the $env Google OAuth client in Secret Manager and deleted $file"
