"""Release verification for administrator access (docs/audits/ADMIN_DEMO_STUDIO_REGRESSION_AUDIT.md).

`/up` answering 200 says nothing about whether the admin area works: on 2026-12-04 a deploy dropped
BILLIE_ADMIN_OWNER_IDS, every admin page answered 404 and every health check stayed green. This checks, against
the serving revision:

  1. live env       every revision serving billie-<env>-rails carries exactly the reviewed administrator list
                    (ops/cloud-run/admin_identities.json; gcloud, read-only; the list is uids, not secrets)
  2. identities     Production only: each reviewed uid resolves to exactly one real (non-synthetic) account, read
                    through a read-only database session (ops/release_db.py; default_transaction_read_only=on)
  3. anonymous      signed-out requests to the admin pages are refused (sign-in redirect or 404), never served
  4. ordinary user  a signed-in non-administrator (a synthetic Explore Demo account from POST /demo, the public
                    flow; such accounts are cleaned up within a day) can open /app but gets 404 on every admin page

Authorized access is proven by 1 + 2 together with the commit's in-process authenticated suite
(test/integration/admin_feature_inventory_test.rb: a signed-in administrator gets 200 on every admin page and the
navigation lists them). A Production browser session as admin@ needs that account's password and is not automated.

  admin_access.py check <base-url> [--environment prod|dev] [--skip-database] [--skip-ordinary-session]
"""

import argparse
import html
import json
import re
import subprocess
import sys
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import HTTPCookieProcessor, HTTPRedirectHandler, Request, build_opener

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "cloud-run"))
import env_guard  # noqa: E402

FEATURES = HERE / "production-features.json"
PROJECT, REGION = "billieweather", "us-east5"
USER_AGENT = "curl/8 billie-release-gate"


def admin_paths(features=FEATURES):
    """(path, anonymous expectation) for every admin probe in the administrator_access feature."""
    for feature in json.loads(Path(features).read_text())["required"]:
        if feature["id"] == "administrator_access":
            return [(probe["path"], probe["expect"]) for probe in feature["probes"]]
    raise ValueError("production-features.json lacks administrator_access")


def _gcloud(*args):
    return json.loads(subprocess.check_output(["gcloud", *args, "--format=json"], text=True))


def check_live_env(environment, gcloud=_gcloud):
    expected = ",".join(env_guard.admin_owner_ids(environment))
    service = f"billie-{environment}-rails"
    svc = gcloud("run", "services", "describe", service, "--project", PROJECT, "--region", REGION)
    serving = [t["revisionName"] for t in svc.get("status", {}).get("traffic", []) if t.get("percent") and t.get("revisionName")]
    if not serving:
        return [f"live env: no serving revision for {service}"], []
    problems, passed = [], []
    for name in serving:
        rev = gcloud("run", "revisions", "describe", name, "--project", PROJECT, "--region", REGION)
        env = {e["name"]: e.get("value") for c in rev["spec"]["containers"] for e in c.get("env", [])}
        if env.get("BILLIE_ADMIN_OWNER_IDS") != expected:
            state = "missing" if "BILLIE_ADMIN_OWNER_IDS" not in env else "different from the reviewed list"
            problems.append(f"live env: {name} BILLIE_ADMIN_OWNER_IDS {state}")
        else:
            passed.append(f"live env: {name} carries the reviewed administrators")
    return problems, passed


def check_identities(environment, query=None):
    """Each reviewed uid is exactly one real account (read-only session)."""
    uids = env_guard.admin_owner_ids(environment)
    if query is None:
        sys.path.insert(0, str(HERE))
        import release_db
        from infrastructure import sql

        session = release_db.libpq_env(release_db.production_url(), read_only=True)

        def query(statement):
            return sql(session, statement)
    listed = ",".join(f"'{uid}'" for uid in uids)  # validated UUIDs only (env_guard.OWNER_UID)
    found = query(f"""SELECT count(*) FROM users WHERE finance_owner_uid IN ({listed})
                       AND email NOT LIKE '%@studio.billieweather.invalid' AND email NOT LIKE '%@demo.billieweather.invalid'""")
    if int(str(found).strip()) != len(uids):
        return [f"identities: {found} of {len(uids)} reviewed administrators exist as real accounts"], []
    return [], [f"identities: {len(uids)} reviewed administrator account(s) exist"]


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Client:
    def __init__(self, base, headers=None):
        self.base, self.headers = base.rstrip("/"), dict(headers or {})
        self.opener = build_opener(HTTPCookieProcessor(CookieJar()), _NoRedirect)

    def request(self, path, data=None):
        body = urlencode(data).encode() if data is not None else None
        req = Request(self.base + path, data=body, headers={"User-Agent": USER_AGENT, "Accept": "text/html", **self.headers})
        try:
            with self.opener.open(req, timeout=240) as response:
                return response.status, response.headers.get("Location", ""), response.read().decode("utf-8", "replace")
        except HTTPError as error:
            return error.code, error.headers.get("Location", ""), ""


def refused(status, location, expect):
    if expect == "redirect_sign_in":
        return status == 404 or (300 <= status < 400 and "/users/sign_in" in location)
    return status == expect


def check_anonymous(client, paths):
    problems, passed = [], []
    for path, expect in paths:
        status, location, _ = client.request(path)
        (passed if refused(status, location, expect) else problems).append(
            f"anonymous {path} {status}" + ("" if refused(status, location, expect) else f" (expected {expect})"))
    return problems, passed


def check_ordinary_session(client, paths):
    status, _, page = client.request("/")
    token = re.search(r'<meta name="csrf-token" content="([^"]+)"', page or "")
    if status != 200 or not token:
        return [f"ordinary session: home page {status} without a CSRF token"], []
    status, location, _ = client.request("/demo", {"authenticity_token": html.unescape(token.group(1))})
    if not (300 <= status < 400 and location.rstrip("/").endswith("/app")):
        return [f"ordinary session: POST /demo {status} -> {location or 'no redirect'} (rate limited or unavailable?)"], []
    status, _, _ = client.request("/app")
    if status != 200:
        return [f"ordinary session: /app {status}; the synthetic account is not signed in"], []
    problems, passed = [], ["ordinary session: signed in (/app 200)"]
    for path, _ in paths:
        status, _, _ = client.request(path)
        (passed if status == 404 else problems).append(
            f"ordinary user {path} {status}" + ("" if status == 404 else " (expected 404)"))
    return problems, passed


def identity_token():
    return subprocess.check_output(["gcloud", "auth", "print-identity-token", "--quiet"], text=True).strip()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("command", choices=["check"])
    parser.add_argument("base_url")
    parser.add_argument("--environment", choices=["prod", "dev"], default="prod")
    parser.add_argument("--skip-database", action="store_true", help="skip the read-only identity lookup")
    parser.add_argument("--skip-ordinary-session", action="store_true", help="skip the POST /demo session check")
    args = parser.parse_args(argv)
    # The Development services are IAM-private: requests carry the caller's identity token.
    headers = {"X-Serverless-Authorization": "Bearer " + identity_token()} if args.environment == "dev" else {}
    paths = admin_paths()
    problems, passed = check_live_env(args.environment)
    if args.environment == "prod" and not args.skip_database:
        failed, ok = check_identities("prod")
        problems, passed = problems + failed, passed + ok
    failed, ok = check_anonymous(Client(args.base_url, headers), paths)
    problems, passed = problems + failed, passed + ok
    if not args.skip_ordinary_session:
        failed, ok = check_ordinary_session(Client(args.base_url, headers), paths)
        problems, passed = problems + failed, passed + ok
    if problems:
        print("administrator access NOT verified: " + "; ".join(problems))
        return 1
    print("administrator access ok: " + "; ".join(passed))
    return 0


if __name__ == "__main__":
    sys.exit(main())
