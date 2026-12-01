"""Render the Cloud Run v2 Job body for the daily Billie Command retention task (Production).

Same rules as ops/cloud-run/scheduled_jobs.py (which this reuses without modifying): the job is derived from the
LIVE Rails service, so it runs on the same environment variables, numbered secret versions and service account,
and can never point at another database.

    gcloud run services describe billie-prod-rails --region us-east5 --format=json > rails.json
    python3 ops/cloud-run/command_retention_job.py rails.json [--image <rails image@sha256:...>] > command-retention-job.json

Runs `rake billie:release:check billie:command:retention`: touches only billie_command_* tables
(docs/architecture/billie-command.md §Privacy), takes an advisory lock (a concurrent run is recorded as skipped),
processes each person in their own transaction, records a billie_command_retention_runs row, and exits non-zero
on a partial or failed run so Cloud Run retries; reruns are idempotent.
Schedule: daily 04:41 UTC (Cloud Scheduler trigger `billie-prod-command-retention`, us-east4, like the others).
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scheduled_jobs  # noqa: E402

TASK = "command-retention"
SPEC = {
    "service": "rails",
    "command": ["bundle"],
    "args": ["exec", "rake", "billie:release:check", "billie:command:retention"],
    "env": {},
}
SCHEDULE = "41 4 * * *"


def main(argv=None) -> int:
    scheduled_jobs.TASKS.setdefault(TASK, SPEC)
    argv = list(sys.argv[1:] if argv is None else argv)
    if len(argv) >= 1 and (len(argv) < 2 or argv[1].startswith("--")):
        argv.insert(1, TASK)
    return scheduled_jobs.main(argv)


if __name__ == "__main__":
    sys.exit(main())
