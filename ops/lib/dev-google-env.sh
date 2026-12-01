# shellcheck shell=bash
# Sourced by ops/dev-update.sh right before a Development service execs:
#   . ops/lib/dev-google-env.sh rails|identity
# Reads the Development Google sign-in secrets from Google Secret Manager into this process's environment.
# Values are never printed, logged or written to disk. Only billie-dev-* secrets can be read here, so a
# Development server can never pick up the Production OAuth client or assertion key. If any value is missing
# (no gcloud, offline, or the OAuth client is not created yet) nothing is exported and the service starts
# with Google sign-in shown as unavailable, exactly as before.
billie_dev_google_env() {
  local service="$1" gcloud project=billieweather name var value
  local -a pairs=("GOOGLE_CLIENT_ID=billie-dev-google-oauth-client-id"
                  "GOOGLE_CLIENT_SECRET=billie-dev-google-oauth-client-secret")
  case "$service" in
    rails) pairs+=("BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY=billie-dev-rails-identity-assertion-public-key") ;;
    identity) pairs+=("GOOGLE_ASSERTION_PRIVATE_KEY=billie-dev-identity-google-assertion-key") ;;
    *) return 0 ;;
  esac
  [[ "${BILLIE_DEV_GOOGLE:-1}" == 0 ]] && return 0
  gcloud="$(command -v gcloud || true)"; [[ -n "$gcloud" ]] || gcloud=/opt/homebrew/bin/gcloud
  [[ -x "$gcloud" ]] || { echo "dev-google-env: gcloud not found; Google sign-in stays off" >&2; return 0; }
  local -a vars=() values=(); local pair i
  for pair in "${pairs[@]}"; do
    var="${pair%%=*}"; name="${pair#*=}"
    [[ "$name" == billie-dev-* ]] || return 0
    value="$("$gcloud" secrets versions access latest --secret="$name" --project="$project" --quiet 2>/dev/null)" || value=""
    [[ -n "$value" ]] || { echo "dev-google-env: $name has no readable version; Google sign-in stays off" >&2; return 0; }
    vars+=("$var"); values+=("$value")
  done
  for i in "${!vars[@]}"; do export "${vars[$i]}=${values[$i]}"; done
  echo "dev-google-env: Google sign-in configured for Development $service" >&2
}
billie_dev_google_env "${1:-}"
unset -f billie_dev_google_env
