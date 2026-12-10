"""FastAPI application: versioned registration endpoints for the BillieWeather apps.

    uv run uvicorn identity_api.main:app --port 8100 --no-access-log
"""
from __future__ import annotations

import logging
import os
import time
import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass
from urllib.parse import parse_qs

import psycopg
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, ConfigDict

from . import devices, logs
from .config import Settings, get_settings
from .db import Database
from .assertions import AssertionSigner, load_private_key
from .errors import ApiError
from .google import DELIVERIES, FLOW_TTL, REAUTH_DELIVERIES, REAUTH_PURPOSE, CallbackResult, GoogleClient, GoogleFlows, callback_page
from .mailer import Mailer, build_mailer
from .passwords import PwnedChecker
from .origin_guard import OriginGuardMiddleware
from .standby import Fenced, StandbyMiddleware
from .standby import message as standby_message
from .ratelimit import PostgresRateLimiter, RateLimited, RateLimiter
from .registration import VERIFICATION, RegistrationInput, RegistrationService
from . import schema_version
from .schema import compatibility_problems, identity_schema_ready
from .validation import PASSWORD_MAX, PASSWORD_MIN, normalize_email

log = logging.getLogger("identity_api")
MAX_BODY_BYTES = 16 * 1024


class _BodyTooLarge(Exception):
    pass


class BodyLimitMiddleware:
    """Enforces MAX_BODY_BYTES while the body streams, so chunked bodies (no Content-Length) are bounded too."""

    def __init__(self, app):  # noqa: ANN001
        self.app = app

    async def __call__(self, scope, receive, send):  # noqa: ANN001
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        received = 0
        started = False
        rejected = False

        async def limited_receive():
            nonlocal received, started, rejected
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > MAX_BODY_BYTES and not started:
                    # Answer now: FastAPI turns an exception raised while reading the body into a 400.
                    rejected = True
                    await JSONResponse({"error": "payload_too_large"}, status_code=413)(scope, receive, send)
                    started = True
                    raise _BodyTooLarge
            return message

        async def tracking_send(message):  # noqa: ANN001
            nonlocal started
            if rejected:
                return  # the 413 is already sent; drop whatever the aborted handler tries to say
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, limited_receive, tracking_send)
        except _BodyTooLarge:
            pass


@dataclass
class Services:
    settings: Settings
    db: Database
    registrations: RegistrationService
    google: GoogleFlows
    limiter: RateLimiter | PostgresRateLimiter
    ready: bool = False
    problems: tuple[str, ...] = ()


def build_signer(settings: Settings) -> AssertionSigner | None:
    if not settings.google_assertions_configured:
        return None
    return AssertionSigner(load_private_key(settings.google_assertion_private_key), settings.public_origin, settings.identity_env)


def build_services(settings: Settings, *, mail: Mailer | None = None, pwned: PwnedChecker | None = None,
                   google_client: GoogleClient | None = None, db: Database | None = None) -> Services:
    db = db or Database(settings.database_url, settings.db_pool_max, environment=settings.identity_env, env=settings.database_target_env)
    pwned = pwned or PwnedChecker(settings.pwned_enabled, timeout=settings.pwned_timeout_seconds)
    if google_client is None and settings.google_configured:
        google_client = GoogleClient(settings.google_client_id, settings.google_client_secret, settings.google_redirect_uri)
    return Services(
        settings=settings, db=db,
        registrations=RegistrationService(db, settings, mail or build_mailer(settings), pwned),
        google=GoogleFlows(db, settings, google_client, pwned, signer=build_signer(settings)),
        limiter=PostgresRateLimiter(db, settings.hmac_key) if settings.rate_limit_store == "postgres" else RateLimiter(),
    )


def check_ready(services: Services) -> None:
    try:
        with services.db.transaction() as conn:
            problems = compatibility_problems(conn)
            if not identity_schema_ready(conn):
                problems.append("identity schema not migrated (apply the approved schema release before starting)")
    except Exception as error:  # noqa: BLE001 - reported, never raised at startup
        problems = [f"database unavailable ({type(error).__name__})"]
    services.problems = tuple(problems)
    services.ready = not problems
    if problems:
        log.error("identity_api_not_ready problems=%s", "; ".join(problems))


# --- request bodies (loosely typed: validation and messages are ours) ---------------------------

class Body(BaseModel):
    model_config = ConfigDict(extra="ignore")


class RegisterBody(Body):
    email: str | None = None
    password: str | None = None
    password_confirmation: str | None = None
    usage_region: str | None = None
    nickname: str | None = None
    locale: str | None = None
    accepted_policy_version: str | None = None
    # "app" from the BillieWeather apps (their web views carry no browser name); only labels the device.
    client: str | None = None


class SecretBody(Body):
    registration_secret: str | None = None


class CodeBody(SecretBody):
    code: str | None = None


class VerifyBody(Body):
    token: str | None = None
    # Sent only by the browser that started the registration; without them the link verifies nothing.
    registration_id: str | None = None
    registration_secret: str | None = None


class FlowStartBody(Body):
    code_challenge: str | None = None
    code_challenge_method: str | None = None
    locale: str | None = None
    # How the authorization code returns to this client (google.py): loopback / app / browser. Absent: legacy.
    delivery: str | None = None
    loopback_port: int | None = None
    return_to: str | None = None
    reauth_purpose: str | None = None


class VerifierBody(Body):
    code_verifier: str | None = None


class FlowCodeBody(VerifierBody):
    state: str | None = None
    code: str | None = None


class FlowCompleteBody(VerifierBody):
    password: str | None = None
    password_confirmation: str | None = None
    usage_region: str | None = None
    nickname: str | None = None


class FlowLinkBody(VerifierBody):
    password: str | None = None


def _is_uuid(value: str) -> bool:
    try:
        uuid.UUID(value)
    except ValueError:
        return False
    return True


def client_ip(request: Request, hops: int) -> str:
    if hops > 0:
        forwarded = [part.strip() for part in request.headers.get("x-forwarded-for", "").split(",") if part.strip()]
        if len(forwarded) >= hops:
            return forwarded[-hops]
    return request.client.host if request.client else "unknown"


def create_app(settings: Settings | None = None, services: Services | None = None) -> FastAPI:
    settings = settings or (services.settings if services else get_settings())
    settings.validate_for_runtime()
    logs.configure(settings.log_level)
    if settings.production and not os.environ.get("BILLIE_ORIGIN_AUTH_SECRET"):
        # Not refused: a deployment whose only route in is a private tunnel has no edge secret. Behind a public edge
        # it must be set, or anyone reaching the origin directly can choose X-Forwarded-For (PWA-215).
        log.warning("origin_guard_off env=production (BILLIE_ORIGIN_AUTH_SECRET unset: the origin trusts X-Forwarded-For from any caller)")
    if not settings.email_registration_available:
        log.warning("email_unavailable mail_delivery=unavailable (email sign-up off; Google sign-up and sign-in keep working)")
    if settings.google_legacy_polling_flow:
        log.warning("google_legacy_polling_flow_on env=%s (UNBOUND Google flow accepted: a consent given on any device finishes it; "
                    "turn GOOGLE_LEGACY_POLLING_FLOW off once old app builds are retired)", settings.identity_env)
    if not settings.requires_email_verification:
        log.warning("verification_bypass_on mode=%s env=%s allowlisted=%d (accounts are created with UNVERIFIED email)",
                    settings.email_verification_mode, settings.identity_env, len(settings.bypass_allowlist))

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        svc: Services = app.state.services
        svc.db.open()
        check_ready(svc)
        yield
        svc.db.close()

    app = FastAPI(title="BillieWeather Identity API", version="1.0.0", lifespan=lifespan,
                  docs_url=None if settings.production else "/docs", redoc_url=None,
                  openapi_url=None if settings.production else "/openapi.json")
    app.state.services = services or build_services(settings)

    def svc() -> Services:
        return app.state.services

    def require_ready() -> None:
        if not svc().ready:
            check_ready(svc())  # the database may have come up since startup
        if not svc().ready:
            raise ApiError(503, "service_not_ready")

    def require_email_registration() -> None:
        if not settings.email_registration_available:
            raise ApiError(503, "email_unavailable")

    def limit(request: Request, name: str, key: str | None = None) -> None:
        svc().limiter.hit(name, key if key is not None else client_ip(request, settings.trusted_proxy_hops))

    app.add_middleware(
        CORSMiddleware, allow_origins=settings.origins, allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"], allow_headers=["Content-Type", "Accept"], max_age=600,
    )

    app.add_middleware(BodyLimitMiddleware)  # inside guard: its 413 still gets the security headers

    @app.middleware("http")
    async def guard(request: Request, call_next):
        started = time.perf_counter()
        length = request.headers.get("content-length")
        if length is not None and (not length.isdigit() or int(length) > MAX_BODY_BYTES):
            response: Response = JSONResponse({"error": "payload_too_large"}, status_code=413)
        else:
            response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Frame-Options"] = "DENY"
        if settings.production:
            response.headers["Strict-Transport-Security"] = "max-age=31536000"
        route = request.scope.get("route")
        log.info("request method=%s route=%s status=%s ms=%d", request.method, getattr(route, "path", "unmatched"),
                 response.status_code, (time.perf_counter() - started) * 1000)
        return response

    # Read-only standby / fenced cloud writes (identity_api/standby.py), just inside the origin guard.
    app.add_middleware(StandbyMiddleware)
    # Outermost (added last): only the edge Worker reaches the origin once BILLIE_ORIGIN_AUTH_SECRET is set.
    app.add_middleware(OriginGuardMiddleware)

    @app.exception_handler(ApiError)
    async def api_error(_request: Request, error: ApiError):
        headers = {"Retry-After": str(error.extra["retry_after"])} if "retry_after" in error.extra else None
        return JSONResponse(error.body(), status_code=error.status, headers=headers)

    @app.exception_handler(Fenced)
    async def write_fenced(_request: Request, _error: Fenced):
        return JSONResponse({"error": "write_fenced", "retry_after": 300}, status_code=503, headers={"Retry-After": "300"})

    @app.exception_handler(psycopg.errors.ReadOnlySqlTransaction)
    async def read_only_database(_request: Request, _error: psycopg.errors.ReadOnlySqlTransaction):
        return JSONResponse({"error": "standby_readonly", "message": standby_message(None), "retry_after": 300},
                            status_code=503, headers={"Retry-After": "300"})

    @app.exception_handler(RateLimited)
    async def rate_limited(_request: Request, error: RateLimited):
        return JSONResponse({"error": error.error, "retry_after": error.retry_after}, status_code=error.status,
                            headers={"Retry-After": str(error.retry_after)})

    @app.exception_handler(RequestValidationError)
    async def validation_error(_request: Request, error: RequestValidationError):
        # FastAPI's default echoes the submitted input (passwords included); never do that.
        fields: dict[str, list[str]] = {}
        for problem in error.errors():
            location = [str(part) for part in problem.get("loc", ()) if part not in ("body", "path", "query")]
            fields.setdefault(".".join(location) or "body", []).append("invalid")
        return JSONResponse({"error": "invalid", "fields": fields}, status_code=422)

    @app.exception_handler(Exception)
    async def unexpected(_request: Request, error: Exception):
        log.error("unhandled_error type=%s", type(error).__name__)
        return JSONResponse({"error": "server_error"}, status_code=500)

    # --- routes ---------------------------------------------------------------------------

    @app.get("/health")
    def health():
        state = svc()
        body = {"status": "ok" if state.ready else "not_ready", "schema": schema_version.expected()}
        if not settings.production:
            body["problems"] = list(state.problems)
        return JSONResponse(body, status_code=200 if state.ready else 503)

    @app.get("/v1/config")
    def config():
        return {"registration_open": settings.registration_enabled,
                # Email/password sign-up (needs Postmark in production); Google sign-up does not.
                "email_registration_open": settings.registration_enabled and settings.email_registration_available,
                # These two are what app builds from before the device binding read. They are true only while the
                # unbound legacy flow is switched on (GOOGLE_LEGACY_POLLING_FLOW), so an old build hides its Google
                # button instead of offering a flow this service refuses.
                "google_available": svc().google.client is not None and svc().google.legacy_enabled,
                "google_sign_in": svc().google.client is not None and svc().google.signer is not None and svc().google.legacy_enabled,
                # Device-bound Google flows (docs/architecture/google-sign-in-binding.md). `sign_in`: this service
                # can sign the assertions Rails exchanges for a session (passwordless "Sign in with Google").
                "google": {"deliveries": list(DELIVERIES) if svc().google.client is not None else [],
                           "sign_in": svc().google.client is not None and svc().google.signer is not None},
                "google_reauthentication": {"purposes": [REAUTH_PURPOSE], "deliveries": list(REAUTH_DELIVERIES)}
                if svc().ready and svc().google.reauthentication_available else None,
                "password": {"min": PASSWORD_MIN, "max": PASSWORD_MAX},
                # Email sign-up is verified by the registering client itself: the emailed link opened in the
                # browser that started it, or the emailed code typed into the client that started it.
                "verification": VERIFICATION, "resend_interval": 60,
                # Lets a development client say "not emailed, see the outbox" instead of "we emailed".
                "mail_delivery": settings.mail_delivery if settings.production and settings.mail_delivery == "unavailable" else
                                 "postmark" if settings.production else settings.mail_delivery,
                # required | allowlist | disabled | unavailable. The allowlist itself is never published; the
                # register response (201 created vs 202 pending) is what decides the client's next screen.
                "email_verification": settings.email_verification_mode}

    @app.post("/v1/registrations", status_code=202)
    def register(body: RegisterBody, request: Request, response: Response):
        require_ready()
        require_email_registration()
        limit(request, "register_ip")
        if body.email:
            limit(request, "register_email", normalize_email(body.email))
        website = request.headers.get("origin") in {"https://billieweather.com", "https://api.billieweather.com"}
        if website or body.accepted_policy_version is not None:
            if not settings.billie_web_policy_version or not settings.requires_email_verification:
                raise ApiError(403, "registration_closed")
            if body.accepted_policy_version != settings.billie_web_policy_version:
                raise ApiError(422, "policy_acceptance_required")
        result = svc().registrations.register(RegistrationInput(
            **body.model_dump(exclude={"client"}), client_label=devices.label(request.headers.get("user-agent"), body.client)))
        if result.get("status") == "created":  # verification bypass: the account exists now
            response.status_code = 201
        return result

    @app.post("/v1/registrations/verify", status_code=201)
    def verify(body: VerifyBody, request: Request):
        """The emailed link. POST only (with a JSON body, so cross-site requests need CORS preflight): following
        the link with GET only loads the website page. 201 `verified` only when the request also carries the id
        and secret of the same registration (the browser that started it); otherwise 200 `code_required` and
        nothing changes."""
        require_ready()
        require_email_registration()
        limit(request, "verify_ip")
        result = svc().registrations.verify(body.token, body.registration_id, body.registration_secret)
        return result if result["status"] == "verified" else JSONResponse(result, status_code=200)

    @app.post("/v1/registrations/{registration_id}/verify-code")
    def verify_code(registration_id: str, body: CodeBody, request: Request):
        """The registering client submits the code from the email or the link page."""
        require_ready()
        require_email_registration()
        limit(request, "verify_ip")
        return svc().registrations.verify_code(registration_id, body.registration_secret, body.code)

    @app.post("/v1/registrations/{registration_id}/status")
    def status(registration_id: str, body: SecretBody, request: Request):
        require_ready()
        limit(request, "status_ip")
        return svc().registrations.status(registration_id, body.registration_secret)

    @app.post("/v1/registrations/{registration_id}/complete", status_code=201)
    def complete(registration_id: str, body: SecretBody, request: Request):
        """The registering client's own explicit "Sign Up" action, never automatic and never
        reachable from the emailed link page: creates the account once the address is verified."""
        require_ready()
        require_email_registration()
        limit(request, "status_ip")
        return svc().registrations.complete(registration_id, body.registration_secret)

    @app.post("/v1/registrations/{registration_id}/confirmation")
    def confirm_retired(registration_id: str):
        # Typed sign-up codes were replaced by the emailed link; older clients get a clear answer.
        raise ApiError(410, "verification_method_changed")

    @app.post("/v1/registrations/{registration_id}/resend", status_code=202)
    def resend(registration_id: str, body: SecretBody, request: Request):
        require_ready()
        require_email_registration()
        limit(request, "resend_ip")
        return svc().registrations.resend(registration_id, body.registration_secret)

    @app.post("/v1/registrations/{registration_id}/cancel", status_code=204)
    def cancel(registration_id: str, body: SecretBody, request: Request):
        require_ready()
        limit(request, "resend_ip")
        svc().registrations.cancel(registration_id, body.registration_secret)
        return Response(status_code=204)

    @app.post("/v1/google/flows", status_code=201)
    def google_start(body: FlowStartBody, request: Request):
        require_ready()
        limit(request, "google_start_ip")
        return svc().google.start(body.code_challenge, body.code_challenge_method, body.locale, body.delivery,
                                  body.loopback_port, body.return_to, reauth_purpose=body.reauth_purpose)

    PAGE_CSP = {"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"}

    def google_page(result, status: int | None = None) -> HTMLResponse:  # noqa: ANN001
        ok = result.page in ("done", "cancelled", "handoff")
        return HTMLResponse(callback_page(result.page, result.locale, result.email, result.link), status_code=status or (200 if ok else 400), headers=PAGE_CSP)

    @app.post("/v1/google/flows/{flow_id}/begin")
    async def google_begin(flow_id: str, request: Request):
        """The web client's own browser, as a top-level form POST (never fetch): sets the binding cookie and goes to
        Google. POST, so the standby treats it as the write it is and link previews cannot begin a flow."""
        require_ready()
        limit(request, "google_start_ip")
        form = parse_qs((await request.body()).decode("utf-8", "replace"))
        state = (form.get("state") or [None])[0]
        google = svc().google
        try:
            url, secret = google.begin(flow_id, state, request.cookies.get(google.cookie_name(flow_id)) if _is_uuid(flow_id) else None,
                                       request.headers.get("origin"))
        except ApiError:
            return google_page(CallbackResult(page="expired"))
        response = RedirectResponse(url, status_code=303)
        if secret is not None:
            secure = settings.public_origin.startswith("https://")
            response.set_cookie(google.cookie_name(flow_id), secret, max_age=int(FLOW_TTL.total_seconds()), path="/", secure=secure,
                                httponly=True, samesite="lax")
        return response

    @app.post("/v1/google/flows/{flow_id}/code")
    def google_code(flow_id: str, body: FlowCodeBody, request: Request):
        require_ready()
        limit(request, "google_finish_ip")
        return svc().google.redeem(flow_id, body.code_verifier, body.state, body.code)

    @app.get("/v1/google/flows/{flow_id}/page", response_class=HTMLResponse)
    def google_flow_page(flow_id: str, token: str | None = None):
        if not svc().ready:
            return google_page(CallbackResult(page="failed"))
        return google_page(svc().google.page(flow_id, token))

    @app.get("/v1/google/callback", response_class=HTMLResponse)
    def google_callback(request: Request, state: str | None = None, code: str | None = None, error: str | None = None):
        result = CallbackResult(page="failed")
        if svc().ready:
            try:
                limit(request, "google_finish_ip")
                result = svc().google.callback(state, code, error, dict(request.cookies))
            except RateLimited:
                pass
        if result.redirect:
            # The code goes back to the device this browser runs on: the app's loopback listener or the web client.
            return RedirectResponse(result.redirect, status_code=302)
        return google_page(result)

    @app.post("/v1/google/flows/{flow_id}/status")
    def google_status(flow_id: str, body: VerifierBody, request: Request):
        require_ready()
        limit(request, "google_poll_ip")
        return svc().google.status(flow_id, body.code_verifier)

    @app.post("/v1/google/flows/{flow_id}/complete", status_code=201)
    def google_complete(flow_id: str, body: FlowCompleteBody, request: Request):
        require_ready()
        limit(request, "google_finish_ip")
        return svc().google.complete(flow_id, body.code_verifier, body.password, body.password_confirmation, body.usage_region, body.nickname)

    @app.post("/v1/google/flows/{flow_id}/link")
    def google_link(flow_id: str, body: FlowLinkBody, request: Request):
        require_ready()
        limit(request, "google_finish_ip")
        return svc().google.link(flow_id, body.code_verifier, body.password)

    @app.post("/v1/google/flows/{flow_id}/assertion")
    def google_assertion(flow_id: str, body: VerifierBody, request: Request):
        require_ready()
        limit(request, "google_finish_ip")
        return svc().google.assertion(flow_id, body.code_verifier)

    @app.post("/v1/google/flows/{flow_id}/cancel", status_code=204)
    def google_cancel(flow_id: str, body: VerifierBody, request: Request):
        require_ready()
        limit(request, "google_poll_ip")
        svc().google.cancel(flow_id, body.code_verifier)
        return Response(status_code=204)

    return app


def __getattr__(name: str):
    # `uvicorn identity_api.main:app` builds the app lazily, so importing this module (tests) needs no environment.
    if name == "app":
        return create_app()
    raise AttributeError(name)
