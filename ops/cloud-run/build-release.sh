#!/usr/bin/env bash
# Resolve immutable images for a committed release, building only changed services.
set -euo pipefail
cd "$(dirname "$0")/../.."
# From ops/release.sh's commit-pinned export (no .git here) git means the repository release.sh names.
if [[ ! -e .git && -n "${BILLIE_RELEASE_REPO:-}" ]]; then git() { command git -C "$BILLIE_RELEASE_REPO" "$@"; }; fi

usage() {
  echo "Usage: $0 <main-commit> <previous-rails-image-commit> <previous-identity-image-commit> [--plan]" >&2
  exit 2
}
[[ $# == 3 || ( $# == 4 && $4 == --plan ) ]] || usage
revision=$(git rev-parse --verify "$1^{commit}")
previous_rails=$(git rev-parse --verify "$2^{commit}")
previous_identity=$(git rev-parse --verify "$3^{commit}")
for commit in "$revision" "$previous_rails" "$previous_identity"; do
  git merge-base --is-ancestor "$commit" refs/heads/main
done

project=billieweather
region=us-east5
registry="$region-docker.pkg.dev/$project/billie-images"
object="gs://billieweather-build-575127624994/source-$revision.tgz"

rails_paths=(
  .ruby-version .yarnrc.yml Gemfile Gemfile.lock Rakefile config.ru package.json yarn.lock
  esbuild.config.js postcss.config.js postcss_mailer_config tailwind.config.js
  docs/legal/PRIVACY_POLICY.md docs/legal/TERMS_OF_SERVICE.md
  app bin config db lib public vendor/assets vendor/demo_studio_library packages ops/cloud-run/rails.Dockerfile
  # The build recipe and the source packer are build inputs too: a change to either alone must rebuild.
  ops/cloud-run/cloudbuild.yaml ops/cloud-run/source.sh
  # source.sh includes these client inputs in the Rails image's browser asset build.
  clients/universal/{package.json,package-lock.json,ocrAssets.ts,vite.rails-ocr.config.ts,src/railsOcr.ts,src/services/pdfText.ts,src/services/ocr}
)
identity_paths=(services/identity-api/identity_api services/identity-api/pyproject.toml
  services/identity-api/uv.lock ops/cloud-run/identity.Dockerfile ops/cloud-run/cloudbuild.yaml ops/cloud-run/source.sh)

rails_commit=$revision
identity_commit=$revision
if git diff --quiet "$previous_rails" "$revision" -- "${rails_paths[@]}"; then
  rails_commit=$previous_rails
fi
if git diff --quiet "$previous_identity" "$revision" -- "${identity_paths[@]}"; then
  identity_commit=$previous_identity
fi
if [[ ${4:-} == --plan ]]; then
  printf 'rails %s\nidentity %s\n' "$rails_commit" "$identity_commit"
  exit
fi

digest_for() {
  gcloud artifacts docker images describe "$registry/$1:$2" --project="$project" \
    --format='value(image_summary.digest)'
}

workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT
git show "$revision:ops/cloud-run/cloudbuild.yaml" > "$workdir/cloudbuild.yaml"

# Resolve both baselines before submitting anything. A missing baseline or failed
# registry lookup should stop the release instead of provoking redundant builds.
rails_cache=$(digest_for rails "$previous_rails")
identity_cache=$(digest_for identity "$previous_identity")
for digest in "$rails_cache" "$identity_cache"; do
  if [[ ! $digest =~ ^sha256:[a-f0-9]{64}$ ]]; then
    echo "Could not resolve both baseline image digests" >&2
    exit 1
  fi
done
build_image() {
  local service=$1 selected=$2 previous=$3 base_digest=$4 digest tags cache_image
  digest=$base_digest
  if [[ $selected != "$previous" ]]; then
    tags=$(gcloud artifacts docker tags list "$registry/$service" --project="$project" \
      --filter="tag:$selected" --format='value(tag.basename())')
    if [[ $tags != "$selected" ]]; then
      if [[ ! -f "$workdir/source.tgz" ]]; then
        ops/cloud-run/source.sh "$revision" > "$workdir/source.tgz"
        gcloud storage cp --no-clobber "$workdir/source.tgz" "$object" --project="$project" >&2
      fi
      cache_image="$registry/$service@$base_digest"
      gcloud builds submit "$object" --region="$region" --project="$project" \
        --gcs-source-staging-dir="${object%/*}/source" \
        --config="$workdir/cloudbuild.yaml" \
        --substitutions="_SERVICE=$service,_REVISION=$revision,_CACHE_IMAGE=$cache_image" >&2
    fi
    digest=$(digest_for "$service" "$selected")
  fi
  [[ $digest =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
  printf '%s %s@%s\n' "$service" "$registry/$service" "$digest"
}

build_image rails "$rails_commit" "$previous_rails" "$rails_cache"
build_image identity "$identity_commit" "$previous_identity" "$identity_cache"
