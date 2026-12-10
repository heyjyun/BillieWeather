"""F1 (nightly review): a Google flow hands its result only to the client whose own device completed the consent.

Design: docs/architecture/google-sign-in-binding.md. Google is MOCKED here (MockGoogle below): an authorization
endpoint that remembers the PKCE challenge, nonce and redirect URI of each consent, and a token endpoint that
enforces them the way Google does (single-use code, S256 verifier, redirect URI, client secret).

"Attacker" and "victim" are separate HTTP clients (separate cookie jars) against the same service and database.
"""
from __future__ import annotations

import json
import time
from urllib.parse import parse_qs, urlparse

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from identity_api import tokens
from identity_api.google import GoogleClient

from test_google import CLIENT_ID, KEY

SIGNING = Ed25519PrivateKey.generate()
PEM = SIGNING.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
WEB = "http://localhost:1420"
VICTIM = {"sub": "victim-sub-1", "email": "victim@gmail.com"}
MALLORY = {"sub": "mallory-sub-9", "email": "mallory@gmail.com"}


class MockGoogle:
    """MOCKED Google: /o/oauth2/v2/auth (consent), /token and the JWKS."""

    def __init__(self):
        self.codes: dict[str, dict] = {}
        self.exchanges: list[dict] = []
        self.counter = 0

    def consent(self, authorization_url: str, account: dict) -> dict:
        """The person signs in at the genuine URL and consents. Returns the query Google appends to redirect_uri."""
        url = urlparse(authorization_url)
        assert (url.scheme, url.netloc, url.path) == ("https", "accounts.google.com", "/o/oauth2/v2/auth")
        query = {key: value[0] for key, value in parse_qs(url.query).items()}
        assert query["client_id"] == CLIENT_ID and query["response_type"] == "code" and query["code_challenge_method"] == "S256"
        assert query["redirect_uri"] == "http://identity.test/v1/google/callback"
        self.counter += 1
        code = f"4/mock-code-{self.counter}-{tokens.new_secret()}"
        self.codes[code] = {"challenge": query["code_challenge"], "nonce": query["nonce"], "redirect_uri": query["redirect_uri"], "account": account}
        return {"state": query["state"], "code": code}

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/oauth2/v3/certs":
            jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(KEY.public_key()))
            return httpx.Response(200, json={"keys": [{**jwk, "kid": "k1", "alg": "RS256", "use": "sig"}]})
        if request.url.path == "/token":
            form = {key: value[0] for key, value in parse_qs(request.content.decode()).items()}
            self.exchanges.append(form)
            grant = self.codes.pop(form.get("code", ""), None)  # single use, even when the exchange then fails
            if (grant is None or form.get("client_secret") != "google-secret" or form.get("redirect_uri") != grant["redirect_uri"]
                    or tokens.s256(form.get("code_verifier", "")) != grant["challenge"]):
                return httpx.Response(400, json={"error": "invalid_grant"})
            now = int(time.time())
            claims = {"iss": "https://accounts.google.com", "aud": CLIENT_ID, "email_verified": True, "iat": now, "exp": now + 600,
                      "nonce": grant["nonce"], **grant["account"]}
            return httpx.Response(200, json={"id_token": jwt.encode(claims, KEY, algorithm="RS256", headers={"kid": "k1"})})
        return httpx.Response(404)


@pytest.fixture
def provider():
    return MockGoogle()


@pytest.fixture
def service(make_client, settings, provider):
    """A factory of independent HTTP clients (devices) for one service configuration."""
    google_client = GoogleClient(CLIENT_ID, "google-secret", settings.google_redirect_uri, http=httpx.Client(transport=httpx.MockTransport(provider.handler)))

    def device(**overrides):
        return make_client(google_client=google_client, google_assertion_private_key=PEM, **overrides)

    return device


class Flow:
    def __init__(self, http, **start):
        self.http = http
        self.verifier = tokens.new_verifier()
        response = http.post("/v1/google/flows", json={"code_challenge": tokens.s256(self.verifier), "code_challenge_method": "S256", "locale": "en", **start})
        assert response.status_code == 201, response.text
        self.started = response.json()
        self.id = self.started["flow_id"]

    def post(self, action, http=None, **body):
        return (http or self.http).post(f"/v1/google/flows/{self.id}/{action}", json={"code_verifier": self.verifier, **body})


def begin(browser, flow: "Flow", origin: str | None = WEB, **form):
    """The browser's top-level form POST to begin_url (same host as the callback, so the cookie comes back). A
    browser sends the Origin of the page that submitted the form: the web client's, unless another site did."""
    assert flow.started["begin_url"] == f"http://identity.test/v1/google/flows/{flow.id}/begin"
    return browser.post(f"/v1/google/flows/{flow.id}/begin", data=form or {"state": flow.started["state"]}, follow_redirects=False,
                        headers={"Origin": origin} if origin else None)


def callback(browser, returned: dict):
    return browser.get("/v1/google/callback", params=returned, follow_redirects=False)


def location(response) -> tuple[str, dict]:
    url = urlparse(response.headers["location"])
    carried = url.fragment.partition("?")[2] if url.fragment else url.query
    return f"{url.scheme}://{url.netloc}{url.path}", {key: value[0] for key, value in parse_qs(carried).items()}


def linked_victim(sql):
    sql.execute("INSERT INTO public.users (email, usage_region, google_uid, created_at, updated_at) VALUES ('victim@gmail.com', 'US', 'victim-sub-1', now(), now())")


def users(sql) -> int:
    return sql.execute("SELECT count(*) AS n FROM public.users").fetchone()["n"]


def nothing_for(attacker: Flow, sql, provider, accounts: int):
    """The attacker's view of a flow the victim consented to: no identity, no assertion, no account."""
    status = attacker.post("status")
    assert status.status_code == 200 and set(status.json()) == {"status", "expires_at"} and status.json()["status"] == "started"
    assert attacker.post("assertion").status_code == 409
    refused = attacker.post("complete", password="attacker passphrase", password_confirmation="attacker passphrase", usage_region="US", nickname="Mallory")
    assert refused.status_code == 409
    assert attacker.post("link", password="guess").status_code == 409
    assert provider.exchanges == [] and users(sql) == accounts
    flow = sql.execute("SELECT status, email, provider_uid, outcome FROM identity.oauth_flows WHERE id = %s", (attacker.id,)).fetchone()
    assert flow == {"status": "started", "email": None, "provider_uid": None, "outcome": None}


# --- the two attacks of the nightly review, against the contract old apps used ---------------------

def test_the_unbound_flow_is_refused_by_default(service):
    attacker = service()
    response = attacker.post("/v1/google/flows", json={"code_challenge": tokens.s256(tokens.new_verifier()), "code_challenge_method": "S256"})
    assert response.status_code == 426 and response.json() == {"error": "client_update_required"}
    config = attacker.get("/v1/config").json()
    # Old builds read these two and hide their Google button; new builds read `google`.
    assert config["google_available"] is False and config["google_sign_in"] is False
    assert config["google"] == {"deliveries": ["loopback", "app", "browser"], "sign_in": True}


# --- variant 1 (take over a linked account) and variant 2 (create an account with the attacker's password) ---

@pytest.mark.parametrize("existing_account", [True, False], ids=["variant1_linked_account", "variant2_new_account"])
def test_desktop_delivery_a_consent_given_on_another_device_yields_nothing(service, provider, sql, existing_account):
    if existing_account:
        linked_victim(sql)
    attacker_device, victim_browser = service(), service()
    attacker = Flow(attacker_device, delivery="loopback", loopback_port=50123)
    # The attacker sends the genuine Google URL; the victim signs in and consents in her own browser.
    returned = provider.consent(attacker.started["authorization_url"], VICTIM)
    relay = callback(victim_browser, returned)
    # The code goes to 127.0.0.1 of the VICTIM's computer, where nothing of the attacker's listens.
    assert relay.status_code == 302
    target, carried = location(relay)
    assert target == "http://127.0.0.1:50123/google/callback" and carried == returned
    assert returned["code"] not in relay.text
    nothing_for(attacker, sql, provider, accounts=int(existing_account))
    # Without the code the verifier is worthless: a guessed code is refused by Google and ends the flow.
    guessed = attacker.post("code", state=returned["state"], code="4/guessed")
    assert guessed.status_code == 200 and guessed.json()["status"] == "failed" and "email" not in guessed.json()
    assert attacker.post("assertion").status_code == 409 and users(sql) == int(existing_account)


@pytest.mark.parametrize("existing_account", [True, False], ids=["variant1_linked_account", "variant2_new_account"])
def test_mobile_delivery_a_consent_given_on_another_device_yields_nothing(service, provider, sql, existing_account):
    if existing_account:
        linked_victim(sql)
    attacker_device, victim_browser = service(), service()
    attacker = Flow(attacker_device, delivery="app")
    returned = provider.consent(attacker.started["authorization_url"], VICTIM)
    page = callback(victim_browser, returned)
    # The victim's browser gets a button that opens the app ON HER PHONE; her app does not know this state and drops it.
    assert page.status_code == 200 and "victim@gmail.com" not in page.text
    assert 'href="billieweather://google/callback?state=' in page.text
    nothing_for(attacker, sql, provider, accounts=int(existing_account))


@pytest.mark.parametrize("existing_account", [True, False], ids=["variant1_linked_account", "variant2_new_account"])
@pytest.mark.parametrize("lure", ["google_url", "begin_url"])
def test_web_delivery_a_consent_given_in_another_browser_yields_nothing(service, provider, sql, existing_account, lure):
    if existing_account:
        linked_victim(sql)
    attacker_browser, victim_browser = service(), service()
    attacker = Flow(attacker_browser, delivery="browser", return_to=f"{WEB}/")
    assert "authorization_url" not in attacker.started
    if lure == "google_url":
        # The attacker begins in his own browser (the cookie lands there) and sends the victim the Google URL.
        begun = begin(attacker_browser, attacker)
        assert begun.status_code == 303
        returned = provider.consent(begun.headers["location"], VICTIM)
        page = callback(victim_browser, returned)
        # No cookie in the victim's browser: the code is not handed to anyone.
        assert page.status_code == 400 and "not started here" in page.text and returned["code"] not in page.text
        assert "location" not in page.headers
    else:
        # The attacker lures the victim into beginning the flow herself (an auto-submitting form on his page).
        begun = begin(victim_browser, attacker)
        assert begun.status_code == 303
        returned = provider.consent(begun.headers["location"], VICTIM)
        relay = callback(victim_browser, returned)
        # The code returns to the trusted web client in the VICTIM's browser, which has no such flow and drops it.
        assert relay.status_code == 302
        target, carried = location(relay)
        assert target == f"{WEB}/" and carried == returned and "?" not in relay.headers["location"].split("#")[0]
    nothing_for(attacker, sql, provider, accounts=int(existing_account))


# --- legitimate flows (MOCKED Google) ---------------------------------------------------------------

def desktop_sign_in(device, provider, account, port=50200, **start):
    flow = Flow(device, delivery="loopback", loopback_port=port, **start)
    returned = provider.consent(flow.started["authorization_url"], account)
    relay = callback(device, returned)  # the system browser on the same computer
    target, carried = location(relay)
    assert target == f"http://127.0.0.1:{port}/google/callback" and carried["state"] == flow.started["state"]
    return flow, flow.post("code", state=carried["state"], code=carried["code"]), returned


def test_desktop_sign_in_to_a_linked_account_end_to_end(service, provider, sql):
    linked_victim(sql)
    device = service()
    flow, redeemed, _ = desktop_sign_in(device, provider, VICTIM)
    body = redeemed.json()
    assert redeemed.status_code == 200 and body["status"] == "verified" and body["outcome"] == "already_linked"
    assert body["email"] == "victim@gmail.com" and body["sign_in_available"] is True
    assert provider.exchanges[0]["code_verifier"] == flow.verifier  # PKCE held by the app
    issued = flow.post("assertion")
    assert issued.status_code == 200
    claims = jwt.decode(issued.json()["assertion"], SIGNING.public_key(), algorithms=["EdDSA"], audience="billieweather-client-session",
                        issuer="http://identity.test")
    assert claims["email"] == "victim@gmail.com" and claims["binding"] == "loopback" and claims["exp"] - claims["iat"] == 60
    # One assertion per flow.
    assert flow.post("assertion").json() == {"error": "assertion_used"}
    # The browser tab names the account.
    page = device.get(flow.started["page_url"])
    assert page.status_code == 200 and "BillieWeather account: victim@gmail.com" in page.text


def test_desktop_confirms_financial_data_deletion_end_to_end(service, provider, sql):
    account = {"sub": "example-finance-subject", "email": "finance-confirm@example.test"}
    sql.execute(
        "INSERT INTO public.users (id, email, usage_region, google_uid, created_at, updated_at) VALUES (856234, %s, 'US', %s, now(), now())",
        (account["email"], account["sub"]),
    )
    device = service()
    purpose = "financial_data_deletion"
    config = device.get("/v1/config").json()
    assert config["google_reauthentication"] == {"purposes": [purpose], "deliveries": ["loopback", "app"]}
    flow, redeemed, _ = desktop_sign_in(device, provider, account, reauth_purpose=purpose)
    assert flow.started["reauth_purpose"] == purpose
    assert redeemed.status_code == 200
    assert redeemed.json()["confirmation_available"] is True
    response = flow.post("assertion")
    assert response.status_code == 200
    issued = response.json()
    assert (issued["status"], issued["reauth_purpose"]) == ("confirmed", purpose)
    claims = jwt.decode(issued["assertion"], SIGNING.public_key(), algorithms=["EdDSA"], audience="billieweather-reauth",
                        issuer="http://identity.test")
    assert (claims["purpose"], claims["binding"], claims["sub"], claims["google_uid"]) == (purpose, "loopback", "856234", account["sub"])


def test_desktop_sign_up_end_to_end(service, provider, sql):
    device = service()
    flow, redeemed, _ = desktop_sign_in(device, provider, MALLORY)
    assert redeemed.json()["outcome"] == "new_account" and redeemed.json()["email"] == "mallory@gmail.com"
    created = flow.post("complete", usage_region="US", nickname="Mallory")
    assert created.status_code == 201 and created.json()["assertion"]
    user = sql.execute("SELECT email, google_uid, password_chosen_at FROM public.users").fetchone()
    assert user == {"email": "mallory@gmail.com", "google_uid": "mallory-sub-9", "password_chosen_at": None}  # generated password


def test_desktop_sign_up_with_a_typed_password_records_that_a_person_chose_it(service, provider, sql):
    device = service()
    flow, _, _ = desktop_sign_in(device, provider, MALLORY)
    created = flow.post("complete", usage_region="US", nickname="Mallory", password="mallory's own passphrase",
                        password_confirmation="mallory's own passphrase")
    assert created.status_code == 201 and created.json()["password_set"] is True
    assert sql.execute("SELECT password_chosen_at FROM public.users").fetchone()["password_chosen_at"] is not None


def test_mobile_sign_in_end_to_end(service, provider, sql):
    linked_victim(sql)
    phone = service()
    flow = Flow(phone, delivery="app")
    returned = provider.consent(flow.started["authorization_url"], VICTIM)
    page = callback(phone, returned)
    link = page.text.split('href="')[1].split('"')[0].replace("&amp;", "&")
    assert link.startswith("billieweather://google/callback?")
    carried = {key: value[0] for key, value in parse_qs(urlparse(link).query).items()}
    assert carried == returned
    redeemed = flow.post("code", **carried)
    assert redeemed.json()["outcome"] == "already_linked"
    assert jwt.decode(flow.post("assertion").json()["assertion"], options={"verify_signature": False})["binding"] == "app"


def test_web_sign_in_end_to_end(service, provider, sql):
    linked_victim(sql)
    browser = service()
    flow = Flow(browser, delivery="browser", return_to=f"{WEB}/?from=login")
    begun = begin(browser, flow)
    assert begun.status_code == 303
    cookie = begun.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie and "path=/" in cookie and "secure" not in cookie
    returned = provider.consent(begun.headers["location"], VICTIM)
    relay = callback(browser, returned)
    assert relay.status_code == 302 and relay.headers["location"].startswith(f"{WEB}/?from=login#google-callback?")
    _, carried = location(relay)
    redeemed = flow.post("code", **carried)
    assert redeemed.json()["outcome"] == "already_linked" and redeemed.json()["email"] == "victim@gmail.com"
    assert jwt.decode(flow.post("assertion").json()["assertion"], options={"verify_signature": False})["binding"] == "browser"


def test_the_web_cookie_is_host_bound_and_secure_on_https(service, provider):
    browser = service(public_url="https://id.example.test", cors_allowed_origins="https://app.example.test")
    flow = Flow(browser, delivery="browser", return_to="https://app.example.test/")
    assert flow.started["begin_url"] == f"https://id.example.test/v1/google/flows/{flow.id}/begin"
    begun = browser.post(f"/v1/google/flows/{flow.id}/begin", data={"state": flow.started["state"]}, follow_redirects=False,
                          headers={"Origin": "https://app.example.test"})
    cookie = begun.headers["set-cookie"]
    assert cookie.startswith("__Host-bwg_") and "Secure" in cookie and "HttpOnly" in cookie and "Path=/" in cookie and "Domain" not in cookie


# --- replay, cross-session and malformed requests -----------------------------------------------------

def test_a_code_is_redeemed_once_and_only_with_the_matching_state_and_verifier(service, provider, sql):
    linked_victim(sql)
    device, other = service(), service()
    flow = Flow(device, delivery="loopback", loopback_port=50300)
    returned = provider.consent(flow.started["authorization_url"], VICTIM)
    # Someone who saw the code but not the verifier (another program on the computer, a log) cannot use it.
    stranger = other.post(f"/v1/google/flows/{flow.id}/code", json={"code_verifier": tokens.new_verifier(), **returned})
    assert stranger.status_code == 404 and provider.exchanges == []
    # A code presented under the wrong state is refused before Google is asked.
    assert flow.post("code", state=tokens.new_secret(), code=returned["code"]).status_code == 404 and provider.exchanges == []
    assert flow.post("code", state=returned["state"], code="").status_code == 422
    assert flow.post("code", **returned).json()["status"] == "verified"
    replay = flow.post("code", **returned)
    assert replay.status_code == 409 and len(provider.exchanges) == 1
    # A reloaded callback does not hand the code out again.
    again = callback(device, returned)
    assert again.status_code == 200 and "location" not in again.headers and returned["code"] not in again.text


def test_a_code_from_one_flow_cannot_finish_another(service, provider, sql):
    """Cross-session: the attacker injects the victim's code into his own flow (he holds that flow's verifier)."""
    linked_victim(sql)
    victim_device, attacker_device = service(), service()
    victim = Flow(victim_device, delivery="loopback", loopback_port=50400)
    attacker = Flow(attacker_device, delivery="loopback", loopback_port=50401)
    stolen = provider.consent(victim.started["authorization_url"], VICTIM)
    injected = attacker.post("code", state=attacker.started["state"], code=stolen["code"])
    # Google refuses: the code was issued for the victim's PKCE challenge.
    assert injected.status_code == 200 and injected.json()["status"] == "failed" and injected.json()["failure"] == "token_exchange_failed"
    assert "email" not in injected.json() and attacker.post("assertion").status_code == 409


def test_concurrent_redemption_exchanges_the_code_once(service, provider, sql):
    from concurrent.futures import ThreadPoolExecutor

    linked_victim(sql)
    device = service()
    flow = Flow(device, delivery="loopback", loopback_port=50450)
    returned = provider.consent(flow.started["authorization_url"], VICTIM)
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: flow.post("code", **returned).status_code, range(4)))
    assert sorted(results) == [200, 409, 409, 409] and len(provider.exchanges) == 1


def test_status_reveals_nothing_before_the_binding_check(service, provider, sql):
    linked_victim(sql)
    device = service()
    flow = Flow(device, delivery="loopback", loopback_port=50500)
    returned = provider.consent(flow.started["authorization_url"], VICTIM)
    callback(device, returned)
    assert set(flow.post("status").json()) == {"status", "expires_at"}
    page = device.get(flow.started["page_url"])  # the result page says nothing yet either
    assert "victim@gmail.com" not in page.text
    flow.post("code", **returned)
    assert flow.post("status").json()["email"] == "victim@gmail.com"
    assert "victim@gmail.com" not in device.get(f"/v1/google/flows/{flow.id}/page", params={"token": "0" * 64}).text


def test_cancelling_at_google_is_relayed_and_exchanges_nothing(service, provider):
    device = service()
    flow = Flow(device, delivery="loopback", loopback_port=50600)
    relay = callback(device, {"state": flow.started["state"], "error": "access_denied"})
    assert location(relay) == ("http://127.0.0.1:50600/google/callback", {"state": flow.started["state"], "error": "access_denied"})
    odd = callback(device, {"state": flow.started["state"], "error": "<script>"})
    assert location(odd)[1]["error"] == "provider_error"
    assert flow.post("cancel").status_code == 204 and flow.post("status").json()["status"] == "cancelled"
    assert "cancelled" in device.get(flow.started["page_url"]).text.lower() and provider.exchanges == []


def test_an_expired_flow_is_neither_relayed_nor_redeemed(service, provider, clock, sql):
    linked_victim(sql)
    device = service()
    flow = Flow(device, delivery="loopback", loopback_port=50700)
    returned = provider.consent(flow.started["authorization_url"], VICTIM)
    clock.advance(minutes=11)
    late = callback(device, returned)
    assert late.status_code == 400 and "location" not in late.headers
    assert flow.post("code", **returned).status_code == 409 and provider.exchanges == []


@pytest.mark.parametrize("start", [
    {"delivery": "loopback"}, {"delivery": "loopback", "loopback_port": 80}, {"delivery": "loopback", "loopback_port": 70000},
    {"delivery": "loopback", "loopback_port": True}, {"delivery": "device_code"}, {"delivery": "browser"},
    {"delivery": "browser", "return_to": "https://evil.example/"}, {"delivery": "browser", "return_to": "http://localhost:1420.evil.example/"},
    {"delivery": "browser", "return_to": "http://localhost:1420@evil.example/"}, {"delivery": "browser", "return_to": "http://evil.example\\@localhost:1420/"},
    {"delivery": "browser", "return_to": "http://tauri.localhost/"}, {"delivery": "browser", "return_to": "tauri://localhost/"},
    {"delivery": "browser", "return_to": "javascript:alert(1)"}, {"delivery": "browser", "return_to": f"{WEB}/#fragment"},
    {"delivery": "browser", "return_to": "//localhost:1420/"},
])
def test_start_refuses_destinations_it_cannot_vouch_for(service, start):
    response = service().post("/v1/google/flows", json={"code_challenge": tokens.s256(tokens.new_verifier()), "code_challenge_method": "S256", **start})
    assert response.status_code == 422, response.text


def test_begin_needs_the_state_and_is_only_for_web_flows(service, provider):
    browser = service()
    web = Flow(browser, delivery="browser", return_to=f"{WEB}/")
    assert begin(browser, web, state="guess").status_code == 400
    assert begin(browser, web, other="x").status_code == 400
    assert browser.get(f"/v1/google/flows/{web.id}/begin", follow_redirects=False).status_code == 405  # never by link or image
    assert begin(browser, web).status_code == 303
    assert begin(browser, web).status_code == 303  # the same browser may start over
    assert begin(service(), web).status_code == 400  # a second browser may not join
    # Only the web client page that started the flow may begin it: another site auto-submitting the form for its
    # own flow would plant the binding cookie in a victim's browser (independent review, M1).
    other = Flow(browser, delivery="browser", return_to=f"{WEB}/")
    assert begin(service(), other, origin="https://attacker.example").status_code == 400
    assert begin(service(), other, origin=None).status_code == 400
    assert begin(service(), other, origin="null").status_code == 400
    desktop = Flow(browser, delivery="loopback", loopback_port=50800)
    assert browser.post(f"/v1/google/flows/{desktop.id}/begin", data={"state": desktop.started["state"]}, follow_redirects=False).status_code == 400


# --- the legacy switch --------------------------------------------------------------------------------

def test_the_legacy_switch_restores_the_unbound_flow_and_turning_it_off_strands_its_flows(service, provider, sql):
    """GOOGLE_LEGACY_POLLING_FLOW=true is the staged-rollout bridge for old builds. It is unbound: this test
    documents that the attack works while it is on, and that switching it off ends flows started under it."""
    linked_victim(sql)
    bridged = service(google_legacy_polling_flow=True)
    config = bridged.get("/v1/config").json()
    assert config["google_available"] is True and config["google_sign_in"] is True
    attacker = Flow(bridged)  # the old contract: only a challenge
    assert "state" not in attacker.started and "delivery" not in attacker.started
    returned = provider.consent(attacker.started["authorization_url"], VICTIM)
    page = callback(service(google_legacy_polling_flow=True), returned)
    assert page.status_code == 200 and "BillieWeather account: victim@gmail.com" in page.text  # at least the page names the account
    assert attacker.post("status").json()["email"] == "victim@gmail.com"  # UNBOUND: this is F1
    assert attacker.post("code", **returned).status_code == 409

    second = Flow(bridged)
    returned = provider.consent(second.started["authorization_url"], VICTIM)
    strict = service()  # the switch is off again
    assert callback(strict, returned).status_code == 400 and len(provider.exchanges) == 1
    assert second.post("status", http=strict).status_code == 404
    assert attacker.post("assertion", http=strict).status_code == 404
