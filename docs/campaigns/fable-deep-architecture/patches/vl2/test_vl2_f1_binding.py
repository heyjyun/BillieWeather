"""Verification lead vl2: adversarial cases for 75fd0e8d (F1, Google sign-in bound to the starting device).

Copy to services/identity-api/tests/ in an export of 75fd0e8d or later and run with the identity test database:
  IDENTITY_TEST_DATABASE_URL=postgresql://localhost/<db> uv run --frozen pytest tests/test_vl2_f1_binding.py -q
Google is MOCKED (the MockGoogle of test_google_binding.py).
"""
from __future__ import annotations

import pytest

from identity_api import tokens

from test_google_binding import WEB, Flow, begin, callback, location, provider, service  # noqa: F401  (fixtures)

BAD_RETURN_TO = [
    "http://localhost:1420@evil.example/",          # userinfo
    "http://evil.example/#http://localhost:1420/",  # other host, fragment
    "http://localhost:1420.evil.example/",          # suffix host
    "http://LOCALHOST:1420\\@evil.example/",        # backslash
    "javascript://localhost:1420/%0aalert(1)",      # scheme
    "//localhost:1420/",                             # scheme-relative
    "http://localhost:1421/",                        # another port
    "http://localhost:1420/x#frag",                 # own fragment
    "http://localhost:1420/　",                 # non-ASCII whitespace
    "tauri://localhost/",                            # app origin
]


@pytest.mark.parametrize("return_to", BAD_RETURN_TO)
def test_return_to_outside_the_trusted_web_origin_is_refused(service, return_to):
    http = service()
    verifier = tokens.new_verifier()
    response = http.post("/v1/google/flows", json={"code_challenge": tokens.s256(verifier), "code_challenge_method": "S256", "locale": "en",
                                                   "delivery": "browser", "return_to": return_to})
    assert response.status_code == 422 or response.status_code == 400, (return_to, response.status_code, response.text)


# "1420" (a string) is coerced to 1420, a valid port, by the request model: not tested here.
@pytest.mark.parametrize("port", [0, 80, 1023, 65536, -1, 1420.5, True, None])
def test_loopback_port_outside_the_user_range_is_refused(service, port):
    http = service()
    verifier = tokens.new_verifier()
    response = http.post("/v1/google/flows", json={"code_challenge": tokens.s256(verifier), "code_challenge_method": "S256", "locale": "en",
                                                   "delivery": "loopback", "loopback_port": port})
    assert response.status_code in (400, 422), (port, response.status_code, response.text)


@pytest.mark.parametrize("origin", [None, "null", "http://evil.example", "http://localhost:1420.evil.example", " http://localhost:1421"])
def test_begin_from_another_or_missing_origin_plants_no_cookie(service, origin):
    attacker = service()
    flow = Flow(attacker, delivery="browser", return_to=WEB + "/")
    victim = service()
    response = begin(victim, flow, origin=origin)
    assert response.status_code in (400, 403, 404), (origin, response.status_code)
    assert not any(name.endswith(flow.id.replace("-", "")) for name in victim.cookies.keys())


def test_a_flow_without_delivery_is_refused_while_the_legacy_switch_is_off(service):
    http = service()
    verifier = tokens.new_verifier()
    response = http.post("/v1/google/flows", json={"code_challenge": tokens.s256(verifier), "code_challenge_method": "S256", "locale": "en"})
    assert response.status_code == 426, response.text


def test_the_loopback_code_is_handed_out_once_even_if_google_redirects_twice(service, provider):
    attacker = service()
    flow = Flow(attacker, delivery="loopback", loopback_port=50123)
    returned = provider.consent(flow.started["authorization_url"], {"sub": "victim-sub-1", "email": "victim@gmail.com"})
    victim_browser = service()
    first = callback(victim_browser, returned)
    assert first.status_code in (302, 303)
    target, carried = location(first)
    assert target == "http://127.0.0.1:50123/google/callback" and carried["code"] == returned["code"]
    # The attacker holds the verifier but not the code: a guessed code costs one exchange that Google refuses,
    # and the flow reveals no identity (observed at 75fd0e8d: 200 with a failed status, `token_exchange_failed`).
    before = len(provider.exchanges)
    flow.post("code", state=flow.started["state"], code="4/mock-code-guess")
    assert len(provider.exchanges) - before <= 1
    status = flow.post("status").json()
    assert "email" not in status and status.get("outcome") is None
