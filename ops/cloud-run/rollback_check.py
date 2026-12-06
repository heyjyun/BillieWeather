#!/usr/bin/env python3
"""Rollback compliance check for Production Cloud Run (read-only; owner instruction 2026-12-06).

A rollback must keep what the owner approved: the invitation-only private beta (registration closed on Rails and
Identity), the reviewed administrators, every other required Production feature, and authentication. A plain
`gcloud run services update-traffic --to-revisions=<old>=100` serves the old revision's *environment* as well as its
code. billie-prod-rails-00021-qj9 / billie-prod-identity-00013-f62, the revisions before the 27a8cba8 private-beta
release, have neither the registration switch nor the administrators, so a traffic rollback to them would reopen
public sign-up and remove admin access.

For each target revision this reads (gcloud, read-only; secret values are never read):
  - its env: every `required` feature in ops/production-features.json for that service must have its exact value;
  - its image digest -> build-commit tag: the commit must contain each feature's `min_commit` (code that enforces
    the switch; older Rails code ignores BILLIE_PUBLIC_REGISTRATION entirely).
and prints a verdict and the allowed strategy:
  COMPLIANT       traffic rollback to that revision is allowed (command printed);
  REDEPLOY        code is new enough but env is missing: roll back by an in-place image update of that image, which
                  keeps the current serving environment (env-preserving), never by traffic;
  REFUSED         code predates a required control: do not roll back to it; roll forward with a fix instead.

  python3 -B ops/cloud-run/rollback_check.py check rails=billie-prod-rails-00021-qj9 identity=billie-prod-identity-00013-f62
  python3 -B ops/cloud-run/rollback_check.py serving        # every serving revision (is the current state compliant?)
  python3 -B ops/cloud-run/rollback_check.py candidates     # the newest revisions of each service, newest first
Exit status: 0 only when every checked revision is COMPLIANT.
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(HERE.parent))
import production_features as pf  # noqa: E402

PROJECT = "billieweather"
REGION = "us-east5"
REPO = f"{REGION}-docker.pkg.dev/{PROJECT}/billie-images"


def _gcloud(*args):
    return json.loads(subprocess.check_output(["gcloud", *args, "--project", PROJECT, "--format=json"], text=True))


def is_ancestor(old, new):
    return subprocess.run(["git", "merge-base", "--is-ancestor", old, new], cwd=ROOT,
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0


def revision_facts(service, revision, gcloud=_gcloud):
    """(env {name: value or None for secret refs}, image digest)"""
    rev = gcloud("run", "revisions", "describe", revision, "--region", REGION)
    containers = rev["spec"]["containers"]
    env = {e["name"]: e.get("value") for c in containers for e in c.get("env", [])}
    image = containers[0]["image"]
    digest = image.split("@", 1)[1] if "@" in image else ""
    return env, digest


def build_commits(service, digest, gcloud=_gcloud):
    """Commit tags on that image digest (an image can carry several tags; release images carry their build commit)."""
    tags = gcloud("artifacts", "docker", "tags", "list", f"{REPO}/{service}")
    return sorted({t["tag"].rsplit("/", 1)[-1] for t in tags if t.get("version", "").endswith(digest)})


def evaluate(manifest, service, revision, env, commits, ancestor=is_ancestor):
    """Returns (verdict, reasons)."""
    features = [f for f in manifest["required"] if f["service"] == service]
    missing_env = [f"{f['id']}: {k}={env.get(k)!r}, needs {v!r}" for f in features for k, v in f["env"].items() if env.get(k) != v]
    full = [c for c in commits if len(c) == 40 and all(ch in "0123456789abcdef" for ch in c)]
    old_code = []
    for feature in features:
        minimum = feature.get("min_commit")
        if not minimum:
            continue
        if not full:
            old_code.append(f"{feature['id']}: image has no build-commit tag, so code containing {minimum[:12]} is unverifiable")
        elif not any(ancestor(minimum, c) for c in full):
            old_code.append(f"{feature['id']}: image built from {full[0][:12]} predates {minimum[:12]} (the code enforcing it)")
    if old_code:
        return "REFUSED", old_code + missing_env
    if missing_env:
        return "REDEPLOY", missing_env
    return "COMPLIANT", []


def strategy(verdict, service, revision, commits):
    commit = next((c for c in commits if len(c) == 40), "<build commit>")
    if verdict == "COMPLIANT":
        return (f"gcloud run services update-traffic billie-prod-{service} --project {PROJECT} --region {REGION} "
                f"--to-revisions={revision}=100")
    if verdict == "REDEPLOY":
        return (f"env-preserving image rollback: gcloud run services update billie-prod-{service} --project {PROJECT} "
                f"--region {REGION} --image {REPO}/{service}@<digest of {commit[:12]}> (a new revision keeps the CURRENT "
                f"serving environment: registration closed, administrators), confirm 100% traffic, then re-run "
                f"`rollback_check.py serving` and `production_features.py check`; never update-traffic to {revision}")
    return f"do not roll back to {revision}; roll forward from the current release with a fix"


def main(argv=None, gcloud=_gcloud, ancestor=is_ancestor):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("command", choices=["check", "serving", "candidates"])
    parser.add_argument("targets", nargs="*", help="SERVICE=REVISION (check)")
    args = parser.parse_args(argv)
    manifest = pf.load()
    pf.registration_state(manifest)  # an inconsistent manifest is itself a failure
    targets = []
    if args.command == "check":
        for item in args.targets:
            service, _, revision = item.partition("=")
            if service not in ("rails", "identity") or not revision.startswith(f"billie-prod-{service}-"):
                parser.error("targets look like rails=billie-prod-rails-00022-4hx identity=billie-prod-identity-00014-l4x")
            targets.append((service, revision))
    elif args.command == "serving":
        for service in ("rails", "identity"):
            svc = gcloud("run", "services", "describe", f"billie-prod-{service}", "--region", REGION)
            targets += [(service, t["revisionName"]) for t in svc.get("status", {}).get("traffic", []) if t.get("percent")]
    else:
        for service in ("rails", "identity"):
            revs = gcloud("run", "revisions", "list", "--service", f"billie-prod-{service}", "--region", REGION, "--limit", "4")
            targets += [(service, r["metadata"]["name"]) for r in revs]
    if not targets:
        parser.error("nothing to check")
    worst = 0
    for service, revision in targets:
        env, digest = revision_facts(service, revision, gcloud)
        commits = build_commits(service, digest, gcloud) if digest else []
        verdict, reasons = evaluate(manifest, service, revision, env, commits, ancestor)
        worst = max(worst, {"COMPLIANT": 0, "REDEPLOY": 1, "REFUSED": 2}[verdict])
        print(f"{verdict:9} {revision} (image {(commits or ['untagged'])[0][:12]})")
        for reason in reasons:
            print(f"          - {reason}")
        print(f"          strategy: {strategy(verdict, service, revision, commits)}")
    return worst


if __name__ == "__main__":
    sys.exit(main())
