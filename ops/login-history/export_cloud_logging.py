#!/usr/bin/env python3
"""Export sign-in request evidence from Production Cloud Logging for LoginEvents::Recovery.

  python3 ops/login-history/export_cloud_logging.py --windows windows.json [--since 2026-11-01T00:00:00Z] --out evidence.json
  python3 ops/login-history/export_cloud_logging.py --raw gcloud-entries.json --out evidence.json

--windows: a JSON list of {"start": iso8601, "end": iso8601} instants to read (for example a few seconds around
each user_sessions.created_at). Remember-me sign-ins happen on any page, so the export reads every Rails request
in those windows instead of filtering by path. --raw parses entries already read with `gcloud logging read
--format=json`, so evidence can be rebuilt without querying Production again.

Read-only. Output is written 0600 and holds client IPs: keep it in a private scratch directory and delete it after
the import. Nothing is printed except counts. Logs never contain the submitted address (Rails filters it), so the
evidence cannot attribute a request to an account by itself; Recovery joins it to the session rows by time.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys

PROJECT = "billieweather"
SERVICE = "billie-prod-rails"
LINE = re.compile(r"\[([0-9a-f-]{36})\] (.*)", re.S)
STARTED = re.compile(r'Started (\w+) "([^"]*)" for (\S+) at')


def read_windows(windows: list[dict]) -> list[dict]:
    entries: list[dict] = []
    for start in range(0, len(windows), 20):  # keep each filter well under the API's length limit
        chunk = windows[start:start + 20]
        clauses = " OR ".join(f'(timestamp>="{w["start"]}" AND timestamp<="{w["end"]}")' for w in chunk)
        entries += gcloud(f'resource.type="cloud_run_revision" AND resource.labels.service_name="{SERVICE}" AND ({clauses})')
    return entries


# Substring match (Cloud Logging filters cannot quote a quote); parse() keeps each request's own path and action.
SIGN_IN_POSTS = 'textPayload:"Started POST" AND (textPayload:"/users/sign_in" OR textPayload:"/api/client/v1/session")'


def gcloud(query: str) -> list[dict]:
    out = subprocess.run(["gcloud", "logging", "read", query, "--project", PROJECT, "--format=json", "--limit=50000"],
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    if out.returncode:
        sys.exit("gcloud logging read failed: " + out.stderr.decode(errors="replace").strip()[:300])
    return json.loads(out.stdout or b"[]")


def read_sign_in_posts(since: str) -> list[dict]:
    """Every sign-in form/API POST since `since` with its own Processing/Completed lines (for the failed-attempt count)."""
    base = f'resource.type="cloud_run_revision" AND resource.labels.service_name="{SERVICE}" AND timestamp>="{since}"'
    started = gcloud(f"{base} AND {SIGN_IN_POSTS}")
    ids = sorted({m[1] for e in started if (m := LINE.match(e.get("textPayload", "")))})
    entries = list(started)
    for start in range(0, len(ids), 20):
        clauses = " OR ".join(f'textPayload:"[{rid}]"' for rid in ids[start:start + 20])
        entries += gcloud(f"{base} AND ({clauses})")
    return entries


def parse(entries: list[dict]) -> list[dict]:
    unique = {e.get("insertId") or id(e): e for e in entries}
    entries = list(unique.values())
    requests: dict[str, dict] = {}
    http = [e for e in entries if "httpRequest" in e]
    for entry in entries:
        match = LINE.match(entry.get("textPayload", ""))
        if not match:
            continue
        rid, body = match.groups()
        item = requests.setdefault(rid, {"request_id": rid})
        if body.startswith("Started "):
            started = STARTED.match(body)
            if started:
                item.update(method=started[1], path=started[2].split("?")[0], ip=started[3],
                            started_at=entry["timestamp"], trace=entry.get("trace"))
        elif body.startswith("Processing by "):
            item["action"] = body.split()[2]
        elif body.startswith("Completed "):
            item["status"] = int(body.split()[1])
            item["completed_at"] = entry["timestamp"]
    out = []
    for item in requests.values():
        if "started_at" not in item:
            continue
        item["user_agent"] = user_agent(item, http)
        item.pop("trace", None)
        out.append(item)
    return sorted(out, key=lambda r: r["started_at"])


def user_agent(item: dict, http: list[dict]) -> str | None:
    """Cloud Run's request log for the same trace, or else the only same-method, same-path entry within 3 seconds."""
    from datetime import datetime
    at = datetime.fromisoformat(item["started_at"].replace("Z", "+00:00"))
    candidates = [h for h in http if h["httpRequest"].get("requestMethod") == item["method"]
                  and h["httpRequest"].get("requestUrl", "").split("?")[0].endswith(item["path"])
                  and abs((datetime.fromisoformat(h["timestamp"].replace("Z", "+00:00")) - at).total_seconds()) < 3]
    same_trace = [h for h in candidates if item.get("trace") and h.get("trace") == item["trace"]]
    pick = same_trace or candidates
    return pick[0]["httpRequest"].get("userAgent") if len(pick) == 1 else None


def main() -> None:
    parser = argparse.ArgumentParser()
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--windows")
    source.add_argument("--raw")
    parser.add_argument("--since", help="also read every sign-in POST since this UTC time (iso8601)")
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    entries = json.load(open(args.raw)) if args.raw else read_windows(json.load(open(args.windows)))
    if args.since:
        entries += read_sign_in_posts(args.since)
    requests = parse(entries)
    fd = os.open(args.out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as handle:
        json.dump({"source": f"cloud-logging:{PROJECT}/{SERVICE}", "requests": requests}, handle)
    print(json.dumps({"log_entries": len(entries), "requests": len(requests),
                      "with_user_agent": sum(1 for r in requests if r.get("user_agent"))}))


if __name__ == "__main__":
    main()
