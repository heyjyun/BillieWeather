"""Read-only standby, edge header trust, the write fence and the job guard (no network)."""
from __future__ import annotations

import json
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from identity_api import job_guard
from identity_api.origin_guard import OriginGuardMiddleware
from identity_api.standby import FENCE_EPOCH, Fenced, StandbyMiddleware, check_fence, decide, message

SECRET = "a" * 48


def make(process_env: dict[str, str], *, secret: bool = True) -> TestClient:
    app = FastAPI()

    @app.get("/v1/config")
    def config():
        return {"epoch": FENCE_EPOCH.get()}

    @app.post("/v1/registrations")
    def register():
        return {"epoch": FENCE_EPOCH.get()}

    @app.get("/v1/google/callback")
    def callback():
        return {"epoch": FENCE_EPOCH.get()}

    app.add_middleware(StandbyMiddleware, environ=process_env)
    app.add_middleware(OriginGuardMiddleware, environ={"BILLIE_ORIGIN_AUTH_SECRET": SECRET} if secret else {})
    return TestClient(app)


def edge(**extra: str) -> dict[str, str]:
    return {"x-billie-origin-auth": SECRET, **extra}


def test_normal_requests_pass_and_unauthenticated_headers_are_never_trusted():
    client = make({})
    assert client.post("/v1/registrations", headers=edge()).status_code == 200
    # Without a configured guard the header is just dropped.
    open_client = make({}, secret=False)
    assert open_client.post("/v1/registrations", headers={"x-billie-standby": "readonly"}).status_code == 200
    assert client.post("/v1/registrations", headers={"x-billie-standby": "readonly"}).status_code == 403


def test_readonly_refuses_writes_with_503_and_allows_reads():
    client = make({})
    headers = edge(**{"x-billie-standby": "readonly", "x-billie-standby-age-seconds": "125"})
    response = client.post("/v1/registrations", headers=headers)
    assert response.status_code == 503 and response.headers["retry-after"] == "300"
    body = response.json()
    assert body["error"] == "standby_readonly" and "up to 3 minutes old" in body["message"]
    assert client.get("/v1/config", headers=headers).status_code == 200
    # The Google callback records the flow, so it is a write even though it is a GET.
    assert client.get("/v1/google/callback", headers=headers).status_code == 503


def test_env_mode_and_standby_role():
    assert make({"BILLIE_STANDBY_MODE": "readonly"}, secret=False).post("/v1/registrations").status_code == 503
    role = make({"BILLIE_STANDBY_ROLE": "standby"})
    assert role.post("/v1/registrations", headers=edge()).status_code == 503
    assert role.post("/v1/registrations", headers=edge(**{"x-billie-standby": "write"})).status_code == 503  # no epoch
    ok = role.post("/v1/registrations", headers=edge(**{"x-billie-standby": "write", "x-billie-epoch": "12"}))
    assert ok.status_code == 200 and ok.json() == {"epoch": 12}
    assert role.get("/v1/config", headers=edge(**{"x-billie-standby": "write", "x-billie-epoch": "12"})).json() == {"epoch": None}
    forced = make({"BILLIE_STANDBY_MODE": "readonly"})
    assert forced.post("/v1/registrations", headers=edge(**{"x-billie-standby": "write", "x-billie-epoch": "12"})).status_code == 503


def test_decide_and_message():
    assert decide({"standby": "readonly"}, {})[0] == "readonly"
    assert decide({"standby": "write", "epoch": "0"}, {})[0] == "readonly"
    assert decide({"standby": "write", "epoch": "5"}, {})[:2] == ("write", 5)
    assert decide({}, {}) == ("normal", None, None)
    assert decide({"age": "-3"}, {"BILLIE_STANDBY_MODE": "readonly"}) == ("readonly", None, None)
    assert message(None).endswith("data may be out of date; changes are paused.")
    assert "up to 1 minute old" in message(5)


def test_write_fence_in_transactions(db):
    with db.transaction() as conn:
        conn.execute("CREATE SCHEMA IF NOT EXISTS billie_release")
        conn.execute("DROP TABLE IF EXISTS billie_release.write_fence")
        conn.execute("CREATE TABLE billie_release.write_fence (id int PRIMARY KEY, epoch bigint, writer text, updated_at timestamptz DEFAULT now())")
        conn.execute("INSERT INTO billie_release.write_fence (id, epoch, writer) VALUES (1, 5, 'cloud')")
    try:
        token = FENCE_EPOCH.set(5)
        with db.transaction() as conn:
            conn.execute("SELECT 1")
        FENCE_EPOCH.reset(token)
        token = FENCE_EPOCH.set(4)
        with pytest.raises(Fenced):
            with db.transaction():
                pass
        FENCE_EPOCH.reset(token)
        token = FENCE_EPOCH.set(6)  # newer epoch claims the row
        with db.transaction() as conn:
            check_fence(conn, 6)
            assert conn.execute("SELECT epoch FROM billie_release.write_fence").fetchone()["epoch"] == 6
        FENCE_EPOCH.reset(token)
        with db.transaction() as conn:
            conn.execute("UPDATE billie_release.write_fence SET epoch = 9, writer = 'none'")
        for epoch in (6, 9):
            token = FENCE_EPOCH.set(epoch)
            with pytest.raises(Fenced):
                with db.transaction():
                    pass
            FENCE_EPOCH.reset(token)
        assert FENCE_EPOCH.get() is None
        with db.transaction() as conn:  # no epoch, no check
            conn.execute("SELECT 1")
    finally:
        with db.transaction() as conn:
            conn.execute("DROP SCHEMA billie_release CASCADE")


def lease(tmp_path, **override):
    body = {"epoch": 7, "writer": "local", "writable": True, "lease_expires_at": int(time.time()) + 60} | override
    path = tmp_path / "lease.json"
    path.write_text(json.dumps(body))
    path.chmod(0o600)
    return str(path)


def test_job_guard_lease(tmp_path, db):
    env = {"BILLIE_JOB_EPOCH": "7", "BILLIE_JOB_LEASE_FILE": lease(tmp_path), "BILLIE_DB_PROVIDER": "local-production"}
    assert job_guard.check(db, env) == 7
    for bad in ({"BILLIE_JOB_EPOCH": "6"}, {"BILLIE_JOB_EPOCH": ""}, {"BILLIE_JOB_LEASE_FILE": ""},
                {"BILLIE_JOB_LEASE_FILE": lease(tmp_path, writable=False)},
                {"BILLIE_JOB_LEASE_FILE": lease(tmp_path, writer="cloud")},
                {"BILLIE_JOB_LEASE_FILE": lease(tmp_path, lease_expires_at=int(time.time()) - 1)},
                {"BILLIE_JOB_LEASE_FILE": lease(tmp_path, lease_expires_at="soon")},
                {"BILLIE_JOB_LEASE_FILE": str(tmp_path / "missing.json")},
                {"BILLIE_JOB_FENCE": "1"}):
        with pytest.raises(job_guard.Refused):
            job_guard.check(db, env | bad)
    loose = tmp_path / "loose.json"
    loose.write_text(json.dumps({"epoch": 7, "writer": "local", "writable": True, "lease_expires_at": time.time() + 60}))
    loose.chmod(0o666)
    with pytest.raises(job_guard.Refused, match="writable by others"):
        job_guard.verify_lease(str(loose), 7)
    assert job_guard.required({"BILLIE_DB_PROVIDER": "local-production"}) and job_guard.required({"BILLIE_JOB_EPOCH": "1"})
    assert job_guard.required({"BILLIE_STANDBY_ROLE": "standby"})
    assert not job_guard.required({})


def test_job_guard_fence_and_readonly_database(db):
    with db.transaction() as conn:
        conn.execute("CREATE SCHEMA IF NOT EXISTS billie_release")
        conn.execute("DROP TABLE IF EXISTS billie_release.write_fence")
        conn.execute("CREATE TABLE billie_release.write_fence (id int PRIMARY KEY, epoch bigint, writer text)")
        conn.execute("INSERT INTO billie_release.write_fence VALUES (1, 4, 'cloud')")
    try:
        env = {"BILLIE_JOB_EPOCH": "4", "BILLIE_JOB_FENCE": "1"}
        assert job_guard.check(db, env) == 4
        with pytest.raises(job_guard.Refused):
            job_guard.check(db, env | {"BILLIE_JOB_EPOCH": "3"})
        with db.transaction() as conn:
            conn.execute("UPDATE billie_release.write_fence SET writer = 'none'")
        with pytest.raises(job_guard.Refused):
            job_guard.check(db, env)
        with db.pool.connection() as conn:
            conn.execute("SET default_transaction_read_only = on")
            with pytest.raises(job_guard.Refused, match="accept writes"):
                job_guard.verify_writable(conn)
            conn.execute("SET default_transaction_read_only = off")
    finally:
        with db.transaction() as conn:
            conn.execute("DROP SCHEMA billie_release CASCADE")


def test_readonly_request_makes_every_transaction_read_only(db):
    import psycopg

    from identity_api.standby import READONLY
    token = READONLY.set(True)
    try:
        with pytest.raises(psycopg.errors.ReadOnlySqlTransaction):
            with db.transaction() as conn:
                conn.execute("CREATE TABLE public.t_ro_probe (x int)")
        with db.transaction() as conn:
            assert conn.execute("SELECT 1 AS one").fetchone()["one"] == 1
    finally:
        READONLY.reset(token)
    with db.transaction() as conn:  # not read-only outside such a request
        conn.execute("CREATE TEMP TABLE t_rw (x int)")


def test_middleware_marks_allowed_requests_read_only():
    from identity_api.standby import READONLY
    app = FastAPI()

    @app.get("/v1/config")
    def config():
        return {"ro": READONLY.get()}

    app.add_middleware(StandbyMiddleware, environ={"BILLIE_STANDBY_MODE": "readonly"})
    assert TestClient(app).get("/v1/config").json() == {"ro": True}
    app2 = FastAPI()
    app2.get("/v1/config")(lambda: {"ro": READONLY.get()})
    app2.add_middleware(StandbyMiddleware, environ={})
    assert TestClient(app2).get("/v1/config").json() == {"ro": False}
