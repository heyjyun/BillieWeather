"""Render a Cloud Run v2 Job body for a scheduled Production task from the LIVE service it belongs to.

    gcloud run services describe billie-prod-rails --region us-east5 --format=json > rails.json
    python3 ops/cloud-run/scheduled_jobs.py rails.json fx [--image <rails image@sha256:...>] > fx-job.json

Tasks (docs/operations/SCHEDULED_JOBS.md):
  fx                  billie:release:check, then finance:fx_sync_batch (exchange-rate sync and history backfill)
  identity-retention  identity_api.maintenance --apply (expired registrations, records of deleted accounts)
  privacy-retention   billie:release:check, then billie:privacy:cleanup (sign-in records and IPs after five years,
                      per-request AI metadata after 90 days; never accounts or financial records)

Cloud fence (local-first Production, FAILOVER_PROTOCOL.md section 9, D4): every rendered job carries BILLIE_JOB_FENCE=1 and
runs `rake billie:job:guard` first (Identity: identity_api.maintenance runs the same guard). The job does work only when Neon
`billie_release.write_fence` says writer='cloud' with an epoch equal to BILLIE_JOB_EPOCH, which the scheduler wrapper must pass
per execution (`gcloud run jobs execute ... --update-env-vars BILLIE_JOB_EPOCH=<epoch from the coordinator status>`); every
transaction re-reads that row FOR SHARE. Without a matching fence (missing epoch, other epoch, writer local/none, no fence
table, unreachable Neon) the job exits 0 without side effects. The Cloud Scheduler triggers stay paused until the owner
resumes them; a job rendered here and run today with no epoch does nothing.

Deriving the job from the running service keeps it on the same environment variables, numbered secret versions,
secret volumes and service account, so a job can never point at another database or carry stale settings. The
uploads bucket mount is left out: no task reads or writes user files. Nothing secret is read or printed;
the output contains secret names and versions only.
"""
from __future__ import annotations

import argparse
import json
import re
import sys

TASKS = {
    "fx": {
        "service": "rails",
        "command": ["bundle"],
        "args": ["exec", "rake", "billie:release:check", "finance:fx_sync_batch"],
        "env": {},
    },
    "privacy-retention": {
        "service": "rails",
        "command": ["bundle"],
        "args": ["exec", "rake", "billie:release:check", "billie:privacy:cleanup"],
        "env": {},
    },
    "identity-retention": {
        "service": "identity",
        "command": ["/app/.venv/bin/python"],
        "args": ["-m", "identity_api.maintenance", "--apply"],
        # maintenance.py requires an audit label in Production; this names the schedule that ran it.
        "env": {"BILLIE_RELEASE_APPROVAL": "scheduled-identity-retention"},
    },
}
IMAGE = re.compile(r"[a-z0-9.-]+-docker\.pkg\.dev/[a-z0-9-]+/[a-z0-9-]+/(rails|identity)@sha256:[0-9a-f]{64}")


FENCE_ENV = {"BILLIE_JOB_FENCE": "1"}
GUARD_TASK = "billie:job:guard"


def with_guard(args):
    """Rails rake args: the ownership guard runs first. Other commands (Identity maintenance) guard themselves."""
    if "rake" in args and GUARD_TASK not in args:
        index = args.index("rake") + 1
        return args[:index] + [GUARD_TASK] + args[index:]
    return list(args)


def convert_env(entries):
    converted = []
    for entry in entries:
        name = entry["name"]
        if name == "PORT":
            continue
        if "valueFrom" in entry:
            ref = entry["valueFrom"]["secretKeyRef"]
            converted.append({"name": name, "valueSource": {"secretKeyRef": {"secret": ref["name"], "version": ref["key"]}}})
        else:
            converted.append({"name": name, "value": entry.get("value", "")})
    return converted


# Jobs run briefly and never inherit the service's container size (Production Rails is 4 vCPU / 8 GiB at Level 3).
# These are the limits the existing Production jobs have always used.
JOB_LIMITS = {"rails": {"cpu": "1", "memory": "2Gi"}, "identity": {"cpu": "1", "memory": "512Mi"}}


def render(service: dict, task: str, image: str | None = None) -> dict:
    spec = TASKS[task]
    template = service["spec"]["template"]["spec"]
    container = template["containers"][0]
    live_image = container["image"]
    match = IMAGE.fullmatch(image or live_image)
    if not match:
        raise ValueError("use an immutable Artifact Registry image digest")
    if match.group(1) != spec["service"] or spec["service"] not in service["metadata"]["name"]:
        raise ValueError(f"task {task} runs on the {spec['service']} service and image")
    if service["metadata"]["name"].split("-")[1] != "prod":
        raise ValueError("render scheduled jobs from a Production service description")

    # BILLIE_JOB_* never comes from the live service: the epoch is supplied per execution, the fence flag is set here.
    env = [e for e in convert_env(container.get("env", []))
           if e["name"] not in spec["env"] and not e["name"].startswith("BILLIE_JOB_")]
    env += [{"name": key, "value": value} for key, value in {**spec["env"], **FENCE_ENV}.items()]
    secret_volumes = {v["name"]: v for v in template.get("volumes", []) if "secret" in v}
    mounts = [m for m in container.get("volumeMounts", []) if m["name"] in secret_volumes]
    volumes = [{"name": name, "secret": {"secret": v["secret"]["secretName"],
                                         "items": [{"version": i["key"], "path": i["path"]} for i in v["secret"].get("items", [])]}}
               for name, v in secret_volumes.items() if any(m["name"] == name for m in mounts)]
    job_container = {"image": image or live_image, "command": spec["command"], "args": with_guard(spec["args"]), "env": env,
                     "resources": {"limits": dict(JOB_LIMITS[spec["service"]])}}
    if mounts:
        job_container["volumeMounts"] = [{"name": m["name"], "mountPath": m["mountPath"]} for m in mounts]
    task_template = {"containers": [job_container], "maxRetries": 1, "timeout": "600s",
                     "serviceAccount": template["serviceAccountName"], "executionEnvironment": "EXECUTION_ENVIRONMENT_GEN2"}
    if volumes:
        task_template["volumes"] = volumes
    return {"labels": {"billie-task": task, "billie-environment": "production"},
            "template": {"taskCount": 1, "parallelism": 1, "template": task_template}}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("service_json", help="output of `gcloud run services describe <service> --format=json`")
    parser.add_argument("task", choices=sorted(TASKS))
    parser.add_argument("--image", help="image digest to run instead of the service's live image")
    args = parser.parse_args(argv)
    with open(args.service_json) as handle:
        service = json.load(handle)
    try:
        body = render(service, args.task, args.image)
    except ValueError as error:
        parser.error(str(error))
    json.dump(body, sys.stdout, indent=2)
    print()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
