"""What is actually serving Production on Cloud Run, and does it match a release.

Production is Cloud Run behind the Cloudflare Worker `billie-prod-edge` (ops/cloudflare); Render `web` is a
preserved fallback that public traffic never reaches. HTTP 200 proves a process is healthy, not which code it
runs, so a release is verified by identity instead: the serving revision, 100% traffic on it, its image
digest, and the commit the registry tags that digest with. A service whose image inputs did not change keeps
an image built at an older commit, so "release commit" and "image build commit" are recorded separately.

  release_verify.py baselines         print `rails <commit>` / `identity <commit>`: the build commit of the
                                      image each live service is serving (derived from its digest's tags)
  release_verify.py live              the serving revision, digest and build commit(s) per service (read-only)
  release_verify.py verify <release> <audit-dir>
                                      re-verify, without deploying, that Production serves <release>; writes
                                      the record to the audit dir (used by `ops/release.sh verify-deploy`)
"""
import json
import os
import subprocess
import sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, build_opener

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from service import PROJECT, REGION  # noqa: E402

SERVICES = ("rails", "identity")
LOCATION = f"projects/{PROJECT}/locations/{REGION}"
RUN_API = "https://run.googleapis.com/v2/"
REPOSITORY = f"{LOCATION}/repositories/billie-images"
REGISTRY_API = "https://artifactregistry.googleapis.com/v1/" + REPOSITORY
IMAGE_PREFIX = f"{REGION}-docker.pkg.dev/{PROJECT}/billie-images/"
PUBLIC = {"rails": "https://api.billieweather.com", "identity": "https://id.billieweather.com"}
COMMIT_LENGTH = 40


def digest_of(image):
    """sha256:… from `<repo>/<service>@sha256:…`; anything else (a tag reference) is refused."""
    if "@sha256:" not in image:
        raise ValueError(f"image is not pinned by digest: {image}")
    return image.rsplit("@", 1)[1]


def tags_for_digest(kind, digest, get):
    """Every 40-hex commit tag in Artifact Registry that points at this digest of the service's image."""
    version = f"{REPOSITORY}/packages/{kind}/versions/{digest}"
    url, commits = f"{REGISTRY_API}/packages/{kind}/tags?pageSize=1000", []
    while url:
        page = get(url)
        for tag in page.get("tags", []):
            name = tag["name"].rsplit("/", 1)[1]
            if tag.get("version") == version and len(name) == COMMIT_LENGTH and all(c in "0123456789abcdef" for c in name):
                commits.append(name)
        token = page.get("nextPageToken")
        url = f"{REGISTRY_API}/packages/{kind}/tags?pageSize=1000&pageToken={token}" if token else None
    return sorted(set(commits))


def live_state(kind, get):
    """The serving revision of billie-prod-<kind>: name, created==ready, traffic share, image digest."""
    service = get(f"{RUN_API}{LOCATION}/services/billie-prod-{kind}")
    ready = service.get("latestReadyRevision", "")
    short = ready.rsplit("/", 1)[-1]
    share = 0
    for status in service.get("trafficStatuses", []):
        revision = status.get("revision", "").rsplit("/", 1)[-1]
        if status.get("type") == "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST" or (short and revision == short):
            share += int(status.get("percent", 0))
    revision = get(RUN_API + ready) if ready else {}
    image = (revision.get("containers") or [{}])[0].get("image", "")
    return {"service": f"billie-prod-{kind}", "revision": short, "settled": bool(ready) and ready == service.get("latestCreatedRevision"),
            "traffic": share, "image": image, "digest": digest_of(image) if image else ""}


def newest(commits, root, ancestor_of=None):
    """The most recent commit (by committer time) of those that are ancestors of `ancestor_of` (if given)."""
    usable = []
    for commit in commits:
        if ancestor_of and subprocess.run(["git", "merge-base", "--is-ancestor", commit, ancestor_of], cwd=root).returncode:
            continue
        stamp = subprocess.run(["git", "log", "-1", "--format=%ct", commit], cwd=root, capture_output=True, text=True)
        if stamp.returncode == 0 and stamp.stdout.strip():
            usable.append((int(stamp.stdout), commit))
    return max(usable)[1] if usable else None


def baselines(get, root, release=None):
    """The build commit of each live service's image, for build-release.sh's build-skip baselines. Derived from
    the serving digest's registry tags — never assumed to be the last release commit (an unchanged service keeps
    serving an image built at an older commit)."""
    result = {}
    for kind in SERVICES:
        state = live_state(kind, get)
        if not state["digest"]:
            raise RuntimeError(f"billie-prod-{kind} has no serving revision image")
        commit = newest(tags_for_digest(kind, state["digest"], get), root, release)
        if not commit:
            raise RuntimeError(f"billie-prod-{kind} serves {state['digest'][:19]}…, which carries no commit tag known to this "
                               "repository; pass --rails-image-commit/--identity-image-commit explicitly")
        result[kind] = commit
    return result


def public_platform(fetch=None):
    """Which platform answers the public Rails host. Cloud Run responses pass through the Worker with Google's
    `x-cloud-trace-context`; Render responses carry `rndr-id` and no trace header."""
    fetch = fetch or _head
    headers = {k.lower(): v for k, v in fetch(PUBLIC["rails"] + "/up").items()}
    if "rndr-id" in headers:
        return "render"
    return "cloud-run" if "x-cloud-trace-context" in headers else "unknown"


def _head(url):
    try:
        with build_opener().open(Request(url, method="GET", headers={"User-Agent": "billie-release-verify"}), timeout=30) as r:
            return dict(r.headers)
    except HTTPError as error:
        return dict(error.headers)


def verify(release, images, build_commits, get, fetch=None, previous=None):
    """Raise unless every service serves exactly the image this release resolved, on a settled revision with 100%
    traffic, whose digest is tagged with the expected build commit, and the public host is answered by Cloud Run.
    Returns the audit record (no secrets)."""
    record = {"release_commit": release, "target": "cloud-run", "services": {}, "previous": previous or {}}
    problems = []
    for kind in SERVICES:
        state = live_state(kind, get)
        expected = digest_of(images[kind])
        tags = tags_for_digest(kind, state["digest"], get) if state["digest"] else []
        state.update(expected_digest=expected, build_commit=build_commits[kind], digest_tags=tags,
                     reused_image=build_commits[kind] != release)
        if not state["settled"]:
            problems.append(f"{kind}: latest created revision is not the ready revision {state['revision']}")
        if state["traffic"] != 100:
            problems.append(f"{kind}: {state['traffic']}% of traffic on {state['revision']} (expected 100%)")
        if state["digest"] != expected:
            problems.append(f"{kind}: serving {state['digest'][:19]}… but the release resolved {expected[:19]}…")
        if build_commits[kind] not in tags:
            problems.append(f"{kind}: digest is not tagged with build commit {build_commits[kind][:12]}")
        record["services"][kind] = state
    platform = public_platform(fetch)
    record["public_platform"] = platform
    if platform != "cloud-run":
        problems.append(f"public {PUBLIC['rails']} is answered by {platform}, not Cloud Run")
    if problems:
        raise RuntimeError("Cloud Run release verification failed: " + "; ".join(problems))
    return record


def tag_digest(kind, commit, get):
    return get(f"{REGISTRY_API}/packages/{kind}/tags/{commit}")["version"].rsplit("/", 1)[1]


def build_plan(release, bases, root):
    """build-release.sh --plan: the commit each service's image must be built at for this release."""
    out = subprocess.check_output([str(root / "ops/cloud-run/build-release.sh"), release, bases["rails"], bases["identity"],
                                   "--plan"], text=True, cwd=root)
    return dict(line.split() for line in out.splitlines())


def verify_serving(release, get, root, fetch=None, plan=build_plan):
    """Re-verify, without deploying, that what serves now is this release: each serving image's build commit (its
    digest's tag) must be the commit build-release.sh would use for this release, i.e. no image inputs changed in
    between. Catches a stale image, a split or unsettled rollout, and Render answering publicly."""
    bases = baselines(get, root, release)
    build_commits = plan(release, bases, root)
    images = {kind: f"{IMAGE_PREFIX}{kind}@{tag_digest(kind, build_commits[kind], get)}" for kind in SERVICES}
    record = verify(release, images, build_commits, get, fetch)
    record["verified_after_deploy"] = True
    return record


def summary(record):
    parts = []
    for kind in SERVICES:
        s = record["services"][kind]
        origin = f"image reused from {s['build_commit'][:12]} (inputs unchanged)" if s["reused_image"] else "image built at release"
        parts.append(f"{kind} {s['revision']} {s['digest'][:19]}… {origin}")
    when = " (re-verified after deploy)" if record.get("verified_after_deploy") else ""
    return (f"Cloud Run Production {record['release_commit'][:12]}{when}: " + "; ".join(parts) +
            f"; 100% traffic; public host answered by {record['public_platform']}; public bundles "
            f"{record.get('public_bundles', 'not compared')}")


def main():
    from deploy_dev import request, token
    headers = {"Authorization": "Bearer " + token("access"), "x-goog-user-project": PROJECT}
    get = lambda url: request(url, headers)  # noqa: E731
    root = HERE.parents[1]
    # Scripts run from `root` (the commit-pinned export when started by ops/release.sh); git reads the repository.
    other = os.environ.get("BILLIE_RELEASE_REPO", "")
    repo = Path(other) if other and not (root / ".git").exists() else root
    command = sys.argv[1] if len(sys.argv) > 1 else ""
    if command == "baselines":
        release = sys.argv[2] if len(sys.argv) > 2 else None
        for kind, commit in baselines(get, repo, release).items():
            print(kind, commit)
    elif command == "live":
        for kind in SERVICES:
            state = live_state(kind, get)
            state["digest_tags"] = tags_for_digest(kind, state["digest"], get) if state["digest"] else []
            print(json.dumps(state))
        print(json.dumps({"public_platform": public_platform()}))
    elif command == "verify" and len(sys.argv) == 4:
        from deploy_prod import verify_public_bundles
        release, audit = sys.argv[2], Path(sys.argv[3])
        record = verify_serving(release, get, repo, plan=lambda rel, bases, _repo: build_plan(rel, bases, root))
        verify_public_bundles(repo, release)
        record["public_bundles"] = "match"
        out = audit / "cloud-run-release.json"
        if out.exists():  # keep the deploy's record (it holds the pre-rollout revisions for rollback)
            out = audit / "cloud-run-reverify.json"
        out.write_text(json.dumps(record, indent=2) + "\n")
        out.chmod(0o600)
        print(summary(record))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    try:
        main()
    except (HTTPError, RuntimeError, ValueError) as error:
        sys.exit(str(error))
