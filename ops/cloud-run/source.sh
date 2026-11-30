#!/usr/bin/env bash
# Emit only the committed server/build inputs. The working checkout may contain live dotenv files.
set -euo pipefail
cd "$(dirname "$0")/../.."
sha=$(git rev-parse --verify "${1:?supply a main commit}^{commit}")
git merge-base --is-ancestor "$sha" refs/heads/main
git archive --format=tar.gz "$sha" -- \
  .ruby-version .yarnrc.yml Gemfile Gemfile.lock Rakefile config.ru package.json yarn.lock \
  esbuild.config.js postcss.config.js postcss_mailer_config tailwind.config.js \
  app bin config db lib public vendor/assets packages \
  services/identity-api/{identity_api,pyproject.toml,uv.lock} ops/cloud-run \
  ':(exclude,glob)**/.env*' ':(exclude,glob)**/*.key' ':(exclude)config/application.yml'
