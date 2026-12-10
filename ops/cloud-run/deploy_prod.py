"""Deploy Production revisions through ops/release.sh deploy."""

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
from urllib.error import HTTPError
from urllib.request import Request, build_opener

from deploy_dev import API, LOCATION, NoRedirect, request, smoke, token
from service import NUMBER, PROJECT, REGION, manifest
import env_guard  # noqa: E402
import release_verify  # noqa: E402

SERVICES = ("rails", "identity")
# Served through the Cloudflare Worker (ops/cloudflare, docs/infrastructure/DOMAIN_AND_CLOUDFLARE.md).
PUBLIC_ORIGINS = {"rails": "https://api.billieweather.com", "identity": "https://id.billieweather.com"}
OWNER_UID = env_guard.OWNER_UID


def approved_web_policy(root, commit):
    path = "site/legal-approved.json"
    if not subprocess.check_output(["git", "ls-tree", "--name-only", commit, "--", path], cwd=root).strip():
        return None

    def read(filename):
        return subprocess.check_output(["git", "show", f"{commit}:{filename}"], cwd=root)

    if json.loads(read(path)).get("approved") is not True:
        return None
    documents = [read("docs/legal/" + name) for name in ("PRIVACY_POLICY.md", "TERMS_OF_SERVICE.md")]
    if any(not doc.strip() or b"[OWNER:" in doc or b"Draft for owner review" in doc for doc in documents):
        raise ValueError("approved website policies still contain draft text or missing decisions")
    return hashlib.sha256(b"\x00".join(documents)).hexdigest()


def configs(settings, images, private_service=None, policy_version=None):
    services = (private_service,) if private_service else SERVICES
    if set(settings) != set(services) or not set(services) <= images.keys():
        raise ValueError("supply settings and immutable images for the selected services")
    result = {}
    for kind in services:
        config = settings[kind]
        name = f"billie-prod-{kind}"
        origin = config.get("origin", f"https://{name}-{NUMBER}.{REGION}.run.app")
        allowed = {
            f"https://{name}-{NUMBER}.{REGION}.run.app",
            PUBLIC_ORIGINS[kind],
        }
        if origin not in allowed:
            raise ValueError(f"unexpected {kind} Production origin")
        if private_service and not origin.endswith(".run.app"):
            raise ValueError("private verification requires the direct Cloud Run origin")
        prefix = f"{REGION}-docker.pkg.dev/{PROJECT}/billie-images/{kind}@"
        if not images[kind].startswith(prefix):
            raise ValueError(f"unexpected {kind} image repository")
        versions = config["secret_versions"]
        # Public self-registration (owner instruction 2026-12-05: private beta, invitation only). One setting per
        # service: "closed" writes BILLIE_PUBLIC_REGISTRATION=closed on Rails (PublicRegistration: sign-up page, Devise
        # POST /users, Google sign-up) and REGISTRATION_ENABLED=false on Identity (email and Google sign-up, and the
        # completion of sign-ups verified earlier); "open" reverses both. Absent keeps the previous behaviour (open).
        registration = config.get("public_registration", "open")
        if registration not in ("open", "closed"):
            raise ValueError('public_registration must be "open" or "closed"')
        body = manifest(argparse.Namespace(environment="prod", service=kind, origin=origin,
                                            registration_closed=registration == "closed",
                                            digest=images[kind][len(prefix):],
                                            private_rails_candidate=private_service == "rails",
                                            baie_layer=config.get("baie_layers", []) if kind == "rails" else [],
                                            secret_version=[f"{key}={value}" for key, value in versions.items()]))
        entries = body["template"]["containers"][0]["env"]
        ask_billie = config.get("ask_billie_global", False)
        if not isinstance(ask_billie, bool):
            raise ValueError("ask_billie_global must be a boolean")
        if ask_billie:
            if kind != "rails" or not any(entry["name"] == "BILLIE_PRODUCTION_BAIE_S3_GEMINI_API_KEY_FILE"
                                         for entry in entries):
                raise ValueError("Ask Billie requires Production Rails with a configured BAIE S3 Gemini layer")
            entries.append({"name": "BILLIE_FEATURE_ASK_BILLIE_GLOBAL", "value": "1"})
        # Production AI is on by default (Ai::CredentialRegistry.live_enabled?, owner instruction 2026-12-01);
        # "production_ai_live": false writes the emergency off switch BILLIE_PRODUCTION_AI_LIVE=0. No layer
        # prerequisite: without a mounted tier Ask Billie reports "service_unavailable" instead of failing.
        production_ai = config.get("production_ai_live", kind == "rails")
        if not isinstance(production_ai, bool) or (production_ai and kind != "rails"):
            raise ValueError("production_ai_live must be a Rails boolean setting")
        if kind == "rails":
            entries.append({"name": "BILLIE_PRODUCTION_AI_LIVE", "value": "1" if production_ai else "0"})
        if config.get("web_google_verified", False) is True:
            if kind != "rails" or origin != PUBLIC_ORIGINS["rails"] or "GOOGLE_CLIENT_ID" not in versions or not policy_version:
                raise ValueError("public website Google sign-in requires the bound OAuth client and approved policies")
            entries.append({"name": "BILLIE_WEB_GOOGLE_VERIFIED", "value": "1"})
        # Private Beta mail (owner decision 2026-12-05): "suspended" writes BILLIE_MAIL_DELIVERY=suspended on Rails
        # (MailDeliveryState: no security notices, welcome mail, recovery link or reset; Postmark credentials stay bound).
        # Absent or "postmark" changes nothing. Identity is deliberately untouched (MAIL_DELIVERY stays postmark).
        mail = config.get("mail_delivery", "postmark")
        if mail not in ("postmark", "suspended") or (kind != "rails" and "mail_delivery" in config):
            raise ValueError('mail_delivery must be "postmark" or "suspended" and is a Rails-only setting')
        if kind == "rails" and "mail_delivery" in config:
            entries.append({"name": "BILLIE_MAIL_DELIVERY", "value": mail})
        if kind == "rails" and "public_registration" in config:
            entries.append({"name": "BILLIE_PUBLIC_REGISTRATION", "value": registration})
        receivables = config.get("receivables", False)
        if not isinstance(receivables, bool) or (receivables and kind != "rails"):
            raise ValueError("receivables must be a Rails boolean setting")
        if receivables:
            entries.append({"name": "BILLIE_FEATURE_RECEIVABLES", "value": "1"})
        # Administrator access (User#developer?, docs/operations/AUTHORIZED_OPERATIONS.md): the per-environment list of
        # finance_owner_uid values. The template replaces the whole environment, so a variable set by hand with
        # `gcloud run services update` is dropped by the next deploy; on 2026-12-04 that removed it and every admin
        # page (Support Admin, Login History, Demo Data Studio) answered 404 (docs/audits/ADMIN_DEMO_STUDIO_REGRESSION_AUDIT.md).
        admins = config.get("admin_owner_ids", [])
        if (not isinstance(admins, list) or (admins and kind != "rails") or len(set(admins)) != len(admins)
                or any(not isinstance(uid, str) or not OWNER_UID.fullmatch(uid) for uid in admins)):
            raise ValueError("admin_owner_ids must be a Rails list of distinct lowercase finance_owner_uid UUIDs")
        if kind == "rails" and origin == PUBLIC_ORIGINS["rails"] and sorted(admins) != sorted(env_guard.admin_owner_ids("prod")):
            raise ValueError("public Production Rails needs admin_owner_ids equal to ops/cloud-run/admin_identities.json "
                             "\"prod\" (activate_prod.py settings writes it)")
        if admins:
            entries.append({"name": "BILLIE_ADMIN_OWNER_IDS", "value": ",".join(admins)})
        removals = env_guard.validate_removals(config.get("remove_env", {}))
        if policy_version and origin == PUBLIC_ORIGINS[kind]:
            entries.append({"name": "BILLIE_WEB_POLICY_VERSION", "value": policy_version})
        if kind == "rails" and origin == PUBLIC_ORIGINS["rails"]:
            for entry in entries:
                if entry["name"] == "BILLIE_PUBLIC_HOSTS":
                    entry["value"] += ",billieweather.com"
                if entry["name"] == "BASE_URL":
                    entry["value"] = "https://billieweather.com"
        if kind == "identity":
            for entry in entries:
                if entry["name"] == "CORS_ALLOWED_ORIGINS":
                    entry["value"] += ",https://billieweather.com," + PUBLIC_ORIGINS["rails"]
        fingerprint = hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()[:32]
        body["template"]["labels"] = {"billie-config": fingerprint}
        body["_remove_env"] = removals  # popped by deploy(); never sent to Cloud Run
        result[name] = body
    return result


def policy_allowed(existing, policy, body, private_service=None):
    """An existing Production service may be updated in place when it is labelled Production and its invokers match
    its exposure. allUsers is expected once a public service went through `activate_prod.py open-origins`: that is
    allowed only while the new template keeps the BILLIE_ORIGIN_AUTH_SECRET origin guard (the Cloudflare Worker is
    then the only caller that gets past the origin). allAuthenticatedUsers and public private-candidates never are."""
    if existing.get("labels", {}).get("environment") != "production":
        return False
    if private_service and existing.get("invokerIamDisabled"):
        return False
    members = {member for binding in policy.get("bindings", []) for member in binding.get("members", [])}
    if "allAuthenticatedUsers" in members:
        return False
    if "allUsers" in members:
        guarded = any(entry.get("name") == "BILLIE_ORIGIN_AUTH_SECRET" for entry in body["template"]["containers"][0].get("env", []))
        return guarded and not private_service
    return True


def serves_latest(service):
    """True when 100% of traffic reaches latestReadyRevision (Cloud Run v2 trafficStatuses)."""
    latest = service.get("latestReadyRevision", "").rsplit("/", 1)[-1]
    served = 0
    for status in service.get("trafficStatuses", []):
        revision = status.get("revision", "").rsplit("/", 1)[-1]
        if status.get("type") == "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST" or (latest and revision == latest):
            served += int(status.get("percent", 0))
    return bool(latest) and served == 100


def poll(operation, headers):
    deadline = time.monotonic() + 600
    while not operation.get("done"):
        if time.monotonic() >= deadline:
            raise RuntimeError("Cloud Run did not finish within ten minutes")
        time.sleep(3)
        operation = request(API + operation["name"], headers)
    if "error" in operation:
        raise RuntimeError("Cloud Run failed readiness; inspect the revision logs")


def verify_gemini(references, headers):
    access = "https://secretmanager.googleapis.com/v1/projects/" + PROJECT + "/secrets/"

    def secret(name):
        ref = references[name]
        payload = request(f"{access}{ref['secret']}/versions/{ref['version']}:access", headers)
        return base64.b64decode(payload["payload"]["data"], validate=True).decode().strip()

    model = secret("GEMINI_MODEL")
    if not re.fullmatch(r"gemini-[a-z0-9][a-z0-9.-]{1,100}", model):
        raise ValueError("GEMINI_MODEL must contain a Gemini model identifier")
    key = secret("GEMINI_API_KEY")
    if not key or any(character.isspace() for character in key):
        raise ValueError("GEMINI_API_KEY is empty or malformed")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}"
    req = Request(url, headers={"x-goog-api-key": key, "Accept": "application/json"})
    with build_opener(NoRedirect).open(req, timeout=20) as response:
        metadata = json.load(response)
    if metadata.get("name") != f"models/{model}" or "generateContent" not in metadata.get("supportedGenerationMethods", []):
        raise RuntimeError(f"Gemini model {model} does not advertise generateContent")
    print(f"Gemini model {model} verified by the provider API", flush=True)


def secret_value(ref, headers):
    """Read one Secret Manager version into memory only; never printed or written."""
    payload = request(f"https://secretmanager.googleapis.com/v1/projects/{PROJECT}/secrets/{ref['secret']}"
                      f"/versions/{ref['version']}:access", headers)
    return base64.b64decode(payload["payload"]["data"], validate=True).decode().strip()


def verify_public_bundles(root, commit):
    """Byte-compare every live public/*.js bundle on the public Rails origin against the committed
    source right after a deploy makes the new revision live. /up and the account-401 smoke check only
    prove the process is healthy, not which commit's static files it is serving — the gap that let
    billieweather.com keep serving a stale Cloud Run revision's bundles undetected (2026-12-03)."""
    files = subprocess.check_output(["git", "ls-tree", "-r", commit, "--name-only", "--", "public"],
                                     cwd=root, text=True).splitlines()
    files = sorted(f for f in files if f.endswith(".js"))
    mismatches = []
    for path in files:
        name = path.split("/", 1)[1]
        expected = hashlib.sha256(subprocess.check_output(["git", "show", f"{commit}:{path}"], cwd=root)).hexdigest()
        try:
            req = Request(PUBLIC_ORIGINS["rails"] + "/" + name, headers={"User-Agent": "billie-activation"})
            with build_opener(NoRedirect).open(req, timeout=45) as response:
                body, status = response.read(), response.status
        except HTTPError as error:
            body, status = error.read(), error.code
        actual = hashlib.sha256(body or b"").hexdigest()
        if status != 200 or actual != expected:
            mismatches.append(f"{name}: HTTP {status}, sha256 {actual[:12]} != committed {expected[:12]}")
    if mismatches:
        raise RuntimeError("public bundle mismatch after deploy (stale origin?): " + "; ".join(mismatches))
    print(f"public bundles verified against {commit[:12]}: {len(files)} files match", flush=True)


def deploy(settings, images, private_service=None, policy_version=None):
    bodies = configs(settings, images, private_service, policy_version)
    headers = {"Authorization": "Bearer " + token("access"), "Content-Type": "application/json",
               "x-goog-user-project": PROJECT}
    for body in bodies.values():
        entries = body["template"]["containers"][0]["env"]
        references = {entry["name"]: entry["valueSource"]["secretKeyRef"]
                      for entry in entries if "valueSource" in entry}
        for ref in references.values():
            metadata = request(f"https://secretmanager.googleapis.com/v1/projects/{PROJECT}/secrets/"
                               f"{ref['secret']}/versions/{ref['version']}", headers)
            if metadata["state"] != "ENABLED":
                raise RuntimeError(f"Disabled Production secret version: {ref['secret']}")
        if "GEMINI_API_KEY" in references:
            verify_gemini(references, headers)
        # BAIE tier keys are mounted as files (latest version); each mounted secret needs an enabled version.
        for volume in body["template"].get("volumes", []):
            if "secret" in volume:
                metadata = request(f"https://secretmanager.googleapis.com/v1/projects/{PROJECT}/secrets/"
                                   f"{volume['secret']['secret']}/versions/latest", headers)
                if metadata["state"] != "ENABLED":
                    raise RuntimeError(f"Disabled Production secret version: {volume['secret']['secret']}")
        body["_origin_auth"] = references.get("BILLIE_ORIGIN_AUTH_SECRET")
    for name, body in bodies.items():
        origin_ref = body.pop("_origin_auth", None)
        removals = body.pop("_remove_env", {})
        url = f"{API}{LOCATION}/services/{name}"
        try:
            existing = request(url, headers)
        except HTTPError as error:
            if error.code != 404:
                raise
            existing = None
        public_invoker = False
        if existing:
            policy = request(url + ":getIamPolicy", headers)
            public_invoker = any("allUsers" in binding.get("members", []) for binding in policy.get("bindings", []))
            if not policy_allowed(existing, policy, body, private_service):
                raise RuntimeError(f"{name} has an unexpected Production service policy")
            # Refuse to drop live configuration unless the settings authorize that exact removal (env_guard).
            for variable, reference in env_guard.check_drops(name, existing, body, removals):
                print(f"{name}: removing {variable} (authorized: {reference})", flush=True)
            # A deploy makes the new revision live: traffic always follows the latest ready revision, so a
            # manual pin (gcloud run services update-traffic) cannot leave the previous code serving.
            body["traffic"] = [{"type": "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST", "percent": 100}]
            if (existing["template"].get("labels", {}).get("billie-config") !=
                    body["template"]["labels"]["billie-config"] or
                    existing.get("latestCreatedRevision") != existing.get("latestReadyRevision") or
                    not serves_latest(existing)):
                body["etag"] = existing["etag"]
                poll(request(url + "?updateMask=template,scaling,traffic", headers, "PATCH", body), headers)
        else:
            poll(request(f"{API}{LOCATION}/services?serviceId={name}", headers, "POST", body), headers)
        live = request(url, headers)
        if not serves_latest(live):
            raise RuntimeError(f"{name}: traffic does not serve the new revision {live.get('latestReadyRevision')}; "
                               "a pinned traffic split would leave the old code live")
        path = "/up" if name.endswith("rails") else "/health"
        auth = {}
        if not live.get("invokerIamDisabled") and not public_invoker:
            # IAM-private service: an unauthenticated call must be refused. A public service (after open-origins)
            # is checked below through its origin guard instead.
            smoke(live["uri"], path, {401, 403})
            auth = {"X-Serverless-Authorization": "Bearer " + token("identity")}
        if origin_ref:
            # The origin guard refuses everything but the health path without the Worker's header.
            smoke(live["uri"], "/api/client/v1/account" if name.endswith("rails") else "/v1/config", {403}, auth)
            auth = dict(auth, **{"x-billie-origin-auth": secret_value(origin_ref, headers)})
            public_hosts = next((entry["value"] for entry in live["template"]["containers"][0]["env"]
                                 if entry["name"] == "BILLIE_PUBLIC_HOSTS"), None)
            if public_hosts:
                auth["X-Forwarded-Host"] = public_hosts.split(",")[0].strip()
        smoke(live["uri"], path, {200}, auth)
        if name.endswith("rails"):
            smoke(live["uri"], "/api/client/v1/account", {401}, auth)
        else:
            smoke(live["uri"], "/v1/config", {200}, auth)
        print(f"{name} {live['latestReadyRevision']} {live['uri']}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("commit")
    parser.add_argument("settings", type=Path)
    parser.add_argument("rails_image_commit")
    parser.add_argument("identity_image_commit")
    parser.add_argument("--audit", type=Path, required=True)
    private = parser.add_mutually_exclusive_group()
    private.add_argument("--private-rails-candidate", dest="private_service", action="store_const", const="rails",
                         help="verify an IAM-private Rails revision while Identity or Postmark is unavailable")
    private.add_argument("--private-identity-candidate", dest="private_service", action="store_const", const="identity",
                         help="verify an IAM-private Identity revision while Rails is unavailable")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-f0-9]{40}", args.commit) or not os.environ.get("BILLIE_RELEASE_APPROVAL", "").strip():
        parser.error("a full commit and owner release approval reference are required")
    root = Path(__file__).resolve().parents[2]
    # Scripts run from `root` (the commit-pinned export when started by ops/release.sh); git reads the repository.
    other = os.environ.get("BILLIE_RELEASE_REPO", "")
    repo = Path(other) if other and not (root / ".git").exists() else root
    gates = {}
    for line in (args.audit / args.commit / "gates.jsonl").read_text().splitlines():
        event = json.loads(line)
        gates[event["stage"]] = event
    if any(gates.get(stage, {}).get("result") != "passed" for stage in ("preflight", "backup", "rehearse", "migrate")):
        parser.error("preflight, backup, rehearsal and migration must pass for this commit")
    backup = gates["backup"]["evidence"]
    report = json.loads(Path(f"{backup}.production-{args.commit[:12]}.json").read_text())
    if (report.get("commit") != args.commit or report.get("result") != "passed"
            or report.get("approval") != os.environ["BILLIE_RELEASE_APPROVAL"]):
        parser.error("the Production migration report must match the commit and approval reference")
    settings = json.loads(args.settings.read_text())
    command = [str(root / "ops/cloud-run/build-release.sh"), args.commit,
               args.rails_image_commit, args.identity_image_commit]
    # Which commit each service's image is built at: a service whose image inputs are unchanged since its
    # baseline reuses the baseline's image, so the release commit and the image build commit can differ.
    build_commits = dict(line.split() for line in subprocess.check_output(command + ["--plan"], text=True).splitlines())
    for kind in SERVICES:
        how = "fresh image from the release commit" if build_commits[kind] == args.commit else \
            f"reuses the image built at {build_commits[kind][:12]} (image inputs unchanged)"
        print(f"plan {kind}: {how}", flush=True)
    get = make_get()
    previous = {kind: release_verify.live_state(kind, get) for kind in SERVICES} if not args.private_service else {}
    if previous:
        # Recorded before the first PATCH: a rollout that fails part-way (after the Rails update, before Identity
        # or before verification) still leaves the serving revisions it replaced as the rollback target.
        record_previous(args.audit / args.commit / "cloud-run-previous.json", args.commit, previous)
    images = dict(line.split() for line in subprocess.check_output(command, text=True).splitlines())
    deploy(settings, images, args.private_service, approved_web_policy(repo, args.commit))
    if args.private_service:
        # Deliberately not "Cloud Run Production …": a private candidate must never satisfy the deploy gate.
        print(f"Cloud Run private {args.private_service} candidate {args.commit[:12]} ready (not public Production)")
        return
    if settings.get("rails", {}).get("origin") != PUBLIC_ORIGINS["rails"]:
        print(f"Cloud Run direct-origin candidate {args.commit[:12]} ready (not public Production)")
        return
    record = release_verify.verify(args.commit, images, build_commits, get, previous=previous)
    verify_public_bundles(repo, args.commit)
    record["public_bundles"] = "match"
    out = args.audit / args.commit / "cloud-run-release.json"
    out.write_text(json.dumps(record, indent=2) + "\n")
    os.chmod(out, 0o600)
    print(release_verify.summary(record), flush=True)


def record_previous(path, commit, previous):
    path.write_text(json.dumps({"commit": commit, "recorded_before_rollout": True, "previous": previous}, indent=2) + "\n")
    os.chmod(path, 0o600)


def make_get():
    headers = {"Authorization": "Bearer " + token("access"), "x-goog-user-project": PROJECT}
    return lambda url: request(url, headers)


if __name__ == "__main__":
    try:
        main()
    except HTTPError as error:
        sys.exit(f"Google API returned HTTP {error.code} for {error.url}")
    except (OSError, ValueError, KeyError, RuntimeError) as error:
        sys.exit(str(error))
