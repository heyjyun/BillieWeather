# shellcheck shell=bash
# Sourced by ops/dev-update.sh right before the Development Rails server execs:
#   . ops/lib/dev-ai-env.sh
# Loads the Development BillieWeather AI layer (S3, the tier Ask Billie uses, the same tier Production runs) from
# Google Secret Manager into this process's environment only. The value is never printed, logged or written to
# disk, and only the billie-dev-* secret can be read here, so Development never picks up the Production key.
# If the secret cannot be read (no gcloud, offline), nothing is exported and Ask Billie reports service_unavailable,
# exactly as before. BILLIE_DEV_AI=0 skips it. The model matches Production unless BILLIE_DEV_AI_MODEL overrides it.
billie_dev_ai_env() {
  local gcloud name=billie-dev-baie-s3-gemini-api-key value
  [[ "${BILLIE_DEV_AI:-1}" == 0 ]] && return 0
  gcloud="$(command -v gcloud || true)"; [[ -n "$gcloud" ]] || gcloud=/opt/homebrew/bin/gcloud
  [[ -x "$gcloud" ]] || { echo "dev-ai-env: gcloud not found; BillieWeather AI stays off in Development" >&2; return 0; }
  value="$("$gcloud" secrets versions access latest --secret="$name" --project=billieweather --quiet 2>/dev/null)" || value=""
  [[ -n "$value" ]] || { echo "dev-ai-env: $name has no readable version; BillieWeather AI stays off in Development" >&2; return 0; }
  export BILLIE_DEVELOPMENT_BAIE_S3_GEMINI_API_KEY="$value"
  export BILLIE_DEVELOPMENT_BAIE_S3_ENABLED=1 BILLIE_DEVELOPMENT_BAIE_S3_FAMILY=flash
  export BILLIE_DEVELOPMENT_BAIE_S3_MODEL="${BILLIE_DEV_AI_MODEL:-gemini-3.8-flash}"
  echo "dev-ai-env: BillieWeather AI S3 configured for Development ($BILLIE_DEVELOPMENT_BAIE_S3_MODEL)" >&2
}
billie_dev_ai_env
unset -f billie_dev_ai_env
