"""Passwordless "Sign in with Google": Ed25519 assertions for Rails, password-optional Google sign-up."""
from __future__ import annotations

import time

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from identity_api.assertions import AUDIENCE, AssertionKeyError, load_private_key
from identity_api.config import Settings
from identity_api.google import GoogleClient
from identity_api.passwords import verify_password

from test_google import CLIENT_ID, AppFlow, FakeGoogle, existing_user, gclient, signed_in_to_google  # noqa: F401 (gclient: fixture)

KEY = Ed25519PrivateKey.generate()
PEM = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
PUBLIC = KEY.public_key()


@pytest.fixture
def google():
    return FakeGoogle()


@pytest.fixture
def signing(make_client, settings, google):
    client = GoogleClient(CLIENT_ID, "google-secret", settings.google_redirect_uri, http=httpx.Client(transport=httpx.MockTransport(google.handler)))
    return make_client(google_client=client, google_assertion_private_key=PEM)


def decode(token: str, issuer: str = "http://identity.test") -> dict:
    return jwt.decode(token, PUBLIC, algorithms=["EdDSA"], audience=AUDIENCE, issuer=issuer)


def test_config_reports_passwordless_sign_in(signing, client):
    assert signing.get("/v1/config").json()["google_sign_in"] is True
    assert client.get("/v1/config").json()["google_sign_in"] is False  # no key configured


def test_first_google_sign_in_creates_the_account_without_a_password(signing, google, sql):
    flow = AppFlow(signing)
    signed_in_to_google(google, flow)
    response = flow.post("complete", usage_region="XG", nickname="小雨")
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["status"] == "created" and body["password_set"] is False and body["email"] == "person@gmail.com"
    [user] = sql.execute("SELECT * FROM public.users").fetchall()
    assert user["google_uid"] == "1098765" and user["encrypted_password"].startswith("$2a$")
    claims = decode(body["assertion"])
    header = jwt.get_unverified_header(body["assertion"])
    assert header["alg"] == "EdDSA" and header["typ"] == "JWT" and len(header["kid"]) == 16
    assert claims["sub"] == str(user["id"]) and claims["google_uid"] == "1098765" and claims["email"] == "person@gmail.com"
    assert claims["env"] == "test" and claims["exp"] - claims["iat"] == 60 and len(claims["jti"]) >= 24
    assert body["assertion_expires_at"] == claims["exp"] and abs(claims["iat"] - time.time()) < 5
    # Single use: the flow is completed; no second account, no second assertion.
    assert flow.post("complete", usage_region="XG", nickname="小雨").status_code == 409
    assert flow.post("assertion").json() == {"error": "assertion_used"}


def test_password_stays_optional_but_validated_when_given(signing, google, sql):
    flow = AppFlow(signing)
    signed_in_to_google(google, flow)
    assert flow.post("complete", usage_region="XG", nickname=" ").json()["fields"] == {"nickname": ["blank"]}
    half = flow.post("complete", password="app passphrase", usage_region="XG", nickname="Billie")
    assert half.status_code == 422 and half.json()["fields"] == {"password_confirmation": ["mismatch"]}
    done = flow.post("complete", password="app passphrase", password_confirmation="app passphrase", usage_region="XG", nickname="Billie")
    assert done.status_code == 201 and done.json()["password_set"] is True and "assertion" in done.json()
    assert verify_password("app passphrase", sql.execute("SELECT encrypted_password FROM public.users").fetchone()["encrypted_password"])


def linked_user(sql, **columns):
    existing_user(sql, email="linked@example.org", google_uid="1098765", **columns)
    return sql.execute("SELECT id FROM public.users").fetchone()["id"]


def test_already_linked_identity_gets_one_assertion(signing, google, sql):
    user_id = linked_user(sql)
    flow = AppFlow(signing)
    signed_in_to_google(google, flow)
    status = flow.post("status").json()
    assert status["outcome"] == "already_linked" and status["sign_in_available"] is True
    response = flow.post("assertion")
    assert response.status_code == 200, response.text
    assert response.json()["email"] == "linked@example.org"
    claims = decode(response.json()["assertion"])
    assert claims["sub"] == str(user_id) and claims["email"] == "linked@example.org" and claims["google_uid"] == "1098765"
    assert flow.post("assertion").status_code == 409
    assert flow.post("status").json()["status"] == "completed"


@pytest.mark.parametrize(("columns", "reason"), [({"failed_attempts": 20}, "locked"), ({"otp_required_for_login": True}, "otp_required")])
def test_locked_and_two_factor_linked_accounts_get_no_assertion(signing, google, sql, columns, reason):
    linked_user(sql, **columns)
    flow = AppFlow(signing)
    signed_in_to_google(google, flow)
    status = flow.post("status").json()
    assert status["outcome"] == "unavailable" and status["failure"] == reason
    refused = flow.post("assertion")
    assert refused.status_code == 409 and refused.json()["error"] == "flow_not_ready"


def test_two_factor_turned_on_after_google_returned_is_refused_too(signing, google, sql):
    linked_user(sql)
    flow = AppFlow(signing)
    signed_in_to_google(google, flow)
    sql.execute("UPDATE public.users SET otp_required_for_login = true")
    assert flow.post("assertion").json() == {"error": "otp_required"}
    assert flow.post("status").json()["failure"] == "otp_required"


def test_assertion_needs_a_ready_linked_flow_and_the_verifier(signing, google, sql, clock):
    existing_user(sql)
    flow = AppFlow(signing)
    assert flow.post("assertion").json()["error"] == "flow_not_ready"  # Google not done yet
    signed_in_to_google(google, flow)
    assert flow.post("assertion").json() == {"error": "flow_not_ready", "outcome": "link_required"}  # needs /link first
    other = signing.post(f"/v1/google/flows/{flow.flow_id}/assertion", json={"code_verifier": "x" * 64})
    assert other.status_code == 404
    linked = flow.post("link", password="website password")
    assert linked.status_code == 200 and decode(linked.json()["assertion"])["email"] == "person@gmail.com"
    assert flow.post("assertion").status_code == 409


def test_expired_flow_gets_no_assertion(signing, google, sql, clock):
    linked_user(sql)
    flow = AppFlow(signing)
    signed_in_to_google(google, flow)
    clock.advance(minutes=11)
    assert flow.post("assertion").status_code == 409


def test_without_a_key_there_is_no_assertion(gclient, google, sql):
    linked_user(sql)
    flow = AppFlow(gclient)
    signed_in_to_google(google, flow)
    assert flow.post("status").json()["sign_in_available"] is False
    assert flow.post("assertion").json() == {"error": "sign_in_unavailable"}


def test_other_keys_and_environments_do_not_verify(signing, google, sql):
    linked_user(sql)
    flow = AppFlow(signing)
    signed_in_to_google(google, flow)
    token = flow.post("assertion").json()["assertion"]
    with pytest.raises(jwt.InvalidSignatureError):
        jwt.decode(token, Ed25519PrivateKey.generate().public_key(), algorithms=["EdDSA"], audience=AUDIENCE)
    with pytest.raises(jwt.InvalidAudienceError):
        jwt.decode(token, PUBLIC, algorithms=["EdDSA"], audience="billieweather-web")


SAFE = dict(identity_env="production", database_url="postgresql://x/y", public_url="https://identity.example.com",
            cors_allowed_origins="tauri://localhost", token_hmac_key="k" * 64, mail_delivery="postmark",
            postmark_api_token="token", mail_from="BillieWeather <hi@example.com>", google_client_id="id", google_client_secret="secret")


def test_production_refuses_google_without_an_assertion_key():
    with pytest.raises(RuntimeError, match="GOOGLE_ASSERTION_PRIVATE_KEY is not set"):
        Settings(**SAFE).validate_for_runtime()
    Settings(**SAFE, google_assertion_private_key=PEM).validate_for_runtime()
    assert PEM.strip() not in repr(Settings(**SAFE, google_assertion_private_key=PEM))


def test_only_ed25519_pkcs8_keys_are_accepted():
    from cryptography.hazmat.primitives.asymmetric import ec

    ec_pem = ec.generate_private_key(ec.SECP256R1()).private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                                                    serialization.NoEncryption()).decode()
    for bad in (ec_pem, "not a key"):
        with pytest.raises(AssertionKeyError):
            load_private_key(bad)
        with pytest.raises(RuntimeError, match="GOOGLE_ASSERTION_PRIVATE_KEY"):
            Settings(**SAFE, google_assertion_private_key=bad).validate_for_runtime()
    assert isinstance(load_private_key(PEM.replace("\n", "\\n")), Ed25519PrivateKey)  # one-line env values


# Production without Postmark: Google keeps working, email registration says it is unavailable ----------

NO_MAIL = {key: value for key, value in SAFE.items() if key not in ("mail_delivery", "postmark_api_token", "mail_from")}


def test_production_may_start_with_mail_unavailable_but_not_with_half_of_postmark():
    settings = Settings(**NO_MAIL, mail_delivery="unavailable", google_assertion_private_key=PEM)
    settings.validate_for_runtime()
    assert settings.email_registration_available is False and settings.email_verification_mode == "unavailable"
    assert settings.requires_email_verification is True  # never a fallback to unverified email sign-ups
    for partial in ({}, {"mail_delivery": "outbox"}, {"mail_delivery": "memory"}, {"mail_delivery": "postmark"},
                    {"mail_delivery": "postmark", "postmark_api_token": "token"}, {"mail_delivery": "postmark", "mail_from": "BW <a@example.org>"}):
        with pytest.raises(RuntimeError, match="or MAIL_DELIVERY=unavailable"):
            Settings(**NO_MAIL, google_assertion_private_key=PEM, **partial).validate_for_runtime()
    assert Settings(**SAFE, google_assertion_private_key=PEM).email_registration_available is True
    with pytest.raises(RuntimeError, match="MAIL_DELIVERY=unavailable is for production only"):
        Settings(identity_env="development", database_url="postgresql://x/y", mail_delivery="unavailable").validate_for_runtime()


@pytest.fixture
def mailless(make_client, settings, google):
    """A production-like service without Postmark (the test database stands in for production's)."""
    client = GoogleClient(CLIENT_ID, "google-secret", settings.google_redirect_uri, http=httpx.Client(transport=httpx.MockTransport(google.handler)))
    return make_client(google_client=client, identity_env="production", public_url="https://identity.example.com", mail_delivery="unavailable",
                       google_assertion_private_key=PEM, cors_allowed_origins="tauri://localhost", bcrypt_cost=11)


def test_without_postmark_google_signs_up_and_in_and_email_registration_is_unavailable(mailless, google, sql, mail, tmp_path):
    config = mailless.get("/v1/config").json()
    assert config["registration_open"] is True and config["email_registration_open"] is False and config["email_verification"] == "unavailable"
    assert config["google_sign_in"] is True and config["mail_delivery"] == "unavailable"
    from conftest import VALID
    for path, body in (("/v1/registrations", VALID), ("/v1/registrations/00000000-0000-0000-0000-000000000000/confirmation", {"registration_secret": "x", "code": "1"}),
                       ("/v1/registrations/00000000-0000-0000-0000-000000000000/resend", {"registration_secret": "x"})):
        response = mailless.post(path, json=body)
        assert response.status_code == 503 and response.json() == {"error": "email_unavailable"}, path
    assert sql.execute("SELECT count(*) AS n FROM public.users").fetchone()["n"] == 0

    flow = AppFlow(mailless)
    signed_in_to_google(google, flow)
    created = flow.post("complete", usage_region="JP", nickname="Billie")
    assert created.status_code == 201 and decode(created.json()["assertion"], issuer="https://identity.example.com")["env"] == "production"

    again = AppFlow(mailless)
    signed_in_to_google(google, again)
    assert again.post("assertion").status_code == 200
    assert mail.sent == []  # no Google path sends mail


def test_disabled_mailer_never_falls_back_to_outbox():
    from identity_api.mailer import DisabledMailer, build_mailer

    assert isinstance(build_mailer(Settings(**NO_MAIL, mail_delivery="unavailable")), DisabledMailer)
