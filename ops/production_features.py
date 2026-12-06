"""Feature-level release gate: approved Production features must actually be on.

ops/production-features.json lists every feature the owner approved for Production. This script checks it:

  settings <cloud-run-settings.json>   deploy settings carry each feature's settings key (before deploy_prod.py)
  env [--project P --region R]         every revision serving traffic on billie-prod-<service> has each
                                       required env value (gcloud, read-only; secret values are never read)
  probe <base-url>                     anonymous requests show each feature's routes exist: a flag that is off
                                       makes them 404, on they redirect to sign-in or answer 401
  check <base-url>                     env + probe (used by ops/release.sh acceptance)
  registration                         prints the approved public self-registration state, open or closed (the
                                       identity and acceptance gates expect exactly that state)

Why: Receivables Risk shipped in the code but stayed invisible in Production because nothing checked that
BILLIE_FEATURE_RECEIVABLES=1 reached the live revision (docs/operations/PRODUCTION_FEATURE_FLAGS.md).
"""

import argparse
import json
import subprocess
import sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener

MANIFEST = Path(__file__).with_name("production-features.json")
PROJECT = "billieweather"
REGION = "us-east5"


def load(path=MANIFEST):
    data = json.loads(Path(path).read_text())
    if data.get("format") != 1 or not isinstance(data.get("required"), list):
        raise ValueError("unsupported production-features.json")
    for feature in data["required"]:
        for key in ("id", "service", "env", "settings", "probes"):
            if key not in feature:
                raise ValueError(f"feature {feature.get('id')!r} lacks {key}")
    return data


REGISTRATION_CLOSED = {
    "public_registration_closed": ("rails", {"BILLIE_PUBLIC_REGISTRATION": "closed"}),
    "public_registration_closed_identity": ("identity", {"REGISTRATION_ENABLED": "false"}),
}
REGISTRATION_ENV = {"BILLIE_PUBLIC_REGISTRATION", "REGISTRATION_ENABLED"}


def registration_state(manifest):
    """The approved public self-registration state, "closed" or "open" (owner policy 2026-12-05: the reviewed manifest is
    the source of truth). Closed needs both required entries with exactly their service, env and settings; open needs
    neither, and no other required feature may set the switch variables. Anything partial or inconsistent raises, so
    the release gates fail instead of guessing."""
    required = {feature["id"]: feature for feature in manifest["required"]}
    present = [fid for fid in REGISTRATION_CLOSED if fid in required]
    for feature in manifest["required"]:
        if feature["id"] not in REGISTRATION_CLOSED and REGISTRATION_ENV & set(feature["env"]):
            raise ValueError(f"registration switch set by unexpected feature {feature['id']!r}")
    if not present:
        return "open"
    if len(present) != len(REGISTRATION_CLOSED):
        raise ValueError("inconsistent registration configuration: closed on only one of Rails and Identity")
    for fid, (service, env) in REGISTRATION_CLOSED.items():
        feature = required[fid]
        if feature["service"] != service or feature["env"] != env or feature["settings"] != {"public_registration": "closed"}:
            raise ValueError(f"invalid registration configuration in {fid!r}")
    off = {row.get("env") for row in manifest.get("intentionally_off", [])}
    if REGISTRATION_ENV & off:
        raise ValueError("registration switch listed both as required and intentionally_off")
    return "closed"


def check_settings(manifest, settings):
    problems = []
    for feature in manifest["required"]:
        service = settings.get(feature["service"])
        if service is None:
            continue  # this deploy does not touch that service; the env check covers the live revision
        for key, value in feature["settings"].items():
            if service.get(key) != value:
                problems.append(f"{feature['id']}: settings {feature['service']}.{key} must be {json.dumps(value)}")
    return problems


def check_env(manifest, revisions):
    """revisions: {service: [(revision_name, {env name: value or None for secret refs})]}"""
    problems = []
    for feature in manifest["required"]:
        serving = revisions.get(feature["service"]) or []
        if not serving:
            problems.append(f"{feature['id']}: no serving revision found for {feature['service']}")
        for name, env in serving:
            for key, value in feature["env"].items():
                if env.get(key) != value:
                    problems.append(f"{feature['id']}: {name} has {key}={env.get(key)!r}, needs {value!r}")
    return problems


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch(url):
    """(status, location) without following redirects."""
    opener = build_opener(_NoRedirect)
    try:
        with opener.open(Request(url, headers={"Accept": "text/html,application/json", "User-Agent": "curl/8 billie-release-gate"}), timeout=90) as response:
            return response.status, response.headers.get("Location", "")
    except HTTPError as error:
        return error.code, error.headers.get("Location", "")


def check_probes(manifest, base, fetcher=fetch):
    problems, passed = [], []
    for feature in manifest["required"]:
        for probe in feature["probes"]:
            status, location = fetcher(base.rstrip("/") + probe["path"])
            expect = probe["expect"]
            ok = (300 <= status < 400 and "/users/sign_in" in location) if expect == "redirect_sign_in" else status == expect
            (passed if ok else problems).append(
                f"{feature['id']}: {probe['path']} {status}" + ("" if ok else f" (expected {expect})"))
    return problems, passed


def _gcloud(*args):
    return json.loads(subprocess.check_output(["gcloud", *args, "--format=json"], text=True))


def live_revisions(services, project=PROJECT, region=REGION, gcloud=_gcloud):
    result = {}
    for service in services:
        svc = gcloud("run", "services", "describe", f"billie-prod-{service}", "--project", project, "--region", region)
        names = [t["revisionName"] for t in svc.get("status", {}).get("traffic", []) if t.get("percent") and t.get("revisionName")]
        result[service] = []
        for name in names:
            rev = gcloud("run", "revisions", "describe", name, "--project", project, "--region", region)
            env = {e["name"]: e.get("value") for c in rev["spec"]["containers"] for e in c.get("env", [])}
            result[service].append((name, env))
    return result


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("command", choices=["settings", "env", "probe", "check", "registration"])
    parser.add_argument("target", nargs="?", help="settings file (settings) or base URL (probe, check)")
    parser.add_argument("--project", default=PROJECT)
    parser.add_argument("--region", default=REGION)
    parser.add_argument("--manifest", default=MANIFEST)
    args = parser.parse_args(argv)
    manifest = load(args.manifest)
    if args.command == "registration":
        try:
            print(registration_state(manifest))
        except ValueError as error:
            print(f"registration state NOT verifiable: {error}")
            return 1
        return 0
    problems, passed = [], []
    if args.command == "settings":
        problems = check_settings(manifest, json.loads(Path(args.target).read_text()))
        passed = [f"{f['id']} settings" for f in manifest["required"] if f["settings"]]
    if args.command in ("env", "check"):
        services = sorted({f["service"] for f in manifest["required"]})
        problems += check_env(manifest, live_revisions(services, args.project, args.region))
        passed.append("live env: " + ", ".join(f["id"] for f in manifest["required"]))
    if args.command in ("probe", "check"):
        if not args.target:
            parser.error("give the Production base URL")
        failed, ok = check_probes(manifest, args.target)
        problems += failed
        passed += ok
    if problems:
        print("production features NOT ready: " + "; ".join(problems))
        return 1
    print("production features ok: " + "; ".join(passed))
    return 0


if __name__ == "__main__":
    sys.exit(main())
