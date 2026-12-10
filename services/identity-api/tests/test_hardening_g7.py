"""Audit R3c fixes: streamed body limit, non-JSON provider body, rate-limit key, retention of rate-limit windows."""
from __future__ import annotations

import httpx
import pytest

from identity_api import maintenance
from identity_api.google import GoogleClient, ProviderError
from identity_api.ratelimit import PostgresRateLimiter
from identity_api.validation import normalize_email as account_normalize

from test_google import CLIENT_ID, AppFlow, FakeGoogle, existing_user  # noqa: F401


def test_chunked_oversized_body_is_refused_while_streaming(client):
    def chunks():
        for _ in range(8):  # no Content-Length: 8 x 4 KiB > 16 KiB
            yield b" " * 4096

    response = client.post("/v1/registrations", content=chunks(), headers={"Content-Type": "application/json"})
    assert response.status_code == 413
    assert response.json() == {"error": "payload_too_large"}
    assert response.headers["x-content-type-options"] == "nosniff"


def test_small_chunked_body_still_works(client):
    def chunks():
        yield b'{"email": '
        yield b'"x"}'

    response = client.post("/v1/registrations", content=chunks(), headers={"Content-Type": "application/json"})
    assert response.status_code != 413


def test_non_json_token_response_is_a_provider_error():
    http = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, text="<html>oops</html>")))
    with pytest.raises(ProviderError) as caught:
        GoogleClient(CLIENT_ID, "s", "https://x/cb", http=http).exchange("c", "v", "n")
    assert caught.value.reason == "token_exchange_failed"


def test_callback_with_non_json_token_body_fails_the_flow_cleanly(make_client, settings, sql):
    def handler(request):
        return httpx.Response(200, text="not json")

    gclient = make_client(google_client=GoogleClient(CLIENT_ID, "s", settings.google_redirect_uri, http=httpx.Client(transport=httpx.MockTransport(handler))))
    flow = AppFlow(gclient)
    page = flow.google_returns(code="auth-code-123")
    assert page.status_code == 400
    status = flow.post("status").json()
    assert status["status"] == "failed" and status["failure"] == "token_exchange_failed"


def test_register_email_limit_key_uses_the_account_normalization(client):
    seen = []
    limiter = client.app.state.services.limiter
    original = limiter.hit
    limiter.hit = lambda name, key: (seen.append((name, key)), original(name, key))[1]
    raw = " Person@Example.org "
    client.post("/v1/registrations", json={"email": raw, "password": "x" * 12, "nickname": "N", "usage_region": "US"})
    keys = [key for name, key in seen if name == "register_email"]
    assert keys == [account_normalize(raw)]


def test_retention_job_removes_expired_rate_limit_windows(db, settings, monkeypatch, sql):
    import os
    monkeypatch.setenv("IDENTITY_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", os.environ["IDENTITY_TEST_DATABASE_URL"])
    monkeypatch.delenv("BILLIE_JOB_EPOCH", raising=False)
    sql.execute("DELETE FROM identity.rate_limit_windows")
    sql.execute("INSERT INTO identity.rate_limit_windows (limit_name, key_digest, window_index, current_count, previous_count, expires_at) "
                "VALUES ('register_ip', %s, 1, 1, 0, now() - interval '1 day'), ('register_ip', %s, 1, 1, 0, now() + interval '1 day')",
                (b"a" * 32, b"b" * 32))
    assert maintenance.main(["--apply"]) == 0
    assert sql.execute("SELECT count(*) AS n FROM identity.rate_limit_windows").fetchone()["n"] == 1
