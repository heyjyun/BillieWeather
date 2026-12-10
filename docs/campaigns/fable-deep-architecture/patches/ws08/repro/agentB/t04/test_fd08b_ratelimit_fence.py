"""fd08/agentB finding 04: the shared rate limiter writes identity.rate_limit_windows on autocommit pool connections,
outside Database.transaction(), so those writes skip the Neon write fence (web, failover-write mode) and the job
guard (retention job: lease before COMMIT / fence row FOR SHARE). Every state-changing Identity endpoint calls the
limiter before its first fenced transaction.

Copy into services/identity-api/tests/ and run with IDENTITY_TEST_DATABASE_URL (an isolated *_test database)."""
from __future__ import annotations

import pytest

from identity_api import job_guard
from identity_api.ratelimit import PostgresRateLimiter

SECRET = "s" * 48
PKCE = {"code_challenge": "A" * 43, "code_challenge_method": "S256"}


@pytest.fixture
def fence(db, sql):
    sql.execute("CREATE SCHEMA IF NOT EXISTS billie_release")
    sql.execute("DROP TABLE IF EXISTS billie_release.write_fence")
    sql.execute("CREATE TABLE billie_release.write_fence (id int PRIMARY KEY, epoch bigint, writer text, updated_at timestamptz DEFAULT now())")
    sql.execute("INSERT INTO billie_release.write_fence (id, epoch, writer) VALUES (1, 5, 'cloud')")
    yield sql
    job_guard.stop_enforcing()
    sql.execute("DROP SCHEMA billie_release CASCADE")


def windows(sql) -> int:
    return sql.execute("SELECT count(*) AS n FROM identity.rate_limit_windows").fetchone()["n"]


def cloud(epoch: int) -> dict[str, str]:
    return {"x-billie-origin-auth": SECRET, "x-billie-standby": "write", "x-billie-epoch": str(epoch)}


def test_stale_cloud_instance_writes_nothing_once_the_mac_took_writes_back(make_client, fence, monkeypatch):
    monkeypatch.setenv("BILLIE_ORIGIN_AUTH_SECRET", SECRET)
    monkeypatch.setenv("BILLIE_STANDBY_ROLE", "standby")
    client = make_client()
    # Cloud owns epoch 5: the request is served and counted.
    assert client.post("/v1/google/flows", json=PKCE, headers=cloud(5)).status_code in (201, 503)  # 503: google not configured
    owned = windows(fence)
    assert owned == 1
    # Failback: the Mac bumped the fence (epoch 9, writer none). A request still carrying epoch 5 must change nothing.
    fence.execute("UPDATE billie_release.write_fence SET epoch = 9, writer = 'none'")
    fence.execute("TRUNCATE identity.rate_limit_windows")
    answers = [(path, client.post(path, json=body, headers=cloud(5))) for path, body in (
        ("/v1/google/flows", PKCE), ("/v1/registrations/verify", {"token": "x" * 43}), ("/v1/registrations", {"email": "a@example.org"}))]
    assert windows(fence) == 0, "rate-limit rows were committed on the standby by an instance that no longer owns writes"
    for path, response in answers:
        assert (response.status_code, response.json()["error"]) == (503, "write_fenced"), (path, response.text)


def expired_rows(sql, n: int) -> None:
    sql.execute("INSERT INTO identity.rate_limit_windows (limit_name, key_digest, window_index, current_count, previous_count, expires_at) "
                "SELECT 'status_ip', sha256(g::text::bytea), 1, 1, 0, now() - interval '1 day' FROM generate_series(1, %s) g", (n,))


def test_cloud_retention_job_stops_deleting_when_the_fence_moves(db, fence, settings):
    env = {"BILLIE_JOB_EPOCH": "5", "BILLIE_JOB_FENCE": "1"}
    expired_rows(fence, 30)
    assert job_guard.check(db, env) == 5
    job_guard.enforce(env)
    limiter = PostgresRateLimiter(db, settings.hmac_key)
    assert limiter.cleanup(batch=10) == 10                      # owns the fence: allowed
    fence.execute("UPDATE billie_release.write_fence SET epoch = 6, writer = 'none'")   # failback started
    with pytest.raises(job_guard.Refused):                      # like purge_registrations: the job must abort
        while limiter.cleanup(batch=10):
            pass
    assert windows(fence) == 20, "the job kept deleting on Neon after the Mac took writes back"


def test_local_retention_job_stops_deleting_when_the_lease_is_lost(db, fence, settings, tmp_path):
    from job_lease_helper import write_lease
    path = write_lease(tmp_path)
    env = {"BILLIE_JOB_EPOCH": "7", "BILLIE_JOB_LEASE_FILE": str(path)}
    expired_rows(fence, 30)
    job_guard.enforce(env)
    limiter = PostgresRateLimiter(db, settings.hmac_key)
    assert limiter.cleanup(batch=10) == 10
    write_lease(tmp_path, writable=False)        # the agent revoked the lease (gate closing)
    with pytest.raises(job_guard.Refused):
        while limiter.cleanup(batch=10):
            pass
    assert windows(fence) == 20


def test_limits_still_hold_and_a_refused_hit_is_still_429(make_client, db, sql):
    client = make_client()
    codes = [client.post("/v1/google/flows", json=PKCE).status_code for _ in range(22)]
    assert codes.count(429) == 2 and codes[-1] == 429           # google_start_ip: 20 per 10 minutes
