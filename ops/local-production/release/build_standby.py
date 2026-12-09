#!/usr/bin/env python3
"""Plan (default) or run the Cloud Build of the standby images from the composite release tree. Never deploys.

    build_standby.py [--manifest M] [--service rails|identity] [--resolve-cache] [--execute]

Same inputs as ops/cloud-run/build-release.sh, with the composite tree id (compose.py) in place of a main commit:
  source   deterministic tarball of the tree, ops/cloud-run/source.sh selection -> gs://billieweather-build-575127624994/source-<tree>.tgz
  build    gcloud builds submit <object> --config <composite>/ops/cloud-run/cloudbuild.yaml
           --substitutions _SERVICE=<svc>,_REVISION=<tree>,_CACHE_IMAGE=<registry>/<svc>@<digest of the serving image>
           (BILLIE_SOURCE_REVISION inside the image = the tree id; the registry tag = the tree id)
  tags     <registry>/<svc>:<tree> is the 40-hex tag release_verify.py already understands; the extra tags
           base-<base12> and overlay-<overlay12>... record what it is made of (not 40-hex, ignored by baselines()).
Dry-run prints exactly what --execute would run and touches nothing. --resolve-cache makes read-only registry lookups for the
cache digests. --execute uploads the source and builds the images; it still never deploys (ops/cloud-run/deploy_prod.py does)."""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import compose  # noqa: E402

PROJECT, REGION = "billieweather", "us-east5"
REGISTRY = "%s-docker.pkg.dev/%s/billie-images" % (REGION, PROJECT)
BUCKET = "gs://billieweather-build-575127624994"
SERVICES = ("rails", "identity")


def plan(res: dict, services, cache: dict) -> dict:
    tree = res["tree"]
    obj = "%s/source-%s.tgz" % (BUCKET, tree)
    extra = ["base-" + res["base"][:12]] + ["overlay-" + o["commit"][:12] for o in res["overlays"]]
    builds = []
    for svc in services:
        image = "%s/%s" % (REGISTRY, svc)
        cache_ref = "%s@%s" % (image, cache[svc]) if cache.get(svc) else ""
        builds.append({
            "service": svc, "image": "%s:%s" % (image, tree), "cache_image": cache_ref,
            "submit": ["gcloud", "builds", "submit", obj, "--region=" + REGION, "--project=" + PROJECT,
                       "--gcs-source-staging-dir=%s/source" % BUCKET, "--config=<composite>/ops/cloud-run/cloudbuild.yaml",
                       "--substitutions=_SERVICE=%s,_REVISION=%s,_CACHE_IMAGE=%s" % (svc, tree, cache_ref)],
            "tags": [["gcloud", "artifacts", "docker", "tags", "add", "%s:%s" % (image, tree), "%s:%s" % (image, t),
                      "--project=" + PROJECT] for t in extra],
        })
    return {"tree": tree, "base": res["base"], "overlays": [o["commit"] for o in res["overlays"]], "source_object": obj,
            "upload": ["gcloud", "storage", "cp", "--no-clobber", "<source.tgz>", obj, "--project=" + PROJECT],
            "builds": builds, "deploys": "none (build only)"}


def serving_digest(svc: str) -> str:
    """Read-only: digest of the image Cloud Run serves now (used as the docker layer cache)."""
    out = subprocess.run(["gcloud", "run", "services", "describe", "billie-prod-" + svc, "--region=" + REGION, "--project=" + PROJECT,
                          "--format=value(spec.template.spec.containers[0].image)"], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                         universal_newlines=True)
    image = out.stdout.strip()
    return image.rsplit("@", 1)[1] if "@sha256:" in image else ""


def tag_exists(svc: str, tag: str) -> bool:
    out = subprocess.run(["gcloud", "artifacts", "docker", "tags", "list", "%s/%s" % (REGISTRY, svc), "--project=" + PROJECT,
                          "--filter=tag:%s" % tag, "--format=value(tag.basename())"], stdout=subprocess.PIPE,
                         stderr=subprocess.PIPE, universal_newlines=True)
    return out.returncode == 0 and out.stdout.strip() == tag


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--manifest", default=str(compose.DEFAULT_MANIFEST))
    ap.add_argument("--service", action="append", choices=SERVICES)
    ap.add_argument("--resolve-cache", action="store_true", help="read-only gcloud lookups of the serving image digests")
    ap.add_argument("--execute", action="store_true", help="upload the source and run the Cloud Build (never deploys)")
    a = ap.parse_args(argv)
    services = tuple(a.service or SERVICES)
    work = Path(tempfile.mkdtemp(prefix="billie-standby-build-"))
    try:
        res = compose.compose(Path(a.manifest))
        try:
            src = work / ("source-%s.tgz" % res["tree"])
            sha = compose.write_tarball(res, src, source_only=True)
            dest = compose.materialize(res, work / "composite")   # for cloudbuild.yaml, Dockerfiles and RELEASE
            cache = {s: serving_digest(s) for s in services} if (a.resolve_cache or a.execute) else {}
            p = plan(res, services, cache)
            p["source_tarball_sha256"] = sha
            p["mode"] = "EXECUTE" if a.execute else "DRY-RUN"
            for b in p["builds"]:
                if not (dest / "ops/cloud-run" / ("%s.Dockerfile" % b["service"])).exists():
                    raise compose.ComposeError("composite lacks ops/cloud-run/%s.Dockerfile" % b["service"])
            if not a.execute:
                print(json.dumps(p, indent=2))
                print("\nDRY-RUN: nothing uploaded, built or deployed. Re-run with --execute to build (still no deploy).", file=sys.stderr)
                return 0
            if not all(cache.get(s) for s in services):
                raise compose.ComposeError("could not resolve the serving image digests (gcloud auth?); refusing to build without the cache baseline")
            cfg = str(dest / "ops/cloud-run/cloudbuild.yaml")
            subprocess.run(["gcloud", "storage", "cp", "--no-clobber", str(src), p["source_object"], "--project=" + PROJECT], check=True)
            subprocess.run(["gcloud", "storage", "cp", "--no-clobber", str(dest / "RELEASE"),
                            "%s/source-%s.release.json" % (BUCKET, res["tree"]), "--project=" + PROJECT], check=True)
            for b in p["builds"]:
                if tag_exists(b["service"], res["tree"]):
                    print("%s: tag %s already exists; build skipped" % (b["service"], res["tree"][:12]))
                else:
                    subprocess.run([x.replace("<composite>/ops/cloud-run/cloudbuild.yaml", cfg) for x in b["submit"]], check=True)
                for t in b["tags"]:
                    subprocess.run(t, check=True)
            print(json.dumps({"built": [b["image"] for b in p["builds"]], "deployed": False}))
            return 0
        finally:
            shutil.rmtree(str(res["scratch"]), ignore_errors=True)
    except compose.ComposeError as e:
        print("build_standby: %s" % e, file=sys.stderr)
        return 2
    finally:
        shutil.rmtree(str(work), ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
