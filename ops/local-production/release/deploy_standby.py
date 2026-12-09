#!/usr/bin/env python3
"""Deploy the composite release as the read-only Cloud Run standby (CUTOVER.md C12). Dry-run unless --execute.

    deploy_standby.py --release TREE [--target-spec] [--service rails|identity] [--execute]      new no-traffic revisions, tag standby
    deploy_standby.py --promote [--service S] [--execute]                                        update-traffic --to-latest
    deploy_standby.py --rollback rails=REVISION [--rollback identity=REVISION] [--execute]       traffic back to a recorded revision

Deploy, per service billie-prod-<svc> in us-east5: `gcloud run deploy --image <registry>/<svc>@<digest of tag TREE>
--update-env-vars BILLIE_STANDBY_ROLE=standby --no-traffic --tag standby`, min instances 0, startup CPU boost off, request-based
billing (CPU throttled). Resources: the documented quota-limited spec (CLOUD_RUN_STANDBY.md: Rails 8 vCPU/16 GiB max 1,
Identity 2 vCPU/4 GiB max 1). With --target-spec the approved target (8 vCPU/32 GiB, max 3, both) is tried first and, on a quota
error, the documented spec is used and the fallback is logged. Nothing here changes the Scheduler jobs or Neon. Service-level
max instances (v2 API) is not touched; only the revision-level value is set."""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys

PROJECT, REGION = "billieweather", "us-east5"
REGISTRY = "%s-docker.pkg.dev/%s/billie-images" % (REGION, PROJECT)
SERVICES = ("rails", "identity")
DOCUMENTED = {
    "rails": {"cpu": "8", "memory": "16Gi", "max": "1", "concurrency": "40", "env": {"WEB_CONCURRENCY": "8"}},
    "identity": {"cpu": "2", "memory": "4Gi", "max": "1", "concurrency": "10", "env": {"UVICORN_WORKERS": "2"}},
}
TARGET = {
    "rails": {"cpu": "8", "memory": "32Gi", "max": "3", "concurrency": "40", "env": {"WEB_CONCURRENCY": "8"}},
    "identity": {"cpu": "8", "memory": "32Gi", "max": "3", "concurrency": "10", "env": {"UVICORN_WORKERS": "2"}},
}
QUOTA_RE = re.compile(r"quota|requested \d+ allowed \d+", re.I)


def run(cmd):
    p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True)
    return p.returncode, p.stdout, p.stderr


def log(msg):
    print(msg, file=sys.stderr)


def deploy_cmd(svc, image, spec):
    env = dict(spec["env"], BILLIE_STANDBY_ROLE="standby")
    return ["gcloud", "run", "deploy", "billie-prod-" + svc, "--image=" + image, "--region=" + REGION, "--project=" + PROJECT,
            "--cpu=" + spec["cpu"], "--memory=" + spec["memory"], "--min-instances=0", "--max-instances=" + spec["max"],
            "--concurrency=" + spec["concurrency"], "--no-cpu-boost", "--cpu-throttling",
            "--update-env-vars=" + ",".join("%s=%s" % kv for kv in sorted(env.items())), "--no-traffic", "--tag=standby", "--quiet"]


def tag_digest(svc, tree, runner=run):
    rc, out, err = runner(["gcloud", "artifacts", "docker", "images", "describe", "%s/%s:%s" % (REGISTRY, svc, tree),
                           "--project=" + PROJECT, "--format=value(image_summary.digest)"])
    d = out.strip()
    if rc != 0 or not re.fullmatch(r"sha256:[0-9a-f]{64}", d):
        raise RuntimeError("%s: tag %s not found in the registry (build first): %s" % (svc, tree[:12], err.strip()[:200]))
    return d


def deploy(tree, services, target_spec, execute, runner=run):
    if not re.fullmatch(r"[0-9a-f]{40}", tree):
        raise ValueError("release id must be 40 hex")
    results = []
    for svc in services:
        digest = tag_digest(svc, tree, runner)
        image = "%s/%s@%s" % (REGISTRY, svc, digest)
        specs = ([("target", TARGET[svc])] if target_spec else []) + [("documented", DOCUMENTED[svc])]
        used = None
        for name, spec in specs:
            cmd = deploy_cmd(svc, image, spec)
            if not execute:
                print(json.dumps({"service": svc, "spec": name, "command": cmd}))
                used = name
                break
            rc, out, err = runner(cmd)
            if rc == 0:
                used = name
                break
            if name == "target" and QUOTA_RE.search(err):
                log("%s: target spec rejected by quota (%s); falling back to the documented spec" % (svc, err.strip()[-200:]))
                continue
            raise RuntimeError("%s: deploy failed (%s spec): %s" % (svc, name, err.strip()[-400:]))
        if used is None:
            raise RuntimeError("%s: no spec could be deployed" % svc)
        results.append({"service": svc, "image": image, "spec": used, "executed": execute})
    return results


def promote(services, execute, runner=run):
    cmds = [["gcloud", "run", "services", "update-traffic", "billie-prod-" + s, "--to-latest", "--region=" + REGION,
             "--project=" + PROJECT, "--quiet"] for s in services]
    return _run_all(cmds, execute, runner)


def rollback(pairs, execute, runner=run):
    cmds = [["gcloud", "run", "services", "update-traffic", "billie-prod-" + s, "--to-revisions=%s=100" % rev,
             "--region=" + REGION, "--project=" + PROJECT, "--quiet"] for s, rev in pairs]
    return _run_all(cmds, execute, runner)


def _run_all(cmds, execute, runner):
    for c in cmds:
        if not execute:
            print(json.dumps({"command": c}))
            continue
        rc, out, err = runner(c)
        if rc != 0:
            raise RuntimeError("%s failed: %s" % (c[3:5], err.strip()[-300:]))
    return cmds


def main(argv=None, runner=run):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--release", help="40-hex composite tree id (tag of the built images)")
    ap.add_argument("--service", action="append", choices=SERVICES)
    ap.add_argument("--target-spec", action="store_true", help="try 8 vCPU/32 GiB max 3 first, fall back on a quota error")
    ap.add_argument("--promote", action="store_true")
    ap.add_argument("--rollback", action="append", metavar="SERVICE=REVISION")
    ap.add_argument("--execute", action="store_true")
    a = ap.parse_args(argv)
    services = tuple(a.service or SERVICES)
    modes = [bool(a.release), a.promote, bool(a.rollback)]
    if sum(modes) != 1:
        ap.error("give exactly one of --release, --promote, --rollback")
    try:
        if a.release:
            print(json.dumps(deploy(a.release, services, a.target_spec, a.execute, runner), indent=2))
        elif a.promote:
            promote(services, a.execute, runner)
        else:
            pairs = []
            for r in a.rollback:
                s, _, rev = r.partition("=")
                if s not in SERVICES or not rev:
                    ap.error("--rollback needs SERVICE=REVISION")
                pairs.append((s, rev))
            rollback(pairs, a.execute, runner)
    except (RuntimeError, ValueError) as e:
        print("deploy_standby: %s" % e, file=sys.stderr)
        return 1
    if not a.execute:
        log("DRY-RUN: nothing deployed. Re-run with --execute.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
