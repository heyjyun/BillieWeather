#!/usr/bin/env python3
"""Create (once) and deploy the hosted Production Identity service on Render. Credentials never printed.

  ops/release_identity.py plan                 what would be created; checks the prerequisites only
  ops/release_identity.py create --commit SHA  create the Free web service from services/identity-api/render.yaml
                                               settings, Auto-Deploy off, then deploy SHA and verify it

Prerequisites (the owner's, nothing here bypasses them):
  POSTMARK_API_TOKEN   a Postmark *server* token, in this process's environment only
  MAIL_FROM            a sender (address or domain) that Postmark has verified, e.g. "BillieWeather <no-reply@…>"
The Production runtime role billie_identity_runtime must exist (ops/release_db.py migrate creates it). Its
password is rotated here (ALTER ROLE as the owner) and written only into the new service's environment.
Email verification stays required; Google sign-in stays off unless both Google variables are added later.
"""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import ssl
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import quote

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from infrastructure import OperationError, sql  # noqa: E402
import release_db  # noqa: E402

NAME = "billieweather-identity-api"
REGION = "ohio"          # next to Neon Production (aws us-east-2)
OWNER = "tea-db9b21tg1s2s7381ots0"
REPO = "https://github.com/heyjyun/BillieWeather"
APP_ORIGINS = "tauri://localhost,http://tauri.localhost,https://tauri.localhost"


def api(method, path, body=None):
    config = (Path.home() / ".render/cli.yaml").read_text()
    token = re.search(r"^\s+key:\s*(\S+)", config, re.M).group(1)
    request = urllib.request.Request("https://api.render.com/v1" + path, method=method,
                                     data=json.dumps(body).encode() if body is not None else None,
                                     headers={"Authorization": f"Bearer {token}", "Accept": "application/json",
                                              "Content-Type": "application/json"})
    context = ssl.create_default_context(cafile=release_db.certificates())
    try:
        with urllib.request.urlopen(request, timeout=90, context=context) as response:
            raw = response.read()
            return json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        message = error.read()[:300].decode(errors="replace")
        raise OperationError(f"Render API {method} {path.split('?')[0]} → {error.code}: {message}") from None


def existing():
    for row in api("GET", f"/services?name={NAME}&limit=20"):
        service = row.get("service", row)
        if service.get("name") == NAME:
            return service
    return None


def prerequisites():
    problems = []
    token, sender = os.environ.get("POSTMARK_API_TOKEN", ""), os.environ.get("MAIL_FROM", "")
    if len(token) < 20:
        problems.append("POSTMARK_API_TOKEN (Postmark server token) is not in the environment")
    if not re.search(r"[^@\s<]+@[^@\s>]+\.[a-z]{2,}", sender, re.I):
        problems.append("MAIL_FROM (a Postmark-verified sender) is not in the environment")
    env, facts, _ = release_db.identity_report()
    if not facts["marker"]:
        problems.append("Production has no release marker yet (run ops/release.sh migrate first)")
    if "billie_identity_runtime" not in (facts["roles"] or []):
        problems.append("the billie_identity_runtime role does not exist yet (ops/release.sh migrate)")
    if token and not problems:
        # Postmark answers /server for a valid server token; nothing is sent.
        request = urllib.request.Request("https://api.postmarkapp.com/server",
                                         headers={"Accept": "application/json", "X-Postmark-Server-Token": token})
        try:
            with urllib.request.urlopen(request, timeout=30, context=ssl.create_default_context(cafile=release_db.certificates())) as r:
                if r.status != 200:
                    problems.append("Postmark did not accept the server token")
        except urllib.error.HTTPError:
            problems.append("Postmark did not accept the server token")
    return problems


def create(commit):
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise OperationError("Use the full release commit SHA")
    problems = prerequisites()
    if problems:
        raise OperationError("Identity prerequisites missing: " + "; ".join(problems))
    service = existing()
    if service is None:
        password = secrets.token_urlsafe(36)
        owner_env = release_db.libpq_env(release_db.production_url(), read_only=False)
        sql(owner_env, f"ALTER ROLE billie_identity_runtime PASSWORD '{password}'")
        pooled = release_db.PROD_DIRECT_HOST.replace(".", "-pooler.", 1)
        variables = {
            "IDENTITY_ENV": "production", "PYTHON_VERSION": "3.13.1",
            "DATABASE_URL": f"postgresql://billie_identity_runtime:{quote(password, safe='')}@{pooled}/{release_db.PROD_DB}"
                            "?sslmode=verify-full&sslrootcert=/etc/ssl/certs/ca-certificates.crt",
            "BILLIE_DB_ENV": "production", "BILLIE_DB_HOST": release_db.PROD_DIRECT_HOST,
            "BILLIE_DB_NAME": release_db.PROD_DB, "BILLIE_DB_TARGET_ID": release_db.PROD_TARGET,
            "CORS_ALLOWED_ORIGINS": APP_ORIGINS, "TOKEN_HMAC_KEY": secrets.token_urlsafe(48),
            "MAIL_DELIVERY": "postmark", "POSTMARK_API_TOKEN": os.environ["POSTMARK_API_TOKEN"],
            "MAIL_FROM": os.environ["MAIL_FROM"], "EMAIL_VERIFICATION_REQUIRED": "true",
            "TRUSTED_PROXY_HOPS": "1", "DB_POOL_MAX": "3"}
        del password
        body = {"type": "web_service", "name": NAME, "ownerId": OWNER, "repo": REPO, "branch": "main",
                "autoDeploy": "no", "rootDir": "services/identity-api",
                "envVars": [{"key": k, "value": v} for k, v in variables.items()],
                "serviceDetails": {"runtime": "python", "plan": "free", "region": REGION, "healthCheckPath": "/health",
                                   "envSpecificDetails": {
                                       "buildCommand": "pip install uv && uv sync --frozen --no-dev",
                                       "startCommand": "uv run --no-sync uvicorn identity_api.main:app --host 0.0.0.0 --port $PORT --no-access-log"}}}
        created = api("POST", "/services", body)
        service = created.get("service", created)
        variables.clear()
        print(f"Created {NAME} ({service['id']}), Free, {REGION}, Auto-Deploy off")
    if service.get("autoDeploy") not in ("no", None):
        api("PATCH", f"/services/{service['id']}", {"autoDeploy": "no"})
    deploy = api("POST", f"/services/{service['id']}/deploys", {"commitId": commit, "clearCache": "do_not_clear"})
    deploy_id = deploy.get("id") or deploy.get("deploy", {}).get("id")
    for _ in range(90):
        time.sleep(10)
        status = api("GET", f"/services/{service['id']}/deploys/{deploy_id}")["status"]
        if status == "live":
            break
        if status.endswith("failed") or status in ("canceled", "deactivated"):
            raise OperationError(f"Identity deploy {deploy_id} ended as {status} (render logs --resources {service['id']})")
    else:
        raise OperationError(f"Identity deploy {deploy_id} did not go live in 15 minutes")
    url = api("GET", f"/services/{service['id']}")["serviceDetails"]["url"]
    print(f"Identity live at {url} ({commit[:12]}). Pin it: BILLIE_PROD_IDENTITY_URL={url} and "
          f"BILLIE_PROD_RENDER_IDENTITY={service['id']} in ops/release-targets.env, then ops/release.sh identity {commit}")


def main():
    cli = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = cli.add_subparsers(dest="command", required=True)
    commands.add_parser("plan")
    commands.add_parser("create").add_argument("--commit", required=True)
    args = cli.parse_args()
    if args.command == "plan":
        service = existing()
        problems = prerequisites()
        print(f"service: {'exists ' + service['id'] if service else 'not created'}; region {REGION}; plan free; Auto-Deploy off")
        print("prerequisites: " + ("all present" if not problems else "MISSING — " + "; ".join(problems)))
        sys.exit(1 if problems else 0)
    create(args.commit)


if __name__ == "__main__":
    try:
        main()
    except OperationError as error:
        raise SystemExit(f"release_identity: {error}") from None
    except (KeyError, OSError, ValueError) as error:
        raise SystemExit(f"release_identity: operation failed ({type(error).__name__})") from None
