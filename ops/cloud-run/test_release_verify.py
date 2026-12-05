"""Cloud Run release verification by identity, not HTTP 200 (fake Run/Artifact Registry responses, no network)."""
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest import mock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import activate_prod  # noqa: E402
import deploy_prod  # noqa: E402
import release_verify as rv  # noqa: E402

RUN = rv.RUN_API + rv.LOCATION
REG = rv.REGISTRY_API
PREFIX = rv.IMAGE_PREFIX
D_RAILS_OLD, D_RAILS_NEW = "sha256:" + "1" * 64, "sha256:" + "2" * 64
D_IDENTITY = "sha256:" + "3" * 64
RELEASE = "9" * 40
RAILS_OLD, IDENTITY_OLD = "7" * 40, "0" * 40


def fake_api(rails_digest=D_RAILS_NEW, identity_digest=D_IDENTITY, traffic=100, settled=True, tags=None):
    """A Run v2 + Artifact Registry stand-in: one serving revision per service, tag pages with pagination."""
    tags = tags if tags is not None else {"rails": {RELEASE: D_RAILS_NEW, RAILS_OLD: D_RAILS_OLD},
                                          "identity": {IDENTITY_OLD: D_IDENTITY}}
    digests = {"rails": rails_digest, "identity": identity_digest}

    def get(url):
        for kind in rv.SERVICES:
            name = f"billie-prod-{kind}"
            revision = f"{rv.LOCATION}/services/{name}/revisions/{name}-00020-new"
            if url == f"{RUN}/services/{name}":
                statuses = [{"type": "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION", "revision": revision, "percent": traffic}]
                if traffic != 100:
                    statuses.append({"type": "TRAFFIC_TARGET_ALLOCATION_TYPE_REVISION",
                                     "revision": revision.replace("00020-new", "00019-old"), "percent": 100 - traffic})
                return {"latestReadyRevision": revision,
                        "latestCreatedRevision": revision if settled else revision.replace("00020", "00021"),
                        "trafficStatuses": statuses}
            if url == rv.RUN_API + revision:
                return {"containers": [{"image": f"{PREFIX}{kind}@{digests[kind]}"}]}
            if url.startswith(f"{REG}/packages/{kind}/tags/") and url.rsplit("/", 1)[1] in tags[kind]:
                return {"version": f"{rv.REPOSITORY}/packages/{kind}/versions/{tags[kind][url.rsplit('/', 1)[1]]}"}
            base = f"{REG}/packages/{kind}/tags?pageSize=1000"
            entries = [{"name": f"{rv.REPOSITORY}/packages/{kind}/tags/{commit}",
                        "version": f"{rv.REPOSITORY}/packages/{kind}/versions/{digest}"}
                       for commit, digest in tags[kind].items()] + [
                {"name": f"{rv.REPOSITORY}/packages/{kind}/tags/latest",
                 "version": f"{rv.REPOSITORY}/packages/{kind}/versions/{digests[kind]}"}]
            if url == base:
                return {"tags": entries[:1], "nextPageToken": "p2"}
            if url == base + "&pageToken=p2":
                return {"tags": entries[1:]}
        raise AssertionError("unexpected request " + url)
    return get


IMAGES = {"rails": f"{PREFIX}rails@{D_RAILS_NEW}", "identity": f"{PREFIX}identity@{D_IDENTITY}"}
BUILDS = {"rails": RELEASE, "identity": IDENTITY_OLD}
CLOUD_RUN = lambda url: {"x-cloud-trace-context": "abc;o=1"}  # noqa: E731
RENDER = lambda url: {"rndr-id": "6613a44b"}  # noqa: E731


def test_a_matching_release_verifies_and_records_the_reused_identity_image():
    record = rv.verify(RELEASE, IMAGES, BUILDS, fake_api(), CLOUD_RUN, previous={"rails": {"revision": "r19"}})
    assert record["services"]["rails"]["reused_image"] is False
    identity = record["services"]["identity"]
    assert identity["reused_image"] is True and identity["build_commit"] == IDENTITY_OLD
    assert identity["digest_tags"] == [IDENTITY_OLD]  # the non-commit `latest` tag is ignored
    line = rv.summary(record)
    assert line.startswith("Cloud Run Production " + RELEASE[:12])
    assert "identity billie-prod-identity-00020-new" in line and "reused from " + IDENTITY_OLD[:12] in line


@pytest.mark.parametrize("api, fetch, message", [
    (fake_api(settled=False), CLOUD_RUN, "not the ready revision"),
    (fake_api(traffic=90), CLOUD_RUN, "90% of traffic"),
    (fake_api(rails_digest=D_RAILS_OLD), CLOUD_RUN, "but the release resolved"),
    (fake_api(tags={"rails": {RAILS_OLD: D_RAILS_NEW}, "identity": {IDENTITY_OLD: D_IDENTITY}}), CLOUD_RUN,
     "not tagged with build commit " + RELEASE[:12]),
    (fake_api(), RENDER, "answered by render"),
    (fake_api(), lambda url: {}, "answered by unknown"),
])
def test_any_identity_mismatch_fails_even_though_every_endpoint_would_answer_200(api, fetch, message):
    with pytest.raises(RuntimeError, match=message):
        rv.verify(RELEASE, IMAGES, BUILDS, api, fetch)


def test_images_must_be_pinned_by_digest():
    with pytest.raises(ValueError):
        rv.digest_of(PREFIX + "rails:latest")


def git(repo, *args, when=None):
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.test", GIT_COMMITTER_NAME="t",
               GIT_COMMITTER_EMAIL="t@example.test")
    if when:
        env.update(GIT_AUTHOR_DATE=when, GIT_COMMITTER_DATE=when)
    return subprocess.check_output(["git", *args], cwd=repo, text=True, env=env).strip()


def test_baselines_come_from_the_serving_digest_tags_not_the_last_release():
    """The 2026-12-05 case: Rails serves an image tagged with the last release, but Identity's inputs had not
    changed since an older commit, so it serves an image tagged only with that older commit."""
    repo = tempfile.mkdtemp()
    git(repo, "init", "-q", "-b", "main")
    commits = []
    for n, when in enumerate(("2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", "2026-12-04T00:00:00Z")):
        Path(repo, "f").write_text(str(n))
        git(repo, "add", "f")
        git(repo, "commit", "-q", "-m", str(n), when=when)
        commits.append(git(repo, "rev-parse", "HEAD"))
    older_identity, rebuilt_same_digest, last_release = commits
    tags = {"rails": {last_release: D_RAILS_OLD}, "identity": {older_identity: D_IDENTITY, rebuilt_same_digest: D_IDENTITY}}
    found = rv.baselines(fake_api(rails_digest=D_RAILS_OLD, tags=tags), repo)
    assert found["rails"] == last_release
    # Several commits can tag one identical digest; the newest is the tightest build-skip baseline.
    assert found["identity"] == rebuilt_same_digest
    assert found["identity"] != last_release


def history(*dates):
    repo = tempfile.mkdtemp()
    git(repo, "init", "-q", "-b", "main")
    commits = []
    for n, when in enumerate(dates):
        Path(repo, "f").write_text(str(n))
        git(repo, "add", "f")
        git(repo, "commit", "-q", "-m", str(n), when=when)
        commits.append(git(repo, "rev-parse", "HEAD"))
    return repo, commits


def test_reverify_after_deploy_accepts_the_9c0c8ab3_shape_rails_rebuilt_identity_reused():
    repo, (identity_build, previous_rails, release) = history("2026-12-02T00:00:00Z", "2026-12-04T00:00:00Z",
                                                             "2026-12-05T00:00:00Z")
    tags = {"rails": {previous_rails: D_RAILS_OLD, release: D_RAILS_NEW}, "identity": {identity_build: D_IDENTITY}}
    seen = {}

    def plan(rel, bases, root):
        seen.update(bases)
        return {"rails": release, "identity": identity_build}
    record = rv.verify_serving(release, fake_api(tags=tags), repo, CLOUD_RUN, plan=plan)
    assert seen == {"rails": release, "identity": identity_build}  # derived from serving digests, never assumed
    assert record["services"]["identity"]["reused_image"] and record["verified_after_deploy"]
    assert rv.summary(record).startswith(f"Cloud Run Production {release[:12]} (re-verified after deploy): ")


def test_reverify_fails_when_the_serving_image_predates_changed_inputs():
    repo, (identity_build, previous_rails, release) = history("2026-12-02T00:00:00Z", "2026-12-04T00:00:00Z",
                                                             "2026-12-05T00:00:00Z")
    # Rails still serves the previous release's image although the release changed Rails inputs.
    tags = {"rails": {previous_rails: D_RAILS_OLD, release: D_RAILS_NEW}, "identity": {identity_build: D_IDENTITY}}
    plan = lambda rel, bases, root: {"rails": release, "identity": bases["identity"]}  # noqa: E731
    with pytest.raises(RuntimeError, match="rails: serving sha256:1111"):
        rv.verify_serving(release, fake_api(rails_digest=D_RAILS_OLD, tags=tags), repo, CLOUD_RUN, plan=plan)


def test_a_serving_digest_without_a_known_commit_tag_refuses_to_guess():
    repo = tempfile.mkdtemp()
    git(repo, "init", "-q")
    with pytest.raises(RuntimeError, match="no commit tag known to this repository"):
        rv.baselines(fake_api(tags={"rails": {}, "identity": {}}), repo)


def test_a_stale_public_bundle_fails_the_release():
    repo = tempfile.mkdtemp()
    git(repo, "init", "-q")
    Path(repo, "public").mkdir()
    Path(repo, "public", "app.js").write_text("console.log('release')\n")
    git(repo, "add", "public")
    git(repo, "commit", "-q", "-m", "bundle")
    commit = git(repo, "rev-parse", "HEAD")

    class Response:
        status = 200

        def __init__(self, body):
            self.body = body

        def read(self):
            return self.body

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    stale = mock.Mock(open=lambda req, timeout: Response(b"console.log('older')\n"))
    with mock.patch.object(deploy_prod, "build_opener", lambda *a: stale):
        with pytest.raises(RuntimeError, match="public bundle mismatch"):
            deploy_prod.verify_public_bundles(Path(repo), commit)
    fresh = mock.Mock(open=lambda req, timeout: Response(b"console.log('release')\n"))
    with mock.patch.object(deploy_prod, "build_opener", lambda *a: fresh):
        deploy_prod.verify_public_bundles(Path(repo), commit)


def events(tmp, *rows):
    path = Path(tmp) / "gates.jsonl"
    path.write_text("".join(json.dumps({"stage": s, "result": r, "evidence": e}) + "\n" for s, r, e in rows))
    return path


def test_activate_check_counts_only_a_verified_cloud_run_deploy():
    tmp = tempfile.mkdtemp()
    assert not activate_prod.production_deploy_recorded(Path(tmp) / "missing.jsonl")
    assert not activate_prod.production_deploy_recorded(events(tmp, ("deploy", "passed", "Render web live at 9c0c8ab352a3; /up 200")))
    assert not activate_prod.production_deploy_recorded(events(tmp, ("deploy-render-fallback", "passed", "Render fallback web live")))
    assert not activate_prod.production_deploy_recorded(
        events(tmp, ("deploy", "passed", "Cloud Run private rails candidate 9c0c8ab352a3 ready (not public Production)")))
    verified = ("deploy", "passed", "Cloud Run Production 9c0c8ab352a3: rails …")
    assert activate_prod.production_deploy_recorded(events(tmp, verified))
    assert not activate_prod.production_deploy_recorded(events(tmp, verified, ("deploy", "failed", "x")))
    legacy = ("deploy", "passed", "public bundles verified against 9c0c8ab352a3: 21 files match")
    assert not activate_prod.production_deploy_recorded(events(tmp, legacy))
    reverified = ("verify-deploy", "passed", "Cloud Run Production 9c0c8ab352a3 (re-verified after deploy): …")
    assert activate_prod.production_deploy_recorded(events(tmp, legacy, reverified))
    assert not activate_prod.production_deploy_recorded(events(tmp, legacy, reverified, ("verify-deploy", "failed", "x")))
