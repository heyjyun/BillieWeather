"""Render the Cloud Run v2 Job body for the daily Receivables Intelligence 2.0 sweep task (Production).

Same rules as ops/cloud-run/scheduled_jobs.py (which this reuses without modifying): the job is derived from the
LIVE Rails service, so it runs on the same environment variables, numbered secret versions and service account,
and can never point at another database.

    gcloud run services describe billie-prod-rails --region us-east5 --format=json > rails.json
    python3 ops/cloud-run/receivables_sweep_job.py rails.json [--image <rails image@sha256:...>] > receivables-sweep-job.json

Runs `rake billie:release:check finance:receivables_sweep`: persists today's prediction snapshots,
suggests payment matches and marks missed payment promises (docs/architecture/receivables-risk.md).
Every step it calls is idempotent (find-or-create, or a one-way status move guarded by its own
precondition), so a rerun on an already-swept day is a no-op. No-op entirely (prints
{"status": "disabled"}, exits 0) while Finance::Receivables.enabled? is false.
Schedule: daily 05:23 UTC (Cloud Scheduler trigger `billie-prod-receivables-sweep`, us-east4, like the others).
This definition is not registered with Cloud Scheduler yet -- Production scheduling goes through the
authorized release pipeline, not an agent's own initiative.
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scheduled_jobs  # noqa: E402

TASK = "receivables-sweep"
SPEC = {
    "service": "rails",
    "command": ["bundle"],
    "args": ["exec", "rake", "billie:release:check", "finance:receivables_sweep"],
    "env": {},
}
SCHEDULE = "23 5 * * *"


def main(argv=None) -> int:
    scheduled_jobs.TASKS.setdefault(TASK, SPEC)
    argv = list(sys.argv[1:] if argv is None else argv)
    if len(argv) >= 1 and (len(argv) < 2 or argv[1].startswith("--")):
        argv.insert(1, TASK)
    return scheduled_jobs.main(argv)


if __name__ == "__main__":
    sys.exit(main())
