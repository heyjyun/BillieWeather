"""Apply, verify or roll back billieweather.com edge routing to the Cloud Run Production origins.

Run through ops/cloudflare/activate.sh. Default mode is a dry run that only reads.

Environment (the owner's, never stored):
  CLOUDFLARE_API_TOKEN   scoped token (see docs/infrastructure/DOMAIN_AND_CLOUDFLARE.md); never printed
  CLOUDFLARE_ACCOUNT_ID  CLOUDFLARE_ZONE_ID   (identifiers, not secrets)

The origin credential is read from Google Secret Manager (billie-prod-origin-auth-secret, latest enabled
version) straight into memory and sent only to Cloudflare's secrets endpoint.
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import json
import os
import secrets
import subprocess
import sys
import tomllib
import urllib.error
import urllib.request
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
API = "https://api.cloudflare.com/client/v4"
PROJECT = "billieweather"
REGION = "us-east5"
SECRET = "billie-prod-origin-auth-secret"
STATE_DIR = Path.home() / "BillieWeather-Releases" / "cloudflare"
WORKER_ONLY_ADDRESS = "100::"  # Cloudflare's documented placeholder for a proxied, Worker-served hostname
COMMENT = "billieweather edge worker (ops/cloudflare/activate.sh)"
WORKER_MODULES = ("worker.mjs", "coordinator.mjs")
KEEP_BINDINGS = ("secret_text", "durable_object_namespace", "send_email")
USER_AGENT = "billieweather-edge-activate/1"  # Cloudflare's browser check refuses the Python-urllib default


def say(text: str) -> None:
    print(text, flush=True)


def die(text: str) -> None:
    print(f"activate: {text}", file=sys.stderr)
    sys.exit(1)


def config() -> dict:
    with open(HERE / "wrangler.toml", "rb") as handle:
        data = tomllib.load(handle)
    return {"name": data["name"], "compatibility_date": data["compatibility_date"], "vars": data["vars"]}


class Cloudflare:
    def __init__(self) -> None:
        self.token = os.environ.get("CLOUDFLARE_API_TOKEN", "")
        self.account = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "")
        self.zone = os.environ.get("CLOUDFLARE_ZONE_ID", "")
        if not (self.token and self.account and self.zone):
            die("set CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_ZONE_ID")

    def call(self, method: str, path: str, body: bytes | dict | None = None, content_type: str = "application/json"):
        data = json.dumps(body).encode() if isinstance(body, dict) else body
        request = urllib.request.Request(API + path, data=data, method=method)
        request.add_header("Authorization", "Bearer " + self.token)
        request.add_header("User-Agent", USER_AGENT)
        if data is not None:
            request.add_header("Content-Type", content_type)
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                payload = json.loads(response.read() or b"{}")
        except urllib.error.HTTPError as error:
            try:
                errors = json.loads(error.read()).get("errors", [])
            except ValueError:
                errors = []
            codes = ", ".join(f"{e.get('code')}: {e.get('message')}" for e in errors) or "no detail"
            die(f"Cloudflare {method} {path.split('?')[0]} -> HTTP {error.code} ({codes}). Check the token's permissions.")
        if not payload.get("success", True):
            die(f"Cloudflare {method} {path.split('?')[0]} failed: {payload.get('errors')}")
        return payload.get("result")

    def records(self, name: str) -> list[dict]:
        return self.call("GET", f"/zones/{self.zone}/dns_records?name={name}&per_page=100") or []

    def routes(self) -> list[dict]:
        return self.call("GET", f"/zones/{self.zone}/workers/routes") or []


def origin_secret(create: bool) -> str:
    def access() -> str | None:
        result = subprocess.run(["gcloud", "secrets", "versions", "access", "latest", f"--secret={SECRET}",
                                 f"--project={PROJECT}"], capture_output=True, text=True)
        return result.stdout.strip() if result.returncode == 0 and result.stdout.strip() else None

    value = access()
    if value is None and create:
        subprocess.run(["gcloud", "secrets", "describe", SECRET, f"--project={PROJECT}"], capture_output=True) \
            .returncode == 0 or subprocess.run(
                ["gcloud", "secrets", "create", SECRET, f"--project={PROJECT}", "--replication-policy=automatic",
                 "--labels=environment=production"], check=True, capture_output=True)
        generated = base64.urlsafe_b64encode(secrets.token_bytes(48)).decode().rstrip("=")
        subprocess.run(["gcloud", "secrets", "versions", "add", SECRET, f"--project={PROJECT}", "--data-file=-"],
                       input=generated, text=True, check=True, capture_output=True)
        say(f"created a new version of {SECRET} (value not shown)")
        value = access()
    if value is None:
        die(f"{SECRET} has no readable version; rerun with --init-origin-secret")
    if len(value) < 32:
        die(f"{SECRET} is shorter than 32 characters")
    return value


def cloud_run_status() -> dict[str, str]:
    found = {}
    for service in ("billie-prod-rails", "billie-prod-identity"):
        result = subprocess.run(["gcloud", "run", "services", "describe", service, f"--region={REGION}",
                                 f"--project={PROJECT}", "--format=json"], capture_output=True, text=True)
        if result.returncode != 0:
            found[service] = "missing"
            continue
        data = json.loads(result.stdout)
        ready = any(c.get("type") == "Ready" and c.get("status") == "True" for c in data["status"].get("conditions", []))
        names = {e.get("name") for c in data["spec"]["template"]["spec"]["containers"] for e in c.get("env", [])}
        found[service] = "ready" if ready else "not ready"
        if "BILLIE_ORIGIN_AUTH_SECRET" not in names:
            found[service] += ", origin guard not bound"
    return found


def multipart(parts: list[tuple[str, str, bytes, str]]) -> tuple[bytes, str]:
    boundary = uuid.uuid4().hex
    out = b""
    for field, filename, content, kind in parts:
        out += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{field}\"; filename=\"{filename}\"\r\n"
                f"Content-Type: {kind}\r\n\r\n").encode() + content + b"\r\n"
    return out + f"--{boundary}--\r\n".encode(), f"multipart/form-data; boundary={boundary}"


def plan(cf: Cloudflare, settings: dict) -> dict:
    hosts = [settings["vars"]["RAILS_HOST"], settings["vars"]["IDENTITY_HOST"]]
    routes = cf.routes()
    return {
        "hosts": hosts,
        "records": {host: cf.records(host) for host in hosts},
        "routes": [r for r in routes if r["pattern"] in {f"{h}/*" for h in hosts}],
    }


def show(current: dict, settings: dict) -> None:
    say(f"worker script: {settings['name']} (compatibility_date {settings['compatibility_date']})")
    for host in current["hosts"]:
        existing = current["records"][host]
        now = ", ".join(f"{r['type']} {r['content']} proxied={r['proxied']}" for r in existing) or "none (wildcard applies)"
        say(f"  {host}: now {now} -> AAAA {WORKER_ONLY_ADDRESS} proxied, route {host}/* -> {settings['name']}")
    for route in current["routes"]:
        say(f"  existing route {route['pattern']} -> {route.get('script')}")


def apply(cf: Cloudflare, settings: dict, create_secret: bool) -> None:
    status = cloud_run_status()
    for service, state in status.items():
        say(f"{service}: {state}")
    if any(s != "ready" for s in status.values()):
        die("both Production Cloud Run services must be ready with BILLIE_ORIGIN_AUTH_SECRET bound before public routing")
    value = origin_secret(create_secret)
    current = plan(cf, settings)
    STATE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    state_file = STATE_DIR / f"state-{dt.datetime.now(dt.UTC).strftime('%Y%m%dT%H%M%SZ')}.json"
    state_file.write_text(json.dumps(current, indent=2))
    state_file.chmod(0o600)
    say(f"recorded prior DNS records and routes in {state_file}")

    # worker.mjs re-exports the Coordinator Durable Object from coordinator.mjs, so both modules go up.
    # The Durable Object binding, its migration, the cron trigger and the optional send_email binding are
    # created by `wrangler deploy` (docs/campaigns/local-first-production/FAILOVER_PROTOCOL.md); keeping
    # those binding types here means re-running activate never drops them.
    metadata = {"main_module": "worker.mjs", "compatibility_date": settings["compatibility_date"],
                "bindings": [{"type": "plain_text", "name": k, "text": v} for k, v in settings["vars"].items()],
                "keep_bindings": list(KEEP_BINDINGS)}
    body, kind = multipart([("metadata", "metadata.json", json.dumps(metadata).encode(), "application/json")] +
                           [(name, name, (HERE / name).read_bytes(), "application/javascript+module")
                            for name in WORKER_MODULES])
    cf.call("PUT", f"/accounts/{cf.account}/workers/scripts/{settings['name']}", body, kind)
    cf.call("PUT", f"/accounts/{cf.account}/workers/scripts/{settings['name']}/secrets",
            {"name": "ORIGIN_AUTH_SECRET", "text": value, "type": "secret_text"})
    say("uploaded the worker and its origin secret")

    created = {"records": [], "routes": []}
    for host in current["hosts"]:
        record = {"type": "AAAA", "name": host, "content": WORKER_ONLY_ADDRESS, "proxied": True, "ttl": 1,
                  "comment": COMMENT}
        existing = current["records"][host]
        if existing:
            for old in existing[1:]:
                cf.call("DELETE", f"/zones/{cf.zone}/dns_records/{old['id']}")
            result = cf.call("PUT", f"/zones/{cf.zone}/dns_records/{existing[0]['id']}", record)
        else:
            result = cf.call("POST", f"/zones/{cf.zone}/dns_records", record)
        created["records"].append(result["id"])
        if not any(r["pattern"] == f"{host}/*" for r in current["routes"]):
            route = cf.call("POST", f"/zones/{cf.zone}/workers/routes",
                            {"pattern": f"{host}/*", "script": settings["name"]})
            created["routes"].append(route["id"])
        else:
            for r in current["routes"]:
                if r["pattern"] == f"{host}/*":
                    cf.call("PUT", f"/zones/{cf.zone}/workers/routes/{r['id']}",
                            {"pattern": r["pattern"], "script": settings["name"]})
    current["created"] = created
    state_file.write_text(json.dumps(current, indent=2))
    say("DNS records and worker routes applied; verifying")
    verify(settings)
    say(f"rollback: ops/cloudflare/activate.sh --rollback {state_file}")


def switch_website(cf: Cloudflare, settings: dict) -> None:
    """Replace only the existing apex Worker route, leaving DNS and www untouched."""
    verify(settings)
    hosts = settings["vars"]
    apex = hosts["WEBSITE_HOST"]
    required = (("/", 200), ("/features", 200), ("/about", 200), ("/download", 200),
                ("/users/sign_in", 200), ("/users/sign_up", 200), ("/privacy", 200),
                ("/terms", 200), ("/api/client/v1/account", 401))

    def check(host):
        for path, expected in required:
            status, _ = fetch_status(f"https://{host}{path}")
            if status != expected:
                raise RuntimeError(f"{host}{path} returned {status}; expected {expected}")

    check(hosts["RAILS_HOST"])
    routes = [route for route in cf.routes() if route["pattern"] == f"{apex}/*"]
    if len(routes) != 1:
        die("expected exactly one existing apex Worker route")
    route = routes[0]
    if route.get("script") == settings["name"]:
        check(apex)
        return
    if route.get("script") != "billieweather-site":
        die("the apex is managed by an unexpected Worker; review the current route")
    STATE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    state = STATE_DIR / f"apex-{dt.datetime.now(dt.UTC).strftime('%Y%m%dT%H%M%S%fZ')}.json"
    with state.open("x") as handle:
        json.dump({"hosts": [], "routes": routes, "records": {}}, handle)
    say(f"apex rollback: ops/cloudflare/activate.sh --rollback {state}")
    cf.call("PUT", f"/zones/{cf.zone}/workers/routes/{route['id']}",
            {"pattern": route["pattern"], "script": settings["name"]})
    try:
        check(apex)
    except RuntimeError:
        rollback(cf, str(state))
        raise
    say(f"{apex} now serves the Production Rails application")


def rollback(cf: Cloudflare, state_path: str) -> None:
    state = json.loads(Path(state_path).read_text())
    created = state.get("created", {"records": [], "routes": []})
    for route_id in created["routes"]:
        cf.call("DELETE", f"/zones/{cf.zone}/workers/routes/{route_id}")
    for route in state["routes"]:  # restore routes that pointed elsewhere before
        cf.call("PUT", f"/zones/{cf.zone}/workers/routes/{route['id']}",
                {"pattern": route["pattern"], **({"script": route["script"]} if route.get("script") else {})})
    for host in state["hosts"]:
        previous = state["records"][host]
        for record in cf.records(host):
            if record.get("comment") == COMMENT:
                cf.call("DELETE", f"/zones/{cf.zone}/dns_records/{record['id']}")
        for old in previous:
            cf.call("POST", f"/zones/{cf.zone}/dns_records",
                    {k: old[k] for k in ("type", "name", "content", "proxied", "ttl") if k in old}
                    | ({"comment": old["comment"]} if old.get("comment") else {}))
    say("restored the recorded DNS records and routes; the wildcard record serves these hosts again if none existed")


def fetch_status(url: str) -> tuple[int, str]:
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):  # noqa: ANN002, ANN003
            return None
    opener = urllib.request.build_opener(NoRedirect)
    try:
        with opener.open(urllib.request.Request(url, method="GET", headers={"User-Agent": USER_AGENT}), timeout=20) as response:
            return response.status, response.headers.get("location", "")
    except urllib.error.HTTPError as error:
        return error.code, error.headers.get("location", "")
    except urllib.error.URLError as error:
        return 0, str(error.reason)


def verify(settings: dict) -> None:
    v = settings["vars"]
    checks = [
        (f"https://{v['RAILS_HOST']}/up", {200}),
        (f"https://{v['RAILS_HOST']}/api/client/v1/account", {401}),
        (f"https://{v['IDENTITY_HOST']}/health", {200}),
        (f"{v['RAILS_ORIGIN']}/api/client/v1/account", {403}),
        (f"{v['IDENTITY_ORIGIN']}/v1/config", {403}),
    ]
    failed = 0
    for url, expected in checks:
        code, location = fetch_status(url)
        ok = code in expected
        failed += not ok
        extra = f" -> {location}" if location else ""
        say(f"  {'ok ' if ok else 'FAIL'} {code} {url}{extra} (expected {sorted(expected)})")
    if failed:
        die(f"{failed} verification check(s) failed; see docs/infrastructure/DOMAIN_AND_CLOUDFLARE.md")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="read and print the plan (default)")
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--switch-website", action="store_true", help="after API and Identity acceptance, switch only the apex route to Rails")
    mode.add_argument("--verify", action="store_true", help="public checks only; needs no Cloudflare token")
    mode.add_argument("--rollback", metavar="STATE_FILE")
    parser.add_argument("--init-origin-secret", action="store_true",
                        help="with --apply: create the Secret Manager origin secret if it has no version")
    args = parser.parse_args()
    settings = config()
    if args.verify:
        return verify(settings)
    cf = Cloudflare()
    if args.switch_website:
        return switch_website(cf, settings)
    if args.rollback:
        return rollback(cf, args.rollback)
    if args.apply:
        return apply(cf, settings, args.init_origin_secret)
    show(plan(cf, settings), settings)
    for service, state in cloud_run_status().items():
        say(f"{service}: {state}")
    say("dry run only; rerun with --apply to change Cloudflare")


if __name__ == "__main__":
    main()
