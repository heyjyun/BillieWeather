"""Production refuses to start with unsafe settings; nothing secret is hardcoded."""
from pathlib import Path

import pytest

from identity_api.config import Settings

SAFE = dict(identity_env="production", database_url="postgresql://x/y", public_url="https://identity.example.com",
            cors_allowed_origins="tauri://localhost,http://tauri.localhost", token_hmac_key="k" * 64,
            mail_delivery="postmark", postmark_api_token="token", mail_from="BillieWeather <hi@example.com>",
            trusted_proxy_hops=1)


def test_safe_production_settings_pass():
    Settings(**SAFE).validate_for_runtime()


def test_production_links_and_cors_use_the_production_website():
    settings = Settings(**SAFE)
    assert settings.verification_url == "https://billieweather.com/users/verify-email"
    assert "https://billieweather.com" in settings.origins and not any("localhost:" in origin for origin in settings.origins)
    development = Settings(identity_env="development", database_url="postgresql://x/y")
    assert development.verification_url == "http://localhost:3000/users/verify-email"


def test_assigned_public_origin_keeps_google_optional():
    values = {**SAFE, "public_url": "", "render_external_url": "https://assigned.example.com/"}
    settings = Settings(**values)
    settings.validate_for_runtime()
    assert settings.public_origin == "https://assigned.example.com"
    assert not settings.google_configured
    assert Settings(**{**values, "public_url": "https://custom.example.com"}).public_origin == "https://custom.example.com"


@pytest.mark.parametrize("change", [
    {"public_url": "http://identity.example.com"},
    {"token_hmac_key": ""},
    {"cors_allowed_origins": "*"},
    {"cors_allowed_origins": "tauri://localhost,http://localhost:1420"},
    {"mail_delivery": "outbox"},
    {"bcrypt_cost": 10},
    {"web_origin": "http://localhost:3000"},
    {"web_origin": "https://billieweather-dev.example.com"},
    {"trusted_proxy_hops": 0},  # PWA-215: every client would share the proxy's rate-limit bucket
])
def test_unsafe_production_settings_are_refused(change):
    with pytest.raises(RuntimeError, match="Unsafe identity-api configuration"):
        Settings(**{**SAFE, **change}).validate_for_runtime()


def test_secrets_are_not_in_reprs_or_source():
    text = repr(Settings(**SAFE))
    assert "k" * 64 not in text and "token" not in text.replace("token_hmac_key", "")
    for path in Path(__file__).parents[1].joinpath("identity_api").rglob("*.py"):
        source = path.read_text()
        assert "neon.tech" not in source and "onrender.com" not in source and "sk-" not in source, path


def test_development_real_email_must_be_fully_configured():
    dev = dict(identity_env="development", database_url="postgresql://x/y", mail_delivery="postmark")
    with pytest.raises(RuntimeError, match="MAIL_DELIVERY=postmark needs"):
        Settings(**dev).validate_for_runtime()
    Settings(**dev, postmark_api_token="token", mail_from="BillieWeather <hi@example.com>").validate_for_runtime()


def test_no_endpoint_accepts_a_session_token():
    """Sign-in state belongs to Rails (user_sessions): a token, live or revoked, opens nothing here."""
    import identity_api

    for path in Path(identity_api.__file__).parent.glob("*.py"):
        source = path.read_text().lower()
        assert "user_sessions" not in source, path.name
        assert "httpbearer" not in source and "oauth2passwordbearer" not in source, path.name
        # Incoming Authorization headers are never read (google.py and mailer.py only send their own).
        assert 'request.headers.get("authorization' not in source and 'header(alias="authorization' not in source, path.name


def test_tracebacks_are_redacted_too():
    import logging
    import sys

    from identity_api.logs import RedactingFormatter

    try:
        raise ValueError("Key (email)=(person@example.org) already exists; Bearer abc.def password=hunter2")
    except ValueError:
        record = logging.LogRecord("x", logging.ERROR, __file__, 1, "failed", None, sys.exc_info())
    text = RedactingFormatter("%(levelname)s %(message)s").format(record)
    assert "ValueError" in text and "Traceback" in text
    for private in ("person@example.org", "abc.def", "hunter2"):
        assert private not in text
