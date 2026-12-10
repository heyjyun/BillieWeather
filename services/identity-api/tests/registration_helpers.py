"""Helpers for the email sign-up tests: what the registering client and the mailbox owner each do.

Mail delivery is mocked (MemoryMailer); `token_from` and `code_from` read "the mailbox"."""
from __future__ import annotations

import re

from conftest import complete, token_from  # noqa: F401  (re-exported)


def _started(value) -> dict | None:  # noqa: ANN001
    if value is None:
        return None
    return value if isinstance(value, dict) else value.json()


def code_from(mail) -> str:  # noqa: ANN001
    """The 8-digit code in the newest verification email (shown as "1234 5678")."""
    match = re.search(r": (\d{4}) (\d{4})\n", mail.sent[-1].text)
    return match.group(1) + match.group(2)


def verify(client, token: str, started=None):  # noqa: ANN001
    """The emailed link. With `started` (the register response) it is opened in the browser that started the
    registration, which sends its id and secret along; without, in any other browser: nothing is verified."""
    body = {"token": token}
    if (pending := _started(started)) is not None:
        body |= {"registration_id": pending["registration_id"], "registration_secret": pending["registration_secret"]}
    return client.post("/v1/registrations/verify", json=body)


def verify_code(client, started, code):  # noqa: ANN001
    """The registering client submits the code a person read in the email or on the link page."""
    pending = _started(started)
    return client.post(f"/v1/registrations/{pending['registration_id']}/verify-code",
                       json={"registration_secret": pending["registration_secret"], "code": code})
