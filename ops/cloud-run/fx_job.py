"""Render the unscheduled Cloud Run v2 FX Job for an existing environment."""
import argparse
import json
import re
from urllib.parse import urlsplit

from service import PROJECT, REGION, TARGETS

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("environment", choices=TARGETS)
parser.add_argument("digest")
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
container = {"image": f"{REGION}-docker.pkg.dev/{PROJECT}/billie-images/rails@{args.digest}", "command": ["bundle"],
             "args": ["exec", "rake", "billie:release:check", "finance:fx_sync_batch"], "env": settings,
             "resources": {"limits": {"cpu": "1", "memory": "2Gi"}}}
task = {"maxRetries": 0, "timeout": "600s", "serviceAccount": f"billie-{args.environment}-rails@{PROJECT}.iam.gserviceaccount.com",
        "containers": [container]}
print(json.dumps({"template": {"taskCount": 1, "parallelism": 1, "template": task}}, indent=2))
