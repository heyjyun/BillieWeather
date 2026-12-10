"""Transactional email: the one-click sign-up verification link and the "you already have an account" notice.

Every message has a plain-text and an HTML body (identity_api/email_templates.py, design in
docs/design/TRANSACTIONAL_EMAIL.md). Subjects never contain the link token.

Deliveries: postmark (production; same POSTMARK_API_TOKEN / MAIL_FROM names as the Rails app),
outbox (development: one JSON file per message under MAIL_OUTBOX_DIR; bodies never in logs) and memory
(tests). Message bodies are never logged.
"""
from __future__ import annotations

import json
import logging
import time
import uuid
from email.utils import formataddr, parseaddr
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

import httpx

from . import email_templates, job_guard

log = logging.getLogger("identity_api.mailer")


@dataclass(frozen=True)
class Message:
    to: str
    subject: str
    text: str
    html: str
    kind: str


class Mailer(Protocol):
    def send(self, message: Message) -> None: ...


class MailError(Exception):
    """Delivery failed for a reason that may pass (provider down, network, rate limit)."""


class MailRejected(MailError):
    """The provider permanently refused this recipient (invalid address, inactive/bounced)."""


# Postmark API error codes that will not change on retry for this recipient:
# 300 invalid email request, 406 inactive recipient (hard bounce, spam complaint, suppression).
# https://postmarkapp.com/developer/api/overview#error-codes
_RECIPIENT_REJECTED = {300, 406}


class PostmarkMailer:
    """Synchronous send through Postmark's HTTPS API. A call returns only after Postmark has
    accepted the message (ErrorCode 0 and a MessageID), so the client never says "we emailed"
    for a message that was not handed to the provider. Transient failures are retried briefly."""

    ENDPOINT = "https://api.postmarkapp.com/email"
    ATTEMPTS = 3

    def __init__(self, token: str, sender: str, client: httpx.Client | None = None, sleep=time.sleep):  # noqa: ANN001
        self.token = token
        self.sender = format_sender(sender)
        self.client = client or httpx.Client(timeout=10.0)
        self.sleep = sleep

    def send(self, message: Message) -> None:
        job_guard.guard_side_effect("e-mail")  # no-op unless a scheduled job enforces its lease
        payload = {"From": self.sender, "To": message.to, "Subject": message.subject, "TextBody": message.text,
                   "HtmlBody": message.html,
                   "MessageStream": "outbound", "Tag": f"identity-{message.kind}", "TrackOpens": False, "TrackLinks": "None"}
        for attempt in range(1, self.ATTEMPTS + 1):
            status: int | None = None
            error_code: int | None = None
            try:
                response = self.client.post(self.ENDPOINT, json=payload,
                                            headers={"X-Postmark-Server-Token": self.token, "Accept": "application/json"})
                status = response.status_code
                try:
                    result = response.json()
                except ValueError:
                    result = {}
                error_code = result.get("ErrorCode") if isinstance(result, dict) else None
                message_id = result.get("MessageID") if isinstance(result, dict) else None
                if status == 200 and error_code == 0 and isinstance(message_id, str) and message_id:
                    log.info("mail_accepted kind=%s message_id=%s attempt=%s", message.kind, message_id, attempt)
                    return
                if status == 422 and error_code in _RECIPIENT_REJECTED:
                    log.warning("mail_rejected kind=%s status=%s error_code=%s", message.kind, status, error_code)
                    raise MailRejected(message.kind)
                transient = status == 429 or status >= 500
            except httpx.HTTPError:
                transient = True
            # 401/422 (bad token, unverified sender signature, ...) are configuration errors: no retry.
            log.error("mail_delivery_failed kind=%s status=%s error_code=%s attempt=%s", message.kind, status, error_code, attempt)
            if not transient or attempt == self.ATTEMPTS:
                raise MailError(message.kind)
            self.sleep(0.5 * attempt)
        raise MailError(message.kind)  # pragma: no cover


class OutboxMailer:
    def __init__(self, directory: str):
        self.directory = Path(directory)

    def send(self, message: Message) -> None:
        self.directory.mkdir(parents=True, exist_ok=True)
        path = self.directory / f"{int(time.time() * 1000)}-{message.kind}-{uuid.uuid4().hex[:8]}.json"
        path.write_text(json.dumps(message.__dict__, ensure_ascii=False, indent=2))
        # Development only: nothing is emailed. The path (never the link) is logged so the developer can find it.
        log.warning("mail_not_sent_written_to_outbox kind=%s path=%s", message.kind, path.resolve())


@dataclass
class MemoryMailer:
    sent: list[Message] = field(default_factory=list)
    fail: bool = False
    reject: bool = False

    def send(self, message: Message) -> None:
        if self.reject:
            raise MailRejected(message.kind)
        if self.fail:
            raise MailError(message.kind)
        self.sent.append(message)


# --- messages -------------------------------------------------------------------------------

def verification_message(to: str, url: str, hours: int, locale: str | None, *, code: str | None = None,
                         device: str | None = None, started_at=None) -> Message:  # noqa: ANN001
    rendered = email_templates.signup_link(url, hours, locale, code=code, device=device, started_at=started_at)
    return Message(to=to, subject=rendered.subject, text=rendered.text, html=rendered.html, kind="signup_link")


def existing_account_message(to: str, locale: str | None) -> Message:
    rendered = email_templates.existing_account(locale)
    return Message(to=to, subject=rendered.subject, text=rendered.text, html=rendered.html, kind="existing_account")


def format_sender(value: str) -> str:
    """'noreply@billieweather.com' -> 'BillieWeather <noreply@billieweather.com>'; a named sender is kept.
    Same rule as Rails' BilliePostmarkDelivery. Anything unparseable is passed through unchanged (Postmark then
    refuses it as a configuration error, which surfaces as MailError)."""
    value = value.strip()
    name, address = parseaddr(value)
    if not address or "@" not in address:
        return value
    return formataddr((name.strip() or email_templates.SENDER_NAME, address))


class DisabledMailer:
    """MAIL_DELIVERY=unavailable: email registration is off, and nothing falls back to outbox/memory."""

    def send(self, message: Message) -> None:
        raise RuntimeError("mail delivery is not configured")


def build_mailer(settings) -> Mailer:  # noqa: ANN001
    if not settings.email_registration_available:
        return DisabledMailer()
    if settings.mail_delivery == "postmark":
        return PostmarkMailer(settings.postmark_api_token, settings.mail_from)
    if settings.mail_delivery == "memory":
        return MemoryMailer()
    return OutboxMailer(settings.mail_outbox_dir)
