#!/usr/bin/env bash
# Emit only the committed server/build inputs. The working checkout may contain live dotenv files.
set -euo pipefail
cd "$(dirname "$0")/../.."
# From ops/release.sh's commit-pinned export (no .git here) git means the repository release.sh names.
if [[ ! -e .git && -n "${BILLIE_RELEASE_REPO:-}" ]]; then git() { command git -C "$BILLIE_RELEASE_REPO" "$@"; }; fi
sha=$(git rev-parse --verify "${1:?supply a main commit}^{commit}")
git merge-base --is-ancestor "$sha" refs/heads/main
ocr_inputs=()
if git cat-file -e "$sha:clients/universal/vite.rails-ocr.config.ts" 2>/dev/null; then
  ocr_inputs=(clients/universal/{package.json,package-lock.json,ocrAssets.ts,vite.rails-ocr.config.ts,src/railsOcr.ts,src/services/pdfText.ts,src/services/ocr})
fi
git archive --format=tar.gz "$sha" -- \
  .ruby-version .yarnrc.yml Gemfile Gemfile.lock Rakefile config.ru package.json yarn.lock \
  esbuild.config.js postcss.config.js postcss_mailer_config tailwind.config.js \
  ${ocr_inputs[@]+"${ocr_inputs[@]}"} \
  docs/legal/PRIVACY_POLICY.md docs/legal/TERMS_OF_SERVICE.md \
  app bin config db lib public vendor/assets vendor/demo_studio_library packages \
  services/identity-api/{identity_api,pyproject.toml,uv.lock} ops/cloud-run \
  ':(exclude,glob)**/.env*' ':(exclude,glob)**/*.key' ':(exclude)config/application.yml'
