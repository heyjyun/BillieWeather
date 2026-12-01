#!/usr/bin/env python3
"""Production uptime checks and alerting for BillieWeather in Cloud Monitoring. Dry run unless --apply.

  python3 -I ops/cloud-run/monitoring.py --email <alerts-address> [--include-render] [--offline]
  python3 -I ops/cloud-run/monitoring.py --email <alerts-address> [--include-render] --apply

For project billieweather it manages, by display name:
  - one email notification channel (the address is an argument, never hard-coded),
  - HTTPS uptime checks for https://api.billieweather.com/up and https://id.billieweather.com/health
    (and https://web-68wd.onrender.com/up with --include-render),
  - one alert policy per uptime check (check failing from more than one region),
  - one alert policy per Cloud Run service (billie-prod-rails, billie-prod-identity) on the 5xx share of requests.

Existing resources with the same display name are left untouched (idempotent; nothing is updated or deleted).
The dry run reads the existing resources (read-only list calls) and prints what --apply would create;
--offline skips every API call and prints the full request bodies instead. No secret is read or printed:
the only credential is the caller's gcloud access token, sent only in the Authorization header.
Rollback: docs/infrastructure/MONITORING.md.
"""
import argparse
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parent))
from service import PROJECT  # noqa: E402

API = f"https://monitoring.googleapis.com/v3/projects/{PROJECT}"
PREFIX = "BillieWeather"
CHANNEL_NAME = f"{PREFIX} on-call email"
UPTIME_TARGETS = [("api", "https://api.billieweather.com/up"), ("id", "https://id.billieweather.com/health")]
RENDER_TARGET = ("render", "https://web-68wd.onrender.com/up")
SERVICES = ("billie-prod-rails", "billie-prod-identity")
ERROR_RATIO = 0.05  # alert when more than 5% of requests answer 5xx ...
ERROR_WINDOW = "300s"  # ... for five minutes
PLACEHOLDER_CHANNEL = f"projects/{PROJECT}/notificationChannels/<created-by-apply>"
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+")


def token():
    return subprocess.check_output(["gcloud", "auth", "print-access-token", "--quiet"], text=True).strip()


def http_json(url, method="GET", payload=None):
    """Parsed JSON response. Raises HTTPError; error bodies are never printed whole."""
    headers = {"Authorization": "Bearer " + token(), "x-goog-user-project": PROJECT, "Content-Type": "application/json"}
    data = json.dumps(payload).encode() if payload is not None else None
    with urlopen(Request(url, data=data, method=method, headers=headers), timeout=30) as response:
        return json.loads(response.read() or b"{}")


def list_all(fetch, collection, key):
    items, page = [], ""
    while True:
        url = f"{API}/{collection}?pageSize=200" + (f"&pageToken={quote(page)}" if page else "")
        body = fetch(url, "GET", None)
        items.extend(body.get(key, []))
        page = body.get("nextPageToken") or ""
        if not page:
            return items


def channel_body(email):
    return {"type": "email", "displayName": CHANNEL_NAME, "description": "BillieWeather Production alerts",
            "labels": {"email_address": email}, "enabled": True}


def uptime_name(label):
    return f"{PREFIX} uptime {label}"


def uptime_body(label, url):
    parts = urlsplit(url)
    return {
        "displayName": uptime_name(label),
        "monitoredResource": {"type": "uptime_url", "labels": {"project_id": PROJECT, "host": parts.hostname}},
        "httpCheck": {"requestMethod": "GET", "path": parts.path or "/", "port": 443, "useSsl": True,
                      "validateSsl": True, "acceptedResponseStatusCodes": [{"statusClass": "STATUS_CLASS_2XX"}]},
        "period": "60s",
        "timeout": "10s",
        "checkerType": "STATIC_IP_CHECKERS",
    }


def uptime_policy_name(label):
    return f"{PREFIX} uptime failing: {label}"


def uptime_policy_body(label, url, check_id, channel):
    return {
        "displayName": uptime_policy_name(label),
        "documentation": {"mimeType": "text/markdown",
                          "content": f"{url} failed its uptime check from more than one region. "
                                     "Runbook: docs/infrastructure/MONITORING.md."},
        "combiner": "OR",
        "conditions": [{
            "displayName": f"{url} uptime check failing",
            "conditionThreshold": {
                "filter": ('metric.type="monitoring.googleapis.com/uptime_check/check_passed" AND '
                           f'resource.type="uptime_url" AND metric.label.check_id="{check_id}"'),
                "aggregations": [{"alignmentPeriod": "1200s", "perSeriesAligner": "ALIGN_NEXT_OLDER",
                                  "crossSeriesReducer": "REDUCE_COUNT_FALSE",
                                  "groupByFields": ["resource.label.project_id", "resource.label.host"]}],
                "comparison": "COMPARISON_GT",
                "thresholdValue": 1,
                "duration": "60s",
                "trigger": {"count": 1},
            },
        }],
        "notificationChannels": [channel],
        "alertStrategy": {"autoClose": "1800s"},
        "enabled": True,
    }


def error_policy_name(service):
    return f"{PREFIX} 5xx ratio: {service}"


def error_policy_body(service, channel):
    base = f'metric.type="run.googleapis.com/request_count" AND resource.type="cloud_run_revision" AND resource.label.service_name="{service}"'
    aggregation = [{"alignmentPeriod": "60s", "perSeriesAligner": "ALIGN_RATE", "crossSeriesReducer": "REDUCE_SUM",
                    "groupByFields": ["resource.label.service_name"]}]
    return {
        "displayName": error_policy_name(service),
        "documentation": {"mimeType": "text/markdown",
                          "content": f"More than {ERROR_RATIO:.0%} of {service} requests answered 5xx for "
                                     f"{int(ERROR_WINDOW[:-1]) // 60} minutes. Runbook: docs/infrastructure/MONITORING.md."},
        "combiner": "OR",
        "conditions": [{
            "displayName": f"{service} 5xx share above {ERROR_RATIO:.0%}",
            "conditionThreshold": {
                "filter": base + ' AND metric.label.response_code_class="5xx"',
                "aggregations": aggregation,
                "denominatorFilter": base,
                "denominatorAggregations": aggregation,
                "comparison": "COMPARISON_GT",
                "thresholdValue": ERROR_RATIO,
                "duration": ERROR_WINDOW,
                "trigger": {"count": 1},
            },
        }],
        "notificationChannels": [channel],
        "alertStrategy": {"autoClose": "1800s"},
        "enabled": True,
    }


class Plan:
    def __init__(self, fetch, apply, offline):
        self.fetch, self.apply, self.offline = fetch, apply, offline
        self.created = self.skipped = self.planned = 0

    def existing(self, collection, key):
        if self.offline:
            return {}
        return {item.get("displayName"): item for item in list_all(self.fetch, collection, key)}

    def ensure(self, existing, collection, body, placeholder):
        """The resource name: existing, newly created, or a placeholder in a dry run."""
        name = body["displayName"]
        if name in existing:
            self.skipped += 1
            print(f"EXISTS   {name} ({existing[name].get('name')})")
            return existing[name]["name"]
        if not self.apply:
            self.planned += 1
            print(f"PLAN     create {collection[:-1]} '{name}'")
            if self.offline:
                print(json.dumps(body, indent=2, sort_keys=True))
            return placeholder
        created = self.fetch(f"{API}/{collection}", "POST", body)
        self.created += 1
        print(f"CREATED  {name} ({created.get('name')})")
        return created["name"]


def main(argv=None, fetch=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--email", required=True, help="address that receives Production alerts")
    parser.add_argument("--include-render", action="store_true", help=f"also check {RENDER_TARGET[1]}")
    parser.add_argument("--apply", action="store_true", help="create the missing resources (default: dry run)")
    parser.add_argument("--offline", action="store_true", help="dry run without any API call; prints request bodies")
    args = parser.parse_args(argv)
    if not EMAIL.fullmatch(args.email):
        print("FAIL     --email must be one email address")
        return 1
    if args.apply and args.offline:
        print("FAIL     --apply and --offline cannot be combined")
        return 1
    plan = Plan(fetch or http_json, args.apply, args.offline)
    targets = UPTIME_TARGETS + ([RENDER_TARGET] if args.include_render else [])
    print(f"{'APPLY' if args.apply else 'DRY RUN'}  project {PROJECT}{' (offline)' if args.offline else ''}")
    try:
        channels = plan.existing("notificationChannels", "notificationChannels")
        checks = plan.existing("uptimeCheckConfigs", "uptimeCheckConfigs")
        policies = plan.existing("alertPolicies", "alertPolicies")
        channel = plan.ensure(channels, "notificationChannels", channel_body(args.email), PLACEHOLDER_CHANNEL)
        for label, url in targets:
            check = plan.ensure(checks, "uptimeCheckConfigs", uptime_body(label, url),
                                f"projects/{PROJECT}/uptimeCheckConfigs/<{label}-created-by-apply>")
            check_id = check.rsplit("/", 1)[1]
            plan.ensure(policies, "alertPolicies", uptime_policy_body(label, url, check_id, channel), None)
        for service in SERVICES:
            plan.ensure(policies, "alertPolicies", error_policy_body(service, channel), None)
    except HTTPError as error:
        print(f"FAIL     Cloud Monitoring HTTP {error.code} at {urlsplit(error.url or '').path or 'request'}")
        return 1
    print(f"SUMMARY  created {plan.created}, existing {plan.skipped}, planned {plan.planned}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
