"""Render an environment-pinned Cloud Run v2 FX or learning job."""
from baie_layers import attach
import argparse
import json
import re
from urllib.parse import urlsplit

from service import PROJECT, REGION, TARGETS

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("environment", choices=TARGETS)
parser.add_argument("digest")
parser.add_argument("--task", choices=("fx", "learning"), default="fx")
parser.add_argument("--redis-version", type=int)
parser.add_argument("--baie-layer", action="append", default=[])
parser.add_argument("--enable-dev-live", action="store_true")
parser.add_argument("--origin", required=True)
parser.add_argument("--database-version", required=True, type=int)
parser.add_argument("--signing-version", required=True, type=int)
args = parser.parse_args()
if not re.fullmatch(r"sha256:[0-9a-f]{64}", args.digest) or min(args.database_version, args.signing_version) < 1:
    parser.error("use an immutable image digest and numbered runtime secret versions")
origin = urlsplit(args.origin)
if origin.scheme != "https" or not origin.hostname or origin.netloc != origin.hostname or origin.path or origin.query or origin.fragment:
    parser.error("supply the approved HTTPS origin")
target, host, database, marker = TARGETS[args.environment]
env = {"RAILS_ENV": "production", "BASE_URL": args.origin, "RAILS_MAX_THREADS": "2", "BILLIE_DB_ENV": target,
       "BILLIE_DB_HOST": host, "BILLIE_DB_NAME": database, "BILLIE_DB_TARGET_ID": marker}
settings = [{"name": key, "value": value} for key, value in env.items()]
for key, suffix, version in (("DATABASE_URL", "database-url", args.database_version),
                             ("BILLIE_SECRET_KEY_BASE", "signing-key", args.signing_version)):
    settings.append({"name": key, "valueSource": {"secretKeyRef": {
        "secret": f"billie-{args.environment}-rails-{suffix}", "version": str(version)}}})
if args.environment == "prod" and not args.redis_version:
    # Production jobs share rate limits and flags with the services through the PostgreSQL store.
    settings.append({"name": "BILLIE_SHARED_STATE", "value": "postgresql"})
if args.redis_version is not None:
    if args.redis_version < 1:
        parser.error("use a numbered Redis secret version")
    settings.append({"name": "REDIS_URL", "valueSource": {"secretKeyRef": {
        "secret": f"billie-{args.environment}-redis-url", "version": str(args.redis_version)}}})
if args.enable_dev_live:
    if args.environment != "dev" or args.task != "learning" or not args.baie_layer:
        parser.error("--enable-dev-live requires a Development learning layer")
    settings.append({"name": "BILLIE_DEV_AI_LIVE", "value": "1"})
# Production only: the job does work only while Neon's write fence names cloud as the writer for BILLIE_JOB_EPOCH, which the
# scheduler wrapper supplies per execution (ops/cloud-run/scheduled_jobs.py explains the contract). Development has no fence.
guard_args = []
if args.environment == "prod":
    settings.append({"name": "BILLIE_JOB_FENCE", "value": "1"})
    guard_args = ["billie:job:guard"]
task_name = "finance:knowledge_maintenance" if args.task == "learning" else "finance:fx_sync_batch"
container = {"image": f"{REGION}-docker.pkg.dev/{PROJECT}/billie-images/rails@{args.digest}", "command": ["bundle"],
             "args": ["exec", "rake", *guard_args, "billie:release:check", task_name], "env": settings,
             "resources": {"limits": {"cpu": "1", "memory": "2Gi"}}}
task = {"maxRetries": 0, "timeout": "600s", "serviceAccount": f"billie-{args.environment}-rails@{PROJECT}.iam.gserviceaccount.com",
        "containers": [container]}
try:
    attach(task, args.environment, args.baie_layer, allowed=("S2",) if args.task == "learning" else ())
except ValueError as error:
    parser.error(str(error))
print(json.dumps({"template": {"taskCount": 1, "parallelism": 1, "template": task}}, indent=2))
