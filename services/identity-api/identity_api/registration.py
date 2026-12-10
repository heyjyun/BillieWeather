"""Email/password registration: the registering client must itself prove control of the mailbox.

Lifecycle (docs/architecture/email-verification.md):
  1. register    -> a pending registration (identity schema). The client receives a registration secret; the
                    address receives one email carrying a single-use link and an 8-digit code (the code is
                    derived from the link token: one proof in two forms). No Rails user exists yet.
  2. verify      -> the token from the link (POST only; the website reads it from the URL fragment).
                    - Sent together with the registration id and secret (the browser that started this
                      registration): the row moves pending -> verified.
                    - Sent alone, or with another registration's secret (any other browser or device): NOTHING
                      changes. The answer says which device started this registration and when, lists the other
                      open registrations for the address, and carries the code to type into the device that
                      started it.
  3. verify-code -> the registering client (secret) submits the code a person read in the email or on the link
                    page: pending -> verified. Five wrong codes end the registration.
  4. status      -> the registering client polls; once `verified` it enables its own "Sign Up" action.
  5. complete    -> the registering client's explicit "Sign Up". Requires `verified` WITH a recorded proof
                    (verified_by). In one transaction creates users + teams + memberships exactly as the
                    website's sign-up does, moves the row verified -> confirmed and erases the password hash.
                    The client then signs in through Rails with the password it still holds in memory.
  6. resend      -> a new link and code (60 s apart, capped); only the newest work. Stops once verified.
     cancel      -> "Change email": the registration ends, before or after it was verified.

Development default (see config.py): for eligible addresses, register creates the account immediately
(201, no email, no pending registration) and records its address as `unverified`.

Security properties:
- Ownership of a registration and ownership of a mailbox are two different proofs, and `verified` needs both
  in ONE request: the registration secret (only the client that registered has it) and the link token or its
  code (only the mailbox has them). Following a link from an email therefore never advances a registration
  that some other client started: a third party who registers someone else's address can verify it only if the
  mailbox owner reads the code out to them, and the link page and the email say which device started it and
  that the code must not be shared. (Before 2026-12-10 the link alone verified the row, and the third party's
  client could then create the account with its own password: NIGHTLY_REVIEW F3.)
- A registration that is not yet verified never affects another one: only a verified registration supersedes
  the other open attempts for its address.
- Rows verified under the old rule (verified_by IS NULL) count as pending everywhere.
- The link token has 256 bits of entropy and is stored only as an HMAC digest; the code is stored only as an
  HMAC digest, is useless without the registration secret, and allows five wrong tries per registration.
- Following the link with GET changes nothing; opening it without the registration secret changes nothing.
- Responses are identical whether or not the address already has an account (the existing owner receives a
  notice email with no link and no code, and every code typed for such a registration is "wrong" in exactly the
  way a wrong code for a new address is), so sign-up cannot be used to discover accounts.
- The password hash is erased once the registration ends (completed, failed or expired); no secret, token,
  code or password is logged.
"""
from __future__ import annotations

import logging
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from . import accounts, devices, mailer, tokens
from .db import Database
from .errors import ApiError, invalid
from .passwords import PwnedChecker, hash_password
from .validation import email_errors, normalize_email, normalize_locale, password_errors, validate_signup_profile

log = logging.getLogger("identity_api")

LINK_TTL = timedelta(hours=24)
RESEND_INTERVAL = timedelta(seconds=60)
MAX_SENDS = 5
MAX_PENDING_PER_EMAIL_PER_HOUR = 5
MAX_CODE_ATTEMPTS = 5
MAX_OTHERS_SHOWN = 10
# What /v1/config and register answer: the emailed link AND the typed code exist (clients that only know
# "link" must not offer email sign-up: they have nowhere to type the code).
VERIFICATION = "link_code"


def utcnow() -> datetime:
    return datetime.now(UTC)


def purge_registrations(db: Database, now: datetime) -> int:
    """Apply expiry rules and erase records attached to a deleted Rails account."""
    with db.transaction() as conn:
        conn.execute("UPDATE identity.pending_registrations SET encrypted_password = '' WHERE expires_at <= %s AND encrypted_password <> ''", (now,))
        deleted = conn.execute(
            "DELETE FROM identity.pending_registrations AS registration "
            "WHERE expires_at <= %s OR (user_id IS NOT NULL AND NOT EXISTS "
            "(SELECT 1 FROM public.users WHERE id = registration.user_id))",
            (now - timedelta(days=7),),
        ).rowcount
        deleted += conn.execute(
            "DELETE FROM identity.oauth_flows AS flow "
            "WHERE expires_at <= %s OR (user_id IS NOT NULL AND NOT EXISTS "
            "(SELECT 1 FROM public.users WHERE id = flow.user_id))",
            (now - timedelta(days=1),),
        ).rowcount
        deleted += conn.execute(
            "DELETE FROM identity.email_verifications AS verification "
            "WHERE NOT EXISTS (SELECT 1 FROM public.users WHERE id = verification.user_id)"
        ).rowcount
    return deleted


@dataclass
class RegistrationInput:
    email: object
    password: object
    password_confirmation: object
    usage_region: object
    nickname: object = None
    locale: object = None
    accepted_policy_version: str | None = None
    # devices.label(): "<app>/<os>" from a fixed vocabulary; set by the HTTP layer, never by the request body.
    client_label: str | None = None


class RegistrationService:
    def __init__(self, db: Database, settings, mail: mailer.Mailer, pwned: PwnedChecker, clock=utcnow):  # noqa: ANN001
        self.db = db
        self.settings = settings
        self.mail = mail
        self.pwned = pwned
        self.clock = clock

    # -- helpers -----------------------------------------------------------------------------

    def _key(self) -> bytes:
        return self.settings.hmac_key

    def _link_digest(self, token: str) -> str:
        return tokens.digest(self._key(), "signup-link", token)

    def _load(self, conn, registration_id: str, secret: object) -> dict:  # noqa: ANN001
        try:
            uuid.UUID(str(registration_id))
        except ValueError:
            raise ApiError(404, "not_found") from None
        row = conn.execute("SELECT * FROM identity.pending_registrations WHERE id = %s FOR UPDATE", (registration_id,)).fetchone()
        if row is None or not isinstance(secret, str) or not tokens.matches(row["secret_digest"], self._key(), "signup-secret", secret):
            raise ApiError(404, "not_found")
        return row

    def _code(self, token: str) -> str:
        return tokens.derive_code(self._key(), "signup-code-derive", token)

    def _code_digest(self, code: str) -> str:
        return tokens.digest(self._key(), "signup-code", code)

    def _unmatchable(self) -> str:
        """A code digest nothing can match (an address that already has an account gets no code at all)."""
        return tokens.digest(self._key(), "signup-code", tokens.new_secret())

    @staticmethod
    def _open(row: dict) -> bool:
        """Still waiting for the registering client's proof. A row verified before verified_by existed was
        verified by a link click alone, which proves nothing about the client holding its secret."""
        return row["status"] == "pending" or (row["status"] == "verified" and row["verified_by"] is None)

    @staticmethod
    def _proven(row: dict) -> bool:
        return row["status"] == "verified" and row["verified_by"] is not None

    def _load_locked(self, conn, registration_id: str, secret: object) -> dict:  # noqa: ANN001
        """_load, with the address lock taken first: the order register, verify and every step that ends or
        supersedes registrations of one address use, so they can never wait on each other in a cycle. An address
        never changes, so the unlocked read only picks the lock."""
        try:
            uuid.UUID(str(registration_id))
        except ValueError:
            raise ApiError(404, "not_found") from None
        found = conn.execute("SELECT email FROM identity.pending_registrations WHERE id = %s", (registration_id,)).fetchone()
        if found is None:
            raise ApiError(404, "not_found")
        conn.execute("SELECT pg_advisory_xact_lock(hashtext('identity-signup:' || %s))", (found["email"],))
        return self._load(conn, registration_id, secret)

    def _message(self, row: dict, token: str | None) -> mailer.Message:
        if row["existing_account"] or token is None:
            return mailer.existing_account_message(row["email"], row["locale"])
        return mailer.verification_message(row["email"], f"{self.settings.verification_url}#token={token}",
                                           int(LINK_TTL.total_seconds() // 3600), row["locale"],
                                           code=self._code(token), device=row["client_label"], started_at=row["created_at"])

    def _deliver(self, row: dict, token: str | None) -> None:
        try:
            self.mail.send(self._message(row, token))
        except mailer.MailRejected:
            raise ApiError(422, "mail_rejected") from None
        except mailer.MailError:
            raise ApiError(503, "mail_unavailable") from None

    def _new_link(self, existing: bool) -> tuple[str | None, str | None, str]:
        """(token for the email, link digest to store, code digest to store). An existing address gets no
        link and no code at all."""
        if existing:
            return None, None, self._unmatchable()
        token = tokens.new_secret()
        return token, self._link_digest(token), self._code_digest(self._code(token))

    def _mark_verified(self, conn, row: dict, method: str, now: datetime) -> None:  # noqa: ANN001
        """The registering client proved the mailbox. Call with the address lock held."""
        conn.execute(
            "UPDATE identity.pending_registrations SET status = 'verified', verified_by = %s, verified_at = %s, updated_at = %s WHERE id = %s",
            (method, now, now, row["id"]),
        )
        # The other open attempts for the address can never complete now; end them cleanly. Only a PROVEN
        # registration does this, so a registration somebody else started can never end the owner's own.
        conn.execute(
            "UPDATE identity.pending_registrations SET status = 'superseded', encrypted_password = '', updated_at = %s "
            "WHERE email = %s AND id <> %s AND (status = 'pending' OR (status = 'verified' AND verified_by IS NULL))",
            (now, row["email"], row["id"]),
        )

    @staticmethod
    def _pending_view(row: dict, now: datetime) -> dict:
        return {
            "resend_available_at": (row["last_sent_at"] + RESEND_INTERVAL).isoformat(),
            "resends_remaining": max(0, MAX_SENDS - row["send_count"]),
            "expires_at": row["expires_at"].isoformat(),
            "code_attempts_remaining": max(0, MAX_CODE_ATTEMPTS - row["code_attempts"]),
        }

    # -- 1. register -------------------------------------------------------------------------

    def validate(self, data: RegistrationInput) -> tuple[str, str, str | None, str, str | None]:
        email = normalize_email(data.email)
        password = data.password if isinstance(data.password, str) else ""
        # Sign-up no longer asks for the password twice; an older client that still sends it is checked.
        confirmation = data.password_confirmation if isinstance(data.password_confirmation, str) else None
        errors: dict[str, list[str]] = {}
        if problems := email_errors(email):
            errors["email"] = problems
        errors.update(password_errors(password, confirmation))
        nickname, region, profile_errors = validate_signup_profile(data.nickname, data.usage_region)
        errors.update(profile_errors)
        if errors:
            raise invalid(errors)
        return email, password, nickname, region, normalize_locale(data.locale)

    def register(self, data: RegistrationInput) -> dict:
        if not self.settings.registration_enabled:
            raise ApiError(403, "registration_closed")
        email, password, nickname, region, locale = self.validate(data)
        if self.pwned.is_pwned(password):
            raise invalid({"password": ["pwned"]})
        # Hash before looking at the database: the work is the same whether or not the address is taken.
        encrypted = hash_password(password, self.settings.bcrypt_cost)
        if self.settings.skips_email_verification(email):
            return self._create_unverified(email, encrypted, nickname, region, locale)
        now = self.clock()
        registration_id = str(uuid.uuid4())
        secret = tokens.new_secret()
        with self.db.transaction() as conn:
            conn.execute("SELECT pg_advisory_xact_lock(hashtext('identity-signup:' || %s))", (email,))
            recent = conn.execute(
                "SELECT count(*) AS n FROM identity.pending_registrations WHERE email = %s AND created_at > %s",
                (email, now - timedelta(hours=1)),
            ).fetchone()["n"]
            if recent >= MAX_PENDING_PER_EMAIL_PER_HOUR:
                raise ApiError(429, "rate_limited", retry_after=3600)
            existing = accounts.email_exists(conn, email)
            token, link_digest, code_digest = self._new_link(existing)
            row = conn.execute(
                "INSERT INTO identity.pending_registrations (id, email, encrypted_password, nickname, usage_region, locale, existing_account, "
                "secret_digest, code_digest, code_expires_at, last_sent_at, expires_at, created_at, updated_at, accepted_policy_version, link_digest, "
                "client_label) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *",
                (registration_id, email, "" if existing else encrypted, nickname, region, locale, existing,
                 tokens.digest(self._key(), "signup-secret", secret), code_digest,
                 now + LINK_TTL, now, now + LINK_TTL, now, now, data.accepted_policy_version, link_digest,
                 data.client_label),
            ).fetchone()
        try:
            self._deliver(row, token)
        except ApiError:
            with self.db.transaction() as conn:
                conn.execute("UPDATE identity.pending_registrations SET status = 'failed', encrypted_password = '', link_digest = NULL, "
                             "updated_at = %s WHERE id = %s", (now, registration_id))
            raise
        return {"registration_id": registration_id, "registration_secret": secret, "email": email, "verification": VERIFICATION,
                **self._pending_view(row, now)}

    def _create_unverified(self, email: str, encrypted: str, nickname: str | None, region: str, locale: str | None) -> dict:
        """Development signup without verification: the account is created
        now, in the same transaction as the record saying its address is NOT verified. No email is
        sent and no pending registration is left behind. A taken address is reported (409): this
        mode is limited to development or allowlisted test addresses, where enumeration-safe
        responses matter less than telling the tester what happened."""
        now = self.clock()
        with self.db.transaction() as conn:
            conn.execute("SELECT pg_advisory_xact_lock(hashtext('identity-signup:' || %s))", (email,))
            try:
                created = accounts.create_account(conn, email=email, encrypted_password=encrypted, usage_region=region,
                                                  nickname=nickname, locale=locale, password_chosen=True)
            except accounts.EmailTaken:
                raise ApiError(409, "email_taken") from None
            accounts.record_email_unverified(conn, created.user_id, email)
            # An older pending sign-up for this address can never complete now; end it cleanly.
            conn.execute(
                "UPDATE identity.pending_registrations SET status = 'superseded', encrypted_password = '', updated_at = %s "
                "WHERE email = %s AND status IN ('pending', 'verified')",
                (now, email),
            )
        log.warning("signup_unverified_email user_id=%s", created.user_id)
        return {"status": "created", "email": email, "nickname": nickname, "email_verified": False}

    # -- 2. verify (the emailed link) ------------------------------------------------------------

    def verify(self, token: object, registration_id: object = None, secret: object = None) -> dict:
        """The emailed link. With the id and secret of the SAME registration (the browser that started it), the
        registration becomes verified. Otherwise nothing changes and the answer is `code_required`: where this
        registration was started, and the code to type there."""
        if not tokens.valid_link_token(token):
            raise ApiError(404, "invalid_link")
        digest = self._link_digest(token)
        now = self.clock()
        with self.db.transaction() as conn:
            # Lock the address before the row, like register/complete: verifying supersedes the other open rows
            # of the address, so two links for one address used at once would otherwise each lock their own row
            # and then wait for the other's (a deadlock). An address never changes, so the unlocked read only
            # picks the lock; everything is re-checked under it.
            found = conn.execute("SELECT email FROM identity.pending_registrations WHERE link_digest = %s", (digest,)).fetchone()
            if found is None:
                raise ApiError(404, "invalid_link")
            conn.execute("SELECT pg_advisory_xact_lock(hashtext('identity-signup:' || %s))", (found["email"],))
            row = conn.execute("SELECT * FROM identity.pending_registrations WHERE link_digest = %s FOR UPDATE", (digest,)).fetchone()
            if row is None:  # replaced by a resend in the meantime
                raise ApiError(404, "invalid_link")
            if row["status"] == "confirmed" or self._proven(row):
                raise ApiError(409, "link_used", email=row["email"])
            if not self._open(row):
                raise ApiError(410, "link_replaced")
            if row["expires_at"] <= now:
                raise ApiError(410, "link_expired")
            if row["accepted_policy_version"] and row["accepted_policy_version"] != self.settings.billie_web_policy_version:
                raise ApiError(410, "link_expired")
            same_client = (isinstance(registration_id, str) and registration_id == str(row["id"]) and isinstance(secret, str)
                           and tokens.matches(row["secret_digest"], self._key(), "signup-secret", secret))
            if same_client:
                self._mark_verified(conn, row, "link", now)
            else:
                code = self._code(token)
                # A link emailed before codes existed has a digest nothing matches: make its code usable.
                if row["code_digest"] != self._code_digest(code):
                    conn.execute("UPDATE identity.pending_registrations SET code_digest = %s, updated_at = %s WHERE id = %s",
                                 (self._code_digest(code), now, row["id"]))
                others = conn.execute(
                    "SELECT client_label, created_at FROM identity.pending_registrations WHERE email = %s AND id <> %s AND expires_at > %s "
                    "AND (status = 'pending' OR (status = 'verified' AND verified_by IS NULL)) ORDER BY created_at DESC LIMIT %s",
                    (row["email"], row["id"], now, MAX_OTHERS_SHOWN),
                ).fetchall()
        if same_client:
            log.info("signup_verified registration_id=%s by=link", row["id"])
            return {"status": "verified", "email": row["email"]}
        log.info("signup_link_opened_elsewhere registration_id=%s", row["id"])
        return {"status": "code_required", "email": row["email"], "code": code,
                "started": {"device": devices.parse(row["client_label"]), "at": row["created_at"].astimezone(UTC).isoformat()},
                "others": [{"device": devices.parse(other["client_label"]), "at": other["created_at"].astimezone(UTC).isoformat()}
                           for other in others],
                "expires_at": row["expires_at"].isoformat()}

    # -- 3. verify-code (typed into the registering client) --------------------------------------

    def verify_code(self, registration_id: str, secret: object, code: object) -> dict:
        """The registering client submits the code from the email or the link page. Wrong codes are counted
        for the whole registration; the fifth ends it. An address that already has an account behaves exactly
        like a new one whose code is always wrong."""
        # Digits typed on a non-Latin keyboard (Arabic-Indic, full-width, ...) are read as the digits they are;
        # anything else that is not 0-9 is refused before an attempt is counted.
        code_text = "".join(str(unicodedata.decimal(ch)) if ch.isdecimal() else ch for ch in tokens.normalize_code(code))
        if not (code_text.isascii() and code_text.isdigit()) or len(code_text) != tokens.CODE_DIGITS:
            raise invalid({"code": ["invalid"]})
        now = self.clock()
        failure: ApiError | None = None
        with self.db.transaction() as conn:
            row = self._load_locked(conn, registration_id, secret)
            if row["status"] == "confirmed" or self._proven(row):
                return {"status": "completed" if row["status"] == "confirmed" else "verified", "email": row["email"]}
            if not self._open(row) or row["expires_at"] <= now:
                raise ApiError(410, "registration_expired")
            if row["accepted_policy_version"] and row["accepted_policy_version"] != self.settings.billie_web_policy_version:
                raise ApiError(410, "registration_expired")
            # Compared in every case, so an address that already has an account costs the same work as a new one.
            matched = tokens.matches(row["code_digest"], self._key(), "signup-code", code_text)
            if row["existing_account"] or not matched:
                attempts = row["code_attempts"] + 1
                exhausted = attempts >= MAX_CODE_ATTEMPTS
                conn.execute(
                    "UPDATE identity.pending_registrations SET code_attempts = %s, status = CASE WHEN %s THEN 'failed' ELSE status END, "
                    "encrypted_password = CASE WHEN %s THEN '' ELSE encrypted_password END, updated_at = %s WHERE id = %s",
                    (attempts, exhausted, exhausted, now, row["id"]),
                )
                failure = (ApiError(429, "too_many_attempts") if exhausted
                           else ApiError(422, "invalid_code", attempts_remaining=MAX_CODE_ATTEMPTS - attempts))
            else:
                self._mark_verified(conn, row, "code", now)
        if failure:  # raised after commit, so the attempt is counted
            raise failure
        log.info("signup_verified registration_id=%s by=code", row["id"])
        return {"status": "verified", "email": row["email"]}

    # -- 4. status (polled by the registering client) --------------------------------------------

    def status(self, registration_id: str, secret: object) -> dict:
        now = self.clock()
        with self.db.transaction() as conn:
            row = self._load(conn, registration_id, secret)
        if row["status"] == "confirmed":
            return {"status": "completed", "email": row["email"]}
        if self._proven(row):
            return {"status": "verified", "email": row["email"]}
        if not self._open(row) or row["expires_at"] <= now:
            return {"status": "expired", "email": row["email"]}
        # An address that already has an account stays "pending" exactly like a new one (no enumeration).
        return {"status": "pending", "email": row["email"], **self._pending_view(row, now)}

    # -- 5. complete (the registering client's own explicit "Sign Up" click) --------------------

    def complete(self, registration_id: str, secret: object) -> dict:
        """Creates the account. Only the client holding the registration secret can call this, and only
        after that same client proved the mailbox (verified_by) — never automatically, and never from the
        link page itself."""
        # Closing registration also stops sign-ups that were already verified before it closed.
        if not self.settings.registration_enabled:
            raise ApiError(403, "registration_closed")
        now = self.clock()
        failure: ApiError | None = None
        result: dict | None = None
        created = None
        with self.db.transaction() as conn:
            # Serialized with register/_create_unverified/verify/another complete() for this address.
            row = self._load_locked(conn, registration_id, secret)
            if row["status"] == "confirmed":
                raise ApiError(409, "already_completed", email=row["email"])
            if self._open(row) and row["expires_at"] > now:
                raise ApiError(409, "not_verified")
            if not self._proven(row) or row["expires_at"] <= now:
                raise ApiError(410, "registration_expired")
            if row["accepted_policy_version"] and row["accepted_policy_version"] != self.settings.billie_web_policy_version:
                # The policies changed after the link was used: never record acceptance of a superseded
                # version. The registration ends (its password hash is erased) and must be started again.
                conn.execute("UPDATE identity.pending_registrations SET status = 'failed', encrypted_password = '', updated_at = %s WHERE id = %s",
                             (now, row["id"]))
                failure = ApiError(410, "registration_expired")
            else:
                try:
                    created = accounts.create_account(
                        conn, email=row["email"], encrypted_password=row["encrypted_password"], usage_region=row["usage_region"],
                        nickname=row["nickname"], locale=row["locale"], password_chosen=True,
                    )
                except accounts.EmailTaken:
                    conn.execute("UPDATE identity.pending_registrations SET status = 'failed', encrypted_password = '', updated_at = %s WHERE id = %s",
                                 (now, row["id"]))
                    failure = ApiError(409, "email_taken", email=row["email"])
                else:
                    accounts.record_email_verified(conn, created.user_id, created.email, "email_code")
                    if row["accepted_policy_version"]:
                        conn.execute(
                            "UPDATE identity.email_verifications SET accepted_policy_version = %s, policy_accepted_at = %s "
                            "WHERE user_id = %s", (row["accepted_policy_version"], row["created_at"], created.user_id),
                        )
                    conn.execute(
                        "UPDATE identity.pending_registrations SET status = 'confirmed', confirmed_at = %s, user_id = %s, encrypted_password = '', "
                        "updated_at = %s WHERE id = %s",
                        (now, created.user_id, now, row["id"]),
                    )
                    conn.execute(
                        "UPDATE identity.pending_registrations SET status = 'superseded', encrypted_password = '', updated_at = %s "
                        "WHERE email = %s AND status IN ('pending', 'verified') AND id <> %s",
                        (now, row["email"], row["id"]),
                    )
                    result = {"status": "completed", "email": created.email}
        if failure:  # raised after commit, so the failed state is saved
            raise failure
        assert result is not None and created is not None
        log.info("signup_completed user_id=%s", created.user_id)
        return result

    # -- 6. resend / cancel ---------------------------------------------------------------------

    def resend(self, registration_id: str, secret: object) -> dict:
        now = self.clock()
        with self.db.transaction() as conn:
            row = self._load(conn, registration_id, secret)
            if row["status"] == "confirmed" or self._proven(row):
                raise ApiError(409, "already_confirmed")
            if not self._open(row) or row["expires_at"] <= now:
                raise ApiError(410, "registration_expired")
            if row["send_count"] >= MAX_SENDS:
                raise ApiError(429, "resend_limit")
            available = row["last_sent_at"] + RESEND_INTERVAL
            if available > now:
                raise ApiError(429, "resend_too_soon", retry_after=max(1, int((available - now).total_seconds() + 0.999)))
            token, link_digest, code_digest = self._new_link(row["existing_account"])
            # Only the newest link and code work; each email's link is valid for 24 hours from sending. Wrong
            # codes already typed stay counted: a new email is not a new set of guesses.
            row = conn.execute(
                "UPDATE identity.pending_registrations SET link_digest = %s, code_digest = %s, send_count = send_count + 1, last_sent_at = %s, "
                "expires_at = %s, code_expires_at = %s, updated_at = %s WHERE id = %s RETURNING *",
                (link_digest, code_digest, now, now + LINK_TTL, now + LINK_TTL, now, row["id"]),
            ).fetchone()
        self._deliver(row, token)
        return self._pending_view(row, now)

    def cancel(self, registration_id: str, secret: object) -> None:
        """"Change email": this registration ends and its emailed link stops working, whether or
        not the link was already used — as long as the account was not created yet."""
        now = self.clock()
        with self.db.transaction() as conn:
            row = self._load(conn, registration_id, secret)
            if row["status"] in ("pending", "verified"):
                conn.execute("UPDATE identity.pending_registrations SET status = 'superseded', encrypted_password = '', updated_at = %s "
                             "WHERE id = %s", (now, row["id"]))

    # -- maintenance -------------------------------------------------------------------------

    def purge(self) -> int:
        return purge_registrations(self.db, self.clock())
