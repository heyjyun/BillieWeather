"""Cloudflare steps for the billieweather.com website. Run through ops/cloudflare/site/deploy.sh.
(Named website.py, not site.py, so it never shadows the Python standard library's site module.)

  plan                 read-only: current records, Worker custom domains, redirect rule, permission probe
  prepare              record the current state, then delete the apex/www A/AAAA/CNAME records (Porkbun
                       URL forwarding) so Worker Custom Domains can attach. Prints the state file path.
  finish STATE         install the canonical redirect rule (www -> apex, http -> https), then verify
  verify [STATE]       public HTTPS checks only (no token). With STATE, api./id. must answer as before.
  rollback STATE [--delete-worker]
                       remove the redirect rule and the Worker custom domains, restore the recorded records

Environment (the owner's, never stored): CLOUDFLARE_API_TOKEN (never printed), CLOUDFLARE_ACCOUNT_ID,
CLOUDFLARE_ZONE_ID. Docs: docs/infrastructure/WEBSITE.md
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

API = "https://api.cloudflare.com/client/v4"
APEX = "billieweather.com"
WWW = "www.billieweather.com"
HOSTS = (APEX, WWW)
WORKER = "billieweather-site"
STATE_DIR = Path.home() / "BillieWeather-Releases" / "cloudflare"
USER_AGENT = "billieweather-site-deploy/1"  # Cloudflare's browser check refuses the Python-urllib default
CONFLICT_TYPES = {"A", "AAAA", "CNAME"}  # MX/TXT/CAA on the apex (mail, SPF, DKIM, verification) stay
REDIRECT_PHASE = "http_request_dynamic_redirect"
RULE_REF = "billieweather_site_canonical"
RULE = {
    "ref": RULE_REF,
    "description": "billieweather.com website: www and plain HTTP to https://billieweather.com (ops/cloudflare/site)",
    "expression": f'(http.host eq "{WWW}") or (http.host eq "{APEX}" and not ssl)',
    "action": "redirect",
    "action_parameters": {"from_value": {
        "status_code": 301,
        "target_url": {"expression": f'concat("https://{APEX}", http.request.uri.path)'},
        "preserve_query_string": True,
    }},
    "enabled": True,
}
SITE_PAGES = ("/", "/privacy", "/terms", "/download", "/support")
# api./id. must answer exactly as they did before the website change (whatever the edge activation state).
UNAFFECTED = (f"https://api.{APEX}/up", f"https://api.{APEX}/api/client/v1/account", f"https://id.{APEX}/health")
REQUIRED_HEADERS = ("strict-transport-security", "content-security-policy", "x-content-type-options",
                    "referrer-policy", "permissions-policy")


def say(text: str) -> None:
    print(text, flush=True)


class Failure(Exception):
    pass


def die(text: str) -> None:
    print(f"site: {text}", file=sys.stderr)
    sys.exit(1)


class Cloudflare:
    def __init__(self) -> None:
        self.token = os.environ.get("CLOUDFLARE_API_TOKEN", "")
        self.account = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "")
        self.zone = os.environ.get("CLOUDFLARE_ZONE_ID", "")
        if not (self.token and self.account and self.zone):
            die("set CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_ZONE_ID")

    def call(self, method: str, path: str, body: dict | None = None, missing_ok: bool = False):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(API + path, data=data, method=method)
        request.add_header("Authorization", "Bearer " + self.token)
        request.add_header("User-Agent", USER_AGENT)
        if data is not None:
            request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                payload = json.loads(response.read() or b"{}")
        except urllib.error.HTTPError as error:
            if missing_ok and error.code == 404:
                return None
            try:
                errors = json.loads(error.read()).get("errors", [])
            except ValueError:
                errors = []
            codes = ", ".join(f"{e.get('code')}: {e.get('message')}" for e in errors) or "no detail"
            raise Failure(f"Cloudflare {method} {path.split('?')[0]} -> HTTP {error.code} ({codes})") from None
        if not payload.get("success", True):
            raise Failure(f"Cloudflare {method} {path.split('?')[0]} failed: {payload.get('errors')}")
        return payload.get("result")

    def records(self, name: str) -> list[dict]:
        return self.call("GET", f"/zones/{self.zone}/dns_records?name={name}&per_page=100") or []

    def domains(self) -> list[dict]:
        return self.call("GET", f"/accounts/{self.account}/workers/domains?zone_id={self.zone}") or []

    def redirect_entrypoint(self) -> dict | None:
        return self.call("GET", f"/zones/{self.zone}/rulesets/phases/{REDIRECT_PHASE}/entrypoint", missing_ok=True)


def conflicting(records: list[dict]) -> list[dict]:
    return [r for r in records if r.get("type") in CONFLICT_TYPES and not (r.get("meta") or {}).get("read_only")]


def restorable(record: dict) -> dict:
    out = {k: record[k] for k in ("type", "name", "content", "proxied", "ttl") if k in record}
    if record.get("comment"):
        out["comment"] = record["comment"]
    return out


def our_rule(entrypoint: dict | None) -> dict | None:
    return next((r for r in (entrypoint or {}).get("rules") or [] if r.get("ref") == RULE_REF), None)


def snapshot(cf: Cloudflare) -> dict:
    entrypoint = cf.redirect_entrypoint()
    return {
        "taken_at": dt.datetime.now(dt.UTC).isoformat(),
        "worker": WORKER,
        "records": {host: cf.records(host) for host in HOSTS},
        "worker_domains": [d for d in cf.domains() if d.get("hostname") in HOSTS],
        "redirect_rules": (entrypoint or {}).get("rules") or [],
        "public": {url: list(fetch(url)[:2]) for url in UNAFFECTED + tuple(f"https://{h}/" for h in HOSTS)},
    }


def plan(cf: Cloudflare) -> None:
    state = snapshot(cf)  # every read the deploy needs; fails here, before any change, on a missing permission
    for host in HOSTS:
        for record in state["records"][host]:
            mark = "  DELETE" if record in conflicting(state["records"][host]) else "  keep  "
            say(f"{mark} {record['type']:5} {host} -> {record['content']} proxied={record.get('proxied')}")
        say(f"  ADD    Worker custom domain {host} -> {WORKER}")
    for domain in state["worker_domains"]:
        say(f"  existing custom domain {domain['hostname']} -> {domain.get('service')}")
    say(f"  redirect rules now: {len(state['redirect_rules'])}; "
        f"{'UPDATE' if our_rule({'rules': state['redirect_rules']}) else 'ADD'} rule {RULE_REF}: {RULE['expression']}")
    for url, (code, location) in state["public"].items():
        say(f"  now {code} {url}{' -> ' + location if location else ''}")
    say("dry run only; nothing changed")


def prepare(cf: Cloudflare, approval: str, commit: str, public_only: bool = False, public_legal: bool = False) -> Path:
    state = snapshot(cf)
    state.update({"approval": approval, "commit": commit, "public_only": public_only, "public_legal": public_only and public_legal,
                  "deleted_records": []})
    STATE_DIR.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = STATE_DIR / f"site-state-{dt.datetime.now(dt.UTC).strftime('%Y%m%dT%H%M%SZ')}.json"
    write_state(path, state)
    say(f"STATE {path}")  # printed before any change so deploy.sh can roll back from a partial failure
    for host in HOSTS:
        for record in conflicting(state["records"][host]):
            cf.call("DELETE", f"/zones/{cf.zone}/dns_records/{record['id']}")
            state["deleted_records"].append(restorable(record))
            write_state(path, state)
            say(f"deleted {record['type']} {host} -> {record['content']}")
    return path


def write_state(path: Path, state: dict) -> None:
    path.write_text(json.dumps(state, indent=2))
    path.chmod(0o600)


def install_rule(cf: Cloudflare) -> str:
    entrypoint = cf.redirect_entrypoint()
    existing = our_rule(entrypoint)
    if entrypoint is None or not entrypoint.get("rules"):
        # No redirect rules in the zone: creating (or filling an empty) entry point replaces nothing.
        cf.call("PUT", f"/zones/{cf.zone}/rulesets/phases/{REDIRECT_PHASE}/entrypoint", {"rules": [RULE]})
        return "created"
    if existing:
        cf.call("PATCH", f"/zones/{cf.zone}/rulesets/{entrypoint['id']}/rules/{existing['id']}", RULE)
        return "updated"
    cf.call("POST", f"/zones/{cf.zone}/rulesets/{entrypoint['id']}/rules", RULE)  # appended; others untouched
    return "added"


def remove_rule(cf: Cloudflare) -> bool:
    entrypoint = cf.redirect_entrypoint()
    existing = our_rule(entrypoint)
    if not existing:
        return False
    cf.call("DELETE", f"/zones/{cf.zone}/rulesets/{entrypoint['id']}/rules/{existing['id']}")
    return True


def rollback(cf: Cloudflare, state_path: str, delete_worker: bool) -> None:
    state = json.loads(Path(state_path).read_text())
    if remove_rule(cf):
        say(f"removed redirect rule {RULE_REF}")
    before = {d.get("id") for d in state.get("worker_domains", [])}
    for domain in cf.domains():
        if domain.get("hostname") in HOSTS and domain.get("service") == WORKER and domain.get("id") not in before:
            cf.call("DELETE", f"/accounts/{cf.account}/workers/domains/{domain['id']}")  # also drops its DNS record
            say(f"detached custom domain {domain['hostname']}")
    for host in HOSTS:
        present = {(r["type"], r["content"]) for r in cf.records(host)}
        for record in state.get("deleted_records", []):
            if record["name"] == host and (record["type"], record["content"]) not in present:
                cf.call("POST", f"/zones/{cf.zone}/dns_records", record)
                say(f"restored {record['type']} {host} -> {record['content']}")
    if delete_worker:
        cf.call("DELETE", f"/accounts/{cf.account}/workers/scripts/{WORKER}", missing_ok=True)
        say(f"deleted Worker {WORKER}")
    say("rollback applied; the hostnames serve the previous forwarding again once the edge picks it up (seconds)")


def fetch(url: str) -> tuple[int, str, dict]:
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):  # noqa: ANN002, ANN003
            return None
    opener = urllib.request.build_opener(NoRedirect)
    request = urllib.request.Request(url, method="GET", headers={"User-Agent": USER_AGENT})
    try:
        with opener.open(request, timeout=20) as response:
            return response.status, response.headers.get("location", ""), {k.lower(): v for k, v in response.headers.items()}
    except urllib.error.HTTPError as error:
        return error.code, error.headers.get("location", ""), {k.lower(): v for k, v in error.headers.items()}
    except urllib.error.URLError as error:
        return 0, str(error.reason), {}


def checks(state: dict | None) -> list[tuple[str, callable]]:
    def page(code: int, location: str, headers: dict) -> str | None:
        if code != 200 or location:
            return f"{code}{' -> ' + location if location else ''}, expected 200"
        missing = [h for h in REQUIRED_HEADERS if h not in headers]
        return f"missing headers {missing}" if missing else None

    def redirect(target: str):
        return lambda code, location, _h: None if code == 301 and location == target else \
            f"{code} -> {location or '-'}, expected 301 -> {target}"

    public_only = (state or {}).get("public_only", False)
    # A public-only build carries the policies once site/legal-approved.json approves them.
    public_legal = public_only and (state or {}).get("public_legal", False)
    legal = ("/privacy", "/terms") if public_legal else ()
    out = [(f"https://{APEX}{p}", page) for p in (("/", "/features", "/about", "/support", "/download", *legal) if public_only else SITE_PAGES)]
    if public_only:
        for path in (() if public_legal else ("/privacy", "/terms")) + ("/users/sign_in", "/users/sign_up"):
            out.append((f"https://{APEX}{path}", lambda c, _l, _h: None if c == 404 else f"{c}, expected 404"))
    out += [
        (f"https://{APEX}/no-such-page-billie", lambda c, _l, _h: None if c == 404 else f"{c}, expected 404"),
        (f"https://{WWW}/privacy?ref=check", redirect(f"https://{APEX}/privacy?ref=check")),
        (f"https://{WWW}/", redirect(f"https://{APEX}/")),
        (f"http://{APEX}/terms", redirect(f"https://{APEX}/terms")),
    ]
    for url, before in ((state or {}).get("public") or {}).items():
        if url in UNAFFECTED:
            out.append((url, lambda c, l, _h, b=before: None if [c, l] == b else f"{c} {l}, before {b[0]} {b[1]}"))
    return out


def verify(state: dict | None, attempts: int = 1, wait: int = 15) -> None:
    for attempt in range(1, attempts + 1):
        results = []
        for url, check in checks(state):
            code, location, headers = fetch(url)
            results.append((url, code, check(code, location, headers)))
        failures = sum(problem is not None for _u, _c, problem in results)
        for url, code, problem in results:
            if problem or not failures or attempt == attempts:
                say(f"  {'ok  ' if problem is None else 'FAIL'} {url}: {problem or code}")
        if not failures:
            say("website verified")
            return
        if attempt < attempts:
            say(f"{failures} check(s) not passing yet (certificate/edge propagation); retrying in {wait}s "
                f"[{attempt}/{attempts}]")
            time.sleep(wait)
    raise Failure(f"{failures} website check(s) failed")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("plan")
    p = sub.add_parser("prepare")
    p.add_argument("--approval", required=True)
    p.add_argument("--commit", required=True)
    p.add_argument("--public-only", action="store_true")
    p.add_argument("--public-legal", action="store_true")
    p = sub.add_parser("finish")
    p.add_argument("state")
    p = sub.add_parser("verify")
    p.add_argument("state", nargs="?")
    p.add_argument("--attempts", type=int, default=1)
    p = sub.add_parser("rollback")
    p.add_argument("state")
    p.add_argument("--delete-worker", action="store_true")
    args = parser.parse_args()
    try:
        if args.cmd == "verify":
            return verify(json.loads(Path(args.state).read_text()) if args.state else None, args.attempts)
        cf = Cloudflare()
        if args.cmd == "plan":
            return plan(cf)
        if args.cmd == "prepare":
            prepare(cf, args.approval, args.commit, args.public_only, args.public_legal)
            return None
        if args.cmd == "finish":
            say(f"redirect rule {RULE_REF}: {install_rule(cf)}")
            return verify(json.loads(Path(args.state).read_text()), attempts=20)
        if args.cmd == "rollback":
            return rollback(cf, args.state, args.delete_worker)
    except Failure as error:
        die(str(error))
    return None


if __name__ == "__main__":
    main()
