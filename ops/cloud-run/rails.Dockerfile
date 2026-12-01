FROM node:24.15.0-bookworm-slim AS assets
RUN npm install --global --force @yarnpkg/cli-dist@4.2.2

FROM assets AS browser_ocr
WORKDIR /src
COPY clients/universal/package*.json clients/universal/
RUN cd clients/universal && npm ci --no-audit --no-fund
COPY packages packages
COPY clients/universal clients/universal
COPY bin/build-web-ocr bin/build-web-ocr
RUN bin/build-web-ocr

FROM ruby:4.0.10-slim-bookworm AS base
WORKDIR /app
ENV RAILS_ENV=production BUNDLE_DEPLOYMENT=1 BUNDLE_WITHOUT=development:test \
    RAILS_SERVE_STATIC_FILES=1
# curl: Finance::Fx::Providers::Http fetches exchange rates through it (verified OS trust store, bounded
# time and size). Without it every FX sync fails with transport_unavailable (test_rails_image.py).
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl libpq5 libvips42 \
    && rm -rf /var/lib/apt/lists/*

FROM base AS build
RUN apt-get update && apt-get install -y --no-install-recommends build-essential git libpq-dev libyaml-dev pkg-config \
    && rm -rf /var/lib/apt/lists/*
COPY --from=assets /usr/local/bin/node /usr/local/bin/node
COPY --from=assets /usr/local/lib/node_modules/@yarnpkg /usr/local/lib/node_modules/@yarnpkg
RUN ln -s /usr/local/lib/node_modules/@yarnpkg/cli-dist/bin/yarn.js /usr/local/bin/yarn
COPY Gemfile Gemfile.lock .ruby-version ./
RUN gem install bundler -v 4.0.24 --no-document && bundle install --jobs 3
COPY package.json yarn.lock .yarnrc.yml ./
RUN yarn install --immutable
COPY . .
COPY --from=browser_ocr /src/public/finance-ocr public/finance-ocr
RUN mkdir -p log tmp/pids storage
RUN DATABASE_URL=postgresql://127.0.0.1:1/billie_asset_build BILLIE_ASSET_BUILD=1 SECRET_KEY_BASE_DUMMY=1 \
    BILLIE_WEB_OCR_PREBUILT=1 SPROCKETS_NO_EXPORT_CONCURRENT=1 bundle exec rails assets:precompile
RUN rm -rf node_modules .yarn/cache tmp/cache services ops

FROM base
COPY --from=build /usr/local/bundle /usr/local/bundle
COPY --from=build /app /app
RUN useradd --create-home --uid 10001 billie && mkdir -p log tmp/pids storage && chown -R billie log tmp storage
# The commit this image was built from (cloudbuild.yaml), shown in About BillieWeather. Last, so it never
# invalidates a cached layer. The identity image ignores the argument.
ARG BILLIE_SOURCE_REVISION=unrecorded
ENV BILLIE_SOURCE_REVISION=$BILLIE_SOURCE_REVISION
USER billie
CMD ["./bin/render-start.sh"]
