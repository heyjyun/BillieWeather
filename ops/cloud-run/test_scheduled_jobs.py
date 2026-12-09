import copy
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))
import scheduled_jobs  # noqa: E402

DIGEST = "sha256:" + "a" * 64
RAILS = {
    "metadata": {"name": "billie-prod-rails"},
    "spec": {"template": {"spec": {
        "serviceAccountName": "billie-prod-rails@billieweather.iam.gserviceaccount.com",
        "containers": [{
            "image": f"us-east5-docker.pkg.dev/billieweather/billie-images/rails@{DIGEST}",
            "resources": {"limits": {"cpu": "1", "memory": "2Gi"}},
            "env": [
                {"name": "RAILS_ENV", "value": "production"},
                {"name": "BILLIE_DB_ENV", "value": "production"},
                {"name": "PORT", "value": "8080"},
                {"name": "DATABASE_URL", "valueFrom": {"secretKeyRef": {"name": "billie-prod-rails-database-url", "key": "1"}}},
            ],
            "volumeMounts": [{"name": "uploads", "mountPath": "/app/storage"}, {"name": "baie-s3", "mountPath": "/secrets/baie-s3"}],
        }],
        "volumes": [
            {"name": "uploads", "csi": {"driver": "gcsfuse.run.googleapis.com", "volumeAttributes": {"bucketName": "b"}}},
            {"name": "baie-s3", "secret": {"secretName": "billie-prod-baie-s3-gemini-api-key", "items": [{"key": "latest", "path": "key"}]}},
        ],
    }}},
}
IDENTITY = {
    "metadata": {"name": "billie-prod-identity"},
    "spec": {"template": {"spec": {
        "serviceAccountName": "billie-prod-identity@billieweather.iam.gserviceaccount.com",
        "containers": [{
            "image": f"us-east5-docker.pkg.dev/billieweather/billie-images/identity@{DIGEST}",
            "env": [{"name": "IDENTITY_ENV", "value": "production"},
                    {"name": "BILLIE_RELEASE_APPROVAL", "value": "stale"},
                    {"name": "DATABASE_URL", "valueFrom": {"secretKeyRef": {"name": "billie-prod-identity-database-url", "key": "1"}}}],
        }],
    }}},
}


def env(body):
    return {e["name"]: e for e in body["template"]["template"]["containers"][0]["env"]}


def test_fx_job_keeps_the_live_settings_and_pinned_secrets():
    body = scheduled_jobs.render(RAILS, "fx")
    task = body["template"]["template"]
    container = task["containers"][0]
    assert container["args"] == ["exec", "rake", "billie:job:guard", "billie:release:check", "finance:fx_sync_batch"]
    assert container["image"].endswith(DIGEST)
    assert task["serviceAccount"].startswith("billie-prod-rails@")
    assert env(body)["DATABASE_URL"] == {"name": "DATABASE_URL", "valueSource": {"secretKeyRef": {
        "secret": "billie-prod-rails-database-url", "version": "1"}}}
    assert env(body)["BILLIE_DB_ENV"]["value"] == "production"
    assert "PORT" not in env(body)
    assert body["template"]["taskCount"] == 1 and task["maxRetries"] == 1


def test_jobs_never_mount_the_uploads_bucket_but_keep_secret_files():
    task = scheduled_jobs.render(RAILS, "fx")["template"]["template"]
    assert [v["name"] for v in task["volumes"]] == ["baie-s3"]
    assert task["volumes"][0]["secret"] == {"secret": "billie-prod-baie-s3-gemini-api-key", "items": [{"version": "latest", "path": "key"}]}
    assert task["containers"][0]["volumeMounts"] == [{"name": "baie-s3", "mountPath": "/secrets/baie-s3"}]


def test_identity_retention_runs_maintenance_with_its_own_audit_label():
    body = scheduled_jobs.render(IDENTITY, "identity-retention")
    container = body["template"]["template"]["containers"][0]
    assert container["command"] == ["/app/.venv/bin/python"]
    assert container["args"] == ["-m", "identity_api.maintenance", "--apply"]
    labels = [e for e in container["env"] if e["name"] == "BILLIE_RELEASE_APPROVAL"]
    assert labels == [{"name": "BILLIE_RELEASE_APPROVAL", "value": "scheduled-identity-retention"}]
    assert "volumes" not in body["template"]["template"]


def test_image_override_must_be_a_digest_of_the_matching_service():
    good = f"us-east5-docker.pkg.dev/billieweather/billie-images/rails@sha256:{'b' * 64}"
    assert scheduled_jobs.render(RAILS, "fx", good)["template"]["template"]["containers"][0]["image"] == good
    for bad in ("us-east5-docker.pkg.dev/billieweather/billie-images/rails:latest",
                f"us-east5-docker.pkg.dev/billieweather/billie-images/identity@sha256:{'b' * 64}"):
        with pytest.raises(ValueError):
            scheduled_jobs.render(RAILS, "fx", bad)


def test_tasks_refuse_the_wrong_service_or_environment():
    with pytest.raises(ValueError):
        scheduled_jobs.render(IDENTITY, "fx")
    with pytest.raises(ValueError):
        scheduled_jobs.render(RAILS, "identity-retention")
    dev = copy.deepcopy(RAILS)
    dev["metadata"]["name"] = "billie-dev-rails"
    with pytest.raises(ValueError):
        scheduled_jobs.render(dev, "fx")


def test_privacy_retention_runs_the_cleanup_on_the_rails_image_after_the_database_check():
    body = scheduled_jobs.render(RAILS, "privacy-retention")
    task = body["template"]["template"]
    container = task["containers"][0]
    assert container["args"] == ["exec", "rake", "billie:job:guard", "billie:release:check", "billie:privacy:cleanup"]
    assert body["labels"] == {"billie-task": "privacy-retention", "billie-environment": "production"}
    assert env(body)["DATABASE_URL"]["valueSource"]["secretKeyRef"]["secret"] == "billie-prod-rails-database-url"
    assert all(v["name"] != "uploads" for v in task.get("volumes", []))
    with pytest.raises(ValueError):
        scheduled_jobs.render(IDENTITY, "privacy-retention")


def test_jobs_keep_their_own_limits_and_never_inherit_the_service_size():
    import copy
    big = copy.deepcopy(RAILS)
    big["spec"]["template"]["spec"]["containers"][0]["resources"]["limits"] = {"cpu": "4", "memory": "8Gi"}
    for task in ("fx", "privacy-retention"):
        if task in scheduled_jobs.TASKS and scheduled_jobs.TASKS[task]["service"] == "rails":
            limits = scheduled_jobs.render(big, task)["template"]["template"]["containers"][0]["resources"]["limits"]
            assert limits == {"cpu": "1", "memory": "2Gi"}
    big_identity = copy.deepcopy(IDENTITY)
    big_identity["spec"]["template"]["spec"]["containers"][0]["resources"] = {"limits": {"cpu": "2", "memory": "2Gi"}}
    limits = scheduled_jobs.render(big_identity, "identity-retention")["template"]["template"]["containers"][0]["resources"]["limits"]
    assert limits == {"cpu": "1", "memory": "512Mi"}


def test_every_job_is_fenced_and_never_carries_an_epoch_from_the_live_service():
    import copy
    stale = copy.deepcopy(RAILS)
    stale["spec"]["template"]["spec"]["containers"][0]["env"] += [
        {"name": "BILLIE_JOB_EPOCH", "value": "3"}, {"name": "BILLIE_JOB_LEASE_FILE", "value": "/x"}]
    stale_identity = copy.deepcopy(IDENTITY)
    stale_identity["spec"]["template"]["spec"]["containers"][0]["env"].append({"name": "BILLIE_JOB_EPOCH", "value": "3"})
    for task, spec in sorted(scheduled_jobs.TASKS.items()):
        body = scheduled_jobs.render(stale if spec["service"] == "rails" else stale_identity, task)
        names = [e["name"] for e in body["template"]["template"]["containers"][0]["env"]]
        assert env(body)["BILLIE_JOB_FENCE"] == {"name": "BILLIE_JOB_FENCE", "value": "1"}
        assert "BILLIE_JOB_EPOCH" not in names and "BILLIE_JOB_LEASE_FILE" not in names  # the epoch is supplied per execution
        args = body["template"]["template"]["containers"][0]["args"]
        if spec["service"] == "rails":
            assert args.index("billie:job:guard") == args.index("rake") + 1  # the guard runs before any other task
