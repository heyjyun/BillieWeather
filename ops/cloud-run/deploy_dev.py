"""Deploy an immutable main build to the two IAM-private Development services."""
import argparse
import json
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener, urlopen

import env_guard
from service import PROJECT, REGION, manifest

ROOT = Path(__file__).resolve().parents[2]
LOCATION = f"projects/{PROJECT}/locations/{REGION}"
API = "https://run.googleapis.com/v2/"
REGISTRY = f"https://artifactregistry.googleapis.com/v1/{LOCATION}/repositories/billie-images"


def request(url, headers, method="GET", payload=None):
    body = json.dumps(payload).encode() if payload is not None else None
    with urlopen(Request(url, data=body, method=method, headers=headers), timeout=45) as response:
        return json.load(response)


def token(kind):
    return subprocess.check_output(["gcloud", "auth", f"print-{kind}-token", "--quiet"], text=True).strip()


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def smoke(uri, path, expected, headers=None):
    if not uri.startswith("https://") or not uri.endswith(".run.app"):
        raise RuntimeError("unexpected service origin")
    try:
        with build_opener(NoRedirect).open(Request(uri + path, headers=headers or {}), timeout=45) as response:
            status = response.status
    except HTTPError as error:
        status = error.code
    if status not in expected:
        raise RuntimeError(f"{path} returned HTTP {status}")


def dev_body(service, digest):
    """The Development service template. Rails carries the reviewed Development administrators
    (ops/cloud-run/admin_identities.json "dev"), never Production's: each database has its own finance_owner_uid values."""
    signing_key = {"rails": "BILLIE_SECRET_KEY_BASE", "identity": "TOKEN_HMAC_KEY"}[service]
    body = manifest(argparse.Namespace(environment="dev", service=service, origin=None, digest=digest,
                                       secret_version=["DATABASE_URL=1", signing_key + "=1"]))
    if service == "rails":
        body["template"]["containers"][0]["env"].append(
            {"name": "BILLIE_ADMIN_OWNER_IDS", "value": ",".join(env_guard.admin_owner_ids("dev"))})
    return body


def deploy(revision, removals=None, services=("rails", "identity")):
    removals = env_guard.validate_removals(removals or {})
    sha = subprocess.check_output(["git", "rev-parse", "--verify", revision + "^{commit}"], cwd=ROOT, text=True).strip()
    subprocess.run(["git", "merge-base", "--is-ancestor", sha, "refs/heads/main"], cwd=ROOT, check=True)
    headers = {"Authorization": "Bearer " + token("access"), "Content-Type": "application/json", "x-goog-user-project": PROJECT}
    configs = {}
    for service in services:
        tag = request(f"{REGISTRY}/packages/{service}/tags/{sha}", headers)
        digest = tag["version"].rsplit("/", 1)[1]
        configs["billie-dev-" + service] = dev_body(service, digest)
    for name, body in configs.items():
        resource = f"{LOCATION}/services/{name}"
        url = API + resource
        try:
            existing = request(url, headers)
        except HTTPError as error:
            if error.code != 404:
                raise
            existing = None
        if existing is None:
            op = request(f"{API}{LOCATION}/services?serviceId={name}", headers, "POST", body)
        else:
            policy = request(url + ":getIamPolicy", headers)
            if (existing.get("labels", {}).get("environment") != "development" or existing.get("invokerIamDisabled")
                    or any(m in {"allUsers", "allAuthenticatedUsers"} for b in policy.get("bindings", []) for m in b["members"])):
                raise RuntimeError("existing service does not match the private Development target")
            # A deploy never silently drops live configuration (env_guard; 2026-12-04 Production regression).
            for variable, reference in env_guard.check_drops(name, existing, body, removals):
                print(f"{name}: removing {variable} (authorized: {reference})", flush=True)
            body["etag"] = existing["etag"]
            op = request(url + "?updateMask=template,scaling", headers, "PATCH", body)
        deadline = time.monotonic() + 600
        while not op.get("done"):
            if time.monotonic() > deadline:
                raise RuntimeError(f"{name} deployment is still pending")
            time.sleep(3)
            op = request(API + op["name"], headers)
        if "error" in op:
            raise RuntimeError(f"{name} failed readiness; inspect its Cloud Run revision logs")
        service = request(url, headers)
        uri = service["uri"]
        path = "/up" if name.endswith("rails") else "/health"
        smoke(uri, path, {401, 403})
        invoker = {"X-Serverless-Authorization": "Bearer " + token("identity")}
        smoke(uri, path, {200}, invoker)
        if name.endswith("rails"):
            smoke(uri, "/api/client/v1/account", {401}, invoker)
        print(name, service["latestReadyRevision"], uri)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("main_commit")
    parser.add_argument("--remove-env", action="append", default=[], metavar="NAME=APPROVAL",
                        help="authorize removing one live environment variable (protected configuration is refused)")
    parser.add_argument("--service", action="append", choices=["rails", "identity"],
                        help="deploy only this service (default both); its image must be tagged with main_commit")
    options = parser.parse_args()
    try:
        removals = dict(spec.split("=", 1) for spec in options.remove_env if "=" in spec)
        if len(removals) != len(options.remove_env):
            parser.error("--remove-env takes NAME=APPROVAL_REFERENCE")
        deploy(options.main_commit, removals, tuple(options.service or ("rails", "identity")))
    except HTTPError as error:
        sys.exit(f"Google API returned HTTP {error.code}")
