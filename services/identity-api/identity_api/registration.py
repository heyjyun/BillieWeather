"""Email/password registration with one-click email verification.

Lifecycle (docs/architecture/email-verification.md):
  1. register -> a pending registration (identity schema). A single-use verification link is emailed
                 and the client receives a registration secret. No Rails user exists yet, so an
                 unverified address can never sign in.
  2. verify   -> the token from the link (POST only; the website reads it from the URL fragment).
                 Proves ownership of the address and nothing else: the row moves pending -> verified.
                 No Rails user exists yet. Works from any device or browser.
  3. status   -> the registering client (holding the secret) polls; once `verified` it shows a
                 checkmark and enables its own "Sign Up" action, but creates nothing by itself.
  4. complete -> only when the registering client explicitly asks to finish (its own "Sign Up"
                 click, never automatic). Requires the row to be `verified`. In one transaction,
                 creates the users + teams + memberships rows exactly as the website's sign-up
                 does, moves the row verified -> confirmed, and erases the password hash. The
                 client then signs in through the existing Rails endpoints with the password it
                 still holds in memory, so the session is rotated and issued by Rails as for any
                 sign-in; this module never touches sessions.
  5. resend   -> a new link (60 s apart, capped); only the newest link works. Stops once verified.
     cancel   -> "Change email": the pending (or already-verified) registration ends and its link
                 stops working, before or after the link was used, as long as the account was not
                 created yet.

Development default (see config.py): for eligible addresses, register creates the account immediately
(201, no email, no pending registration) and records its address as `unverified`.

Security properties:
- The link token has 256 bits of entropy, is stored only as an HMAC digest, expires after 24 hours and
  is consumed exactly once (row lock + unique digest + status transition), so a replay or a race
  between two clicks can mark the row verified at most once. Completing the account is a second,
  separately-locked step, so a race between two "Sign Up" clicks for the same address can still create
  at most one account.
- Following the link with GET changes nothing: the website page shows a button unless the same browser
  started this registration (link scanners never hold that marker and never press buttons).
- Clicking the link never signs anyone in, and never creates an account by itself: the account is
  created only by `complete`, which needs the registration secret, and that secret is held by whichever
  client started the registration. A third party who starts a sign-up for someone else's address never
  receives the link, so on their own they can neither verify the address nor create the account.
  Known open issue (pre-account takeover): if the address owner clicks a link from a registration the
  third party started, that registration becomes verified and the third party's client, which holds the
  secret, can then create the account with the third party's password. The owner is not signed in to it,
  and their own later registration supersedes the third party's only while it is not yet completed.
- Responses are identical whether or not the address already has an account (the existing owner
  receives a notice email instead of a link), so sign-up cannot be used to discover accounts.
- The password hash is erased once the registration ends (completed, failed or expired); no secret,
  token or password is logged.
"""
from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from . import accounts, mailer, tokens
from .db import Database
from .errors import ApiError, invalid
from .passwords import PwnedChecker, hash_password
from .validation import email_errors, normalize_email, normalize_locale, password_errors, validate_signup_profile

log = logging.getLogger("identity_api")

LINK_TTL = timedelta(hours=24)
RESEND_INTERVAL = timedelta(seconds=60)
MAX_SENDS = 5
MAX_PENDING_PER_EMAIL_PER_HOUR = 5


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

    def _message(self, row: dict, token: str | None) -> mailer.Message:
        if row["existing_account"] or token is None:
            return mailer.existing_account_message(row["email"], row["locale"])
        return mailer.verification_message(row["email"], f"{self.settings.verification_url}#token={token}",
                                           int(LINK_TTL.total_seconds() // 3600), row["locale"])

    def _deliver(self, row: dict, token: str | None) -> None:
        try:
            self.mail.send(self._message(row, token))
        except mailer.MailRejected:
            raise ApiError(422, "mail_rejected") from None
        except mailer.MailError:
            raise ApiError(503, "mail_unavailable") from None

    def _new_link(self, existing: bool) -> tuple[str | None, str | None]:
        """(token for the email, digest to store). An existing address gets no link at all."""
        if existing:
            return None, None
        token = tokens.new_secret()
        return token, self._link_digest(token)

    @staticmethod
    def _pending_view(row: dict, now: datetime) -> dict:
        return {
            "resend_available_at": (row["last_sent_at"] + RESEND_INTERVAL).isoformat(),
            "resends_remaining": max(0, MAX_SENDS - row["send_count"]),
            "expires_at": row["expires_at"].isoformat(),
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
            token, link_digest = self._new_link(existing)
            row = conn.execute(
                "INSERT INTO identity.pending_registrations (id, email, encrypted_password, nickname, usage_region, locale, existing_account, "
                "secret_digest, code_digest, code_expires_at, last_sent_at, expires_at, created_at, updated_at, accepted_policy_version, link_digest) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING *",
                (registration_id, email, "" if existing else encrypted, nickname, region, locale, existing,
                 tokens.digest(self._key(), "signup-secret", secret),
                 # The typed code is retired: an unguessable digest that nothing can ever match.
                 tokens.digest(self._key(), "signup-code", tokens.new_secret()),
                 now + LINK_TTL, now, now + LINK_TTL, now, now, data.accepted_policy_version, link_digest),
            ).fetchone()
        try:
            self._deliver(row, token)
        except ApiError:
            with self.db.transaction() as conn:
                conn.execute("UPDATE identity.pending_registrations SET status = 'failed', encrypted_password = '', link_digest = NULL, "
                             "updated_at = %s WHERE id = %s", (now, registration_id))
            raise
        return {"registration_id": registration_id, "registration_secret": secret, "email": email, "verification": "link",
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
                                                  nickname=nickname, locale=locale)
            except accounts.EmailTaken:
                raise ApiError(409, "email_taken") from None
            accounts.record_email_unverified(conn, created.user_id, email)
            # An older pending sign-up for this address can never complete now; end it cleanly.
            conn.execute(
                "UPDATE identity.pending_registrations SET status = 'superseded', encrypted_password = '', updated_at = %s "
                "WHERE email = %s AND status = 'pending'",
                (now, email),
            )
        log.warning("signup_unverified_email user_id=%s", created.user_id)
        return {"status": "created", "email": email, "nickname": nickname, "email_verified": False}

    # -- 2. verify (the emailed link): proves ownership only, creates nothing -------------------

    def verify(self, token: object) -> dict:
        if not tokens.valid_link_token(token):
            raise ApiError(404, "invalid_link")
        digest = self._link_digest(token)
        now = self.clock()
        with self.db.transaction() as conn:
            # Lock the address before the row, like register/complete: this verify supersedes the other
            # pending rows of the address, so two links for one address clicked at once would otherwise each
            # lock their own row and then wait for the other's (a deadlock). An address never changes, so the
            # unlocked read only picks the lock; everything is re-checked under it.
            found = conn.execute("SELECT email FROM identity.pending_registrations WHERE link_digest = %s", (digest,)).fetchone()
            if found is None:
                raise ApiError(404, "invalid_link")
            conn.execute("SELECT pg_advisory_xact_lock(hashtext('identity-signup:' || %s))", (found["email"],))
            row = conn.execute("SELECT * FROM identity.pending_registrations WHERE link_digest = %s FOR UPDATE", (digest,)).fetchone()
            if row is None:  # replaced by a resend in the meantime
                raise ApiError(404, "invalid_link")
            if row["status"] in ("verified", "confirmed"):
                raise ApiError(409, "link_used", email=row["email"])
            if row["status"] != "pending":
                raise ApiError(410, "link_replaced")
            if row["expires_at"] <= now:
                raise ApiError(410, "link_expired")
            if row["accepted_policy_version"] and row["accepted_policy_version"] != self.settings.billie_web_policy_version:
                raise ApiError(410, "link_expired")
            conn.execute(
                "UPDATE identity.pending_registrations SET status = 'verified', verified_at = %s, updated_at = %s WHERE id = %s",
                (now, now, row["id"]),
            )
            # An older pending attempt for the same address can never complete now; end it cleanly.
            conn.execute(
                "UPDATE identity.pending_registrations SET status = 'superseded', encrypted_password = '', updated_at = %s "
                "WHERE email = %s AND status = 'pending' AND id <> %s",
                (now, row["email"], row["id"]),
            )
        log.info("signup_link_verified registration_id=%s", row["id"])
        return {"status": "verified", "email": row["email"]}

    # -- 3. status (polled by the registering client) -------------------------------------------

    def status(self, registration_id: str, secret: object) -> dict:
        now = self.clock()
        with self.db.transaction() as conn:
            row = self._load(conn, registration_id, secret)
        if row["status"] == "confirmed":
            return {"status": "completed", "email": row["email"]}
        if row["status"] == "verified":
            return {"status": "verified", "email": row["email"]}
        if row["status"] != "pending" or row["expires_at"] <= now:
            return {"status": "expired", "email": row["email"]}
        # An address that already has an account stays "pending" exactly like a new one (no enumeration).
        return {"status": "pending", "email": row["email"], **self._pending_view(row, now)}

    # -- 4. complete (the registering client's own explicit "Sign Up" click) --------------------

    def complete(self, registration_id: str, secret: object) -> dict:
        """Creates the account. Only the client holding the registration secret can call this, and
        only after `verify` has proven the address — never automatically, and never from the link
        page itself."""
        # Closing registration also stops sign-ups that were already verified before it closed.
        if not self.settings.registration_enabled:
            raise ApiError(403, "registration_closed")
        now = self.clock()
        failure: ApiError | None = None
        result: dict | None = None
        created = None
        with self.db.transaction() as conn:
            row = self._load(conn, registration_id, secret)
            if row["status"] == "confirmed":
                raise ApiError(409, "already_completed", email=row["email"])
            if row["status"] == "pending":
                raise ApiError(409, "not_verified")
            if row["status"] != "verified" or row["expires_at"] <= now:
                raise ApiError(410, "registration_expired")
            # Serialize with register/_create_unverified/another complete() for this address.
            conn.execute("SELECT pg_advisory_xact_lock(hashtext('identity-signup:' || %s))", (row["email"],))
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
                        nickname=row["nickname"], locale=row["locale"],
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

    # -- 5. resend / cancel ---------------------------------------------------------------------

    def resend(self, registration_id: str, secret: object) -> dict:
        now = self.clock()
        with self.db.transaction() as conn:
            row = self._load(conn, registration_id, secret)
            if row["status"] in ("verified", "confirmed"):
                raise ApiError(409, "already_confirmed")
            if row["status"] != "pending" or row["expires_at"] <= now:
                raise ApiError(410, "registration_expired")
            if row["send_count"] >= MAX_SENDS:
                raise ApiError(429, "resend_limit")
            available = row["last_sent_at"] + RESEND_INTERVAL
            if available > now:
                raise ApiError(429, "resend_too_soon", retry_after=max(1, int((available - now).total_seconds() + 0.999)))
            token, link_digest = self._new_link(row["existing_account"])
            # Only the newest link works; each email's link is valid for 24 hours from sending.
            row = conn.execute(
                "UPDATE identity.pending_registrations SET link_digest = %s, send_count = send_count + 1, last_sent_at = %s, "
                "expires_at = %s, code_expires_at = %s, updated_at = %s WHERE id = %s RETURNING *",
                (link_digest, now, now + LINK_TTL, now + LINK_TTL, now, row["id"]),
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
