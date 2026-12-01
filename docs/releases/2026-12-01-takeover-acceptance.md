# Independent takeover: exchange rates, account deletion lifecycle, first-login navigation

Session `claude-1331b982` (billieweather-af), 2026-12-01, on the owner's takeover instruction (all eight phases
authorized, including Production deploys). Evidence comes from this session's own read-only Production queries,
Cloud Run request logs, the live image manifest and local session transcripts. The previous acceptance report
was used as a starting point only.

Legend: IMPLEMENTED · TESTED · DEPLOYED · LIVE VERIFIED · BLOCKED.

## 1. Recovered state (verified, 2026-12-01 09:30Z)

| Item | Reported | Verified |
| --- | --- | --- |
| Rails revision | billie-prod-rails-00010-zl8, 100 % | same, image `rails@sha256:7aa9d1c4…`, `minScale 0`, `cpu-throttling true` |
| Identity revision | — | billie-prod-identity-00008-q9t, 100 % |
| Deployed commit | 6827e6c | 6827e6c (audit `deploy` gate 09:19:53Z, `production-rollout.json`) |
| Rails migration | 20261201120000 | 20261201120000 (database marker `production|billieweather-production-sparkling-sun-34139417`) |
| CSS fix ce6e85b | included | included (ancestor of 6827e6c) |
| `finance_fx_snapshots` | 0 | 0 rows, and 0 rows in `finance_fx_sync_states`: no sync was ever attempted |
| Cloud Scheduler | — | API disabled; no scheduled job of any kind |

Main had moved on from 6827e6c with other sessions' commits during this work. Six to seven sessions were active,
with live file claims. This session claimed only its own files and released nothing it did not own.

## 2. Root causes

**Exchange rates never synchronized in Production (two independent causes).**

1. *No trigger.* `config/puma.rb` runs the FX loop only when `K_SERVICE` is unset, because Cloud Run services
   throttle CPU outside requests and scale to zero. The replacement Cloud Run Job (`fx_job.py`) was designed but
   never created after the cutover from Render ("No recurring job is scheduled", `ops/cloud-run/README.md`).
2. *No HTTP client in the image.* `Finance::Fx::Providers::Http` shells out to `curl`. The live Rails image's
   build history shows that the runtime stage installs only `ca-certificates libpq5 libvips42`, and the Ruby base
   image purges its build dependencies. Any sync, including the Settings "Refresh" button, would have failed with
   `transport_unavailable`.

The conversion logic itself was correct: with no rate, values are marked not counted and never converted 1:1.

**Identity records outlived deleted accounts.** Rails and Identity share one database but have strictly separated
roles: `billie_rails_runtime` has no access to the `identity` schema. Identity already implements an id-keyed
purge of records whose `users` row is gone (`purge_registrations`, tested), but it only ran from a manual command
(`python -m identity_api.maintenance --apply`) that nothing scheduled. Separately, Rails deletion left the user's
Doorkeeper OAuth tokens and grants behind: they reference the owner by id without a foreign key.

**First-login URL.** This was not a product defect; section 6 has the evidence.

## 3. Changes (commit 246d66c)

| Change | State |
| --- | --- |
| `ops/cloud-run/rails.Dockerfile`: `curl` in the runtime stage; regression test `ops/cloud-run/test_rails_image.py` | IMPLEMENTED, TESTED, DEPLOYED (rails-00015-2z9), LIVE VERIFIED |
| `ops/cloud-run/scheduled_jobs.py` + tests: renders a Cloud Run v2 Job from the live service (same env, pinned secret versions, secret volumes, service account; no uploads bucket) | IMPLEMENTED, TESTED |
| `AccountDeletion`: revokes OAuth access tokens and grants in the same transaction; audit log `account_deletion completed user_id=N` (no email); `test/services/account_deletion_test.rb` (revocation, other users untouched, full rollback on failure, no email in logs, refused deletion changes nothing) | IMPLEMENTED, TESTED, DEPLOYED, LIVE VERIFIED (section 8) |
| Cloud Scheduler enabled; `billie-prod-scheduler` service account (no project role; `run.invoker` on the two jobs only) | DEPLOYED |
| Job `billie-prod-identity-retention` + trigger `23 * * * *` UTC (us-east4 → us-east5) | DEPLOYED, LIVE VERIFIED (manual and scheduler-started executions exit 0) |
| Job `billie-prod-fx` + trigger `7 * * * *` UTC (us-east4 → us-east5) | DEPLOYED, LIVE VERIFIED (section 5) |
| Runbook `docs/operations/SCHEDULED_JOBS.md`; README FX paragraph corrected | IMPLEMENTED |

Design choices: the existing providers (free Frankfurter, ECB fallback), validation, backoff and advisory lock were
kept, with no new dependency or paid service. Identity cleanup stays in Identity, the only role allowed to write
there. A Rails grant on `identity.*` would weaken the role separation and make this a database-class release.
Removal is eventual, within one hour, and idempotent; the purge keys on never-reused ids, so it cannot reach
another person's records.

## 4. The account that disappeared (Phase 4): resolved

Production user **id 14** was the temporary acceptance account of session `claude-b9a93405`. That session was
running the owner-instructed opening of public email registration (script `live.mjs`: "One temporary account at
Postmark's blackhole address").

| Time (UTC) | Evidence (Cloud Run request log, Production) |
| --- | --- |
| 08:42:40 | `POST id…/v1/registrations` 202 |
| 08:42:48 | `POST /v1/registrations/verify` 201: the only account created between user 13 (08:09) and user 15 (08:57) |
| 08:42:49 – 08:43:48 | sign-in, password reset requested and completed, sign-in |
| 08:43:51 | `POST /users` 303 = Devise `DELETE /users`, `RegistrationsController#destroy` |
| 08:43:57 | `POST /users/sign_in` 422: the account no longer exists |
| 08:44:27 | transcript: "PASS temporary account deleted through account deletion" |
| 08:45:00 | transcript: the session deleted the leftover `email_verifications` (1) and `pending_registrations` (2) rows and re-counted 2 users, matching its 08:40 baseline |

Exactly three self-service deletions occurred in the window: 08:43:51 (id 14), and 09:23:09 and 09:23:20 (ids 17
and 18, the Fixed Assets acceptance accounts). The previous report's "08:45–08:49Z" creation time did not match
the database. The deletion was an authorized temporary test-account deletion. No other account was affected.

## 5. Exchange-rate synchronization and multi-currency acceptance

Job `billie-prod-fx` was rendered with `ops/cloud-run/scheduled_jobs.py` from the live `billie-prod-rails` service
(image `rails@sha256:836e3517…`), so it uses the same environment and pinned secret versions. `billie-prod-scheduler`
holds `run.invoker` on it only. The first manual execution, `billie-prod-fx-6hzk5` (21:33Z), exited 0 after
`billie:release:check` passed.

| Check (read-only Production query, 21:35Z) | Result |
| --- | --- |
| `finance_fx_snapshots` | 8 rows, 2026-11-24 … 2026-12-01, provider Frankfurter, base USD |
| `finance_fx_sync_states` `latest` | `succeeded_at` 21:34:04Z, `retry_after` 22:34:04Z (one hour), `failures` 0 |
| history rows 2026-11-24 … 2026-11-30 | each succeeded, `failures` 0 |
| 2026-12-01 rates | EUR 0.91679, JPY 159.79 per USD |

Multi-currency acceptance, one temporary account at Postmark's blackhole address, through the real web UI. Data:
USD checking 1,000; EUR savings 2,000; JPY cash 50,000; EUR mortgage owing 200,000; EUR fixed asset "FX test house"
(value 300,000, purchase 250,000), with the mortgage linked to it. Expected values were computed independently
from the snapshot above.

| Base | Page | Shown | Expected |
| --- | --- | --- | --- |
| USD | Accounts / FX position | assets 3,494.44 · liabilities 218,152.47 · net −214,658.03 | 1,000 + 2,181.52 + 312.91; 200,000 / 0.91679 = 218,152.47 |
| USD | Fixed Assets | value 327,228.70 · cost 272,690.58 · liabilities 218,152.47 · equity 109,076.23 | 300,000 / 0.91679 = 327,228.70; 250,000 / 0.91679 = 272,690.58 |
| USD | Overview | net worth incl. fixed assets 112,570.67, "loans … are not subtracted again" | −214,658.03 + 327,228.70: the mortgage is counted once |
| EUR | FX position | assets 3,203.66 · liabilities 200,000.00 · net −196,796.34 | 916.79 + 2,000 + 286.87 |
| JPY | FX position | assets 558,376 · liabilities 34,858,583 · net −34,300,207 | 159,790 + 348,586 + 50,000 |
| JPY | Fixed Assets | value 52,287,874 | 300,000 / 0.91679 × 159.79 |

Every figure matched to the cent (yen: to the unit). Each account keeps its own currency, and converted amounts
carry "≈" and "Rates as of Dec 1". The Overview's top "Net worth" card is scoped to one currency by design: it
lists accounts held in the selected currency (USD: 1,000.00) and has a currency switch; the converted totals are
on Accounts, FX position and the Overview's Fixed Assets card (section 9).

Status: DEPLOYED, LIVE VERIFIED.

## 6. First-login navigation

Previous observation (session 9c28c228, 09:00:38Z): the account-settings content appeared while `page.url()` was
`/users/sign_in`. Production logs for that moment show `POST /users/sign_in` 200 (JSON destination). The browser
then fetched `GET /app/settings/account` with referer `/users/sign_in`, so the document was navigated. That
harness read `page.url()` after a fixed 1.5 s. The POST took 1.2 s and the settings render 0.76 s, so the URL had
not yet committed. `innerText()` auto-waits and read the new document.

Real-browser checks (headless Chrome, URL sampled every 100 ms):

- Development, 6827e6c code path: `/users/sign_in` until 3842 ms, then `/app` together with the new content;
  sign-in form gone from the DOM; refresh stays on `/app`; Back skips the replaced sign-in entry; a signed-in
  visit to `/users/sign_in` redirects to `/app`.
- Production, rails-00015-2z9, fresh account (21:36Z):
  - First login straight from registration: `[[108,"/users/sign_up"],[4865,"/app"]]`, landing on the "Financial
    Overview" heading, with no sign-in or sign-up form left in the DOM.
  - Password login: `[[101,"/users/sign_in"],[1957,"/app"]]`, landing on Overview.
  - Refresh → `/app`; Back → `/`; Forward → `/app`; visiting `/users/sign_in` while signed in → `/app`.
  - The address and the content never disagreed at any 100 ms sample.
  - Google OAuth was not driven end to end, because it needs a real Google account. Its callback is a server 303
    chain, so a URL mismatch is impossible.

All sign-in paths end in a real document navigation: the password form (`location.replace(destination)`),
sign-up auto sign-in (native `form.submit()` and a 303), Google (`/users/auth/google_oauth2/callback` 303 →
region step → 303). No code change was needed.

## 7. Automated tests

| Suite | Result |
| --- | --- |
| Rails full suite, `git archive` 6827e6c + this change, disposable PostgreSQL 18 | 1404 tests, 0 failures, 0 errors, 2 skips (pre-existing) |
| Deletion tests (new + `privacy_data_deletion_test.rb`) | 15 tests, 0 failures |
| `ops/cloud-run`: `test_scheduled_jobs.py`, `test_rails_image.py`, `test_service.py` | 18 passed |
| Identity purge tests (`test_registration.py`, existing) | part of the release session's Identity suite |

## 8. Release and live verification

Release: commit 246d66c (application class, no migration) went live inside 1b37728, deployed by session
billieweather-58. The live revisions were checked with `gcloud` by billieweather-cb, billieweather-2e
and this session:

| Service | Revision (100 %) | Image |
| --- | --- | --- |
| billie-prod-rails | billie-prod-rails-00015-2z9 (rollback 00014-dn8) | `rails@sha256:836e351773de4c8906a3a6f68891ea2ada7ab68dcc3f1756eee99d65dec76166` |
| billie-prod-identity | billie-prod-identity-00010-nvv | `identity@sha256:276dba79a69a4128add401f848b9df7c9dad8aae6525c7cf9ff046ad66d92227` |

`git merge-base --is-ancestor 246d66c 1b37728` holds, and the released Dockerfile installs `curl`. This session
built and deployed no service revision. After the rollout it created `billie-prod-fx` and re-pointed
`billie-prod-identity-retention` to the new Identity digest (v2 `PATCH`); both run the live images.

Account deletion lifecycle, live (temporary user id 34):

| Step | Evidence |
| --- | --- |
| Settings → Delete account | `POST /users` (Devise destroy) 303 at 21:39:43Z |
| Audit line | Cloud Logging 21:39:46Z `account_deletion completed user_id=34` (no email) |
| Sign-in afterwards | refused: "Incorrect email or password" |
| Rails leftovers | 0 users, 0 orphan bank accounts, fixed assets, OAuth tokens and grants |
| Identity before retention | 1 `pending_registrations` + 1 `email_verifications` (expected: Rails cannot write there) |
| Retention job `…-lnqlg` (manual) | exit 0, "Identity retention applied. Deleted rows: 2" |
| Identity after | 0 rows for the address; 0 orphan email verifications, OAuth flows |

The scheduled retention executions ran every hour from 16:23Z to 21:23Z and all succeeded. The trigger was paused
04:12–07:52 local time on the owner's instruction and then resumed.

Other users' data: read-only inventories were taken before (`baseline-pre-acceptance`) and after the run.
- Every other difference belongs to other sessions working in Production at the same time:
  - synthetic users 30–32 and 35 (`studio.billieweather.invalid`, `example.invalid`, `billieweather.test`) and their
    default categories, statements and transactions;
  - login-history pruning in 1b37728;
  - AI usage events.
- User 33 (`example.invalid`, created 21:33:19Z next to 31 and 32) was removed during the window by that other
  tooling, not through self-service deletion; the only `POST /users` in the window is id 34's.
- This session deleted only its own account.

Cleanup: the temporary account is gone from Rails and Identity. The local email, password, cookie state and
asset-id files were deleted. The Postmark token was piped from Secret Manager to the script's stdin and never
written or printed. Desktop Stable (`/Applications/BillieWeather.app`, modified 2026-11-28) was untouched.

Scheduler state at the end: `billie-prod-fx` `7 * * * *` ENABLED, `billie-prod-identity-retention` `23 * * * *`
ENABLED (us-east4).

## 9. Remaining limitations

- **Jobs pin an image digest.** After each Rails or Identity rollout the releaser must re-render and `PATCH` both
  jobs (`docs/operations/SCHEDULED_JOBS.md`, "Re-pointing after a release"). Otherwise they keep running the old
  image. That is safe, but the jobs drift from the service. Adding this step to `ops/release.sh` would remove the
  manual work.
- **Removal of Identity records is eventual** (at most one hour). This is by design: role separation forbids
  Rails from writing to `identity.*`.
- **Overview "Net worth" card** is per currency and does not convert, while the Fixed Assets card on the same page
  shows converted totals. Both are correct but easy to misread; this is a product decision, not an FX defect, and
  it is unchanged here.
- **The FX job prints harmless boot warnings** (Active Storage service, image_processing). The job never touches
  files: the uploads bucket is deliberately not mounted.
- **Google sign-in was verified only up to its redirect chain**, not with a real Google account (see section 6).
