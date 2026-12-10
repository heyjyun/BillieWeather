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
| `billie-prod-insight-outcomes` | `billie-prod-insight-outcomes` | `17 * * * *` | `rake billie:release:check finance:insight_outcomes_sweep` on the Rails image |

- Cloud Scheduler is not offered in us-east5. The trigger lives in us-east4 and calls the us-east5 Run API
  (`POST https://run.googleapis.com/v2/projects/billieweather/locations/us-east5/jobs/<job>:run`) with an OAuth
  token for `billie-prod-scheduler@billieweather.iam.gserviceaccount.com`. That account has no project role, only
  `roles/run.invoker` on each of these jobs individually.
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
allowlist (`lib/billie_database_target.rb`). State on 2026-12-02 00:15Z: the job runs the d963381 Rails image
(the release that added the allowlist entry). Its first run (execution `-6dfdh`) succeeded and removed nothing, because
every record is newer than its limit. The trigger is **enabled**; the first scheduled run is 2026-12-02 09:41Z.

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

## AI Insight outcome sweep (`billie-prod-insight-outcomes`)

Added 2026-12-03 by session `claude-fd7461fa-sched` (owner instruction: AI Insight 2.0 Phase 2,
behavioral/outcome feedback loop §3). Runs the existing `finance:insight_outcomes_sweep` rake task
(`lib/tasks/finance_insights.rake`, built in AI Insight 2.0 Phase 1): for every user with at least one
`Finance::Insight` card in `action_state: "action_completed"` and `outcome_state` still `pending` or
`observed`, `Finance::InsightOutcomes.sweep!` advances it conservatively — elapsed time alone only ever
reaches `observed`; `verified` requires a registered per-category verifier (none ship by default,
documented in `app/services/finance/insight_outcomes.rb`). It never deletes or rewrites financial
records, touches no table besides `finance_insights`/`finance_insight_events`, and a rerun on an
already-advanced insight is a no-op — safe exactly like the other jobs on this page.

Render the body with `python3 ops/cloud-run/insight_outcomes_job.py rails.json` (reuses
`scheduled_jobs.py`, same pattern as the command-retention job). The job name is in
`BillieDatabaseTarget`'s allowlist (`lib/billie_database_target.rb`) from the commit that adds this
section; **until a release containing it is live, the trigger stays paused** (the guard would refuse
the start) — exactly the command-retention job's own sequencing. State as of 2026-12-03: the Cloud Run
Job `billie-prod-insight-outcomes` (us-east5) and Cloud Scheduler trigger (us-east4, schedule
`17 * * * *`, `billie-prod-scheduler@...` granted `roles/run.invoker` on this job only) are both
**provisioned and the trigger is PAUSED**, rendered from the then-live `billie-prod-rails` image. After
a release containing the allowlist entry ships:

```sh
gcloud run services describe billie-prod-rails --project billieweather --region us-east5 --format=json > rails.json
python3 ops/cloud-run/insight_outcomes_job.py rails.json > insight-outcomes-job.json
curl -X PATCH -H "Authorization: Bearer $(gcloud auth print-access-token)" -H "Content-Type: application/json" \
  --data @insight-outcomes-job.json https://run.googleapis.com/v2/projects/billieweather/locations/us-east5/jobs/billie-prod-insight-outcomes
gcloud run jobs execute billie-prod-insight-outcomes --project billieweather --region us-east5 --wait   # one manual run first
gcloud scheduler jobs resume billie-prod-insight-outcomes --project billieweather --location us-east4
```

Cost: a fifth Scheduler job plus a fifth Cloud Run Job, both outside the three-job free tier (about
USD 0.10/month combined, same order as the command-retention job); inside the project budget.

### Development / local Mac: the learning loop runs even with Dev.app closed

Cloud Scheduler is Production-only infrastructure; Development has no equivalent always-on compute, so
this uses a per-user launchd LaunchAgent instead, the same pattern as
`ops/install-recovery-agent.sh`/`com.billieweather.agent-recover`: `ops/install-insight-outcomes-agent.sh`
installs `com.billieweather.insight-outcomes`, which runs `ops/insight-outcomes-sweep.sh` hourly
(`StartInterval 3600`, `RunAtLoad true`) against whatever Development runtime `ops/dev-update.sh` has
currently deployed (`~/.billieweather-dev/dev-update/runtime/current`), independent of whether
`BillieWeather Dev.app` itself is open.

Unlike the recovery agent's template, this one does **not** point `launchd` at a script under the live
`~/Documents/...` checkout — confirmed empirically on this Mac that launchd cannot read/execute files
there (`Operation not permitted`, matching the reason `ops/dev-update.sh`'s own agent keeps a copy of
itself outside `~/Documents` — see that script's comments). `ops/install-insight-outcomes-agent.sh`
copies `ops/insight-outcomes-sweep.sh` to `~/.billieweather-dev/dev-update/bin/insight-outcomes-sweep.sh`
and points the LaunchAgent there instead; re-run the installer after editing the source script to
refresh that copy. It also does not gate on `~/.billieweather-dev/role == devbox` (unlike the recovery
agent) — that flag is specific to agent-session recovery and was unset on this already-fully-functional
Development Mac, so gating on it would have refused installation on the very machine that needs it.
Installed and verified 2026-12-03: `launchctl list` shows `com.billieweather.insight-outcomes` exiting
0, and `~/.billieweather-dev/logs/insight-outcomes.log` shows a real completed sweep run.

## Receivables Intelligence daily sweep (`finance:receivables_sweep`)

Built 2026-12-03 by session `claude-1c18f921` (Receivables Intelligence 2.0): `ops/cloud-run/receivables_sweep_job.py`
renders the Cloud Run v2 Job body for `rake billie:release:check finance:receivables_sweep`, which persists each open
invoice's daily prediction snapshot, suggests payment-match candidates and marks missed payment promises
(`docs/architecture/receivables-risk.md`). Every step the task calls is idempotent (`find_or_create`/`find_by` guarded
by a real unique DB index, with a `rescue ActiveRecord::RecordNotUnique` fallback — `app/services/finance/receivables/
snapshotter.rb`, `app/services/finance/receivables/reconciler.rb`), so a rerun on an already-swept day touches the same
rows instead of creating duplicates. No-ops (`{"status": "disabled"}`) while `Finance::Receivables.enabled?` is false.

**Production**: unlike the jobs above, the Cloud Run Job and Cloud Scheduler trigger have **not been provisioned** —
only the renderer script and its test exist. Provisioning Production Cloud Run/Scheduler resources is outside
Development-session scope; whoever owns the next Production release can provision it the same way `billie-prod-insight-outcomes`
was (render from the live `billie-prod-rails` service, PATCH the Job, run once, then create+resume the Scheduler trigger —
see that section above for the exact command shape, target job name `billie-prod-receivables-sweep`, suggested schedule
`23 5 * * *`/UTC daily per the script's own docstring).

### Development / local Mac

Session `claude-fc42ea16-receivables` installed and verified this on 2026-12-04, same launchd pattern as
`billie-prod-insight-outcomes` above: `ops/install-receivables-sweep-agent.sh` installs
`com.billieweather.receivables-sweep` (`ops/launchd/com.billieweather.receivables-sweep.plist.template`), which runs
`ops/receivables-sweep.sh` daily (`StartInterval 86400`, `RunAtLoad true`) against whatever Development runtime
`ops/dev-update.sh` has currently deployed, independent of `BillieWeather Dev.app` being open. The installer copies the
sweep script to `~/.billieweather-dev/dev-update/bin/receivables-sweep.sh` outside `~/Documents` for the same launchd
read-permission reason as the insight-outcomes agent; re-run the installer after editing the source script.

Verified 2026-12-04: `launchctl list` shows `com.billieweather.receivables-sweep` exiting 0 at install
(`RunAtLoad`) and again on a manual re-run; `~/.billieweather-dev/logs/receivables-sweep.log` shows two consecutive
real completed sweeps against the then-deployed runtime (`{"snapshots_touched":1,"match_candidates_touched":0,
"promises_marked_missed":0}` both times — the second run touched the same existing snapshot row rather than creating
a duplicate, confirming idempotency in practice, not just in code).

## Cash Flow Forecast learning sweep (`billie-prod-learning`)

Built 2026-12-04 by session `claude-fc42ea16` (Cash Flow Forecast 2.0, Release Agent continuation):
`ops/cloud-run/forecast_learning_job.py` renders the Cloud Run v2 Job body for
`rake billie:release:check finance:forecast_outcomes_sweep`, which reconciles every due
`Finance::ForecastSnapshot` into a `Finance::ForecastOutcome` (Data Loop C) and, through
`Finance::ForecastReconciliation.run`, re-evaluates `Finance::ForecastPatterns` for every user it just
touched (Data Loop D/E) — the mechanism that keeps learned-bias knowledge advancing while the owner's
Mac is offline (`docs/architecture/cash-flow-forecast-2.md`). Idempotent: an already-verified outcome is
left alone, and `Finance::ForecastPatterns.promote!` re-evaluates from current evidence rather than
accumulating anything on a rerun.

This job deliberately **reuses** the pre-existing `billie-prod-learning` / `billie-dev-learning`
allowlist slot in `lib/billie_database_target.rb` (added 2026-11-30, "Admit environment-pinned cloud
learning workers at startup", left unused until now) instead of adding a new allowlist entry — the first
Cloud Run learning worker to actually occupy that generic slot. The Cloud Run Job resource must therefore
be named exactly `billie-prod-learning`, not `billie-prod-forecast-learning` or anything else, for
`CLOUD_RUN_JOB` to match. `lib/billie_database_target.rb` also gained
`"billie-prod-receivables-sweep" => "production"` in this same change, so both the Receivables sweep and
this job are release-gated together; see `test/lib/billie_database_target_test.rb` for the guard tests
on both.

**Production**: like the Receivables sweep, the Cloud Run Job and Cloud Scheduler trigger have **not
been provisioned** — only the renderer script and its allowlist entry exist so far, because the
allowlist change itself is not live in Production until the next release ships (same sequencing as
`billie-prod-insight-outcomes` and `billie-prod-receivables-sweep` before it). Once a release containing
this commit is live:

```sh
gcloud run services describe billie-prod-rails --project billieweather --region us-east5 --format=json > rails.json
python3 ops/cloud-run/forecast_learning_job.py rails.json > forecast-learning-job.json
curl -X PATCH -H "Authorization: Bearer $(gcloud auth print-access-token)" -H "Content-Type: application/json" \
  --data @forecast-learning-job.json https://run.googleapis.com/v2/projects/billieweather/locations/us-east5/jobs/billie-prod-learning
gcloud run jobs execute billie-prod-learning --project billieweather --region us-east5 --wait   # one manual run first
gcloud scheduler jobs create http billie-prod-learning --project billieweather --location us-east4 \
  --schedule "29 5 * * *" --uri "https://us-east5-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/billieweather/jobs/billie-prod-learning:run" \
  --http-method POST --oauth-service-account-email billie-prod-scheduler@billieweather.iam.gserviceaccount.com
# grant roles/run.invoker on this job only to billie-prod-scheduler@..., same as the other jobs on this page
```

Schedule `29 5 * * *` UTC daily (6 minutes after `billie-prod-receivables-sweep`'s `23 5 * * *`, so the
two daily learning sweeps don't contend for the same advisory-lock-free tables at the same second).

### Development / local Mac

Installed and verified 2026-12-04 by `claude-fc42ea16`, same launchd pattern as the Receivables sweep
agent: `ops/install-forecast-learning-agent.sh` installs `com.billieweather.forecast-learning`
(`ops/launchd/com.billieweather.forecast-learning.plist.template`), which runs
`ops/forecast-learning-sweep.sh` against whatever Development runtime `ops/dev-update.sh` has currently
deployed, independent of `BillieWeather Dev.app` being open. The installer copies the sweep script to
`~/.billieweather-dev/dev-update/bin/forecast-learning-sweep.sh` outside `~/Documents` for the same
launchd read-permission reason as the other agents on this page.

Verified 2026-12-04: `launchctl list com.billieweather.forecast-learning` shows `LastExitStatus = 0`, and
`~/.billieweather-dev/logs/forecast-learning-sweep.log` shows a real completed sweep
(`{"snapshots_reconciled":0}` — zero because no forecast snapshot was due for reconciliation yet on this
run, not because the task failed).

## Billie Credits maintenance (PREPARED, NOT SCHEDULED)

Added 2026-12-10 by session `claude-b2962c5e-ws09` (Fable deep architecture campaign, WS09). **No job, trigger or
allowlist entry exists, and none may be created while Billie Credits is off in Production**
(`BILLIE_FEATURE_BILLIE_CREDITS` unset; see docs/operations/PRODUCTION_FEATURE_FLAGS.md). With the flag off the task
prints `{"status":"disabled"}` and touches nothing, so scheduling it early would only add a no-op job.

What it does (`BillieCredits::Maintenance`, `rake billie:credits:maintenance`, also `BillieCredits::MaintenanceJob`):
expires credit holds past their expiry, expires grants past their expiry (inert while the ledger policy disables
expiry), and reconciles every wallet against its ledger. It is idempotent, prints counts and public ids only, and
exits 1 when a hold could not be closed or reconciliation is not clean. Semantics:
docs/architecture/billie-credits-api.md §Durable accounting semantics.

Why it must run once credits are on: a hold whose task died keeps its units reserved until this job releases them
(default hold lifetime 15 minutes), and reconciliation reports a hold more than one hour overdue as a violation.

Prepared step, to carry out in the same owner-authorized operation that turns the flag on:

1. Add the job name `billie-prod-credits-maintenance` to the Cloud Run job allowlist in `lib/billie_database_target.rb`
   (same change as the privacy-retention entry) and release that commit.
2. Create the Cloud Run job from the released Rails image with the command
   `bin/rails billie:release:check billie:credits:maintenance`, the `billie_rails_runtime` role and secret, and
   `BILLIE_FEATURE_BILLIE_CREDITS=1`, copying the configuration of `billie-prod-privacy-retention`.
3. Create a Cloud Scheduler trigger every 15 minutes, invoked by `billie-prod-scheduler@…` with `roles/run.invoker` on
   this job only.
4. Run it once by hand and confirm `"status":"ok"` and `"reconciliation":{"ok":true}` before enabling the trigger.
5. Add the job to "Re-pointing after a release" below.

On local Production (the Mac mini) the equivalent is a launchd timer that runs the same rake task under the write
lease; that tooling belongs to the migration lead and is not prepared here.

## Four maintenance tasks awaiting activation (CX-C10)

The entries below describe the application entry points on local main. Choose the active Production runtime, approved release and timer with the migration lead (CX-E07). On the local writer, use the migration lead's lease-enforced job runner. On Cloud Run, follow the pinned-image, runtime-role and trigger procedure in the credits section. Configure a single active trigger per task and check the job result before enabling its timer. Pause the trigger if the writer lease or expected database identity cannot be established.

| Task | Entry point after release check | Proposed UTC cadence and acceptance |
| --- | --- | --- |
| Business journal | `finance:accounting:sweep AUDIT=20` | Hourly at minute 29. Compare `finance:accounting:status` before and after. Check the waiting and failing marker counts, audited books and any drift. Missing FX evidence can leave a book waiting. |
| Credit holds and grant expiry | `billie:credits:maintenance` | Every 15 minutes when credits are enabled. Use the reconciliation and partial-run checks above. Both expiry operations share this invocation. |
| Budget periods | `finance:budget_maintenance` | Once daily. Confirm the budget-close policy (D5), then check counts for transitions, restatements, closed periods, notifications and failures. Each owner uses their finance-local date. Retry a partial run after the cause is corrected. |
| Forecast snapshot retention | `finance:forecast_snapshots:prune` | Once daily in report mode. Record eligible count and zero deletions. The default is 400 days and a 50,000-row per-run limit. Enabling deletion requires separate approval of retention and `APPLY=1`. Check eligible and deleted counts after each run. |

A paused timer stops future invocations. It cannot undo previously posted journal entries, credit events, period-close revisions or snapshot deletions. Retain the first run's counts and released commit alongside the scheduler record. The forecast learning sweep described above reconciles outcomes and has a different entry point.

### Local verification of the maintenance entry points

On a clean archive of `9c079b70`, all four rake commands ran against a disposable local PostgreSQL database. The journal status and sweep reported no waiting, failing or drifting books. Credits maintenance returned `ok` and reconciled the empty wallet set. Budget maintenance reported zero failures. Forecast pruning reported `applied: false` and zero deletions with the default arguments. An additional 28 tests with 213 assertions covered synthetic journal, credit, budget and forecast records. This check used local task invocations. Production activation remains with CX-E07 and the relevant owner decisions.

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
