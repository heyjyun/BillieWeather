"""Render the Cloud Run v2 Job body for the daily Cash Flow Forecast 2.0 reconciliation + learning
sweep task (Production).

Same rules as ops/cloud-run/scheduled_jobs.py (which this reuses without modifying): the job is derived from the
LIVE Rails service, so it runs on the same environment variables, numbered secret versions and service account,
and can never point at another database.

    gcloud run services describe billie-prod-rails --region us-east5 --format=json > rails.json
    python3 ops/cloud-run/forecast_learning_job.py rails.json [--image <rails image@sha256:...>] > forecast-learning-job.json

Runs `rake billie:release:check finance:forecast_outcomes_sweep`: reconciles every due
Finance::ForecastSnapshot into a Finance::ForecastOutcome (Data Loop C) and, through
Finance::ForecastReconciliation.run, re-evaluates Finance::ForecastPatterns for every user it just
touched (Data Loop D/E), so learned-bias knowledge keeps advancing even when the owner's Mac is
offline (docs/architecture/cash-flow-forecast-2.md). Idempotent: an already-verified outcome is left
alone, and Finance::ForecastPatterns.promote! re-evaluates from current evidence rather than
accumulating anything on a rerun.

This task reuses the pre-existing "environment-pinned cloud learning worker" allowlist slot in
lib/billie_database_target.rb (`billie-prod-learning` / `billie-dev-learning`, added 2026-11-30,
unused until now) instead of adding a new allowlist entry, so the Cloud Run Job created from this body
must be named exactly `billie-prod-learning` -- not `billie-prod-forecast-learning` or anything else --
for CLOUD_RUN_JOB to match that slot. The TASK key below ("learning") only affects this script's own
--task argument and the "billie-task" label; it does not have to equal the GCP resource name, but here
it intentionally does, for clarity.
Schedule: daily 29 5 * * * UTC (6 minutes after billie-prod-receivables-sweep, so the two daily
learning sweeps don't contend for the same advisory-lock-free tables at the same second; Cloud
Scheduler trigger `billie-prod-learning`, us-east4, like the others).
This definition is not registered with Cloud Scheduler yet -- Production scheduling goes through the
authorized release pipeline, not an agent's own initiative.
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scheduled_jobs  # noqa: E402

TASK = "learning"
SPEC = {
    "service": "rails",
    "command": ["bundle"],
    "args": ["exec", "rake", "billie:release:check", "finance:forecast_outcomes_sweep"],
    "env": {},
}
SCHEDULE = "29 5 * * *"


def main(argv=None) -> int:
    scheduled_jobs.TASKS.setdefault(TASK, SPEC)
    argv = list(sys.argv[1:] if argv is None else argv)
    if len(argv) >= 1 and (len(argv) < 2 or argv[1].startswith("--")):
        argv.insert(1, TASK)
    return scheduled_jobs.main(argv)


if __name__ == "__main__":
    sys.exit(main())
