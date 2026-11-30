"""Origin guard. No database: runs on a bare Starlette app."""
from __future__ import annotations

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from identity_api.main import client_ip
from identity_api.origin_guard import OriginGuardMiddleware

SECRET = "a" * 48
OLD = "b" * 48


def make(env: dict[str, str]) -> TestClient:
    app = FastAPI()

    @app.get("/health")
    def health():
        return {"ok": True}

    @app.api_route("/v1/echo", methods=["GET", "POST"])
    async def echo(request: Request):
        return {"ip": client_ip(request, 1), "body": (await request.body()).decode(),
                "auth": request.headers.get("x-billie-origin-auth")}

    app.add_middleware(OriginGuardMiddleware, environ=env)
    return TestClient(app)


def edge(**extra: str) -> dict[str, str]:
    return {"x-billie-origin-auth": SECRET, "x-billie-client-ip": "203.0.113.9",
            "x-forwarded-host": "id.billieweather.com", **extra}


def test_disabled_without_secret():
    assert make({}).get("/v1/echo").status_code == 200


def test_rejects_weak_or_orphaned_secrets():
    with pytest.raises(ValueError):
        OriginGuardMiddleware(None, {"BILLIE_ORIGIN_AUTH_SECRET": "short"})
    with pytest.raises(ValueError):
        OriginGuardMiddleware(None, {"BILLIE_ORIGIN_AUTH_SECRET_PREVIOUS": OLD})


def test_direct_traffic_is_forbidden():
    client = make({"BILLIE_ORIGIN_AUTH_SECRET": SECRET})
    assert client.get("/v1/echo").status_code == 403
    assert client.get("/v1/echo", headers=edge(**{"x-billie-origin-auth": "a" * 47})).status_code == 403
    assert client.post("/health").status_code == 403


def test_health_probe_is_exempt():
    client = make({"BILLIE_ORIGIN_AUTH_SECRET": SECRET})
    assert client.get("/health").status_code == 200


def test_edge_request_uses_worker_client_ip_and_hides_the_secret():
    client = make({"BILLIE_ORIGIN_AUTH_SECRET": SECRET})
    res = client.post("/v1/echo", content=b"payload", headers=edge(**{"x-forwarded-for": "6.6.6.6, 35.191.0.1"}))
    assert res.status_code == 200
    assert res.json() == {"ip": "203.0.113.9", "body": "payload", "auth": None}


def test_rotation_and_host_allowlist():
    client = make({"BILLIE_ORIGIN_AUTH_SECRET": SECRET, "BILLIE_ORIGIN_AUTH_SECRET_PREVIOUS": OLD,
                   "BILLIE_PUBLIC_HOSTS": "id.billieweather.com"})
    assert client.get("/v1/echo", headers=edge(**{"x-billie-origin-auth": OLD})).status_code == 200
    assert client.get("/v1/echo", headers=edge(**{"x-forwarded-host": "ID.billieweather.com:443"})).status_code == 200
    assert client.get("/v1/echo", headers=edge(**{"x-forwarded-host": "evil.example"})).status_code == 403
