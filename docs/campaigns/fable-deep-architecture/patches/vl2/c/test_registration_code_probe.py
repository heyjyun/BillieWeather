"""VL2-c adversarial probes for 66285ae4 (F3, identity). Copy to services/identity-api/tests/ in an export.
Mail is mocked (MemoryMailer)."""
from __future__ import annotations

from registration_helpers import code_from, complete, token_from, verify, verify_code

VICTIM = "victim@example.org"


def register(client):
    return client.post("/v1/registrations", json={"email": VICTIM, "password": "attacker chosen passphrase", "locale": "en"}).json()


def wrong(code: str) -> str:
    return f"{(int(code) + 1) % 10**8:08d}"


def test_the_right_code_after_the_lockout_is_refused_and_nothing_is_created(client, mail, sql):
    started = register(client)
    code = code_from(mail)
    for _ in range(5):
        verify_code(client, started, wrong(code))
    late = verify_code(client, started, code)
    assert late.status_code in (410, 429), late.json()
    assert complete(client, started).status_code != 201
    assert sql.execute("SELECT count(*) AS n FROM public.users").fetchone()["n"] == 0


def test_guesses_without_the_secret_do_not_use_up_the_owners_attempts(client, mail, sql):
    started = register(client)
    code = code_from(mail)
    forged = {"registration_id": started["registration_id"], "registration_secret": "x" * 43}
    for _ in range(10):
        response = verify_code(client, forged, wrong(code))
        assert response.status_code in (404, 422, 429), response.json()
        assert response.json().get("error") != "invalid_code"
    assert sql.execute("SELECT code_attempts FROM identity.pending_registrations").fetchone()["code_attempts"] == 0
    assert verify_code(client, started, code).status_code == 200


def test_the_link_page_code_after_success_changes_nothing(client, mail, sql):
    started = register(client)
    token, code = token_from(mail), code_from(mail)
    assert verify_code(client, started, code).status_code == 200
    again = verify(client, token)  # the link opened elsewhere after the client proved it
    assert again.status_code == 409 and "code" not in again.json()
    assert complete(client, started).status_code == 201
    # After the account exists the code proves nothing more and reveals nothing.
    after = verify_code(client, started, code)
    assert after.status_code in (200, 409, 410) and "code" not in after.json()
