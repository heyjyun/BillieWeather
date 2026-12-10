"""Google sign-up, sign-in and account linking for the apps and the web client.

Design and threat model: docs/architecture/google-sign-in-binding.md (nightly review F1).

This service is the OAuth client (it holds the Google client secret; redirect URI `{PUBLIC_URL}/v1/google/callback`),
but it can no longer finish a flow on its own. The client that starts a flow holds the PKCE code verifier: its
S256 challenge goes to Google, and Google's token endpoint accepts the authorization code only together with that
verifier. The callback never exchanges the code. It hands the code back to the device whose browser completed the
consent, in the way the starting client asked for (`delivery`):

- `loopback` (macOS, Windows, Linux): 302 to `http://127.0.0.1:<port>/google/callback` (RFC 8252 section 7.3), where
  the app that started the flow is listening.
- `app` (iOS, Android): a page whose button opens `billieweather://google/callback` (RFC 8252 section 7.1).
- `browser` (the web client): `POST /flows/{id}/begin` sets an HttpOnly cookie in the browser that starts the
  navigation to Google; the callback returns the code (in the fragment of `return_to`) only to a browser that
  presents that cookie.

The client then calls `POST /flows/{id}/code` with the code, the state and its verifier. Only that call (the
binding check) makes this service talk to Google, and only after it does `status` say anything about the identity.
Someone who starts a flow and sends the genuine Google URL to another person never receives the code, because it
is delivered on that person's device, so the attacker's verifier is worthless.

`legacy` is the old flow (this service exchanged the code in the callback and the app polled with a verifier).
It is not bound to the device and is refused unless GOOGLE_LEGACY_POLLING_FLOW=true (default false).

Account rules are the website's (app/services/google_sign_in.rb):
- Only a verified Google email is accepted; the Google `sub` is the identity, never the email alone.
- A Google identity already linked -> the account exists; the app gets a sign-in assertion (refused for
  locked or agent accounts, as GoogleSignIn#verify_login_allowed! does on the website).
- An existing account with that email -> linking requires that account's password (and is refused
  for locked, agent or differently linked accounts, as on the website).
- Otherwise a new account is created (nickname required, Country / Region optional). The BillieWeather password is
  optional: without one a random Devise-compatible password is set, as GoogleSignIn does on the website.
  Google profile names are not stored.

Signing in: the apps' session tokens are issued only by Rails. After a verified flow this service signs
a 60-second, single-use Ed25519 assertion (assertions.py) that the app exchanges at Rails
`POST /api/client/v1/session/google`. `/complete` and `/link` return it directly; an already linked
identity calls `/assertion`. Each flow yields at most one assertion (the flow becomes `completed`).
"""
from __future__ import annotations

import hmac
import html
import json
import logging
import re
import secrets
import time
import uuid
from dataclasses import dataclass
from datetime import timedelta
from urllib.parse import urlencode, urlsplit

import httpx
import jwt

from . import accounts, tokens
from .assertions import AssertionSigner
from .db import Database
from .errors import ApiError, invalid
from .passwords import PwnedChecker, hash_password, verify_password
from .registration import utcnow
from .validation import email_errors, normalize_email, normalize_locale, password_errors, validate_profile

log = logging.getLogger("identity_api.google")

FLOW_TTL = timedelta(minutes=10)
MAX_LINK_ATTEMPTS = 5
AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
ISSUERS = ("https://accounts.google.com", "accounts.google.com")
LEGACY = "legacy"
DELIVERIES = ("loopback", "app", "browser")
LOOPBACK_PATH = "/google/callback"
APP_CALLBACK = "billieweather://google/callback"
RETURN_FRAGMENT = "google-callback"
MAX_CODE_LENGTH = 2048
_PROVIDER_ERROR = re.compile(r"\A[a-z_]{1,64}\Z")


@dataclass(frozen=True)
class CallbackResult:
    """What the browser gets after Google: a page, or the code on its way back to the client that started."""
    page: str | None = None       # done / cancelled / failed / expired / foreign / handoff
    locale: str | None = None
    email: str | None = None      # names the BillieWeather account on a `done` page
    redirect: str | None = None   # loopback or web client address carrying the code
    link: str | None = None       # the app link of a `handoff` page


class ProviderError(Exception):
    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True)
class GoogleIdentity:
    uid: str
    email: str


class GoogleClient:
    def __init__(self, client_id: str, client_secret: str, redirect_uri: str, http: httpx.Client | None = None, clock=time.time):  # noqa: ANN001
        self.client_id = client_id.strip()
        self.client_secret = client_secret.strip()
        self.redirect_uri = redirect_uri
        self.http = http or httpx.Client(timeout=10.0)
        self.clock = clock
        self._jwks: tuple[float, dict] | None = None

    def authorization_url(self, state: str, nonce: str, code_challenge: str) -> str:
        return AUTH_URL + "?" + urlencode({
            "client_id": self.client_id, "redirect_uri": self.redirect_uri, "response_type": "code",
            "scope": "openid email", "state": state, "nonce": nonce, "code_challenge": code_challenge,
            "code_challenge_method": "S256", "prompt": "select_account", "access_type": "online",
        })

    def _keys(self, refresh: bool = False) -> dict:
        if not refresh and self._jwks and self._jwks[0] > self.clock():
            return self._jwks[1]
        response = self.http.get(JWKS_URL)
        response.raise_for_status()
        keys = {key["kid"]: key for key in response.json().get("keys", []) if "kid" in key}
        self._jwks = (self.clock() + 3600, keys)
        return keys

    def exchange(self, code: str, verifier: str, nonce: str) -> GoogleIdentity:
        try:
            response = self.http.post(TOKEN_URL, data={
                "code": code, "client_id": self.client_id, "client_secret": self.client_secret,
                "redirect_uri": self.redirect_uri, "grant_type": "authorization_code", "code_verifier": verifier,
            })
        except httpx.HTTPError:
            raise ProviderError("provider_unreachable") from None
        if response.status_code != 200:
            raise ProviderError("token_exchange_failed")
        try:
            payload = response.json()
        except ValueError:
            raise ProviderError("token_exchange_failed") from None
        id_token = payload.get("id_token") if isinstance(payload, dict) else None
        if not isinstance(id_token, str):
            raise ProviderError("token_exchange_failed")
        return self.verify_id_token(id_token, nonce)

    def verify_id_token(self, id_token: str, nonce: str) -> GoogleIdentity:
        try:
            kid = jwt.get_unverified_header(id_token).get("kid")
            keys = self._keys()
            if kid not in keys:
                keys = self._keys(refresh=True)
            if kid not in keys:
                raise ProviderError("unverified_identity")
            key = jwt.PyJWK(keys[kid]).key
            claims = jwt.decode(id_token, key=key, algorithms=["RS256"], audience=self.client_id, issuer=list(ISSUERS),
                                options={"require": ["exp", "iat", "iss", "aud", "sub"]}, leeway=30)
        except (jwt.PyJWTError, httpx.HTTPError, ValueError, KeyError):
            raise ProviderError("unverified_identity") from None
        if not hmac.compare_digest(nonce.encode(), str(claims.get("nonce", "")).encode()):
            raise ProviderError("unverified_identity")
        uid = claims.get("sub")
        if not (isinstance(uid, str) and 1 <= len(uid) <= 255 and not any(ch.isspace() for ch in uid)):
            raise ProviderError("unverified_identity")
        if claims.get("email_verified") not in (True, "true"):
            raise ProviderError("unverified_email")
        email = normalize_email(claims.get("email"))
        if email_errors(email):
            raise ProviderError("unverified_email")
        return GoogleIdentity(uid=uid, email=email)


def _origin_of(url: str | None) -> str:
    """scheme://host[:port] of an absolute URL, lower case; "" when there is none."""
    if not url:
        return ""
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}".lower() if parts.scheme and parts.netloc else ""


REAUTH_PURPOSE = "financial_data_deletion"
REAUTH_DELIVERIES = ("loopback", "app")


class GoogleFlows:
    def __init__(self, db: Database, settings, client: GoogleClient | None, pwned: PwnedChecker, clock=utcnow,  # noqa: ANN001
                 signer: AssertionSigner | None = None):
        self.db = db
        self.settings = settings
        self.client = client
        self.pwned = pwned
        self.clock = clock
        self.signer = signer

    def _assertion(self, user_id: int, google_uid: str, email: str, row: dict) -> dict:
        if self.signer is None:
            return {}
        return self.signer.sign(user_id=user_id, google_uid=google_uid, email=email, binding=row["delivery"],
                                purpose=row["reauth_purpose"])

    @property
    def reauthentication_available(self) -> bool:
        return self.client is not None and self.signer is not None

    @property
    def legacy_enabled(self) -> bool:
        return bool(self.settings.google_legacy_polling_flow)

    def _state_digest(self, state: str) -> str:
        return tokens.digest(self._key(), "oauth-state", state)

    def cookie_name(self, flow_id: object) -> str:
        """Per flow, so two tabs can sign in at once. `__Host-` pins it to this exact https origin."""
        prefix = "__Host-" if self.settings.public_origin.startswith("https://") else ""
        return f"{prefix}bwg_{uuid.UUID(str(flow_id)).hex}"

    def _page_token(self, flow_id: object) -> str:
        return tokens.digest(self._key(), "oauth-page", str(flow_id))

    def _page_url(self, flow_id: object) -> str:
        return f"{self.settings.public_origin}/v1/google/flows/{flow_id}/page?{urlencode({'token': self._page_token(flow_id)})}"

    def _return_to(self, value: object) -> str | None:
        """An address of the web client this service already trusts (a CORS origin served over http(s))."""
        if not isinstance(value, str) or not 1 <= len(value) <= 512 or any(ch.isspace() or ord(ch) < 0x21 or ord(ch) > 0x7E for ch in value):
            return None
        try:
            parts = urlsplit(value)
            port = parts.port
        except ValueError:
            return None
        if parts.scheme not in ("http", "https") or not parts.hostname or parts.username or parts.password or parts.fragment or "\\" in value:
            return None
        origin = f"{parts.scheme}://{parts.hostname}" + (f":{port}" if port else "")
        allowed = {o for o in self.settings.origins if o.startswith(("https://", "http://localhost:", "http://127.0.0.1:"))
                   and urlsplit(o).hostname != "tauri.localhost"}
        if origin not in allowed or (parts.scheme == "http" and self.settings.production):
            return None
        return origin + (parts.path or "/") + (f"?{parts.query}" if parts.query else "")

    def _key(self) -> bytes:
        return self.settings.hmac_key

    def _require_client(self) -> GoogleClient:
        if self.client is None:
            raise ApiError(503, "google_unavailable")
        return self.client

    def _load(self, conn, flow_id: str, verifier: object) -> dict:  # noqa: ANN001
        try:
            uuid.UUID(str(flow_id))
        except ValueError:
            raise ApiError(404, "not_found") from None
        if not tokens.valid_verifier(verifier):
            raise ApiError(404, "not_found")
        row = conn.execute("SELECT * FROM identity.oauth_flows WHERE id = %s FOR UPDATE", (flow_id,)).fetchone()
        if row is None or not hmac.compare_digest(row["client_challenge"].encode(), tokens.s256(verifier).encode()):
            raise ApiError(404, "not_found")
        if row["delivery"] == LEGACY and not self.legacy_enabled:
            raise ApiError(404, "not_found")  # an unbound flow from before the switch was turned off
        return row

    # -- start -------------------------------------------------------------------------------

    def start(self, code_challenge: object, method: object, locale: object, delivery: object = None,
              loopback_port: object = None, return_to: object = None, reauth_purpose: str | None = None) -> dict:
        client = self._require_client()
        if reauth_purpose is not None:
            if reauth_purpose != REAUTH_PURPOSE or delivery not in REAUTH_DELIVERIES:
                raise invalid({"reauth_purpose": ["invalid"]})
            if not self.reauthentication_available:
                raise ApiError(503, "sign_in_unavailable")
        if method != "S256" or not tokens.valid_challenge(code_challenge):
            raise invalid({"code_challenge": ["invalid"]})
        port, target = None, None
        if delivery is None:
            # A client from before the binding: its flow could be finished by a consent given anywhere.
            if not self.legacy_enabled:
                raise ApiError(426, "client_update_required")
            delivery = LEGACY
        elif delivery not in DELIVERIES:
            raise invalid({"delivery": ["invalid"]})
        elif delivery == "loopback":
            if isinstance(loopback_port, bool) or not isinstance(loopback_port, int) or not 1024 <= loopback_port <= 65535:
                raise invalid({"loopback_port": ["invalid"]})
            port = loopback_port
        elif delivery == "browser":
            target = self._return_to(return_to)
            if target is None:
                raise invalid({"return_to": ["invalid"]})
        now = self.clock()
        state, nonce = tokens.new_secret(), tokens.new_secret()
        # Bound flows: Google gets the CLIENT's challenge, so only the client's verifier can redeem the code.
        verifier = tokens.new_verifier() if delivery == LEGACY else ""
        flow_id = str(uuid.uuid4())
        with self.db.transaction() as conn:
            row = conn.execute(
                "INSERT INTO identity.oauth_flows (id, state_digest, nonce, provider_verifier, client_challenge, locale, delivery, loopback_port, "
                "return_to, expires_at, created_at, updated_at, reauth_purpose) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) "
                "RETURNING id, expires_at",
                (flow_id, self._state_digest(state), nonce, verifier, code_challenge, normalize_locale(locale), delivery, port, target,
                 now + FLOW_TTL, now, now, reauth_purpose),
            ).fetchone()
        body = {"flow_id": flow_id, "expires_at": row["expires_at"].isoformat()}
        if reauth_purpose is not None:
            body["reauth_purpose"] = reauth_purpose
        if delivery == LEGACY:
            return {**body, "authorization_url": client.authorization_url(state, nonce, tokens.s256(verifier))}
        url = client.authorization_url(state, nonce, code_challenge)
        if delivery == "browser":
            # The browser must pass through /begin (which sets the binding cookie) on its way to Google.
            return {**body, "delivery": delivery, "state": state, "begin_url": f"{self.settings.public_origin}/v1/google/flows/{flow_id}/begin"}
        # page_url: where the app sends the browser tab once it has redeemed (or cancelled); it names the account.
        return {**body, "delivery": delivery, "state": state, "authorization_url": url, "page_url": self._page_url(flow_id)}

    def begin(self, flow_id: str, state: object, cookie: str | None, origin: str | None = None) -> tuple[str, str | None]:
        """The web client's browser on its way to Google: (Google URL, cookie value to set or None).
        The first browser to begin a flow is the only one the callback will answer.

        `origin` is the request's Origin header. It must be the origin of the flow's `return_to`: the form POST
        comes from the web client page that started the flow. Without this check another site could auto-submit
        the form for a flow it started, plant the binding cookie in a victim's browser, and have the victim's
        code delivered to a `return_to` page of its choosing."""
        client = self._require_client()
        try:
            uuid.UUID(str(flow_id))
        except ValueError:
            raise ApiError(404, "not_found") from None
        if not isinstance(state, str) or not state:
            raise ApiError(404, "not_found")
        with self.db.transaction() as conn:
            row = conn.execute("SELECT * FROM identity.oauth_flows WHERE id = %s FOR UPDATE", (flow_id,)).fetchone()
            if (row is None or row["delivery"] != "browser" or not hmac.compare_digest(row["state_digest"], self._state_digest(state))
                    or row["status"] != "started" or row["code_redeemed_at"] is not None or row["expires_at"] <= self.clock()):
                raise ApiError(404, "not_found")
            if not origin or origin.strip().lower() != _origin_of(row["return_to"]):
                raise ApiError(403, "origin_mismatch")
            secret = None
            if row["browser_digest"] is None:
                secret = tokens.new_secret()
                conn.execute("UPDATE identity.oauth_flows SET browser_digest = %s, updated_at = %s WHERE id = %s",
                             (tokens.digest(self._key(), "oauth-browser", secret), self.clock(), flow_id))
            elif not (cookie and tokens.matches(row["browser_digest"], self._key(), "oauth-browser", cookie)):
                raise ApiError(409, "flow_not_ready")  # already begun in another browser
        return client.authorization_url(state, row["nonce"], row["client_challenge"]), secret

    # -- callback (system browser) ---------------------------------------------------------------

    def callback(self, state: str | None, code: str | None, error: str | None, cookies: dict[str, str] | None = None) -> CallbackResult:
        """Google sent the browser back. A bound flow's code is never exchanged here: it goes on to the client
        that started the flow, on the device this browser runs on. Nothing about the identity is known yet."""
        if not state:
            return CallbackResult(page="failed")
        with self.db.transaction() as conn:
            row = conn.execute("SELECT * FROM identity.oauth_flows WHERE state_digest = %s", (self._state_digest(state),)).fetchone()
        if row is None:
            return CallbackResult(page="expired")
        locale = row["locale"]
        if row["delivery"] == LEGACY:
            if not self.legacy_enabled:
                return CallbackResult(page="failed", locale=locale)
            page, locale = self._legacy_callback(state, code, error)
            return CallbackResult(page=page, locale=locale, email=row_email(self.db, row["id"]) if page == "done" else None)
        if row["status"] in ("verified", "completed") or (row["status"] == "started" and row["code_redeemed_at"] is not None):
            return CallbackResult(page="done", locale=locale)  # a reloaded callback: the code is not handed out twice
        if row["status"] != "started":
            return CallbackResult(page=row["status"], locale=locale)
        if row["expires_at"] <= self.clock():
            return CallbackResult(page="expired", locale=locale)
        if code and not error and len(code) <= MAX_CODE_LENGTH:
            params = {"state": state, "code": code}
        else:
            params = {"state": state, "error": error if error and _PROVIDER_ERROR.match(error) else "provider_error"}
        if row["delivery"] == "loopback":
            return CallbackResult(redirect=f"http://127.0.0.1:{row['loopback_port']}{LOOPBACK_PATH}?{urlencode(params)}")
        if row["delivery"] == "app":
            return CallbackResult(page="handoff", locale=locale, link=f"{APP_CALLBACK}?{urlencode(params)}")
        cookie = (cookies or {}).get(self.cookie_name(row["id"]))
        if not (row["browser_digest"] and cookie and tokens.matches(row["browser_digest"], self._key(), "oauth-browser", cookie)):
            log.warning("google_callback_refused reason=foreign_browser")
            return CallbackResult(page="foreign", locale=locale)
        return CallbackResult(redirect=f"{row['return_to']}#{RETURN_FRAGMENT}?{urlencode(params)}")

    def redeem(self, flow_id: str, verifier: object, state: object, code: object) -> dict:
        """The binding check: the client that started the flow presents the code it received on its own device,
        with the PKCE verifier. Single use. Returns the status body."""
        client = self._require_client()
        if not isinstance(code, str) or not 1 <= len(code) <= MAX_CODE_LENGTH:
            raise invalid({"code": ["invalid"]})
        with self.db.transaction() as conn:
            row = self._load(conn, flow_id, verifier)
            if row["delivery"] == LEGACY:
                raise ApiError(409, "flow_not_ready")
            if not isinstance(state, str) or not hmac.compare_digest(row["state_digest"], self._state_digest(state)):
                raise ApiError(404, "not_found")
            if row["status"] != "started":
                raise ApiError(409, "flow_not_ready", flow_status=row["status"])
            if row["expires_at"] <= self.clock():
                raise ApiError(409, "flow_not_ready", flow_status="expired")
            if row["code_redeemed_at"] is not None:
                raise ApiError(409, "code_already_redeemed")
            conn.execute("UPDATE identity.oauth_flows SET code_redeemed_at = %s, updated_at = %s WHERE id = %s", (self.clock(), self.clock(), row["id"]))
        try:
            identity = client.exchange(code, str(verifier), row["nonce"])
        except ProviderError as failure:
            log.warning("google_code_refused reason=%s", failure.reason)
            with self.db.transaction() as conn:
                conn.execute("UPDATE identity.oauth_flows SET status = 'failed', failure = %s, updated_at = %s WHERE id = %s AND status = 'started'",
                             (failure.reason, self.clock(), row["id"]))
        else:
            with self.db.transaction() as conn:
                outcome, failure_reason, account_email = self._outcome(conn, identity, reauthentication=row["reauth_purpose"] is not None)
                conn.execute(
                    "UPDATE identity.oauth_flows SET status = 'verified', outcome = %s, failure = %s, provider_uid = %s, email = %s, updated_at = %s "
                    "WHERE id = %s AND status = 'started'",
                    (outcome, failure_reason, identity.uid, account_email, self.clock(), row["id"]),
                )
        return self.status(flow_id, verifier)

    def page(self, flow_id: str, token: object) -> CallbackResult:
        """The page the browser tab ends on once the app has redeemed the code. It names the account."""
        try:
            uuid.UUID(str(flow_id))
        except ValueError:
            return CallbackResult(page="expired")
        if not isinstance(token, str) or not hmac.compare_digest(self._page_token(flow_id).encode(), token.encode()):
            return CallbackResult(page="expired")
        with self.db.transaction() as conn:
            row = conn.execute("SELECT * FROM identity.oauth_flows WHERE id = %s", (flow_id,)).fetchone()
        if row is None or row["delivery"] == LEGACY:
            return CallbackResult(page="expired")
        if row["status"] in ("verified", "completed"):
            return CallbackResult(page="done", locale=row["locale"], email=row["email"])
        if row["status"] in ("cancelled", "failed"):
            return CallbackResult(page=row["status"], locale=row["locale"])
        # Still `started`: the app has the code and is redeeming it, or the flow ran out of time.
        return CallbackResult(page="expired" if row["expires_at"] <= self.clock() else "handoff", locale=row["locale"])

    def _legacy_callback(self, state: str, code: str | None, error: str | None) -> tuple[str, str | None]:
        """The unbound flow (GOOGLE_LEGACY_POLLING_FLOW=true only): exchanges the code here. (page, locale)."""
        now = self.clock()
        with self.db.transaction() as conn:
            row = conn.execute(
                "SELECT * FROM identity.oauth_flows WHERE state_digest = %s FOR UPDATE",
                (tokens.digest(self._key(), "oauth-state", state),),
            ).fetchone()
            if row is None or row["delivery"] != LEGACY:
                return "expired", None
            if row["status"] in ("verified", "completed"):
                return "done", row["locale"]
            if row["status"] != "started":
                return row["status"], row["locale"]  # cancelled / failed
            if row["expires_at"] <= now:
                return "expired", row["locale"]
            if error or not code:
                status, failure = ("cancelled", "cancelled") if error == "access_denied" else ("failed", "provider_error")
                conn.execute("UPDATE identity.oauth_flows SET status = %s, failure = %s, provider_verifier = '', updated_at = %s WHERE id = %s",
                             (status, failure, now, row["id"]))
                return status, row["locale"]
            # Single use: the provider verifier is consumed before talking to Google.
            conn.execute("UPDATE identity.oauth_flows SET provider_verifier = '', updated_at = %s WHERE id = %s", (now, row["id"]))
            verifier, nonce, flow_id, locale = row["provider_verifier"], row["nonce"], row["id"], row["locale"]
        if not verifier:
            return "failed", locale
        try:
            identity = self._require_client().exchange(code, verifier, nonce)
        except (ProviderError, ApiError) as failure:
            reason = failure.reason if isinstance(failure, ProviderError) else failure.code
            log.warning("google_callback_failed reason=%s", reason)
            with self.db.transaction() as conn:
                conn.execute("UPDATE identity.oauth_flows SET status = 'failed', failure = %s, updated_at = %s WHERE id = %s AND status = 'started'",
                             (reason, self.clock(), flow_id))
            return "failed", locale
        with self.db.transaction() as conn:
            outcome, failure_reason, account_email = self._outcome(conn, identity)
            conn.execute(
                "UPDATE identity.oauth_flows SET status = 'verified', outcome = %s, failure = %s, provider_uid = %s, email = %s, updated_at = %s "
                "WHERE id = %s AND status = 'started'",
                (outcome, failure_reason, identity.uid, account_email, self.clock(), flow_id),
            )
        return "done", locale

    def _outcome(self, conn, identity: GoogleIdentity, *, reauthentication: bool = False) -> tuple[str, str | None, str]:  # noqa: ANN001
        """(outcome, failure, email of the BillieWeather account the app should sign in to)."""
        linked = accounts.find_by_google_uid(conn, identity.uid)
        if linked:
            blocker = self._sign_in_blocker(linked)
            return (*(blocker or ("already_linked", None)), linked["email"])
        if reauthentication:
            return "unavailable", "account_unavailable", identity.email
        existing = accounts.find_by_email(conn, identity.email)
        if existing is None:
            # Private beta: say so now, not after the app has asked for a nickname and region (complete() refuses too).
            if not self.settings.registration_enabled:
                return "unavailable", "registration_closed", identity.email
            return "new_account", None, identity.email
        return (*(self._link_blocker(existing) or ("link_required", None)), identity.email)

    @staticmethod
    def _link_blocker(user: dict) -> tuple[str, str] | None:
        if user["platform_agent_of_id"] is not None:
            return "unavailable", "account_unavailable"
        if user["locked"] or user["failed_attempts"] >= accounts.MAXIMUM_ATTEMPTS:
            return "unavailable", "locked"
        if user["google_uid"]:
            return "unavailable", "google_other_account"
        return None

    @staticmethod
    def _sign_in_blocker(user: dict) -> tuple[str, str] | None:
        """An already linked account that may not sign in with Google (the website's verify_login_allowed!)."""
        if user["platform_agent_of_id"] is not None:
            return "unavailable", "account_unavailable"
        if user["locked"] or user["failed_attempts"] >= accounts.MAXIMUM_ATTEMPTS:
            return "unavailable", "locked"
        return None

    # -- app-side calls (need the verifier) --------------------------------------------------------

    def status(self, flow_id: str, verifier: object) -> dict:
        with self.db.transaction() as conn:
            row = self._load(conn, flow_id, verifier)
        now = self.clock()
        status = row["status"]
        if status in ("started", "verified") and row["expires_at"] <= now:
            status = "expired"
        body: dict = {"status": status, "expires_at": row["expires_at"].isoformat()}
        # A bound flow becomes `verified` only in redeem(), i.e. after the caller proved it received the code on
        # its own device. Until then there is no outcome and no address to reveal.
        if status in ("verified", "completed"):
            body.update(outcome=row["outcome"], email=row["email"])
        if row["reauth_purpose"] is not None:
            body["reauth_purpose"] = row["reauth_purpose"]
        if status == "verified" and row["outcome"] == "already_linked":
            capability = "confirmation_available" if row["reauth_purpose"] else "sign_in_available"
            body[capability] = self.signer is not None
        if row["failure"] and status in ("failed", "verified", "cancelled"):
            body["failure"] = row["failure"]
        return body

    def _ready(self, row: dict, outcome: str) -> None:
        if row["status"] != "verified" or row["expires_at"] <= self.clock():
            raise ApiError(409, "flow_not_ready", flow_status="expired" if row["status"] == "verified" else row["status"])
        if row["outcome"] != outcome:
            raise ApiError(409, "flow_not_ready", outcome=row["outcome"])

    def complete(self, flow_id: str, verifier: object, password: object, password_confirmation: object,
                 usage_region: object, nickname: object) -> dict:
        if not self.settings.registration_enabled:
            raise ApiError(403, "registration_closed")
        password_text = password if isinstance(password, str) else ""
        confirmation_text = password_confirmation if isinstance(password_confirmation, str) else ""
        # Passwordless Google sign-up: no password at all -> a random one nobody knows (as Rails GoogleSignIn
        # does with Devise.friendly_token(48)); the person signs in with Google, or resets it on the website.
        generated = not password_text and not confirmation_text
        if generated:
            password_text = secrets.token_urlsafe(36)  # 48 characters, like Devise.friendly_token(48)
        errors = {} if generated else password_errors(password_text, confirmation_text)
        nick, region, profile_errors = validate_profile(nickname, usage_region)
        errors.update(profile_errors)
        with self.db.transaction() as conn:  # verify the flow before spending a bcrypt hash or an HIBP call
            self._ready(self._load(conn, flow_id, verifier), "new_account")
        if errors:
            raise invalid(errors)
        if not generated and self.pwned.is_pwned(password_text):
            raise invalid({"password": ["pwned"]})
        encrypted = hash_password(password_text, self.settings.bcrypt_cost)
        failure: ApiError | None = None
        with self.db.transaction() as conn:
            row = self._load(conn, flow_id, verifier)
            self._ready(row, "new_account")
            now = self.clock()
            try:
                created = accounts.create_account(conn, email=row["email"], encrypted_password=encrypted, usage_region=region,
                                                  nickname=nick, locale=row["locale"], google_uid=row["provider_uid"],
                                                  password_chosen=not generated)  # a person typed it; a generated one stays "not known"
            except (accounts.EmailTaken, accounts.GoogleIdentityTaken) as error:
                code = "email_taken" if isinstance(error, accounts.EmailTaken) else "google_taken"
                conn.execute("UPDATE identity.oauth_flows SET status = 'failed', failure = %s, updated_at = %s WHERE id = %s", (code, now, row["id"]))
                failure = ApiError(409, code)
            else:
                # Google asserted email_verified for this exact address (checked in the callback).
                accounts.record_email_verified(conn, created.user_id, created.email, "google")
                conn.execute("UPDATE identity.oauth_flows SET status = 'completed', user_id = %s, updated_at = %s WHERE id = %s", (created.user_id, now, row["id"]))
        if failure:
            raise failure
        return {"status": "created", "email": created.email, "password_set": not generated,
                **self._assertion(created.user_id, row["provider_uid"], created.email, row)}

    def link(self, flow_id: str, verifier: object, password: object) -> dict:
        password_text = password if isinstance(password, str) else ""
        failure: ApiError | None = None
        with self.db.transaction() as conn:
            row = self._load(conn, flow_id, verifier)
            self._ready(row, "link_required")
            now = self.clock()
            if row["link_attempts"] >= MAX_LINK_ATTEMPTS:
                raise ApiError(429, "too_many_attempts")
            user = accounts.find_by_email(conn, row["email"], lock=True)
            blocker = ("unavailable", "account_unavailable") if user is None else self._link_blocker(user)
            if blocker:
                conn.execute("UPDATE identity.oauth_flows SET status = 'failed', failure = %s, updated_at = %s WHERE id = %s", (blocker[1], now, row["id"]))
                failure = ApiError(409, blocker[1])
            elif not password_text or not verify_password(password_text, user["encrypted_password"]):
                attempts = row["link_attempts"] + 1
                total = accounts.record_failed_password(conn, user["id"])
                exhausted = attempts >= MAX_LINK_ATTEMPTS or total >= accounts.MAXIMUM_ATTEMPTS
                conn.execute("UPDATE identity.oauth_flows SET link_attempts = %s, status = %s, failure = %s, updated_at = %s WHERE id = %s",
                             (attempts, "failed" if exhausted else "verified", "too_many_attempts" if exhausted else None, now, row["id"]))
                failure = ApiError(429, "too_many_attempts") if exhausted else ApiError(422, "invalid_password", attempts_remaining=MAX_LINK_ATTEMPTS - attempts)
            elif not accounts.link_google(conn, user["id"], row["provider_uid"]):
                conn.execute("UPDATE identity.oauth_flows SET status = 'failed', failure = 'google_other_account', updated_at = %s WHERE id = %s", (now, row["id"]))
                failure = ApiError(409, "google_other_account")
            else:
                # Password (account) + Google email_verified for the same address (mailbox): an
                # account created unverified during the testing bypass becomes verified only here.
                accounts.record_email_verified(conn, user["id"], row["email"], "google")
                # The person just typed this account's password correctly (docs/architecture/account-reauthentication.md).
                accounts.mark_password_chosen(conn, user["id"])
                conn.execute("UPDATE identity.oauth_flows SET status = 'completed', user_id = %s, updated_at = %s WHERE id = %s", (user["id"], now, row["id"]))
        if failure:
            raise failure
        return {"status": "linked", "email": row["email"], **self._assertion(user["id"], row["provider_uid"], row["email"], row)}

    def assertion(self, flow_id: str, verifier: object) -> dict:
        """Sign-in assertion for an identity that was already linked to an account. Once per flow."""
        if self.signer is None:
            raise ApiError(503, "sign_in_unavailable")
        failure: ApiError | None = None
        with self.db.transaction() as conn:
            row = self._load(conn, flow_id, verifier)
            if row["status"] == "completed":
                raise ApiError(409, "assertion_used")
            self._ready(row, "already_linked")
            now = self.clock()
            user = accounts.find_by_google_uid(conn, row["provider_uid"], lock=True)
            blocker = ("unavailable", "account_unavailable") if user is None else self._sign_in_blocker(user)
            if blocker:
                conn.execute("UPDATE identity.oauth_flows SET status = 'failed', failure = %s, updated_at = %s WHERE id = %s", (blocker[1], now, row["id"]))
                failure = ApiError(409, blocker[1])
            else:
                conn.execute("UPDATE identity.oauth_flows SET status = 'completed', user_id = %s, email = %s, updated_at = %s WHERE id = %s",
                             (user["id"], user["email"], now, row["id"]))
        if failure:
            raise failure
        response = {"status": "signed_in", "email": user["email"], **self._assertion(user["id"], row["provider_uid"], user["email"], row)}
        if row["reauth_purpose"] is not None:
            response.update(status="confirmed", reauth_purpose=row["reauth_purpose"])
        return response

    def cancel(self, flow_id: str, verifier: object) -> None:
        with self.db.transaction() as conn:
            row = self._load(conn, flow_id, verifier)
            if row["status"] in ("started", "verified"):
                conn.execute("UPDATE identity.oauth_flows SET status = 'cancelled', failure = 'cancelled', provider_verifier = '', updated_at = %s WHERE id = %s",
                             (self.clock(), row["id"]))


def row_email(db: Database, flow_id: object) -> str | None:
    with db.transaction() as conn:
        row = conn.execute("SELECT email FROM identity.oauth_flows WHERE id = %s", (flow_id,)).fetchone()
    return row["email"] if row else None


# --- the page shown in the system browser after Google ---------------------------------------

_PAGES = {
    "en": {"account": "BillieWeather account: {email}",
           "handoff": ("Return to BillieWeather", "Tap the button below to finish in the BillieWeather app on this device."),
           "foreign": ("This sign-in was not started here", "Nothing was signed in or created. Start again from BillieWeather in this browser. If someone sent you this link, do not continue."), 
           "done": ("You're verified", "Return to the BillieWeather app to finish. You can close this tab."),
           "cancelled": ("Google sign-up cancelled", "Nothing was created. Return to BillieWeather to try again."),
           "failed": ("Google sign-up didn't work", "Return to BillieWeather and try again, or sign up with email."),
           "expired": ("This link has expired", "Start again from the BillieWeather app."), "open": "Open BillieWeather"},
    "zh-CN": {"account": "BillieWeather 账户：{email}",
              "handoff": ("返回 BillieWeather", "点击下方按钮，在此设备上的 BillieWeather 应用中完成。"),
              "foreign": ("此登录不是在这里发起的", "没有登录或创建任何内容。请在此浏览器中从 BillieWeather 重新开始。如果这个链接是别人发给你的，请不要继续。"), 
              "done": ("验证完成", "请返回 BillieWeather 应用完成注册。你可以关闭此页面。"),
              "cancelled": ("已取消 Google 注册", "没有创建任何内容。返回 BillieWeather 重试。"),
              "failed": ("Google 注册未成功", "请返回 BillieWeather 重试，或使用邮箱注册。"),
              "expired": ("此链接已过期", "请在 BillieWeather 应用中重新开始。"), "open": "打开 BillieWeather"},
    "zh-TW": {"account": "BillieWeather 帳戶：{email}",
              "handoff": ("返回 BillieWeather", "點選下方按鈕，在此裝置上的 BillieWeather 應用程式中完成。"),
              "foreign": ("此登入不是在這裡發起的", "沒有登入或建立任何內容。請在此瀏覽器中從 BillieWeather 重新開始。如果這個連結是別人傳給你的，請不要繼續。"), 
              "done": ("驗證完成", "請返回 BillieWeather 應用程式完成註冊。你可以關閉此頁面。"),
              "cancelled": ("已取消 Google 註冊", "沒有建立任何內容。返回 BillieWeather 重試。"),
              "failed": ("Google 註冊未成功", "請返回 BillieWeather 重試，或使用電子信箱註冊。"),
              "expired": ("此連結已過期", "請在 BillieWeather 應用程式中重新開始。"), "open": "開啟 BillieWeather"},
    "ja": {"account": "BillieWeather アカウント: {email}",
           "handoff": ("BillieWeather に戻る", "下のボタンをタップして、このデバイスの BillieWeather アプリで完了してください。"),
           "foreign": ("このサインインはここで開始されたものではありません", "サインインも作成も行われていません。このブラウザで BillieWeather からやり直してください。このリンクを誰かから受け取った場合は、続行しないでください。"), 
           "done": ("確認が完了しました", "BillieWeather アプリに戻って完了してください。このタブは閉じてかまいません。"),
           "cancelled": ("Google での登録をキャンセルしました", "何も作成されていません。BillieWeather に戻ってやり直してください。"),
           "failed": ("Google での登録に失敗しました", "BillieWeather に戻ってやり直すか、メールで登録してください。"),
           "expired": ("このリンクは期限切れです", "BillieWeather アプリからもう一度始めてください。"), "open": "BillieWeather を開く"},
    "ko": {"account": "BillieWeather 계정: {email}",
           "handoff": ("BillieWeather로 돌아가기", "아래 버튼을 눌러 이 기기의 BillieWeather 앱에서 완료하세요."),
           "foreign": ("이 로그인은 여기에서 시작되지 않았습니다", "로그인되거나 만들어진 것은 없습니다. 이 브라우저에서 BillieWeather로 다시 시작하세요. 누군가 이 링크를 보냈다면 계속하지 마세요."), 
           "done": ("인증되었습니다", "BillieWeather 앱으로 돌아가 완료하세요. 이 탭은 닫아도 됩니다."),
           "cancelled": ("Google 가입이 취소되었습니다", "아무것도 만들어지지 않았습니다. BillieWeather로 돌아가 다시 시도하세요."),
           "failed": ("Google 가입에 실패했습니다", "BillieWeather로 돌아가 다시 시도하거나 이메일로 가입하세요."),
           "expired": ("링크가 만료되었습니다", "BillieWeather 앱에서 다시 시작하세요."), "open": "BillieWeather 열기"},
    "es": {"account": "Cuenta de BillieWeather: {email}",
           "handoff": ("Volver a BillieWeather", "Toca el botón de abajo para terminar en la aplicación BillieWeather de este dispositivo."),
           "foreign": ("Este inicio de sesión no se empezó aquí", "No se inició sesión ni se creó nada. Empieza de nuevo desde BillieWeather en este navegador. Si alguien te envió este enlace, no continúes."), 
           "done": ("Verificación completada", "Vuelve a la aplicación BillieWeather para terminar. Puedes cerrar esta pestaña."),
           "cancelled": ("Registro con Google cancelado", "No se creó nada. Vuelve a BillieWeather para intentarlo de nuevo."),
           "failed": ("El registro con Google no funcionó", "Vuelve a BillieWeather e inténtalo de nuevo, o regístrate con tu correo."),
           "expired": ("Este enlace ha caducado", "Empieza de nuevo desde la aplicación BillieWeather."), "open": "Abrir BillieWeather"},
}


def callback_page(page: str, locale: str | None, email: str | None = None, link: str | None = None) -> str:
    """`email` names the BillieWeather account on a `done` page; `link` is where the button goes (the app)."""
    copy = _PAGES.get(locale or "en", _PAGES["en"])
    title, body = copy.get(page, copy["failed"])
    lang = json.dumps(locale or "en")[1:-1]
    account = f"<p><strong>{html.escape(copy['account'].format(email=email))}</strong></p>" if email and page == "done" else ""
    return f"""<!doctype html><html lang="{html.escape(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(title)} · BillieWeather</title><style>body{{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f5f1;color:#1d1d1b;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;box-sizing:border-box}}main{{max-width:420px;background:#fff;border-radius:16px;padding:32px;box-shadow:0 1px 3px rgba(0,0,0,.08)}}h1{{font-size:1.4rem;margin:0 0 12px}}p{{color:#5c5c57;line-height:1.5}}strong{{color:#1d1d1b;word-break:break-all}}a{{display:inline-block;margin-top:12px;background:#1d1d1b;color:#fff;border-radius:999px;padding:10px 18px;text-decoration:none}}</style></head>
<body><main><h1>{html.escape(title)}</h1><p>{html.escape(body)}</p>{account}<a href="{html.escape(link or 'billieweather://open', quote=True)}">{html.escape(copy["open"])}</a></main></body></html>"""
