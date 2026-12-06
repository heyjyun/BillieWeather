# Release workflow

## Standard release pipeline (since 2026-11-29)

Every Production + Stable release goes through one entry point, `ops/release.sh <stage> <full commit sha>`.
Each stage is a gate: it records `passed` or `failed` with evidence in
`~/BillieWeather-Releases/audit/<commit>/gates.jsonl` (one log per stage beside it, no secrets) and refuses
to run unless the stage it depends on passed for the same commit (Web/backend and Desktop are two chains; below). `ops/release.sh status <commit>` prints them.

| # | Stage | What it proves | Tooling |
| --- | --- | --- | --- |
| 1 | `preflight` | the commit is on `origin/main`; the Render fallback `web` tracks `main` with Auto-Deploy **off**; PostgreSQL 18 client tools; pinned targets | `render`, `git` |
| 2 | `backup` | Production identity (verify-full TLS: host, project, branch, `neondb`/`neondb_owner`, marker, users, both migration histories), then an owner-only (0600 in a 0700 folder) or GPG-encrypted dump with a manifest of checksums and exact row counts | `ops/release_db.py identity`, `backup` |
| 3 | `rehearse` | the backup restores completely into a disposable socket-only PostgreSQL 18 cluster and matches the manifest; the exact Production procedure (marker → `bin/billie-release rails` → runtime roles → `billie:release:check` as the restricted role → Identity schema check) succeeds there; no existing table changes rows; runtime privileges are no wider than required | `verify-backup`, `rehearse` |
| 4 | `migrate` | Neon no-compute restore branch, then marker, Rails migrations and runtime roles on Production, only for the backup and commit that passed 2–3; the Rails runtime URL goes straight into Secret Manager/the service, never to disk or the terminal; existing rows unchanged afterwards | `ops/release_db.py migrate` (needs `BILLIE_RELEASE_APPROVAL`) |
| 5 | `deploy` | **Cloud Run Production** (the live backend behind the Cloudflare Worker `billie-prod-edge`): per-service image plan (fresh image from the release commit, or the unchanged image reused from its build commit), rollout, then verification by identity — not HTTP 200: `latestReadyRevision` settled with 100% traffic, its image digest equals the resolved digest and is tagged with the expected build commit, the public host is answered by Cloud Run, every live `public/*.js` matches the commit. Record: `cloud-run-release.json` (release commit, each service's revision, digest, build commit, previous revisions). Refuses without `BILLIE_CLOUD_RUN_SETTINGS`; image baselines are derived from the serving digests' registry tags | `ops/cloud-run/activate_prod.py settings`/`deploy`, `deploy_prod.py`, `release_verify.py` |
| 5a | `verify-deploy` | Read-only re-verification of an already-deployed release by the same identity checks (no rollout). A passed record satisfies the deploy requirement; used for 9c0c8ab3, whose Cloud Run deploy record predates those checks | `ops/cloud-run/release_verify.py verify` |
| 5b | `deploy-render-fallback` | Render `web` only (a preserved rollback path; public traffic never reaches it). Its own stage: it never satisfies `deploy`, so `identity` and later gates refuse after it | `ops/infrastructure.py deploy` |
| 6 | `identity` | the hosted Identity service is https, `/health` 200, `/v1/config` has open registration, **required** email verification and **Postmark** delivery, and the app's CORS origin is allowed | `curl` |
| 7 | `acceptance` | **Web/backend** Production acceptance: health, token boundaries, Identity-backed verified sign-up page, CORS, module sync behind auth, Identity health, approved features (`ops/production_features.py check`); account-level acceptance (register, verify, sign in/out, reset, sync) is recorded in `docs/releases/`. Requires only the Production chain 1–6 (a verified Cloud Run deploy or verify-deploy, then `identity`); never a Stable build or install | `curl` + manual |
| 8 | `recovery` | the verified backup and Neon restore point exist; the rollback commands for backend and database are recorded, plus the Stable app's rollback when this commit was installed as Stable | — |

Desktop Stable is a separate chain that starts after `identity` and never blocks, or is required for, stages 7–8
(owner instruction 2026-12-05; before that `acceptance` refused until `install` passed, so a verified backend
release stayed incomplete until a desktop install):

| # | Stage | What it proves | Tooling |
| --- | --- | --- | --- |
| D1 | `stable-build` | `ops/release-build.sh` at the release tag: tests, two identical builds, and the isolation gates below. Needs `identity` and a verified Cloud Run deploy | `ops/release-build.sh` |
| D2 | `install` | needs `stable-build`. `install-stable.sh --check`, then install with a full backup of the app and its data first; the same isolation gates run on the DMG's app | `ops/install-stable.sh` |
| D3 | `stable-acceptance` | needs `install`. Read-only: the installed app is this version, `--billie-identity` reports `com.billieweather.client`, this commit and only the two Production origins, the bundle scans are clean, and a pre-install backup exists; records `ops/install-stable.sh --rollback <backup>` | `ops/lib/stable-guard.sh` |

Every stage after `deploy` (identity, acceptance, recovery and the whole Desktop chain) also requires that the
latest deploy/verify-deploy record for the commit is a verified Cloud Run Production release, so a Render fallback
deploy or a later Render-evidence record can never open them. Tests: `python3 -m unittest ops/test_release_targets.py`.

### Environment isolation gates (Stable can never talk to Development)

Stable 0.9.0 build 179 (2026-11-28, commit aa9d666) was built with `scripts/tauri.mjs` and the former
`BILLIE_ALLOW_LOCAL_SERVERS=1` override instead of `release-build.sh`, so the shipped identifier embedded
`localhost:3000/8100` and signed people into Development. Now:

- **Build time** (`scripts/tauri.mjs`): a Stable build needs `BILLIE_RELEASE_BUILD=1`, which only
  `release-build.sh` sets, and public https origins (no loopback, private, `.local`, tailnet, IP-literal or
  `dev`/`staging`/`qa`/`test` hosts). The override is gone. Stable enables only the `default` capability and
  removes `devUrl`, so the binary has no localhost address; the Dev-only `dev-local` capability opens
  `localhost:3000` pages.
- **Release pins** (`ops/release-targets.env`): `release-build.sh` and `install-stable.sh` accept only the
  pinned Production API and Identity origins. An empty Identity origin blocks Stable.
- **Artifact scans** (`ops/lib/stable-guard.sh`): the frontend build and every file in the bundle must not
  contain `localhost:3000/8100/1420`, `127.0.0.1:3000/8100`, any `neon.tech` host, or a Development database
  identifier; the binary's own `--billie-identity` report must name `com.billieweather.client`, a release
  build, the release commit, no `devUrl`, and exactly the two Production origins. Installed Stable 179 fails
  these checks.
- **Run time** (`src-tauri/src/variant.rs`): a release Stable binary whose connect-src names a non-https or
  local/private host stops before opening any window, database or keychain.
- **Server side**: Production refuses unapproved databases at start-up (`billie:release:check`), Development
  refuses the Production endpoint, and Production website sign-up is closed (accounts are created through
  Identity, which requires an emailed code).

### Migration rollback policy

Application rollback does **not** roll the database back. Every pending migration is reviewed before release
(`docs/releases/` records the review). Additive migrations are rolled forward: an older release keeps running
on the newer schema, so the backend rollback is a redeploy of the previous commit. A database rollback is a
restore from the Neon restore branch or the verified backup into an isolated target, reconciled before
cutover — never `down` migrations by default (some are data migrations or empty).


Two separate pipelines start from `main`:

1. **Desktop app**: development → automated tests → release build → verified DMG →
   MacBook installation. Everything up to the DMG happens in an isolated build environment that has
   never had the real Stable app installed — a second physical Mac (the Mac mini) or, equally safely, a
   second local macOS user account on the same Mac (owner decision 2026-12-04; see
   [SINGLE_MAC_BUILD_USER.md](SINGLE_MAC_BUILD_USER.md)). A second physical Mac is no longer required.
2. **Hosted web service (Cloud Run + Neon)**: Production is Cloud Run behind the Cloudflare Worker
   `billie-prod-edge` (ops/cloud-run/README.md). Render `web` stays as a fallback described below; neither is
   controlled by the Git workflow.

## Desktop app

| Stage | Command (Mac mini) | Gate |
| --- | --- | --- |
| 1. Develop | directly on `main` (main-only; [GIT_SYNC.md](GIT_SYNC.md), [AGENTS.md](../../AGENTS.md)) | commits only, reviewed; fetch and divergence check before any push |
| 2. Automated tests | `ops/doctor.sh --tests` | Rails, vitest, typecheck, cargo test, identity-api pytest, all on the isolated cluster |
| 3. Native checks | `cargo test` (SQLite migrations on synthetic books in temporary directories: upgrade from the previous release's schema, failed migration, rollback) and a manual pass in the Dev app | no QA app or QA environment; evidence, if any, in `docs/audits/` |
| 4. Version | bump `src-tauri/Cargo.toml` + `tauri.conf.json`; write `docs/releases/<version>.md`; commit on `main`; `git tag -a v<version>` | versions agree with the tag |
| 5. Release build | `ops/release.sh stable-build <sha>` (servers from `ops/release-targets.env`) | clean tree at a tag, tests pass, **two clean builds give the same executable**, identifier `com.billieweather.client` |
| 6. Verified DMG | (same script) `scripts/package.mjs` | manifest with signature facts and distribution blockers; `SHA256SUMS`; `compat.json` with database schema |
| 7. Install | MacBook: `install-stable.sh --check`, then install | see MACBOOK_STABLE.md |

Tags are pushed explicitly (`git push origin v<version>`), never implicitly.

### Release folder

```
~/BillieWeather-Releases/0.9.0-beta.1/
  BillieWeather-0.9.0-beta.1.dmg
  manifest.json      identifier, version, build, dmg/executable SHA-256, cdhash, signing authority, blockers
  compat.json        databaseSchema, upgradesFromSchemaAtLeast, sourceRevision, server URLs
  RELEASE_NOTES.md   from docs/releases/<version>.md
  SHA256SUMS         over the four files above
```

A version is built once: the script refuses an existing folder. Keep old release folders; they are the
rollback source for the app bundle (the installer also keeps a copy of the replaced app).

### Database compatibility (app SQLite)

- The app's SQLite migrations are `src-tauri/migrations/NNNN_*.sql`; the highest number is the schema
  written to `compat.json` (0.9.0-beta.1 → 10).
- Migrations are forward-only and additive. The app copies the database before migrating, and an older
  app refuses a newer schema without changing it.
- The installer refuses to install a release whose schema is lower than the database's.
- For every schema change, automated tests upgrade a synthetic book from the previous release, compare
  every row of every table, force a failing migration, roll back with the automatic copy, and go forward
  again, all on disposable SQLite files.

### Signing

Personal builds are ad hoc signed, hardened, not notarized (`manifest.json` lists the blockers;
`package.mjs` exits 2). For a distributable build: 👤 a paid Apple Developer ID on the mini,
`BILLIE_SIGN_IDENTITY` and `BILLIE_NOTARY_PROFILE` (`xcrun notarytool store-credentials`).

## Render fallback deployment (separate from Git sync)

Since the Cloud Run cutover (2026-12-04) Render `web` is not in the public request path: the Worker
`billie-prod-edge` forwards `billieweather.com`, `api.` and `id.` only to Cloud Run. Render is kept, unchanged,
as a rollback path. A Render deploy is `ops/release.sh deploy-render-fallback` and is never reported as a
Production release (on 2026-12-05 a Render-only deploy of `9c0c8ab3` was mistaken for one; see
`docs/releases/2026-12-04-release-agent-closeout-handoff.md` §12). The policy below still applies to it.

### Policy (owner decision, 2026-11-26): production deploys are manual

- Render Auto-Deploy for the web service `web` must be **Off**. A push to `main` must never start a
  production deploy; a person starts each deploy in the Render dashboard (Manual Deploy → a specific
  commit of `main`) after the release steps below.
- `render.yaml` and `services/identity-api/render.yaml` carry `autoDeployTrigger: "off"` as a backstop
  (`test/lib/billie_runtime_settings_test.rb` keeps it there). Render applies a Blueprint only to a
  service it manages, so **the dashboard setting is the one that counts.**
- Before every push to `main`, confirm it: Render dashboard → `web` → Settings → Build & Deploy →
  Auto-Deploy shows **Off**. If it shows On Commit or After CI checks pass, do not push `main`.
- Status of the dashboard setting: it had not been switched yet on 2026-11-26 because the consolidation
  session could not reach Render (no browser or API access), so `main` was not pushed then. Record here
  the date it was verified Off.

### History, verified 2026-11-25 from GitHub's deployment records

- Until the switch, `web` had Auto-Deploy **On Commit** for `main` (GitHub environment `main - web`):
  every push to `origin/main` started a production deploy. There is no staging service and no
  separate deploy branch. The identity API has no Render service yet.

  | Commit | Deploy result (GitHub status) |
  | --- | --- |
  | e4380af (2026-11-23) | success — last successful production deploy |
  | 63958b0 (2026-11-26 04:36Z and 04:38Z) | failure (twice) |
  | 899241e (2026-11-26 04:54Z) | failure |

- A failed deploy leaves the previous successful deploy running (per the runbook, `/up` on e4380af
  stayed 200 after the 63958b0 failures). So production is still **e4380af**.
- The failures are the intended fail-closed startup checks: since e4380af the build no longer migrates,
  and `bin/render-start.sh` runs `billie:release:check` before Puma, which refuses any database that is
  not the approved Neon target. The Render/Neon settings in the runbook have not been applied yet.

### Consequences for Git synchronization

- With Auto-Deploy Off, pushing `main` is a Git operation only. Deploying is a separate, manual step.
- Git-sync tooling never deploys, never calls Render, and never handles production credentials.

### Production database safeguards (unchanged; never relax to get a deploy through)

- The Neon branch `development` is never a release target: it has a `development` marker, which
  `billie:release:check` refuses (`BILLIE_DB_ENV` must be production/staging/local), and development
  configuration refuses the production endpoint. A release is built, migrated and deployed exactly as before.

- The build (`bin/render-build.sh`) never touches a database: it unsets every database variable and
  compiles assets against an unreachable dummy URL.
- The start (`bin/render-start.sh`) runs the verify-only `billie:release:check` first. It refuses to boot
  unless `BILLIE_DB_ENV`/`BILLIE_DB_NAME`/`BILLIE_DB_HOST`/`BILLIE_DB_TARGET_ID` match the read-only
  `billie_release.target` marker, the URL uses `sslmode=verify-full`, and the runtime role has no
  schema or marker write privileges. It names each failed condition and never prints a value.
- Migrations are never run by the build or start. They run only through `bin/billie-release rails`
  / `bin/billie-release identity` from a trusted Mac at the exact commit, with
  `BILLIE_RELEASE_APPROVAL`, a Neon restore point first, and the owner credential withdrawn afterwards.
- Pending additive migrations before the next deploy can start: `20261123000100`, `20261124000100`,
  `20261125000100` (`user_sessions`).
- Rollback: redeploy the last release that reads the current schema. After the rollback fence is
  closed the documented fallback is commit `dbd85e7` (the former `rollback/session-safe` branch). It is
  in `main`'s history through the content-free merge `4e0e842`, so Render can deploy it by commit. Never restore the old `SECRET_KEY_BASE`.

Full settings, the marker SQL, the approved-change and rollback procedures:
[docs/audits/render-neon-release-runbook.md](../audits/render-neon-release-runbook.md).

### Deployment blockers (owner actions; none are done by agents)

1. Switch Render Auto-Deploy for `web` to **Off** (decided 2026-11-26) and verify it in the dashboard.
2. Neon, as the owner on the direct endpoint: confirm the PostgreSQL major version, create the runtime
   role, create the `billie_release.target` marker.
3. Apply the three pending migrations through `bin/billie-release rails` with approval and a restore point.
4. Set the Render environment (`BILLIE_DB_*`, verify-full runtime `DATABASE_URL`,
   `BILLIE_SECRET_KEY_BASE`) and remove the forbidden variables listed in the runbook.
5. Manual deploy, `/up` and a synthetic sign-in, then close the rollback fence (delete `SECRET_KEY_BASE`).
