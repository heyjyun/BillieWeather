# Client release checklist, 2026-12-01 (prepared, not executed)

This checklist covers the synchronized release of every BillieWeather client together with the backend
release in [the release runbook](2026-12-01-release-runbook.md). That runbook stays the source of truth for
backend, Identity, Postmark and Cloudflare commands. This document adds the per-client gates and the order
across clients. It contains no secret values. Nothing here was pushed, deployed, migrated, signed, notarized,
installed or emailed.

Prepared 2026-11-30 against `main` at `9d5551b`. The client tree (`clients/universal`) was last changed in
`bfe00c5` (Google sign-in), and the test runs below were made on that tree.

## Client inventory

| Client | Source | Build command | Identifier / artifact | Version source | Status for this release |
| --- | --- | --- | --- | --- | --- |
| Web (Rails + web OCR bundle) | Rails app + `clients/universal` (`bin/build-web-ocr`, `vite.rails-ocr.config.ts`) | `ops/cloud-run/build-release.sh` via `activate_prod.py deploy` (Cloud Build, `ops/cloud-run/rails.Dockerfile`) | Cloud Run `billie-prod-rails` image digest | release commit (no semantic version) | in scope |
| Identity API | `services/identity-api` | same Cloud Build path (`identity.Dockerfile`) | Cloud Run `billie-prod-identity` | `pyproject.toml` 0.1.0 (not used in release gating) | in scope (backend for every client) |
| macOS Stable | `clients/universal` (Tauri 2) | `ops/release.sh stable-build <sha>` → `ops/release-build.sh` → `scripts/package.mjs` | `com.billieweather.client`, DMG in `~/BillieWeather-Releases/<version>/` | `package.json` (read by `tauri.conf.json`), `src-tauri/Cargo.toml`, git tag `v<version>`; build number = commit count | in scope |
| macOS Dev | same | automatic: `ops/dev-update.sh` on commit (never `ops/install-dev.sh` from the tree) | `com.billieweather.client.dev`, `/Applications/BillieWeather Dev.app` | same + generated `tauri.api.conf.json` (gitignored) | follows `main` automatically |
| Windows | same | CI only: `.github/workflows/universal-client.yml` → `node scripts/tauri.mjs build --bundles nsis,msi` with `BILLIE_VARIANT=dev` | **Dev identifier only**, unsigned NSIS/MSI artifact (14-day retention) | same + hard-coded `bundle.windows.wix.version` in `tauri.conf.json` | **no public release path** (see blockers) |
| iOS | same | CI `workflow_dispatch` with `mobile: true`: `tauri ios build --target aarch64-sim --debug` | simulator debug build only | `Info.ios.plist` has no version keys (Tauri injects) | out of scope (experimental) |
| Android | same | CI `workflow_dispatch` with `mobile: true`: `tauri android build --debug --apk` | debug APK only | Tauri-generated | out of scope (experimental) |
| PWA | — | none: no web manifest or app service worker in `public/` (`clients/universal/public/ocr-sw.js` is the OCR worker only) | — | — | not a client |

### Version consistency

| Source | Value |
| --- | --- |
| `clients/universal/package.json` / `package-lock.json` | 0.9.0 / 0.9.0 |
| `src-tauri/tauri.conf.json` `version` | `../package.json` → 0.9.0 |
| `src-tauri/tauri.conf.json` `bundle.windows.wix.version` | 0.9.0 (hard-coded, separate from `package.json`) |
| `src-tauri/Cargo.toml` / `Cargo.lock` (`billieweather`) | 0.9.0 / 0.9.0 |
| `docs/releases/0.9.0.md` | present |
| Git tags `v*` | **none** in the local repository |
| Installed Stable | 0.9.0 build 179 (the build that pointed at Development; see RELEASE_WORKFLOW.md) |
| `~/BillieWeather-Releases/0.9.0/` | absent (0.9.0 was never built through `release-build.sh`) |

The sources agree. Owner decision: ship the new Stable as `0.9.0` (allowed, since no folder or tag
exists) or bump. A bump touches `package.json`, `package-lock.json`, `Cargo.toml`, `Cargo.lock`
**and** `wix.version`, plus a new `docs/releases/<version>.md`. Recommendation: `0.9.1`, so that the release
can't be confused with build 179.

## Local verification (2026-11-30, non-destructive)

| Check | Command | Result |
| --- | --- | --- |
| Universal unit/UI tests | `cd clients/universal && npx vitest run` | **PASS**: 133 files passed, 2 skipped (135); 1541 tests passed, 16 skipped (1557); 309 s |
| Typecheck | `npm run typecheck` (`tsc --noEmit`) | **PASS** (exit 0, no diagnostics) |
| Rust check | `cargo check --locked` in `src-tauri` | **PASS** (14 s) |
| Secret guard | `ops/lib/secret-guard.sh tree` | **PASS** (exit 0, no findings) |
| CI public-shape scan, frontend | `VITE_BILLIE_DEVELOPER_AI="" vite build --outDir <scratch>` + `node scripts/developer-ai-scan.mjs <dist>` | **PASS** (exit 0) |
| CI public-shape scan, binary | `cargo build --release --locked --features tauri/custom-protocol` (scratch target dir, `TAURI_CONFIG` pointing at the scratch dist) + scan of dist and binary | **PASS** (build 5 m 21 s, scan exit 0). Scratch output deleted |
| `cargo test` | — | NOT RUN here (runs in CI and in `ops/doctor.sh --tests` during `release-build.sh`) |
| Rails, Identity pytest, system tests | — | NOT RUN in this session. Latest recorded evidence is in [the takeover record](2026-12-01-production-takeover.md) and predates the email and Google sign-in commits. Rerun with `ops/doctor.sh --tests` at the release commit |
| Windows / iOS / Android builds | — | NOT RUN (CI only) |

## Release sequence

Backend first, because every client depends on its API and Identity origins.

1. **Freeze the release commit.** Wait until the in-flight email and Google sign-in sessions have committed
   and released their claims (`ops/main-commit.sh claims`). Do the version bump, the release notes and the
   `ops/release-targets.env` pins (step 8.1 of the runbook) **in this commit, before the push** (see
   blocker B4). Run `ops/doctor.sh --tests` on a `git archive` export of it.
2. **Backend and Identity**: runbook steps 0–5 (push, migrations, Postmark secrets, model prices, Cloud Run
   deploy). Re-list the pending migrations: `main` now also has `20261201000200_create_learning_orchestration.rb`,
   which the runbook's list (`…000100`) leaves out.
3. **Web**: runbook step 6 (Cloudflare cutover, `open-origins`, `smoke`). Web is the Rails image, so it ships
   with step 2's deploy and becomes public here.
4. **Identity gate**: `ops/release.sh identity <sha>` (needs the pinned `https://id.billieweather.com`).
5. **macOS Stable**: `git tag -a v<version> <sha>`, then `ops/release.sh stable-build <sha>` from a clean
   checkout at the tag, then on the MacBook `ops/install-stable.sh --check <dir>` and
   `ops/release.sh install <sha>`.
6. **Acceptance**: `ops/release.sh acceptance <sha>`, then `recovery` (see blocker B5 for the order).
7. **macOS Dev**: no action. It follows `main` through `ops/dev-update.sh`. Confirm with
   `ops/dev-update.sh status`.
8. **Windows**: blocked (B1). At most, CI publishes a Dev-identifier unsigned artifact that only works
   against localhost.

## Per-client gates

### Backend / Identity (prerequisite for all clients)
- Gates: `ops/release.sh preflight → backup → rehearse → migrate → deploy` (the deploy goes through
  `activate_prod.py deploy`, which calls `release.sh deploy` with the Cloud Run settings), then `identity`.
- Email: Postmark Production delivery was verified (see `docs/infrastructure/EMAIL.md`, `233e50f`).
  `billie-prod-postmark-token` and `billie-prod-mail-from` versions, `activate_prod.py credentials` and
  `postmark_test_send.py` against the deployed release are owner steps (runbook step 3).
- Google sign-in: the OAuth redirect `https://id.billieweather.com/v1/google/callback` and the Production
  OAuth client and assertion-key secrets are owner steps (DOMAIN_AND_CLOUDFLARE.md, GOOGLE_SIGN_IN.md). Not
  verified here.
- Rollback: runbook step 6 rollback (Cloudflare state file, remove `allUsers`, Render stays). The migrations
  are additive, so they roll forward. A database restore goes through BACKUP_AND_RECOVERY.md.

### Web
- Build: inside the Cloud Run Rails image (`npm ci` + `bin/build-web-ocr` + `assets:precompile`). No
  separate artifact or signing.
- Tests: the Rails suite and system tests at the release commit (not run here).
- Owner-only: Cloud Run deploy approval and the Cloudflare cutover.
- Rollback: route back to Render (`ops/cloudflare/activate.sh --rollback <state>`), or deploy the previous
  Cloud Run revision.

### macOS Stable
- Build: `ops/release.sh stable-build <sha>`. It needs a clean tree at a `v<version>` tag whose version
  matches Cargo and Tauri, `docs/releases/<version>.md`, a non-empty `BILLIE_PROD_IDENTITY_URL`, both
  origins healthy, and Identity `/v1/config` reporting registration open, email verification required and
  Postmark delivery. Then `ops/doctor.sh --tests`, two identical builds, the stable-guard and developer-AI
  scans, and `package.mjs`.
- Artifacts: DMG, `manifest.json`, `compat.json` (SQLite schema 16, latest `0016_fx_transaction_evidence.sql`),
  `RELEASE_NOTES.md`, `SHA256SUMS`.
- Signing: ad hoc unless `BILLIE_SIGN_IDENTITY` (Developer ID) and `BILLIE_NOTARY_PROFILE` are set. Without
  them, `package.mjs` lists blockers and exits 2. That is fine for the owner's own MacBook, but not for
  public distribution.
- Owner-only: the tag, the build, the install, and the Apple Developer ID if the release is distributed.
- Rollback: `ops/install-stable.sh --rollback [backup]` restores the app and its data. Old release folders
  are kept.

### macOS Dev
- Build and install are automatic on commit. Dev is currently behind: `ops/dev-update.sh status` showed
  deployed `105f5ac` and Dev.app build 345, while committed `main` was at `bfe00c5` (build 347). The Google
  sign-in and Postmark mail commits were not yet in Dev at the time of this check.
- Rollback: copy a previous app from `~/.billieweather-dev/dev-update/previous-apps/` (DEV_UPDATES.md).

### Windows
- No Stable or Production build path exists. `release-build.sh` and `package.mjs` are macOS-only. CI builds
  Windows only as the Dev identifier with localhost origins, unsigned. There is no Authenticode
  certificate, no `--billie-identity` scan of a Windows Stable bundle, and no installer or rollback
  tooling.

### iOS / Android
- Simulator and debug builds only. They need an Apple team and provisioning, and an Android keystore. Not
  part of this release.

## Release gates

| # | Gate | Status | Who acts |
| --- | --- | --- | --- |
| G1 | Universal vitest, typecheck, cargo check | PASS | — |
| G2 | Secret guard (tree) | PASS | — (rerun as `git-sync.sh check` before the push) |
| G3 | Public-shape developer-AI scan (frontend + macOS release binary) | PASS (macOS only; Windows only in CI) | — |
| G4 | Release commit frozen (email and GSI sessions committed, claims released) | PENDING | the other sessions, then the owner picks `REL` |
| G5 | Full suite (`ops/doctor.sh --tests`: Rails, Identity pytest, cargo test) at `REL` | PENDING | any session (no approval needed) |
| G6 | Version decision, bump in 5 places, `docs/releases/<version>.md` | PENDING-OWNER | owner decides, a session prepares the commit |
| G7 | `ops/release-targets.env` pinned to `https://api.billieweather.com` and `https://id.billieweather.com` in `REL` | PENDING-OWNER | owner |
| G8 | Push `main` | PENDING-OWNER | owner |
| G9 | Production migrations (Rails through `20261201000200`, Identity 0003, 0004) | PENDING-OWNER | owner (new `BILLIE_RELEASE_APPROVAL`) |
| G10 | Postmark Production secrets + `postmark_test_send.py` against the release | PENDING-OWNER (delivery itself verified) | owner |
| G11 | Google OAuth Production client, assertion keys, redirect URI | PENDING-OWNER (not verified here) | owner |
| G12 | Model prices in Support admin | PENDING-OWNER | owner |
| G13 | Cloud Run deploy (Rails + Identity) | PENDING-OWNER | owner (approval reference) |
| G14 | Cloudflare cutover + `open-origins` + smoke (Web goes public) | PENDING-OWNER | owner (domain approval) |
| G15 | `ops/release.sh identity` | PENDING-OWNER | owner, after G7 and G14 |
| G16 | macOS Stable tag + `stable-build` | PENDING-OWNER | owner |
| G17 | Apple Developer ID signing and notarization | BLOCKED for public distribution (no Developer ID configured); not needed for the owner's own install | owner (paid account) |
| G18 | Stable install on the MacBook | PENDING-OWNER | owner |
| G19 | Account-level acceptance (register, emailed code, Google sign-in, reset, sync) | PENDING-OWNER | owner |
| G20 | Windows public release | BLOCKED (no Stable pipeline, no code signing) | owner decision + engineering |
| G21 | iOS / Android | BLOCKED / out of scope | — |
| G22 | Dev app on the release commit | PENDING (automatic) | `ops/dev-update.sh` |

## Blockers and findings (reported, not fixed here)

- **B1 Windows has no public release path.** Only Dev-identifier, localhost-bound, unsigned CI artifacts
  exist. A "synchronized" release can include Windows only once a Stable Windows build gate exists
  (origin pins, identity scan, Authenticode signing).
- **B2 In-flight work.** Rails Postmark delivery and mailers (`claude-postmark-rails`), the Identity mailer
  (`claude-postmark-identity`) and Google sign-in ops (`claude-gsi`) still held claims when this was
  written. `REL` can't be chosen until they land.
- **B3 Runbook migration list is stale.** `db/migrate/20261201000200_create_learning_orchestration.rb`
  (`69a7eba`) is on `main` but missing from the runbook's pending list (`20261130170000` … `20261201000100`).
- **B4 The gates are per commit, and the Stable pins come after the backend release.** `release.sh` keeps
  no record that carries over between commits. Runbook step 8 commits the `release-targets.env` pins (and
  the version and tag) **after** migrations and deploy. On that new commit, `stable-build` refuses until
  `preflight … identity` pass again, including a new backup, rehearsal and migrate approval. In addition,
  `identity` reads the pin it is meant to justify. Put the pins, the version bump and the notes into `REL`
  before step 1.
- **B5 Acceptance comes before install in the runbook, but after it in `release.sh`.** Runbook step 7 runs
  `ops/release.sh acceptance` before step 8's `stable-build`/`install`. `release.sh` orders `acceptance`
  after `install`, so it will refuse ("gate 'install' has not passed"). Its `identity` check also fails
  while `BILLIE_PROD_IDENTITY_URL` is empty.
- **B6 `wix.version` is hard-coded** in `tauri.conf.json` and does not follow `package.json`. A version bump
  that misses it gives Windows MSIs the old version. `release-build.sh` doesn't check it.
- **B7 No public signing.** Without an Apple Developer ID and notary profile, the macOS DMG is
  ad-hoc-signed, which is fine only for the owner's machine.
- **B8 Dev lags `main`.** Dev ran `105f5ac` at the time of the check, so the email and Google sign-in work had
  not been exercised in Dev.app.
