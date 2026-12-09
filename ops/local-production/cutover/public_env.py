#!/usr/bin/env python3
"""Non-secret production configuration for the Mac: $BASE/secrets/production-public.env, derived from the LIVE Cloud Run services.

    public_env.py [--from-json rails.json identity.json] [--out FILE] [--base DIR]

Reads `gcloud run services describe billie-prod-{rails,identity} --format=json` (read-only; or the two JSON files given), keeps the plain
`value:` environment entries (never `valueFrom` secrets, which `billie-production configure` supplies), drops what is Cloud-Run-specific
or sized by run-service, and points the database at the local cluster:

    BILLIE_DB_PROVIDER=local-production   BILLIE_DB_ENV=production (kept)   BILLIE_DB_HOST=127.0.0.1   BILLIE_DB_NAME=billie_production
    BILLIE_DB_TARGET_ID unchanged: the marker row billie_release.target travels with the data (it is in the published schema), so Neon
        and the Mac must carry the same id, otherwise a failover to Cloud Run would refuse the database.
Rails and Identity share one file (run-service loads every secrets/*.env for every service). BILLIE_PUBLIC_HOSTS (an allow-list of
forwarded hosts) becomes the union; any other variable that differs between the two services is an error. Output is KEY='value' lines, 0640, no secrets. Without --out the result goes to stdout."""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

DROP = {"WEB_CONCURRENCY", "RAILS_MAX_THREADS", "DB_POOL_MAX", "UVICORN_WORKERS", "PORT", "BILLIE_DB_HOST", "BILLIE_DB_NAME",
        "BILLIE_DB_PROVIDER", "DATABASE_URL", "IDENTITY_DATABASE_URL", "RAILS_DATABASE_URL", "K_SERVICE", "K_REVISION", "K_CONFIGURATION"}
LOCAL = {"BILLIE_DB_PROVIDER": "local-production", "BILLIE_DB_HOST": "127.0.0.1", "BILLIE_DB_NAME": "billie_production"}
SECRET_NAME = re.compile(r"(SECRET|PASSWORD|PRIVATE_KEY|API_KEY|CREDENTIAL|SALT|_TOKEN$|_KEY$)", re.I)
KEY = re.compile(r"[A-Za-z_][A-Za-z0-9_]*\Z")


def env_of(service_json: dict) -> dict:
    c = service_json["spec"]["template"]["spec"]["containers"][0]
    out = {}
    for e in c.get("env", []):
        if "valueFrom" in e:
            continue
        out[e["name"]] = e.get("value", "")
    return out


def derive(rails: dict, identity: dict) -> dict:
    merged = {}
    for src in (env_of(rails), env_of(identity)):
        for k, v in src.items():
            if k in DROP and k not in ("BILLIE_DB_HOST", "BILLIE_DB_NAME"):
                continue
            if k.endswith("_FILE") and v.startswith("/secrets/"):
                continue                                # Secret Manager file mounts: `configure` writes local files + files.env
            if not KEY.fullmatch(k):
                raise SystemExit("unexpected variable name %r" % k)
            if k == "BILLIE_PUBLIC_HOSTS" and k in merged:     # one file serves both services: the allow-list becomes the union
                v = ",".join(sorted(set(merged[k].split(",")) | set(v.split(","))))
            elif k in merged and merged[k] != v:
                raise SystemExit("%s differs between Rails and Identity; set it per service" % k)
            merged[k] = v
    for k in list(merged):
        if k in ("BILLIE_DB_HOST", "BILLIE_DB_NAME"):
            del merged[k]
        elif SECRET_NAME.search(k) and k not in ("BILLIE_DB_TARGET_ID", "BILLIE_WEB_POLICY_VERSION"):
            raise SystemExit("%s looks like a secret but is a plain value in Cloud Run; refusing to copy it" % k)
    merged.update(LOCAL)
    if not merged.get("BILLIE_DB_TARGET_ID"):
        raise SystemExit("Cloud Run has no BILLIE_DB_TARGET_ID")
    merged["BILLIE_DB_ENV"] = "production"
    return merged


def render(env: dict) -> str:
    q = lambda v: "'" + v.replace("'", "'\\''") + "'"       # noqa: E731
    return ("# Written by ops/local-production/cutover/public_env.py from the live Cloud Run configuration. Non-secret.\n" +
            "".join("%s=%s\n" % (k, q(env[k])) for k in sorted(env)))


def describe(kind: str) -> dict:
    r = subprocess.run(["gcloud", "run", "services", "describe", "billie-prod-" + kind, "--project=billieweather", "--region=us-east5",
                        "--format=json"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
    if r.returncode != 0:
        raise SystemExit("gcloud describe billie-prod-%s failed: %s" % (kind, r.stderr.strip()[-200:]))
    return json.loads(r.stdout)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--from-json", nargs=2, metavar=("RAILS", "IDENTITY"))
    ap.add_argument("--out")
    a = ap.parse_args(argv)
    if a.from_json:
        rails, identity = (json.loads(Path(p).read_text()) for p in a.from_json)
    else:
        rails, identity = describe("rails"), describe("identity")
    text = render(derive(rails, identity))
    if a.out:
        out = Path(a.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        tmp = out.with_name(out.name + ".tmp%d" % os.getpid())
        fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o640)
        with os.fdopen(fd, "w") as fh:
            fh.write(text)
        os.chmod(str(tmp), 0o640)
        os.replace(str(tmp), str(out))
        print("wrote %s (%d variables, no secrets)" % (out, text.count("\n") - 1))
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
