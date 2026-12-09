#!/usr/bin/env python3
"""Render a private Cloud Run v2 Service body. Writes JSON to stdout only."""
from baie_layers import attach
import argparse
import json
import re
from urllib.parse import urlsplit

PROJECT = "billieweather"
NUMBER = "575127624994"
REGION = "us-east5"
TARGETS = {
    "dev": ("development", "ep-old-surf-be0dnct5.c-9.us-east-2.aws.neon.tech", "billieweather_development",
            "billieweather-development-odd-firefly-71205607"),
    "prod": ("production", "ep-raspy-sound-bdlg3br7.c-8.us-east-2.aws.neon.tech", "neondb",
             "billieweather-production-sparkling-sun-34139417"),
}
# Container limits by (production, rails). Production standby (owner instruction 2026-12-09, local-first Production;
# docs/operations/CLOUD_RUN_STANDBY.md): Rails 8 vCPU / 16 GiB, Identity 2 vCPU / 4 GiB, startup CPU boost off,
# request-based billing, min 0, max 1. The owner asked for 8 vCPU / 32 GiB / max 3 for both; the us-east5 quota
# (20 vCPU and 40 GiB per project, counted per service as limit x max instances AND across all live instances
# including rollout overlap and jobs; an increase to 56 vCPU was auto-denied on 2026-12-09) cannot hold that.
# Development keeps 1 vCPU / 2 GiB and 1 vCPU / 512 MiB. Level 3 (rollback target): Rails 4 / 8Gi, WEB_CONCURRENCY 4,
# concurrency 20, max 3; Identity 2 / 2Gi, max 2, boost on (docs/operations/CLOUD_RUN_LEVEL3.md).
LIMITS = {(True, True): {"cpu": "8", "memory": "16Gi"}, (True, False): {"cpu": "2", "memory": "4Gi"},
          (False, True): {"cpu": "1", "memory": "2Gi"}, (False, False): {"cpu": "1", "memory": "512Mi"}}


def manifest(args):
    name = f"billie-{args.environment}-{args.service}"
    environment, host, db, marker = TARGETS[args.environment]
    rails = args.service == "rails"
    prod = args.environment == "prod"
    origin = args.origin or f"https://{name}-{NUMBER}.{REGION}.run.app"
    parsed = urlsplit(origin)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.netloc != parsed.hostname
            or parsed.path or parsed.query or parsed.fragment or (prod and not args.origin)):
        raise ValueError("supply the approved HTTPS origin without a path for Production")
    if not re.fullmatch(r"sha256:[a-f0-9]{64}", args.digest):
        raise ValueError("expected a published image digest")
    env = {"BILLIE_DB_ENV": environment, "BILLIE_DB_HOST": host, "BILLIE_DB_NAME": db,
           "BILLIE_DB_TARGET_ID": marker}
    secrets = {"DATABASE_URL": f"{args.service}-database-url"}
    versions = dict(pair.split("=", 1) for pair in args.secret_version)
    # Shared rate limits, cache and live-update messages live in PostgreSQL (billie_cache_entries, LISTEN/NOTIFY).
    # A numbered REDIS_URL is still accepted for older images that predate the PostgreSQL store.
    shared_redis = "REDIS_URL" in versions
    shared_postgres = rails and (prod or getattr(args, "shared_state", False)) and not shared_redis
    if rails:
        # Standby Production Rails (8 vCPU) runs eight Puma workers of five threads: forty threads match the Cloud Run
        # request concurrency of forty and use all eight vCPUs (MRI threads share one GVL per process). Every process
        # owns a five-connection pool: at most 40 pooled connections per instance, 40 at the one-instance limit, through the
        # Neon pooler (PgBouncer transaction mode, ~100 server slots at 0.25 CU on Free), plus one direct LISTEN
        # connection per process (8, under the ~105 direct slots).
        env.update(RAILS_ENV="production", BASE_URL=origin, WEB_CONCURRENCY="8" if prod else "0", RAILS_MAX_THREADS="5",
                   BILLIE_MODULE_SYNC="1", RAILS_SERVE_STATIC_FILES="1", HIDE_THINGS="true")
        secrets["BILLIE_SECRET_KEY_BASE"] = "rails-signing-key"
        if shared_redis:
            secrets["REDIS_URL"] = "redis-url"
        if shared_postgres:
            env["BILLIE_SHARED_STATE"] = "postgresql"
    else:
        # Standby Production Identity: two uvicorn workers (UVICORN_WORKERS, read by identity.Dockerfile; images
        # built before 2026-12-09 ignore it and run one) with a three-connection pool each.
        if prod:
            env["UVICORN_WORKERS"] = "2"
        env.update(IDENTITY_ENV=environment, PUBLIC_URL=origin, DB_POOL_MAX="3", TRUSTED_PROXY_HOPS="1",
                   RATE_LIMIT_STORE="postgres" if prod else "memory",
                   CORS_ALLOWED_ORIGINS="tauri://localhost,http://tauri.localhost,https://tauri.localhost",
                   EMAIL_VERIFICATION_REQUIRED="true", MAIL_DELIVERY="postmark" if prod else "memory")
        secrets["TOKEN_HMAC_KEY"] = "identity-hmac-key"
        if prod:
            # Public email registration has been open in Production since the owner-authorized launch on
            # 2026-12-01 (one-click email verification). The value is always explicit, so a redeploy never
            # changes it by accident; registration_closed=True closes sign-up again (emergency switch).
            env["REGISTRATION_ENABLED"] = "false" if getattr(args, "registration_closed", False) else "true"
    if prod:
        private_candidate = getattr(args, "private_rails_candidate", False)
        if not (rails and private_candidate) or {"POSTMARK_API_TOKEN", "MAIL_FROM"} & versions.keys():
            secrets.update(POSTMARK_API_TOKEN="postmark-token", MAIL_FROM="mail-from")
        if rails:
            for suffix in ("PRIMARY_KEY", "DETERMINISTIC_KEY", "KEY_DERIVATION_SALT"):
                secrets["AI_CREDENTIALS_" + suffix] = "ai-" + suffix.lower().replace("_", "-")
            for provider in ("OPENAI", "ANTHROPIC", "GEMINI"):
                for setting in ("API_KEY", "MODEL"):
                    key = f"{provider}_{setting}"
                    if key in versions or any(f"{provider}_{part}" in versions for part in ("API_KEY", "MODEL")):
                        secrets[key] = key.lower().replace("_", "-")
            providers = [provider.lower() for provider in ("OPENAI", "ANTHROPIC", "GEMINI")
                         if f"{provider}_API_KEY" in versions]
            if providers:
                env["BILLIE_AI_PROVIDERS"] = ",".join(providers)
    if rails and not prod:
        for provider in ("OPENAI", "ANTHROPIC", "GEMINI"):
            prefix = f"BILLIE_DEVELOPMENT_{provider}"
            if any(f"{prefix}_{part}" in versions for part in ("API_KEY", "MODEL")):
                for part in ("API_KEY", "MODEL"):
                    secrets[f"{prefix}_{part}"] = f"{provider}_{part}".lower().replace("_", "-")
        providers = [p.lower() for p in ("GEMINI", "OPENAI", "ANTHROPIC") if f"BILLIE_DEVELOPMENT_{p}_API_KEY" in versions]
        if providers:
            env["BILLIE_AI_PROVIDERS"] = ",".join(providers)
    # Older release images still accept their separately approved, numbered bindings.
    # A fixed-tier BAIE manifest cannot include those provider-wide credentials.
    layers = getattr(args, "baie_layer", [])
    if layers and any(key.endswith(("_API_KEY", "_MODEL")) for key in versions):
        raise ValueError("use dedicated BAIE mounts without provider-wide AI bindings")
    if getattr(args, "enable_dev_live", False):
        if prod or not rails or not (layers or providers):
            raise ValueError("--enable-dev-live requires Development Rails and a pinned managed provider")
        env["BILLIE_DEV_AI_LIVE"] = "1"
    # Public custom domains go through the Cloudflare Worker (ops/cloudflare); the origin then refuses any request
    # without the Worker's secret header and accepts only its own public host.
    custom_domain = not parsed.hostname.endswith(".run.app")
    if custom_domain or "BILLIE_ORIGIN_AUTH_SECRET" in versions:
        if not prod:
            raise ValueError("the edge origin guard is for Production")
        secrets["BILLIE_ORIGIN_AUTH_SECRET"] = "origin-auth-secret"
        if custom_domain:
            env["BILLIE_PUBLIC_HOSTS"] = parsed.hostname
    # Google sign-in: one OAuth web client per environment (billie-{dev,prod}-google-oauth-client-*), shared by
    # Rails (website redirect + One Tap) and Identity (system-browser app flow). Identity signs a short-lived
    # Ed25519 assertion that Rails exchanges for an app session; each environment has its own key pair, so a
    # Development assertion can never open a Production session. All bindings of a service come as one set.
    google = {"GOOGLE_CLIENT_ID": "google-oauth-client-id", "GOOGLE_CLIENT_SECRET": "google-oauth-client-secret"}
    if rails:
        google["BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY"] = "rails-identity-assertion-public-key"
    else:
        google["GOOGLE_ASSERTION_PRIVATE_KEY"] = "identity-google-assertion-key"
    if google.keys() & versions.keys():
        secrets.update(google)
    if set(versions) != set(secrets) or any(not re.fullmatch(r"[1-9][0-9]*", v) for v in versions.values()):
        raise ValueError("supply a numbered --secret-version NAME=N for each of " + ", ".join(sorted(secrets)))
    settings = [{"name": k, "value": v} for k, v in env.items()]
    for key, secret in secrets.items():
        ref = {"secret": f"billie-{args.environment}-{secret}", "version": versions[key]}
        settings.append({"name": key, "valueSource": {"secretKeyRef": ref}})
    container = {"image": f"{REGION}-docker.pkg.dev/{PROJECT}/billie-images/{args.service}@{args.digest}",
                 "ports": [{"containerPort": 8080}], "env": settings,
                 "resources": {"limits": LIMITS[(prod, rails)], "cpuIdle": True, "startupCpuBoost": not prod},
                 "startupProbe": {"httpGet": {"path": "/up" if rails else "/health", "port": 8080},
                                  "periodSeconds": 5, "timeoutSeconds": 3, "failureThreshold": 40}}
    template = {"maxInstanceRequestConcurrency": 40 if (prod and rails) else 10, "executionEnvironment": "EXECUTION_ENVIRONMENT_GEN2",
                "serviceAccount": f"{name}@{PROJECT}.iam.gserviceaccount.com", "containers": [container]}
    if rails:
        bucket_environment = "production" if prod else "dev"
        template["volumes"] = [{"name": "uploads", "gcs": {"bucket": f"{PROJECT}-{bucket_environment}-uploads-{NUMBER}",
                                                          "mountOptions": ["uid=10001", "gid=10001"]}}]
        container["volumeMounts"] = [{"name": "uploads", "mountPath": "/app/storage"}]
    attach(template, args.environment, getattr(args, "baie_layer", []), allowed=("S1", "S2", "S3") if rails else ())
    # Standby (2026-12-09): Production Rails and Identity scale to one instance each (quota, see LIMITS) and to zero (minInstanceCount 0 is the service-level floor; the
    # revision-level minScale is also 0).
    max_instances = 1 if prod else 3 if (shared_redis or shared_postgres) else 1
    return {"ingress": "INGRESS_TRAFFIC_ALL", "invokerIamDisabled": False,
            "labels": {"environment": environment}, "scaling": {"minInstanceCount": 0,
                        "maxInstanceCount": max_instances},
            "template": template}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("environment", choices=TARGETS)
    parser.add_argument("service", choices=["rails", "identity"])
    parser.add_argument("digest")
    parser.add_argument("--origin")
    parser.add_argument("--baie-layer", action="append", default=[])
    parser.add_argument("--enable-dev-live", action="store_true")
    parser.add_argument("--shared-state", action="store_true",
                        help="Development Rails: share limits and live updates in PostgreSQL (needs the migrated table)")
    parser.add_argument("--secret-version", action="append", default=[])
    args = parser.parse_args()
    try:
        print(json.dumps(manifest(args), indent=2))
    except ValueError as error:
        parser.error(str(error))
