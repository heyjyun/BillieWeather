#!/usr/bin/env python3
"""Owner-run Production activation for BillieWeather on Cloud Run. Read-only unless a step says otherwise.

  activate_prod.py check [--commit SHA]        secrets, IAM, release gates, services (read-only)
  activate_prod.py credentials [--generate]    Postmark token + sender shape, Gemini S1 model access, S2/S3 live checks
  activate_prod.py settings OUT [--s2-model ID] [--s3-limits RPM,REQ,TOKENS,MICROS] ...
                                               write the deploy settings JSON (0600) with pinned versions;
                                               limits are optional (0 = no limit), Production AI is on unless
                                               --disable-production-ai
  activate_prod.py deploy SHA SETTINGS [--rails-image-commit C --identity-image-commit C]
                                               ops/release.sh deploy (Cloud Run; needs BILLIE_RELEASE_APPROVAL).
                                               The image commits are build-skip baselines: the commit each live
                                               service's image was BUILD at (derived from its digest's registry
                                               tag when omitted) — not the release commit, and not necessarily
                                               the last release (an unchanged service keeps an older image)
  activate_prod.py open-origins [--apply]      grant allUsers run.invoker on both services (domain cutover)
  activate_prod.py smoke [--commit SHA]        public end-to-end checks through billieweather.com; with
                                               --commit, also byte-compares every live public/*.js bundle
                                               against `git show SHA:public/<file>` (catches a stale origin
                                               serving an older commit, not caught by /up + account 401)

Every secret is read into process memory only, sent only in request headers, and never printed or written.
Output is one line per check: PASS, PENDING (owner action) or FAIL, ending in a summary.
"""
import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
from service import NUMBER, PROJECT, REGION  # noqa: E402
import env_guard  # noqa: E402

SM = f"https://secretmanager.googleapis.com/v1/projects/{PROJECT}/secrets/"
RUN = f"https://run.googleapis.com/v2/projects/{PROJECT}/locations/{REGION}/services/"
RAILS_SA = f"serviceAccount:billie-prod-rails@{PROJECT}.iam.gserviceaccount.com"
IDENTITY_SA = f"serviceAccount:billie-prod-identity@{PROJECT}.iam.gserviceaccount.com"
PUBLIC = {"rails": "https://api.billieweather.com", "identity": "https://id.billieweather.com"}
DIRECT = {kind: f"https://billie-prod-{kind}-{NUMBER}.{REGION}.run.app" for kind in ("rails", "identity")}

# secret -> (accessors, owner-supplied?)
SECRETS = {
    "billie-prod-rails-database-url": ({RAILS_SA}, False),
    "billie-prod-rails-signing-key": ({RAILS_SA}, False),
    "billie-prod-ai-primary-key": ({RAILS_SA}, False),
    "billie-prod-ai-deterministic-key": ({RAILS_SA}, False),
    "billie-prod-ai-key-derivation-salt": ({RAILS_SA}, False),
    "billie-prod-identity-database-url": ({IDENTITY_SA}, False),
    "billie-prod-identity-hmac-key": ({IDENTITY_SA}, False),
    "billie-prod-origin-auth-secret": ({RAILS_SA, IDENTITY_SA}, False),
    "billie-prod-gemini-model": ({RAILS_SA}, False),
    "billie-prod-postmark-token": ({RAILS_SA, IDENTITY_SA}, True),
    "billie-prod-mail-from": ({RAILS_SA, IDENTITY_SA}, True),
    "billie-prod-baie-s1-gemini-api-key": ({RAILS_SA}, True),
    "billie-prod-baie-s2-gemini-api-key": ({RAILS_SA}, True),
    "billie-prod-baie-s3-gemini-api-key": ({RAILS_SA}, True),
    "billie-prod-baie-key-registry": ({RAILS_SA}, True),
    # Google sign-in (docs/infrastructure/GOOGLE_SIGN_IN.md): one Production OAuth web client for both services,
    # and the Identity -> Rails Ed25519 assertion pair (private key to Identity only, public key to Rails only).
    "billie-prod-google-oauth-client-id": ({RAILS_SA, IDENTITY_SA}, True),
    "billie-prod-google-oauth-client-secret": ({RAILS_SA, IDENTITY_SA}, True),
    "billie-prod-identity-google-assertion-key": ({IDENTITY_SA}, False),
    "billie-prod-rails-identity-assertion-public-key": ({RAILS_SA}, False),
}
RAILS_VERSIONS = {"DATABASE_URL": "billie-prod-rails-database-url", "BILLIE_SECRET_KEY_BASE": "billie-prod-rails-signing-key",
                  "POSTMARK_API_TOKEN": "billie-prod-postmark-token", "MAIL_FROM": "billie-prod-mail-from",
                  "AI_CREDENTIALS_PRIMARY_KEY": "billie-prod-ai-primary-key",
                  "AI_CREDENTIALS_DETERMINISTIC_KEY": "billie-prod-ai-deterministic-key",
                  "AI_CREDENTIALS_KEY_DERIVATION_SALT": "billie-prod-ai-key-derivation-salt",
                  "BILLIE_ORIGIN_AUTH_SECRET": "billie-prod-origin-auth-secret",
                  "GOOGLE_CLIENT_ID": "billie-prod-google-oauth-client-id",
                  "GOOGLE_CLIENT_SECRET": "billie-prod-google-oauth-client-secret",
                  "BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY": "billie-prod-rails-identity-assertion-public-key"}
IDENTITY_VERSIONS = {"DATABASE_URL": "billie-prod-identity-database-url", "TOKEN_HMAC_KEY": "billie-prod-identity-hmac-key",
                     "POSTMARK_API_TOKEN": "billie-prod-postmark-token", "MAIL_FROM": "billie-prod-mail-from",
                     "BILLIE_ORIGIN_AUTH_SECRET": "billie-prod-origin-auth-secret",
                     "GOOGLE_CLIENT_ID": "billie-prod-google-oauth-client-id",
                     "GOOGLE_CLIENT_SECRET": "billie-prod-google-oauth-client-secret",
                     "GOOGLE_ASSERTION_PRIVATE_KEY": "billie-prod-identity-google-assertion-key"}

results = []


def report(status, name, detail=""):
    results.append(status)
    print(f"{status:<8} {name}{(' — ' + detail) if detail else ''}", flush=True)


def token():
    return subprocess.check_output(["gcloud", "auth", "print-access-token", "--quiet"], text=True).strip()


def api(url, method="GET", payload=None, headers=None):
    head = {"Authorization": "Bearer " + token(), "x-goog-user-project": PROJECT, "Content-Type": "application/json"}
    head.update(headers or {})
    body = json.dumps(payload).encode() if payload is not None else None
    with urlopen(Request(url, data=body, method=method, headers=head), timeout=30) as response:
        return json.load(response)


def latest_enabled(secret):
    """The highest ENABLED version number, or None. Metadata only."""
    try:
        listing = api(f"{SM}{secret}/versions?filter=state:ENABLED")
    except HTTPError as error:
        if error.code == 404:
            return None
        raise
    numbers = [int(v["name"].rsplit("/", 1)[1]) for v in listing.get("versions", [])]
    return max(numbers) if numbers else None


def secret_value(secret, version):
    payload = api(f"{SM}{secret}/versions/{version}:access")
    return base64.b64decode(payload["payload"]["data"], validate=True).decode().strip()


def http(url, headers=None, method="GET"):
    request = Request(url, method=method, headers=dict({"User-Agent": "billie-activation"}, **(headers or {})))
    started = time.monotonic()
    try:
        with urlopen(request, timeout=30) as response:
            return response.status, dict(response.headers), response.read(65536), time.monotonic() - started
    except HTTPError as error:
        return error.code, dict(error.headers), error.read(65536), time.monotonic() - started


def check(args):
    for secret, (accessors, owner) in SECRETS.items():
        version = latest_enabled(secret)
        if version is None:
            report("PENDING" if owner else "FAIL", f"secret {secret}", "owner must add a version" if owner else "no enabled version")
            continue
        policy = api(f"{SM}{secret}:getIamPolicy")
        members = {m for b in policy.get("bindings", []) if b["role"] == "roles/secretmanager.secretAccessor" for m in b["members"]}
        missing, extra = accessors - members, members - accessors
        problems = ([f"accessor missing for {', '.join(sorted(missing))}"] if missing else []) + \
                   ([f"unexpected accessor {', '.join(sorted(extra))}"] if extra else [])
        report("FAIL" if problems else "PASS", f"secret {secret} v{version}", "; ".join(problems))
    for kind in ("rails", "identity"):
        try:
            service = api(RUN + f"billie-prod-{kind}")
        except HTTPError as error:
            report("PENDING", f"service billie-prod-{kind}", f"not created yet (HTTP {error.code}); created by the deploy step")
            continue
        ready = service.get("latestReadyRevision") and service.get("latestReadyRevision") == service.get("latestCreatedRevision")
        scaling = service.get("scaling", {})
        report("PASS" if ready else "PENDING", f"service billie-prod-{kind}",
               f"ready={bool(ready)} min={scaling.get('minInstanceCount', 0)} max={scaling.get('maxInstanceCount')}")
    if args.commit:
        log = Path(os.environ.get("BILLIE_RELEASE_AUDIT", Path.home() / "BillieWeather-Releases/audit")) / args.commit / "gates.jsonl"
        passed = {}
        if log.exists():
            for line in log.read_text().splitlines():
                event = json.loads(line)
                passed[event["stage"]] = event.get("result")
        for stage in ("preflight", "backup", "rehearse", "migrate"):
            report("PASS" if passed.get(stage) == "passed" else "PENDING", f"release gate {stage} for {args.commit[:12]}",
                   "" if passed.get(stage) == "passed" else "run ops/release.sh " + stage + " " + args.commit)
        report("PASS" if production_deploy_recorded(log) else "PENDING", f"Cloud Run Production deploy for {args.commit[:12]}",
               "" if production_deploy_recorded(log) else "no verified Cloud Run deploy recorded (a Render fallback deploy does not count)")


def production_deploy_recorded(log):
    """The latest `deploy`/`verify-deploy` gate passed with the Cloud Run release-verification evidence. Render
    fallback deploys are `deploy-render-fallback`; pre-2026-12-05 Render deploys carry `Render web live …`."""
    if not log.exists():
        return False
    latest = None
    for line in log.read_text().splitlines():
        event = json.loads(line)
        if event.get("stage") in ("deploy", "verify-deploy"):
            latest = event
    return bool(latest) and latest.get("result") == "passed" and str(latest.get("evidence", "")).startswith("Cloud Run Production ")


def credentials(args):
    version = latest_enabled("billie-prod-postmark-token")
    sender = latest_enabled("billie-prod-mail-from")
    if version is None or sender is None:
        report("PENDING", "Postmark", "add billie-prod-postmark-token and billie-prod-mail-from versions")
    else:
        status, _, body, _ = http("https://api.postmarkapp.com/server",
                                  {"Accept": "application/json", "X-Postmark-Server-Token": secret_value("billie-prod-postmark-token", version)})
        report("PASS" if status == 200 else "FAIL", "Postmark server token", f"HTTP {status}")
        address = secret_value("billie-prod-mail-from", sender)
        shaped = re.fullmatch(r"(?:[^<>@\s]+ )?<?[^<>@\s]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}>?", address) is not None
        report("PASS" if shaped else "FAIL", "MAIL_FROM shape", "the sender must also be a confirmed Postmark sender signature")
        del address
    model = latest_enabled("billie-prod-gemini-model")
    for tier, secret in (("S3", "billie-prod-baie-s3-gemini-api-key"), ("S2", "billie-prod-baie-s2-gemini-api-key"),
                         ("S1", "billie-prod-baie-s1-gemini-api-key")):
        version = latest_enabled(secret)
        if version is None:
            report("PENDING", f"Gemini {tier} key", f"add a version to {secret}")
            continue
        command = [sys.executable, str(HERE / "verify_gemini.py"), "--secret", secret, "--version", str(version), "--tier", tier]
        if tier == "S3":
            command += ["--model-secret", f"billie-prod-gemini-model:{model}"]
        elif tier == "S1":
            # Model metadata only (GET v1beta/models/{id}): a decision request would be billable inference.
            command += ["--model", args.s1_model]
        elif args.s2_model:
            command += ["--model", args.s2_model]
        else:
            report("PENDING", "Gemini S2 model", "pass --s2-model with the flash-lite model ID")
            continue
        registry = latest_enabled("billie-prod-baie-key-registry")
        if registry:
            command += ["--registry", f"billie-prod-baie-key-registry:{registry}"]
        if args.generate and tier != "S1":
            command.append("--generate")
        result = subprocess.run(command, text=True, capture_output=True)
        verdict = result.stdout.strip().splitlines()[-1] if result.stdout.strip() else result.stderr.strip()[-200:]
        report("PASS" if result.returncode == 0 and "LIVE_VERIFIED" in verdict else "FAIL", f"Gemini {tier}", verdict[:200])


def settings(args):
    missing = []

    def versions(mapping):
        out = {}
        for key, secret in mapping.items():
            version = latest_enabled(secret)
            if version is None:
                missing.append(secret)
            else:
                out[key] = version
        return out

    def layer(tier, family, model, limits):
        parts = (limits or "0,0,0,0").split(",")
        if len(parts) != 4:
            raise SystemExit(f"--{tier.lower()}-limits takes RPM,MONTHLY_REQUESTS,MONTHLY_TOKENS,MONTHLY_COST_MICROS")
        return ",".join([tier, family, model, args.google_project or "", *parts])

    model = secret_value("billie-prod-gemini-model", latest_enabled("billie-prod-gemini-model"))
    layers = [layer("S3", "pro" if "-pro" in model else "flash", model, args.s3_limits)]
    if args.s2_model:
        layers.append(layer("S2", "flash-lite", args.s2_model, args.s2_limits or args.s3_limits))
    # S1 (Gemini Decisions) is bound only with its own limits and its own key; it never borrows S2/S3 limits or keys.
    if args.s1_limits:
        if latest_enabled("billie-prod-baie-s1-gemini-api-key") is None:
            missing.append("billie-prod-baie-s1-gemini-api-key")
        layers.append(layer("S1", "decision", args.s1_model, args.s1_limits))
    else:
        report("PASS", "Gemini S1 layer", "not bound (optional): pass --s1-limits 0,0,0,0 to bind it once its key exists")
    body = {"rails": {"origin": PUBLIC["rails"], "secret_versions": versions(RAILS_VERSIONS), "baie_layers": layers},
            "identity": {"origin": PUBLIC["identity"], "secret_versions": versions(IDENTITY_VERSIONS)}}
    if args.enable_web_google:
        body["rails"]["web_google_verified"] = True
    if args.enable_receivables:
        body["rails"]["receivables"] = True
    if args.enable_ask_billie_global:
        body["rails"]["ask_billie_global"] = True
    # Public self-registration: closed since the owner instruction of 2026-12-05 (private beta). Both services carry
    # the same value; --public-registration open reverses it (then update ops/production-features.json to match).
    registration = getattr(args, "public_registration", None) or "closed"
    if registration not in ("open", "closed"):
        raise SystemExit("--public-registration takes open or closed")
    body["rails"]["public_registration"] = body["identity"]["public_registration"] = registration
    report("PASS", "Public registration", registration)
    # Private Beta mail (owner decision 2026-12-05). Rails only; Identity stays MAIL_DELIVERY=postmark. Written only
    # when the flag is passed, so a plain settings run keeps today's behaviour.
    if getattr(args, "mail_delivery", None):
        body["rails"]["mail_delivery"] = args.mail_delivery
        report("PASS", "Rails mail delivery", args.mail_delivery)
    # Administrators come from the reviewed ops/cloud-run/admin_identities.json; deploy_prod.py refuses anything else.
    reviewed = env_guard.admin_owner_ids("prod")
    given = list(dict.fromkeys(uid.strip().lower() for uid in (getattr(args, "admin_owner_id", None) or [])))
    if given and sorted(given) != sorted(reviewed):
        raise SystemExit("--admin-owner-id differs from ops/cloud-run/admin_identities.json \"prod\"; change that file "
                         "in a reviewed commit instead")
    body["rails"]["admin_owner_ids"] = reviewed
    report("PASS", "Administrator access", f"{len(reviewed)} reviewed finance_owner_uid value(s)")
    # Removing a live variable needs an explicit authorization per name (env_guard.check_drops at deploy).
    for spec in getattr(args, "remove_env", None) or []:
        service, _, rest = spec.partition(":")
        variable, _, reference = rest.partition("=")
        if service not in body or not variable or not reference:
            raise SystemExit("--remove-env takes SERVICE:NAME=APPROVAL_REFERENCE (SERVICE is rails or identity)")
        body[service].setdefault("remove_env", {})[variable] = reference
        try:
            env_guard.validate_removals(body[service]["remove_env"])
        except ValueError as error:
            raise SystemExit(str(error))
    # Production AI is on by default (owner instruction, 2026-12-01); --disable-production-ai writes the off switch.
    body["rails"]["production_ai_live"] = not getattr(args, "disable_production_ai", False)
    if missing:
        raise SystemExit("Missing enabled versions: " + ", ".join(sorted(set(missing))))
    out = Path(args.out)
    out.touch(mode=0o600, exist_ok=False)
    out.write_text(json.dumps(body, indent=2) + "\n")
    report("PASS", f"settings written to {out}", "numbered versions only; no secret values")


def deploy(args):
    if not os.environ.get("BILLIE_RELEASE_APPROVAL", "").strip():
        raise SystemExit("Set BILLIE_RELEASE_APPROVAL to the owner's approval reference for this commit")
    env = dict(os.environ, BILLIE_CLOUD_RUN_SETTINGS=str(Path(args.settings).resolve()))
    env.pop("BILLIE_RELEASE_TARGET", None)
    for key, value in (("BILLIE_CLOUD_RUN_RAILS_IMAGE_COMMIT", args.rails_image_commit),
                       ("BILLIE_CLOUD_RUN_IDENTITY_IMAGE_COMMIT", args.identity_image_commit)):
        if value:
            env[key] = value
        else:
            env.pop(key, None)
    result = subprocess.run([str(ROOT / "ops/release.sh"), "deploy", args.commit], cwd=ROOT, env=env)
    report("PASS" if result.returncode == 0 else "FAIL", "ops/release.sh deploy", f"exit {result.returncode}")


def open_origins(args):
    for kind in ("rails", "identity"):
        name = f"billie-prod-{kind}"
        service = api(RUN + name)
        guarded = any(e["name"] == "BILLIE_ORIGIN_AUTH_SECRET" for e in service["template"]["containers"][0].get("env", []))
        if not guarded or service.get("latestReadyRevision") != service.get("latestCreatedRevision"):
            report("FAIL", f"{name} public invoker", "refused: the ready revision must carry the origin guard")
            continue
        if not args.apply:
            report("PENDING", f"{name} public invoker", "rerun with --apply after the Cloudflare routes are ready")
            continue
        policy = api(RUN + name + ":getIamPolicy")
        bindings = policy.setdefault("bindings", [])
        invoker = next((b for b in bindings if b["role"] == "roles/run.invoker"), None)
        if invoker is None:
            bindings.append({"role": "roles/run.invoker", "members": ["allUsers"]})
        elif "allUsers" not in invoker["members"]:
            invoker["members"].append("allUsers")
        api(RUN + name + ":setIamPolicy", "POST", {"policy": policy})
        report("PASS", f"{name} public invoker", "allUsers can invoke; the origin guard admits only the Worker")


def verify_bundles(commit):
    """Byte-compare every live public/*.js bundle against the committed source. A live origin can pass
    /up and the account-401 check while still serving an older commit's static files (the 2026-12-03
    billieweather.com-routed-to-a-stale-Cloud-Run-revision incident): /up only proves the process is
    healthy, not which commit's assets it is serving."""
    files = sorted(subprocess.check_output(["git", "ls-tree", "-r", commit, "--name-only", "--", "public"],
                                            cwd=ROOT, text=True).splitlines())
    files = [f for f in files if f.endswith(".js")]
    for path in files:
        name = path.split("/", 1)[1]
        expected = hashlib.sha256(subprocess.check_output(["git", "show", f"{commit}:{path}"], cwd=ROOT)).hexdigest()
        # Not http(): its 65536-byte cap truncates bundles over 64 KB (several of these run into the MB
        # range), which produced false FAILs here even though the live content matched.
        request = Request(PUBLIC["rails"] + "/" + name, headers={"User-Agent": "billie-activation"})
        try:
            with urlopen(request, timeout=45) as response:
                status, body = response.status, response.read()
        except HTTPError as error:
            status, body = error.code, error.read()
        actual = hashlib.sha256(body or b"").hexdigest()
        ok = status == 200 and actual == expected
        report("PASS" if ok else "FAIL", f"bundle {name}",
               "matches commit" if ok else f"HTTP {status}, sha256 {actual[:12]} != committed {expected[:12]}")


def smoke(args):
    if getattr(args, "commit", None):
        verify_bundles(args.commit)
    checks = [
        ("rails", "/up", {200}), ("rails", "/api/client/v1/account", {401}), ("rails", "/users/sign_in", {200}),
        ("identity", "/health", {200}), ("identity", "/v1/config", {200}),
    ]
    for kind, path, expected in checks:
        status, headers, body, seconds = http(PUBLIC[kind] + path)
        ok = status in expected
        detail = f"HTTP {status} in {seconds * 1000:.0f} ms"
        if ok and kind == "rails" and path == "/users/sign_in":
            hsts = {k.lower(): v for k, v in headers.items()}.get("strict-transport-security", "")
            ok = "max-age=" in hsts
            detail += "; HSTS " + ("present" if ok else "missing")
        if ok and path == "/v1/config":
            config = json.loads(body or b"{}")
            # Identity publishes email_verification (required|allowlist|disabled|unavailable) and mail_delivery.
            ok = config.get("email_verification") == "required" and config.get("mail_delivery") == "postmark"
            detail += (f"; email verification {config.get('email_verification')}, "
                       f"mail delivery {config.get('mail_delivery')}")
        report("PASS" if ok else "FAIL", f"{PUBLIC[kind]}{path}", detail)
    for kind, path in (("rails", "/api/client/v1/account"), ("identity", "/v1/config")):
        status, _, _, _ = http(DIRECT[kind] + path)
        report("PASS" if status in {401, 403} else "FAIL", f"direct {kind} origin refuses {path}", f"HTTP {status}")
    report("PENDING", "account acceptance",
           "register a synthetic account, verify the emailed code, sign in/out, reset password, sync, upload, AI Insight "
           "(docs/releases/: record the results)")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    c = sub.add_parser("check")
    c.add_argument("--commit")
    k = sub.add_parser("credentials")
    k.add_argument("--s2-model")
    k.add_argument("--s1-model", default="gemini-decision-1")
    k.add_argument("--generate", action="store_true", help="also send one 8-token synthetic generation per tier")
    s = sub.add_parser("settings")
    s.add_argument("out")
    s.add_argument("--s3-limits", default="0,0,0,0", help="RPM,MONTHLY_REQUESTS,MONTHLY_TOKENS,MONTHLY_COST_MICROS; 0 = no limit")
    s.add_argument("--s2-model")
    s.add_argument("--s2-limits")
    s.add_argument("--s1-model", default="gemini-decision-1")
    s.add_argument("--s1-limits")
    s.add_argument("--google-project")
    s.add_argument("--enable-web-google", action="store_true", help="show Google sign-in after validating the apex OAuth client")
    s.add_argument("--enable-receivables", action="store_true", help="enable Receivables Risk on Production Rails")
    s.add_argument("--enable-ask-billie-global", action="store_true",
                   help="enable the approved Ask Billie panel on Production Rails")
    s.add_argument("--public-registration", choices=("open", "closed"), default="closed",
                   help="public self-registration on Rails and Identity (closed: private beta, owner instruction 2026-12-05)")
    s.add_argument("--mail-delivery", choices=("suspended", "postmark"),
                   help="Rails only: suspended stops every automatic email attempt (Private Beta); postmark is the "
                        "default behaviour. Omit to leave the deployed behaviour unchanged")
    s.add_argument("--admin-owner-id", action="append", metavar="FINANCE_OWNER_UID",
                   help="optional cross-check: must equal ops/cloud-run/admin_identities.json \"prod\", which is always written")
    s.add_argument("--remove-env", action="append", metavar="SERVICE:NAME=APPROVAL",
                   help="authorize removing one live environment variable (protected configuration is refused)")
    s.add_argument("--enable-production-ai", action="store_true",
                   help="accepted for older runbooks; Production AI is on by default")
    s.add_argument("--disable-production-ai", action="store_true",
                   help="write BILLIE_PRODUCTION_AI_LIVE=0 (emergency off switch for real-data AI)")
    d = sub.add_parser("deploy")
    d.add_argument("commit")
    d.add_argument("settings")
    d.add_argument("--rails-image-commit", help="override the derived Rails image baseline (build commit)")
    d.add_argument("--identity-image-commit", help="override the derived Identity image baseline (build commit)")
    o = sub.add_parser("open-origins")
    o.add_argument("--apply", action="store_true")
    m = sub.add_parser("smoke")
    m.add_argument("--commit")
    args = parser.parse_args()
    if getattr(args, "commit", None) and not re.fullmatch(r"[0-9a-f]{40}", args.commit):
        parser.error("use a full 40-character commit")
    try:
        {"check": check, "credentials": credentials, "settings": settings, "deploy": deploy,
         "open-origins": open_origins, "smoke": smoke}[args.command](args)
    except (HTTPError, URLError) as error:
        report("FAIL", "Google or provider API", f"{type(error).__name__} {getattr(error, 'code', '')}".strip())
    summary = {status: results.count(status) for status in ("PASS", "PENDING", "FAIL")}
    print("SUMMARY " + " ".join(f"{k}={v}" for k, v in summary.items()))
    sys.exit(1 if summary["FAIL"] else 0)


if __name__ == "__main__":
    main()
