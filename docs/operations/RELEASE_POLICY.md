# Production release policy: classification by database impact

Owner policy, 2026-12-01. Permanent. It applies to every Production release of the WebApp (Rails and Identity on
Cloud Run) and supersedes conflicting text in older runbooks, status documents and handoffs. Authorization
follows [AUTHORIZED_OPERATIONS.md](AUTHORIZED_OPERATIONS.md). There is no release commander role: the session
the owner instructs to release owns that release from push to verification.

## Two release classes

`ops/release.sh classify <commit>` (`ops/release_policy.py`) compares the release commit with the **base**. The
base is the newest commit whose `deploy` (or `verify-deploy`) gate passed in `~/BillieWeather-Releases/audit` with
Cloud Run Production evidence (`Cloud Run Production …`) and is an ancestor of the release; Render-era deploys and
private candidates never count as the base. Every commit in between counts, so a migration that was committed but never deployed
still makes the next release a database release.

| Class | When | Backup | Restore rehearsal | GPG unlock |
| --- | --- | --- | --- | --- |
| **database** | The diff touches a schema, migration, seed/data, grant, migration runner, database identity guard or storage configuration path (`DATABASE_PATTERNS` in `ops/release_policy.py`: `db/migrate/`, `db/schema.rb`, Identity `migrations/` and `db.py`, `ops/neon-release-provision.sql`, `ops/cloud-run/runtime-grants.sql`, `bin/billie-release`, `config/database.yml`, `config/storage.yml`, encryption and Active Storage initializers, …), or no deployed base can be found | fresh, encrypted | **fresh full restore** of that backup into a disposable PostgreSQL 18 cluster plus the exact migration procedure | yes (decryption) |
| **application** | Everything else: documentation, UI, localization, legal policy, application configuration, and code that changes no schema or stored data | fresh, encrypted | **reused**: the newest backup whose full-restore verification and real rehearsal both passed in the last **7 days** | **no** |

An application release still:

- takes a fresh encrypted backup. Encryption uses only the owner's public key, so it needs no unlock, and the
  backup is the newest rollback point.
- runs `release_db.py attest-application`. It checks the fresh backup's checksum and private permissions without
  decrypting, confirms Production still equals that backup, and confirms the release adds no Rails or Identity
  migration that Production lacks. It then writes `<backup>.rehearsal-<commit12>.json` with
  `"mode": "not-required"` and the reused evidence.
- passes the migrate gate. That gate creates a Neon restore point, confirms the database identity and refuses
  any pending migration for an application release, independently of the classifier.

If no qualifying evidence exists, the rehearse gate runs the full rehearsal automatically.
`BILLIE_RELEASE_FULL_REHEARSAL=1` forces a full rehearsal for any release. Reused evidence is never a "not
required" record: only real restore rehearsals qualify (`recovery_evidence` ignores `mode: not-required`).

Always a database release, and outside this shortcut: destructive operations (drops, renames, rewrites,
deletes), backfills and other data changes, role or grant changes, and storage-location changes. Rails data
changes ship as migrations or runner scripts in the listed paths. A one-off Production data operation is run on
its own explicit owner instruction, after a fresh backup and its rehearsal.

## Release sequence

```sh
REL=<40-hex commit on origin/main>
ops/release.sh classify  "$REL"      # database | application, with the reasons
ops/release.sh preflight "$REL"
ops/release.sh backup    "$REL"      # fresh encrypted backup (no unlock)
ops/release.sh rehearse  "$REL"      # full rehearsal (database) or attested reuse (application)
ops/release.sh migrate   "$REL"      # restore point, migrations (none for application), identity checks
ops/cloud-run/build-release.sh "$REL" <live rails image commit> <live identity image commit>   # builds changed services only
```

Rollout to the live services: `ops/cloud-run/deploy_prod.py` (through `ops/release.sh deploy` with
`BILLIE_CLOUD_RUN_SETTINGS`) refuses services whose invoker is already public. That is the state since the
Cloudflare cutover (`allUsers` behind the `billie-prod-edge` origin guard). Until that check gains a
post-cutover mode, roll out in place. This keeps every other variable, secret binding and the IAM policy:

```sh
gcloud run services update billie-prod-rails --project billieweather --region us-east5 \
  --image <digest from build-release.sh> [--update-env-vars NAME=value]   # new revision, traffic stays pinned
gcloud run services update-traffic billie-prod-rails --project billieweather --region us-east5 \
  --to-revisions <new revision>=100
```

Record the rollout in `~/BillieWeather-Releases/audit/<REL>/production-rollout.json`: revisions, rollback
revisions, images and verification. Then append a `deploy` gate line, because later classification uses it as
the base. Rollback is `update-traffic --to-revisions <previous revision>=100`. The schema is additive, so older
code runs on it. The database restore point is in the migrate report.

Public self-registration is **closed** for the private beta (owner instruction, 2026-12-05; it was open from the
2026-12-01 launch). One deploy setting, `public_registration` (`activate_prod.py settings --public-registration
closed|open`, default closed), writes `BILLIE_PUBLIC_REGISTRATION=closed` on Rails (`PublicRegistration`: the Sign Up
page shows "Public registration is temporarily closed" with a trial-request link; Devise `POST /users` and Google
sign-up are refused server-side) and `REGISTRATION_ENABLED=false` on Identity (email and Google sign-up, and the
completion of sign-ups verified before closing). Existing accounts, sign-in, password reset, administrators, addressed
team invitations and `billie:accounts:provision` are unaffected. Both variables are required approved configuration
in `ops/production-features.json`, so they are protected from silent removal and checked on the serving revisions at
acceptance. Email verification, Postmark delivery and the rate limits stay required. Keep the values when rolling out
by hand. To reopen: `--public-registration open`, and move the two `public_registration_closed*` entries to
`intentionally_off`.

Release acceptance follows the approved state (owner approval of the gate specification, 2026-12-05). The reviewed
manifest is the source of truth: `ops/production_features.py registration` prints `closed` or `open` and exits
non-zero when the configuration is missing, partial (one service only), altered, set by another feature, or listed as
both required and intentionally off; every gate that reads it then fails.

| Gate | Closed | Open |
| --- | --- | --- |
| `ops/release.sh identity` | `/v1/config` `registration_open` is exactly `false` (verification required, Postmark); then `POST /v1/registrations` answers 403 `registration_closed` (probed only after the config already reports closed) | `registration_open` exactly `true` (unchanged) |
| `ops/release.sh acceptance` | Sign Up page: `id="registration-closed"`, Private Beta badge, disabled locked Sign up button, trial `mailto:` link, Sign In link, and no `form data-register` / Identity endpoint; direct `POST /users` with a valid CSRF token answers 403 with the closed page | the existing Identity sign-up form checks (unchanged) |
| `ops/release.sh acceptance` (both) | `production_features.py check`: live Rails `BILLIE_PUBLIC_REGISTRATION=closed`, live Identity `REGISTRATION_ENABLED=false`; `ops/admin_access.py`: administrators and ordinary-user refusal; account endpoints 401 without a token | same, without the two switch entries |
| `ops/release-build.sh` (Desktop Stable) | Identity `registration_open` equals the approved state; verification and Postmark still required | `registration_open` true (unchanged) |

Tests: `ops/test_release_registration_gates.py` (real stage bodies against a stub curl), `ops/test_production_features.py`,
`test/integration/public_registration_closed_test.rb` (the same page markers and the CSRF-backed refusal on the real
page; `billie:accounts:provision` and password sign-in while closed).

## Full regression before deploy (release readiness, 2026-12-06)

Production 27a8cba8 was deployed while the requested full Rails regression was still running. To make that sequence
impossible, `ops/release.sh regression <sha>` (after `preflight`) runs `ops/release_regression.sh`: a `git archive`
export of exactly that commit with a throwaway local git repository, APFS-cloned dependencies (lockfiles must match
the commit), built assets, a fresh Rails test database and a disposable PostgreSQL 18 for Identity; suites Rails,
Identity, ops Python, client Vitest, `tsc --noEmit` and `cargo test`. Any failing, unstartable or empty suite fails
the gate; there is no allowlist. Results go to `<audit>/regression.json` plus one log per suite.

`migrate`, `deploy`, `verify-deploy` and `acceptance` refuse to run unless the latest `regression` gate for the same commit
passed **and** `regression.json` names that commit with `passed: true`. `migrate` was added on 2026-12-10: an
irreversible Production schema change must not run ahead of a passing regression either.
A failure found by the regression is fixed on `main` and the release moves to the new commit (a new regression),
never by skipping. The run takes about 35 minutes. Tests: `ops/test_release_targets.py`.

Rollback that keeps the private beta and administrators: [ROLLBACK.md](ROLLBACK.md).

## Commit-pinned release tooling (2026-12-10)

A stage never executes this checkout's scripts. `ops/release.sh <stage> <commit>` first exports `ops/` and `bin/` of
the release commit with `git archive` into a private, read-only temporary folder, compares every exported file with
the commit's blob (content, executable bit, nothing extra, nothing missing) and re-executes itself from that export.
The export checks itself again before the stage starts and after the stage body ends; a difference fails the gate
("the pinned tooling changed while … ran"). Git commands still read the real repository (history, `origin/main`,
tags), named to the exported tools in `BILLIE_RELEASE_REPO`; a tool honours that variable only when it is running
from an export (no `.git` next to it).

Consequences:

- Uncommitted edits, untracked files and a `main` that has moved on cannot change what a stage of an older commit
  does. A clean tree is no longer required and no longer relied on. To release a tooling fix, release a commit that
  contains it.
- Each line in `gates.jsonl` carries a `tooling` field: the commit, the `ops` and `bin` tree ids, and whether the
  launcher in the checkout was identical to the commit's `ops/release.sh`.
- There is no variable or flag that turns this off. `BILLIE_RELEASE_TEST_ALLOW_DIRTY_TOOLING` no longer exists.
  The offline tests commit the tooling under test into a scratch repository (`ops/release_harness.py`) and release
  that commit there.
- `BILLIE_RELEASE_AUDIT`, `BILLIE_RELEASE_BACKUPS`, `BILLIE_INSTALL_APP`, `BILLIE_INSTALL_DATA`,
  `BILLIE_INSTALL_BACKUPS` and `BILLIE_RENDER_FALLBACK_URL` redirect a stage's records or targets for those tests.
  `release.sh` honours them only in a repository without any remote, which it checks itself; in the project
  checkout it refuses to run while one is set, so a real stage cannot be pointed at a scratch audit folder that
  holds made-up gates.
- `stable-build` is the one stage that works in the checkout, because it compiles it. `ops/release-build.sh`
  requires a clean tree at the release tag before it starts, and the stage fails if `HEAD` or the tree changed by
  the time the build ends.
- A release commit older than this change cannot run from an export. For such a commit only `verify-deploy`,
  `identity`, `acceptance`, `recovery`, `stable-acceptance` and `classify` still run (from a checkout whose `ops/`
  and `bin/` are clean), and the gate records `not pinned`; every other stage refuses. `status` only reads the
  record and is never exported.

Tests: `ops/test_release_pinned.py`.

## Feature-level acceptance

Approved Production features are listed in `ops/production-features.json`. The deploy gate refuses Cloud Run
settings that lack them, and the acceptance gate refuses a release whose serving Rails revision lacks a required
flag, or whose feature routes answer 404. After an in-place rollout, run
`python3 -B ops/production_features.py check https://api.billieweather.com`. Details and the flag audit:
[PRODUCTION_FEATURE_FLAGS.md](PRODUCTION_FEATURE_FLAGS.md).

## Bundle freshness

`public/financial-overview.js`, `public/accounts-table.js`, `public/recurring-bills.js`, `public/categories.js`,
and `public/insights.js` are hand-built artifacts (`clients/universal/scripts/build-overview.mjs`), not part of
the Rails asset pipeline: nothing rebuilds them automatically when their `clients/universal` or `packages/`
source changes. A source fix can land on `main`, pass every test against source, and still ship a stale bundle
to Production, because Production serves the committed bytes directly (root cause of `8a12e2c0` and `1928c840`).

The preflight gate runs `ops/check_bundle_freshness.py <commit>` to catch this before it reaches Production: it
rebuilds every committed bundle from that commit's source in an isolated `git archive` scratch copy (never the
shared working tree another session may be editing) and fails the gate on any byte mismatch. The same check runs
in CI (`.github/workflows/_bundle_freshness.yml`) on every PR and push to `main`, so drift surfaces at merge time
rather than at release time. Fix: rebuild the flagged bundle(s) with
`node clients/universal/scripts/build-overview.mjs <path>` and commit the result.

## Concurrency

One Production release at a time. Before preflight, check `ls -t ~/BillieWeather-Releases/audit` for another
commit with recent gates, and tell the active sessions. The migrate gate refuses if Production changed since the
backup, so a concurrent migration makes the second release start again from backup.

## What stays unchanged

Production backups are always GPG-encrypted, with a manifest and 0600/0700 permissions. Production is never
restored into. Development and Production stay isolated (database marker and pinned targets). Every gate records
evidence without secrets. The Neon restore point is created by every migrate gate. Desktop Stable is built and
installed only on its own instruction, never by this pipeline. Its gates (`stable-build` → `install` →
`stable-acceptance`) are a separate chain: Web/backend `acceptance` and `recovery` need only the Production chain
through `identity` and never wait for a desktop install (owner instruction 2026-12-05; RELEASE_WORKFLOW.md).

Classification is by path: any change under `db/migrate/` makes a database release, whatever the migration does.
The statement-level allowlist in `ops/migration_safety.rb` decides only what Development applies automatically
(DEV_UPDATES.md); it never shortens a Production release.

Tests: `python3 -m unittest ops/test_release_policy.py ops/test_production_features.py ops/test_release_targets.py` (classification, evidence reuse, migrate-gate selection
and pending-migration detection, all on scratch repositories) and `pytest ops/cloud-run/test_service.py` (closed
registration default).
