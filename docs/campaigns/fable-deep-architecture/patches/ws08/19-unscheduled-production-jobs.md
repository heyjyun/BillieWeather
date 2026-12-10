# 19 Production jobs with no schedule on either runtime (PWA-016, CONFIRMED statically)

Files: `ops/local-production/agent/billie_agent/jobs.py` (`SCHEDULES`), `ops/local-production/services.d/job`. Applies
after 10–18.

After the local-first cutover the agent schedules fx, identity-retention, privacy-retention, command-retention,
insight-outcomes and receivables-sweep (and by default only lists the first three in `BILLIE_AGENT_JOB_LIST`). The Cloud
`billie-prod-learning` task (`finance:forecast_outcomes_sweep`) has no local equivalent, and `finance:budget_maintenance`
(period close, lifecycle, budget notifications) and `finance:scheduled_reviews` have no Production schedule anywhere.

Patch: adds `forecast-learning` (daily 05:29 UTC, as the Cloud trigger), `budget-maintenance` (hourly :13, it closes
periods on each person's local day; idempotent) and `scheduled-reviews` (daily 06:07) with their guarded rake commands.
Inert until the owner lists them in `BILLIE_AGENT_JOB_LIST` (owner decision in WS08.md). Before listing, run each once
under `rake billie:job:guard` on Development: the guard makes autocommit writes fail, and these tasks were not run under
it in this triage. Documentation for SCHEDULED_JOBS.md (claimed by WS09 here): add a "Local Production (agent)" table
listing every agent job name, rake task and cadence. N-CRED-2 (credits reaper every 15 min) needs a sub-hourly cadence
that `jobs.period()` does not support yet.
