# Scheduled Production jobs

Created 2026-12-01 by session `claude-1331b982` (owner instruction: fix Production exchange rates and the account
deletion lifecycle). Cloud Run services run with request-based CPU and minimum zero instances, so nothing may run
in the background of a web process (the Puma FX thread is skipped when `K_SERVICE` is set). Periodic work runs as
Cloud Run Jobs, started by Cloud Scheduler.

| Job (us-east5) | Scheduler trigger (us-east4) | Schedule (UTC) | Runs |
| --- | --- | --- | --- |
| `billie-prod-fx` | `billie-prod-fx` | `7 * * * *` | `rake billie:release:check finance:fx_sync_batch` on the Rails image |
| `billie-prod-identity-retention` | `billie-prod-identity-retention` | `23 * * * *` | `python -m identity_api.maintenance --apply` on the Identity image |
| `billie-prod-privacy-retention` | `billie-prod-privacy-retention` | `41 9 * * *` (daily) | `rake billie:release:check billie:privacy:cleanup` on the Rails image |
| `billie-prod-command-retention` | `billie-prod-command-retention` | `41 4 * * *` (daily) | `rake billie:release:check billie:command:retention` on the Rails image |

- Cloud Scheduler is not offered in us-east5. The trigger lives in us-east4 and calls the us-east5 Run API
  (`POST https://run.googleapis.com/v2/projects/billieweather/locations/us-east5/jobs/<job>:run`) with an OAuth
  token for `billie-prod-scheduler@billieweather.iam.gserviceaccount.com`. That account has no project role, only
  `roles/run.invoker` on these three jobs.
- Retries: the trigger retries a failed start twice (60 s backoff); the task retries once. Each job is idempotent.
- Cost: Cloud Scheduler's free tier covers three jobs per billing account; each execution is under a minute of
  1 vCPU. Inside the project budget (USD 50 alert).

## Exchange rates (`billie-prod-fx`)

`Finance::Fx::Synchronizer` (docs/architecture/global-currency-fx.md) fetches the free Frankfurter API with the
European Central Bank's daily reference file as fallback. No key, no paid service. Per run it takes a PostgreSQL
advisory lock (concurrent runs return `busy`), honours the stored `retry_after` (one hour after a success,
exponential 2 min to 1 h after failures), rejects batches outside the 7-day window, older than the stored one, or
moving more than ±50 % against it, then backfills up to 7 transaction dates that have no archived sheet.
Health is stored in `finance_fx_sync_states` (`latest` and one row per historical date: `succeeded_at`,
`retry_after`, `failures`, provider errors). A run where every provider fails exits non-zero, so the execution
shows as failed in Cloud Run.

Missing or stale rates never become 1:1. `Finance::Fx::Valuation` returns `missing_rate` (the amount is shown as
not counted and totals are marked incomplete) and flags a reference older than three days as `stale`.

Freshness check (read-only):

```sql
SELECT id, details->>'succeeded_at', details->>'retry_after', details->>'failures' FROM finance_fx_sync_states ORDER BY id;
SELECT effective_on, payload->>'provider', synchronized_at FROM finance_fx_snapshots ORDER BY synchronized_at DESC LIMIT 3;
```

## Identity retention (`billie-prod-identity-retention`)

`identity_api.registration.purge_registrations` erases password hashes of expired registrations, deletes
registrations 7 days after their link expired and Google flows a day after expiry, and deletes every Identity
record (`email_verifications`, confirmed `pending_registrations`, `oauth_flows`) whose `user_id` no longer exists
in `public.users`. It keys on the id only (ids are never reused), so it cannot touch another person's records, and
running it twice deletes nothing the second time. It runs as the restricted `billie_identity_runtime` role, which
is the only role with write access to the `identity` schema; Rails cannot write there by design.

Account deletion lifecycle, end to end:

1. `AccountDeletion` (Rails, one transaction): confirmation and password check, refuses shared teams, deletes
   finance data, revokes OAuth access tokens and grants, removes one-member teams, destroys the user (sessions
   cascade, so every signed-in device and app session ends). On any error nothing is deleted.
2. It logs `account_deletion completed user_id=<id>` (no email) to Cloud Logging, the audit trail.
3. Within the hour, Identity retention deletes that id's Identity records and prints the number of rows deleted.

## Privacy retention (`billie-prod-privacy-retention`)

Added 2026-12-01 by session `claude-594f9375` (owner instruction: enforce the five-year sign-in retention).
`PrivacyRetention` (`app/services/privacy_retention.rb`) runs `LoginEvents::Retention` first: it deletes login
events and Login History access-audit rows older than `BILLIE_LOGIN_HISTORY_RETENTION_YEARS` (default 5), and clears
sign-in IPs older than `BILLIE_LOGIN_IP_RETENTION_YEARS` (default 5) in login events and `users.current/last_sign_in_ip`.
Then it removes per-request AI metadata (`ai_usage_events`) older than 90 days. It never deletes accounts, sessions,
transactions or other financial records, and running it twice removes nothing the second time. It prints only counts.
It runs as `billie_rails_runtime` (the service's own role and secret), after `billie:release:check` confirms the
Production database identity. Daily is enough for a period counted in years.

`BillieDatabaseTarget.release_url!` lets only listed Cloud Run job names reach a database, so the job name is in its
allowlist (`lib/billie_database_target.rb`). State on 2026-12-01 22:10Z: the job and its trigger exist, and the
`billie-prod-scheduler` invoker binding is in place. A forced run on image 1b37728 was refused by that guard (the
allowlist entry is in 569284e's follow-up commit), so the trigger is **paused** until a release containing the entry
is live. After that rollout: re-render the job body from the live service and PATCH it, run it once, then
`gcloud scheduler jobs resume billie-prod-privacy-retention --project billieweather --location us-east4`.

## Billie Command retention (`billie-prod-command-retention`)

Added 2026-12-02 by session `claude-3387de7f` (owner instruction: implement and schedule the daily Billie Command
retention job). `BillieCommand::Observability::Retention` touches only `billie_command_*` tables: raw command text
erased at `raw_expires_at` (at most 30 days), execution plans/previews/undo data scrubbed after 30 days, request
rows deleted after 180 days, expired personal learning samples and shadow results deleted. It never touches
financial records, login history (five-year policy above), AI usage metadata or audit records. It takes an advisory
lock (a concurrent run is recorded as `skipped`), processes each person in their own transaction, records a
`billie_command_retention_runs` row (status, counts, failures; no content) and exits non-zero on a partial or failed
run; a rerun finishes the work. Render the body with `python3 ops/cloud-run/command_retention_job.py rails.json`
(reuses `scheduled_jobs.py`). The job name is in `BillieDatabaseTarget`'s allowlist from the commit that adds this
section; until a release containing it is live the trigger stays **paused** (the guard would refuse the start). After
that rollout: re-render, PATCH, run once, then
`gcloud scheduler jobs resume billie-prod-command-retention --project billieweather --location us-east4`.
Cost: a fourth Scheduler job is outside the free tier of three (about USD 0.10 a month), inside the project budget.

## Re-pointing after a release

Jobs run a pinned image digest. After a Rails or Identity rollout, re-render from the live service and update:

```sh
gcloud run services describe billie-prod-rails --project billieweather --region us-east5 --format=json > rails.json
python3 ops/cloud-run/scheduled_jobs.py rails.json fx > fx-job.json
curl -X PATCH -H "Authorization: Bearer $(gcloud auth print-access-token)" -H "Content-Type: application/json" \
  --data @fx-job.json https://run.googleapis.com/v2/projects/billieweather/locations/us-east5/jobs/billie-prod-fx
# same with privacy-retention (billie-prod-privacy-retention), and billie-prod-identity with identity-retention
```

The body copies the service's environment, numbered secret versions, secret volumes and service account, and leaves
out the uploads bucket. Tests: `pytest ops/cloud-run/test_scheduled_jobs.py ops/cloud-run/test_rails_image.py`.

Manual run: `gcloud run jobs execute <job> --project billieweather --region us-east5 --wait`.
Pause: `gcloud scheduler jobs pause <job> --project billieweather --location us-east4`.
