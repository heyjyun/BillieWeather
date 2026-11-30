"""Render a Cloud Scheduler v1 Job for the matching Cloud Run learning job."""
import argparse
import json

from service import PROJECT, REGION, TARGETS

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("environment", choices=TARGETS)
args = parser.parse_args()
prefix = f"billie-{args.environment}"
location = f"projects/{PROJECT}/locations/{REGION}"
print(json.dumps({
    "name": f"{location}/jobs/{prefix}-learning-tick",
    "schedule": "*/5 * * * *",
    "timeZone": "Etc/UTC",
    "attemptDeadline": "60s",
    "retryConfig": {"retryCount": 1, "minBackoffDuration": "30s"},
    "httpTarget": {
        "uri": f"https://run.googleapis.com/v2/{location}/jobs/{prefix}-learning:run",
        "httpMethod": "POST",
        "oauthToken": {
            "serviceAccountEmail": f"{prefix}-learning-invoker@{PROJECT}.iam.gserviceaccount.com",
            "scope": "https://www.googleapis.com/auth/cloud-platform"
        }
    }
}, indent=2))
