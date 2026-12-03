"""Render the Cloud Run v2 Job body for the hourly AI Insight outcome-sweep task (Production).

Same rules as ops/cloud-run/scheduled_jobs.py (which this reuses without modifying): the job is derived from the
LIVE Rails service, so it runs on the same environment variables, numbered secret versions and service account,
and can never point at another database.

    gcloud run services describe billie-prod-rails --region us-east5 --format=json > rails.json
    python3 ops/cloud-run/insight_outcomes_job.py rails.json [--image <rails image@sha256:...>] > insight-outcomes-job.json

Runs `rake billie:release:check finance:insight_outcomes_sweep`: advances each AI Insight card's
`outcome_state` (pending -> observed -> verified) per Finance::InsightOutcomes — elapsed time alone only
reaches "observed"; "verified" needs a registered per-category verifier. Touches only `finance_insights`
rows, one user's insights at a time; a rerun on an already-swept insight is a no-op (idempotent).
Schedule: hourly, matching billie-prod-fx (Cloud Scheduler trigger `billie-prod-insight-outcomes`,
us-east4, like the others).
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scheduled_jobs  # noqa: E402

TASK = "insight-outcomes"
SPEC = {
    "service": "rails",
    "command": ["bundle"],
    "args": ["exec", "rake", "billie:release:check", "finance:insight_outcomes_sweep"],
    "env": {},
}
SCHEDULE = "17 * * * *"


def main(argv=None) -> int:
    scheduled_jobs.TASKS.setdefault(TASK, SPEC)
    argv = list(sys.argv[1:] if argv is None else argv)
    if len(argv) >= 1 and (len(argv) < 2 or argv[1].startswith("--")):
        argv.insert(1, TASK)
    return scheduled_jobs.main(argv)


if __name__ == "__main__":
    sys.exit(main())
