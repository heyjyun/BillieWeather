"""Environment configuration. Every credential comes from the environment; nothing is hardcoded.

Production refuses to start with unsafe settings (http public URL, wildcard CORS, missing
secrets, development mail delivery) instead of silently running insecurely.
"""
from __future__ import annotations

from functools import lru_cache
from typing import Literal
from urllib.parse import urlparse

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEV_ORIGINS = "http://localhost:1420,tauri://localhost,http://tauri.localhost,https://tauri.localhost"
PRODUCTION_WEB_ORIGIN = "https://billieweather.com"


class Settings(BaseSettings):
    # Empty values (".env.example" copied by ops/neon-dev-env.sh leaves e.g. PWNED_CHECK= blank) mean "unset", as the
    # example documents; otherwise a blank bool fails validation and identity does not start.
    model_config = SettingsConfigDict(env_prefix="", env_file=".env", extra="ignore", env_ignore_empty=True)

    identity_env: Literal["development", "test", "production"] = "development"

    # The existing BillieWeather Postgres (Neon in production). Python writes only the
    # users/teams/memberships rows of a new account and its own `identity` schema.
    database_url: str = Field(..., repr=False)
    db_pool_max: int = 5
    # Database pinning (read here so values in .env count too). Production: see docs/audits/
    # render-neon-release-runbook.md. Development on the Neon development branch: BILLIE_DB_ENV=development.
    billie_web_policy_version: str = Field(default="", pattern=r"^(?:[a-f0-9]{64})?$")
    billie_db_env: str = ""
    billie_db_host: str = ""
    billie_db_name: str = ""
    billie_db_target_id: str = ""
    billie_production_db_endpoints: str = ""

    # Public https origin of this service (Google redirect URI and links in emails).
    public_url: str = ""
    # Render supplies the assigned HTTPS origin when no explicit public origin is configured.
    render_external_url: str = ""

    # Comma-separated origins of the Universal Client (Tauri WebViews and the dev server).
    cors_allowed_origins: str = DEV_ORIGINS

    # The BillieWeather website of THIS environment. Verification emails link to
    # {WEB_ORIGIN}/users/verify-email, and the website's sign-up pages call this service from it, so it
    # is always an allowed CORS origin. Production requires https://billieweather.com; a Development
    # link can therefore never open the Production website (and its token exists only in this
    # environment's database, under this environment's HMAC key).
    web_origin: str = ""

    # HMAC key for verification codes, registration secrets and OAuth state digests (>= 32 bytes).
    token_hmac_key: str = Field("", repr=False)

    # Devise uses bcrypt with 11 stretches outside the Rails test environment.
    bcrypt_cost: int = 11

    # Same policy as Devise's pwned_password module (enabled unless development).
    pwned_check: bool | None = None
    pwned_timeout_seconds: float = 5.0

    # Mirrors the website: when INVITATION_KEYS is set there, set this to false.
    registration_enabled: bool = True

    # Development creates unverified accounts immediately unless verification is requested.
    # Test defaults to the code flow. Production requires mailbox verification.
    email_verification_required: bool | None = None
    email_verification_bypass_emails: str = ""

    # Email delivery: postmark (production), outbox (writes .json files locally), memory (tests), or
    # unavailable (production only, no mail provider: email/password sign-up answers 503 email_unavailable,
    # Google sign-up and sign-in keep working).
    mail_delivery: Literal["postmark", "outbox", "memory", "unavailable"] = "outbox"
    postmark_api_token: str = Field("", repr=False)
    mail_from: str = ""
    mail_outbox_dir: str = "tmp/outbox"

    # Google OAuth "Web application" client; register {PUBLIC_URL}/v1/google/callback.
    google_client_id: str = ""
    google_client_secret: str = Field("", repr=False)
    # Ed25519 private key (PKCS#8 PEM, block label "PRIVATE KEY") that signs the single-use sign-in
    # assertions Rails exchanges for an app session (passwordless "Sign in with Google"). One key pair per
    # environment; Rails holds only the public key (BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY). Never logged.
    google_assertion_private_key: str = Field("", repr=False)

    # The pre-binding Google flow of old app builds (this service exchanges the code and the app polls). It is NOT
    # bound to the device that started it: a consent given anywhere finishes it for whoever started it (nightly
    # review F1). Off by default; set true only to bridge old installed apps during a staged rollout, then remove.
    google_legacy_polling_flow: bool = False

    # Number of reverse proxies in front of the app that append to X-Forwarded-For (Render: 1).
    trusted_proxy_hops: int = 0

    log_level: str = "INFO"

    # Where the per-IP/per-address windows live. postgres: identity.rate_limit_windows, shared by every
    # instance (required in production). memory: this process only, development and tests.
    rate_limit_store: Literal["postgres", "memory"] = "postgres"

    @field_validator("token_hmac_key")
    @classmethod
    def _strip(cls, value: str) -> str:
        return value.strip()

    @property
    def database_target_env(self) -> dict[str, str]:
        return {"BILLIE_DB_ENV": self.billie_db_env, "BILLIE_DB_HOST": self.billie_db_host, "BILLIE_DB_NAME": self.billie_db_name,
                "BILLIE_DB_TARGET_ID": self.billie_db_target_id, "BILLIE_PRODUCTION_DB_ENDPOINTS": self.billie_production_db_endpoints}

    @property
    def production(self) -> bool:
        return self.identity_env == "production"

    @property
    def origins(self) -> list[str]:
        listed = [origin.strip().rstrip("/") for origin in self.cors_allowed_origins.split(",") if origin.strip()]
        return listed if self.website_origin in listed else [*listed, self.website_origin]

    @property
    def website_origin(self) -> str:
        if self.web_origin.strip():
            return self.web_origin.strip().rstrip("/")
        return PRODUCTION_WEB_ORIGIN if self.production else "http://localhost:3000"

    @property
    def verification_url(self) -> str:
        """Base of the one-click link; the token follows in the fragment (#token=...), which browsers never
        send to a server, so it stays out of access logs, proxies and Referer headers."""
        return f"{self.website_origin}/users/verify-email"

    @property
    def public_origin(self) -> str:
        return (self.public_url or (self.render_external_url if self.production else "") or "http://localhost:8100").rstrip("/")

    @property
    def google_redirect_uri(self) -> str:
        return f"{self.public_origin}/v1/google/callback"

    @property
    def google_configured(self) -> bool:
        return bool(self.google_client_id.strip() and self.google_client_secret.strip())

    @property
    def email_registration_available(self) -> bool:
        """Email/password sign-up needs mail. With MAIL_DELIVERY=unavailable (production without a mail
        provider) it answers 503 email_unavailable; Google sign-up and sign-in send no mail and keep working."""
        return self.mail_delivery != "unavailable"

    @property
    def google_assertions_configured(self) -> bool:
        return bool(self.google_assertion_private_key.strip())

    @property
    def pwned_enabled(self) -> bool:
        if self.pwned_check is not None:
            return self.pwned_check
        return self.identity_env == "production"

    @staticmethod
    def _addresses(value: str) -> frozenset[str]:
        return frozenset(entry.strip().lower() for entry in value.split(",") if entry.strip())

    @property
    def bypass_allowlist(self) -> frozenset[str]:
        return self._addresses(self.email_verification_bypass_emails)

    @property
    def requires_email_verification(self) -> bool:
        if self.production:
            return True
        if self.email_verification_required is None:
            return self.identity_env != "development"
        return self.email_verification_required

    @property
    def email_verification_mode(self) -> Literal["required", "allowlist", "disabled", "unavailable"]:
        if not self.email_registration_available:
            return "unavailable"
        if self.requires_email_verification:
            return "required"
        return "allowlist" if self.bypass_allowlist else "disabled"

    def skips_email_verification(self, email: str) -> bool:
        """Whether this (normalized) address may be registered without proving it owns the mailbox."""
        if self.requires_email_verification or not email:
            return False
        allowlist = self.bypass_allowlist
        if allowlist:
            return email in allowlist or ("@" + email.rpartition("@")[2]) in allowlist
        return True

    @property
    def hmac_key(self) -> bytes:
        if self.token_hmac_key:
            return self.token_hmac_key.encode()
        # Development/test only: a fixed, clearly non-secret key. validate() forbids this in production.
        return b"identity-api-development-key-not-secret-0000"

    def validate_for_runtime(self) -> None:
        problems: list[str] = []
        if self.production:
            origin = urlparse(self.public_origin)
            if (origin.scheme != "https" or not origin.hostname or origin.username or origin.password
                    or origin.path or origin.query or origin.fragment
                    or origin.hostname in {"localhost", "127.0.0.1", "::1"}):
                problems.append("PUBLIC_URL must be https in production")
            if len(self.token_hmac_key) < 32:
                problems.append("TOKEN_HMAC_KEY must be at least 32 characters in production")
            if any(origin == "*" for origin in self.origins):
                problems.append("CORS_ALLOWED_ORIGINS must list origins explicitly")
            if any("localhost:" in origin and origin.startswith("http://localhost") for origin in self.origins):
                problems.append("CORS_ALLOWED_ORIGINS must not include the localhost dev server in production")
            if self.website_origin != PRODUCTION_WEB_ORIGIN:
                problems.append(f"WEB_ORIGIN must be {PRODUCTION_WEB_ORIGIN} in production (verification links)")
            if self.mail_delivery != "unavailable" and (self.mail_delivery != "postmark" or not self.postmark_api_token or not self.mail_from):
                # A complete Postmark configuration, or explicitly none (email sign-up off, Google on).
                problems.append("production needs MAIL_DELIVERY=postmark with POSTMARK_API_TOKEN and MAIL_FROM, or MAIL_DELIVERY=unavailable")
            if self.bcrypt_cost < 11:
                problems.append("BCRYPT_COST must be at least 11 (Devise's production setting)")
            if self.email_verification_required is False:
                problems.append("EMAIL_VERIFICATION_REQUIRED=false is refused in production")
            if self.google_configured and not self.google_assertions_configured:
                problems.append("Google is enabled in production but GOOGLE_ASSERTION_PRIVATE_KEY is not set")
            if self.rate_limit_store != "postgres":
                problems.append("RATE_LIMIT_STORE must be postgres in production (limits must hold across instances)")
            if self.trusted_proxy_hops < 1:
                # Production always runs behind at least one proxy (Cloudflare edge / Cloud Run / Render). With 0, every
                # client shares the proxy's address, so one person's attempts use up everyone's per-IP limits (PWA-215).
                problems.append("TRUSTED_PROXY_HOPS must be at least 1 in production (Identity runs behind a proxy)")
        elif self.mail_delivery == "unavailable":
            problems.append("MAIL_DELIVERY=unavailable is for production only (use outbox or memory)")
        elif self.mail_delivery == "postmark" and (not self.postmark_api_token or not self.mail_from):
            # Development end-to-end testing with real email is opt-in and must be complete.
            problems.append("MAIL_DELIVERY=postmark needs POSTMARK_API_TOKEN and MAIL_FROM")
        if self.google_assertions_configured:
            from .assertions import AssertionKeyError, load_private_key
            try:
                load_private_key(self.google_assertion_private_key)
            except AssertionKeyError as error:
                problems.append(str(error))
        if not 4 <= self.bcrypt_cost <= 15:
            problems.append("BCRYPT_COST must be between 4 and 15")
        if problems:
            raise RuntimeError("Unsafe identity-api configuration: " + "; ".join(problems))


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]
