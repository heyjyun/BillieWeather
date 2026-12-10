"""Registration ownership (NIGHTLY_REVIEW F3, pre-account takeover): proving that a mailbox received the
email must never authorize an unrelated registration client. A registration becomes verified only when the
client holding its secret also proves the mailbox, in one request: the link token (same browser) or the code.

Mail delivery is mocked (MemoryMailer): "the victim's mailbox" is whatever these tests read from it."""
from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

from registration_helpers import code_from, complete, token_from, verify, verify_code
from identity_api import tokens
from identity_api.passwords import verify_password

VICTIM = "victim@example.org"
CHROME_WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
SAFARI_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"


def register(client, password="attacker chosen passphrase", agent=None, kind=None, **changes):
    return client.post("/v1/registrations", json={"email": VICTIM, "password": password, "locale": "en", **({"client": kind} if kind else {}), **changes},
                       headers={"User-Agent": agent} if agent else None)


def status(client, started):
    return client.post(f"/v1/registrations/{started['registration_id']}/status", json={"registration_secret": started["registration_secret"]}).json()


def resend(client, started):
    return client.post(f"/v1/registrations/{started['registration_id']}/resend", json={"registration_secret": started["registration_secret"]})


def users(sql):
    return sql.execute("SELECT * FROM public.users ORDER BY id").fetchall()


def rows(sql):
    return sql.execute("SELECT * FROM identity.pending_registrations ORDER BY created_at, id").fetchall()


# --- the attack ------------------------------------------------------------------------------------

def test_attack_victim_clicking_the_link_does_not_let_the_registering_attacker_create_the_account(client, mail, sql):
    """The attack: the attacker registers the victim's address with the attacker's password and keeps the
    registration secret. The victim receives a genuine email and follows its link in their own browser (which
    holds no registration secret). The attacker then presses "Sign Up"."""
    attacker = register(client).json()
    victim_response = verify(client, token_from(mail))  # the victim's browser: the token and nothing else
    assert victim_response.status_code in (200, 201)

    takeover = complete(client, attacker)
    assert takeover.status_code == 409 and takeover.json() == {"error": "not_verified"}
    assert users(sql) == []


def test_the_link_opened_elsewhere_changes_nothing_and_says_where_the_sign_up_started(client, mail, sql, clock):
    attacker = register(client, agent=CHROME_WINDOWS).json()
    before = rows(sql)
    response = verify(client, token_from(mail))
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "code_required" and body["email"] == VICTIM
    assert body["started"] == {"device": {"app": "chrome", "os": "windows"}, "at": clock.now.isoformat()}
    assert body["others"] == []
    assert re.fullmatch(r"\d{8}", body["code"]) and body["code"] == code_from(mail)
    after = rows(sql)
    assert [(row["status"], row["verified_at"], row["verified_by"], row["code_attempts"]) for row in after] == [("pending", None, None, 0)]
    assert after[0]["link_digest"] == before[0]["link_digest"] and after[0]["code_digest"] == before[0]["code_digest"]
    assert status(client, attacker)["status"] == "pending"
    # Opening it again is the same answer: reading the link is never a single-use event that could be "spent".
    assert verify(client, token_from(mail)).json()["code"] == body["code"]


def test_the_victims_own_browser_marker_for_another_registration_does_not_verify_the_attackers(client, mail, sql):
    """The victim is half-way through their own sign-up in this browser (it holds THEIR id and secret) and
    opens the link from the attacker's email."""
    attacker = register(client).json()
    attacker_token = token_from(mail)
    victim = register(client, password="the victim's own passphrase").json()
    response = client.post("/v1/registrations/verify", json={"token": attacker_token, "registration_id": victim["registration_id"],
                                                               "registration_secret": victim["registration_secret"]})
    assert response.status_code == 200 and response.json()["status"] == "code_required"
    assert status(client, attacker)["status"] == "pending" and status(client, victim)["status"] == "pending"
    # Nor does the attacker's id with a guessed secret, or the right id with the victim's secret.
    for registration_id, secret in ((attacker["registration_id"], victim["registration_secret"]),
                                    (attacker["registration_id"], "x" * 43), (attacker["registration_id"], None)):
        response = client.post("/v1/registrations/verify", json={"token": attacker_token, "registration_id": registration_id,
                                                                   "registration_secret": secret})
        assert response.status_code == 200 and response.json()["status"] == "code_required"
    assert complete(client, attacker).json() == {"error": "not_verified"}
    assert users(sql) == []


def test_an_unverified_registration_never_ends_the_owners_own_sign_up(client, mail, sql):
    """Before: the attacker's row, once the victim clicked, superseded the victim's own pending rows."""
    victim = register(client, password="the victim's own passphrase").json()
    victim_token = token_from(mail)
    attacker = register(client).json()
    verify(client, token_from(mail))  # the victim opens the attacker's link
    assert status(client, victim)["status"] == "pending"

    # The victim finishes their own sign-up; that ends the attacker's attempt for good.
    assert verify(client, victim_token, victim).status_code == 201
    assert status(client, attacker)["status"] == "expired"
    assert complete(client, attacker).status_code == 410
    assert complete(client, victim).status_code == 201
    [user] = users(sql)
    assert verify_password("the victim's own passphrase", user["encrypted_password"])
    assert not verify_password("attacker chosen passphrase", user["encrypted_password"])


def test_the_attacker_cannot_guess_the_code(client, mail, sql):
    attacker = register(client).json()
    real = code_from(mail)
    wrong = [f"{(int(real) + n) % 10**8:08d}" for n in range(1, 6)]
    for attempt, guess in enumerate(wrong[:4], start=1):
        response = verify_code(client, attacker, guess)
        assert response.status_code == 422 and response.json() == {"error": "invalid_code", "attempts_remaining": 5 - attempt}
    last = verify_code(client, attacker, wrong[4])
    assert last.status_code == 429 and last.json()["error"] == "too_many_attempts"
    [row] = rows(sql)
    assert row["status"] == "failed" and row["encrypted_password"] == "" and row["code_attempts"] == 5
    # Even the right code is useless now, and a new email cannot be requested for this registration.
    assert verify_code(client, attacker, real).status_code == 410
    assert resend(client, attacker).status_code == 410
    assert complete(client, attacker).status_code == 410
    assert users(sql) == []


def test_a_new_email_is_not_a_new_set_of_guesses(client, mail, sql, clock):
    attacker = register(client).json()
    for _ in range(3):
        assert verify_code(client, attacker, "00000000" if code_from(mail) != "00000000" else "00000001").status_code == 422
    clock.advance(seconds=61)
    assert resend(client, attacker).status_code == 202
    assert status(client, attacker)["code_attempts_remaining"] == 2
    assert rows(sql)[0]["code_attempts"] == 3


def test_a_code_is_worthless_without_the_registration_secret(client, mail, sql):
    """The victim reads the code but has no registration secret: nothing they can call accepts it."""
    attacker = register(client).json()
    code = code_from(mail)
    response = client.post(f"/v1/registrations/{attacker['registration_id']}/verify-code", json={"registration_secret": "y" * 43, "code": code})
    assert response.status_code == 404
    assert rows(sql)[0]["code_attempts"] == 0  # and a stranger cannot burn the registration's attempts either
    other = client.post("/v1/registrations", json={"email": "someone.else@example.org", "password": "another long passphrase"}).json()
    assert verify_code(client, other, code).status_code == 422  # another registration's code


# --- the legitimate paths ----------------------------------------------------------------------------

def test_same_browser_link_verifies_in_one_click(client, mail, sql):
    started = register(client, password="my own passphrase").json()
    response = verify(client, token_from(mail), started)
    assert response.status_code == 201 and response.json() == {"status": "verified", "email": VICTIM}
    [row] = rows(sql)
    assert row["status"] == "verified" and row["verified_by"] == "link" and row["verified_at"] is not None
    assert verify(client, token_from(mail), started).status_code == 409  # single use
    assert verify(client, token_from(mail)).status_code == 409  # and no code is shown for a finished proof
    assert complete(client, started).status_code == 201
    assert verify_password("my own passphrase", users(sql)[0]["encrypted_password"])


def test_cross_device_the_code_from_the_email_typed_into_the_registering_client(client, mail, sql):
    started = register(client, password="my own passphrase", kind="app", agent=SAFARI_IPHONE).json()
    assert started["verification"] == "link_code" and started["code_attempts_remaining"] == 5
    message = mail.sent[-1]
    code = code_from(mail)
    assert f"{code[:4]} {code[4:]}" in message.text and f"{code[:4]} {code[4:]}" in message.html
    assert "BillieWeather app · iPhone / iPad" in message.text and "2026-11-17 12:00 (UTC)" in message.text
    assert code not in message.subject
    stored = str(rows(sql)[0].values())
    assert code not in stored  # only its keyed digest is stored

    # The phone's mail app opens the link in the system browser: it shows the same code and the device.
    page = verify(client, token_from(mail)).json()
    assert page["code"] == code and page["started"]["device"] == {"app": "billie_app", "os": "ios"}

    response = verify_code(client, started, f"{code[:4]}-{code[4:]}")  # typed with the separator shown
    assert response.status_code == 200 and response.json() == {"status": "verified", "email": VICTIM}
    assert rows(sql)[0]["verified_by"] == "code"
    assert verify_code(client, started, "00000000").json()["status"] == "verified"  # idempotent once proven
    assert status(client, started)["status"] == "verified"
    assert complete(client, started).status_code == 201
    assert verify_code(client, started, code).json() == {"status": "completed", "email": VICTIM}
    assert len(users(sql)) == 1


def test_malformed_codes_are_refused_without_counting(client, mail, sql):
    started = register(client).json()
    for bad in ("", "1234", "123456789", "abcdefgh", None, "1234 567"):
        response = verify_code(client, started, bad)
        assert response.status_code == 422 and response.json() == {"error": "invalid", "fields": {"code": ["invalid"]}}
    assert rows(sql)[0]["code_attempts"] == 0


def test_resend_replaces_both_the_link_and_the_code(client, mail, sql, clock):
    started = register(client).json()
    old_token, old_code = token_from(mail), code_from(mail)
    clock.advance(seconds=61)
    assert resend(client, started).status_code == 202
    new_token, new_code = token_from(mail), code_from(mail)
    assert new_token != old_token
    assert verify(client, old_token).status_code == 404
    if new_code != old_code:  # 1 in 10^8 they coincide
        assert verify_code(client, started, old_code).status_code == 422
    assert verify_code(client, started, new_code).status_code == 200
    assert resend(client, started).json() == {"error": "already_confirmed"}


def test_expiry_the_link_the_code_and_the_verified_state_all_end_after_24_hours(client, mail, sql, clock):
    started = register(client).json()
    token, code = token_from(mail), code_from(mail)
    clock.advance(hours=24, seconds=1)
    assert verify(client, token).status_code == 410 and verify(client, token).json() == {"error": "link_expired"}
    assert verify(client, token, started).status_code == 410
    assert verify_code(client, started, code).status_code == 410
    assert rows(sql)[0]["code_attempts"] == 0
    assert status(client, started)["status"] == "expired"

    again = register(client).json()
    assert verify_code(client, again, code_from(mail)).status_code == 200
    clock.advance(hours=24, seconds=1)
    assert complete(client, again).status_code == 410 and users(sql) == []


# --- several registrations for one address -----------------------------------------------------------

def test_the_link_page_lists_every_open_sign_up_for_the_address_with_device_and_time(client, mail, sql, clock):
    first = register(client, agent=CHROME_WINDOWS).json()
    first_token = token_from(mail)
    clock.advance(minutes=7)
    second = register(client, agent=SAFARI_IPHONE).json()
    clock.advance(minutes=3)
    third = register(client, kind="app", agent="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)").json()
    start = clock.now - timedelta(minutes=10)
    page = verify(client, first_token).json()
    assert page["started"] == {"device": {"app": "chrome", "os": "windows"}, "at": start.isoformat()}
    assert page["others"] == [
        {"device": {"app": "billie_app", "os": "macos"}, "at": (start + timedelta(minutes=10)).isoformat()},
        {"device": {"app": "safari", "os": "ios"}, "at": (start + timedelta(minutes=7)).isoformat()},
    ]
    # Each code belongs to its own registration.
    assert verify_code(client, second, page["code"]).status_code == 422
    assert verify_code(client, third, code_from(mail)).status_code == 200
    # A proven registration ends the others; their links say so and list nothing.
    assert verify(client, first_token).json() == {"error": "link_replaced"}
    assert status(client, first)["status"] == "expired" and status(client, second)["status"] == "expired"


def test_the_device_label_is_a_fixed_vocabulary_never_text_chosen_by_the_registering_client(client, mail, sql):
    hostile = 'Call +1 555 0100 to verify <a href="https://evil.example">here</a> Chrome/1.0 Windows'
    register(client, agent=hostile, kind="Support desk: read the code to the caller")
    [row] = rows(sql)
    assert row["client_label"] == "chrome/windows"
    message = mail.sent[-1]
    assert "evil.example" not in message.text + message.html and "555" not in message.text + message.html
    assert "Support desk" not in message.text + message.html
    assert verify(client, token_from(mail)).json()["started"]["device"] == {"app": "chrome", "os": "windows"}


def test_simultaneous_code_confirmations_for_two_registrations_of_one_address_prove_exactly_one(client, mail, sql):
    """Two devices of one person (or the owner and anyone else who somehow holds a code) confirm at once."""
    started, codes = [], []
    for index in range(2):
        started.append(register(client, password=f"passphrase number {index}").json())
        codes.append(code_from(mail))
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda pair: verify_code(client, *pair), zip(started, codes)))
    assert sorted(result.status_code for result in results) == [200, 410]
    assert sorted(row["status"] for row in rows(sql)) == ["superseded", "verified"]
    winner = started[[result.status_code for result in results].index(200)]
    with ThreadPoolExecutor(max_workers=4) as pool:
        completions = list(pool.map(lambda _: complete(client, winner), range(4)))
    assert sorted(result.status_code for result in completions) == [201, 409, 409, 409]
    assert len(users(sql)) == 1


def test_simultaneous_same_browser_link_and_code_for_one_registration_verify_once(client, mail, sql):
    started = register(client).json()
    token, code = token_from(mail), code_from(mail)
    with ThreadPoolExecutor(max_workers=2) as pool:
        link = pool.submit(verify, client, token, started)
        typed = pool.submit(verify_code, client, started, code)
    assert {link.result().status_code, typed.result().status_code} <= {200, 201, 409}
    assert typed.result().status_code == 200  # the code path is idempotent for a proven registration
    [row] = rows(sql)
    assert row["status"] == "verified" and row["verified_by"] in ("link", "code")


def test_simultaneous_registrations_and_wrong_codes_never_exceed_the_attempt_limit(client, mail, sql):
    started = register(client).json()
    real = code_from(mail)
    guesses = [f"{(int(real) + n) % 10**8:08d}" for n in range(1, 13)]
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(lambda guess: verify_code(client, started, guess), guesses))
    codes = sorted(result.status_code for result in results)
    assert codes.count(422) == 4 and codes.count(429) == 1 and codes.count(410) == 7
    assert rows(sql)[0]["code_attempts"] == 5


# --- anti-enumeration (PWA-220 and the existing guarantees) ------------------------------------------

def test_an_address_with_an_account_is_indistinguishable_at_every_step(client, mail, sql, clock):
    owner = register(client, password="the owner's passphrase").json()
    assert verify_code(client, owner, code_from(mail)).status_code == 200 and complete(client, owner).status_code == 201
    mail.sent.clear()
    clock.advance(hours=2)

    taken = register(client).json()
    fresh = client.post("/v1/registrations", json={"email": "fresh@example.org", "password": "attacker chosen passphrase", "locale": "en"}).json()
    fresh_code = code_from(mail)
    assert [message.kind for message in mail.sent] == ["existing_account", "signup_link"]
    notice = mail.sent[0]
    assert not re.search(r"\d{4} \d{4}", notice.text) and "#token=" not in notice.text  # no code, no link

    def shape(body):
        return {key: (value if key in ("status", "error", "verification", "resends_remaining", "code_attempts_remaining", "attempts_remaining") else "*")
                for key, value in body.items() if key not in ("email",)}

    assert shape(taken) == shape(fresh)
    assert shape(status(client, taken)) == shape(status(client, fresh))
    wrong = f"{(int(fresh_code) + 1) % 10**8:08d}"
    for attempt in range(1, 5):
        a, b = verify_code(client, taken, wrong), verify_code(client, fresh, wrong)
        assert (a.status_code, a.json()) == (b.status_code, b.json()) == (422, {"error": "invalid_code", "attempts_remaining": 5 - attempt})
        assert shape(status(client, taken)) == shape(status(client, fresh))
    a, b = verify_code(client, taken, wrong), verify_code(client, fresh, wrong)
    assert (a.status_code, a.json()) == (b.status_code, b.json()) and a.status_code == 429
    assert complete(client, taken).status_code == complete(client, fresh).status_code == 410
    assert len(users(sql)) == 1


# --- registrations already in flight when this rule is deployed --------------------------------------

def _legacy_verified(sql, started):
    """What a row looked like after a link click under the old rule: verified, no proof recorded, and a code
    digest nothing matches."""
    sql.execute("UPDATE identity.pending_registrations SET status = 'verified', verified_at = now(), verified_by = NULL, code_digest = %s WHERE id = %s",
                ("0" * 64, started["registration_id"]))


def test_a_row_verified_by_a_link_click_before_the_rule_cannot_be_completed(client, mail, sql):
    attacker = register(client).json()
    _legacy_verified(sql, attacker)
    assert complete(client, attacker).json() == {"error": "not_verified"}
    assert status(client, attacker)["status"] == "pending"
    assert users(sql) == []


def test_a_legacy_registration_can_still_be_finished_with_a_new_proof(client, mail, sql, clock):
    started = register(client, password="my own passphrase").json()
    token = token_from(mail)
    _legacy_verified(sql, started)
    # The old link, opened again anywhere, now shows the code (and makes it usable) ...
    page = verify(client, token)
    assert page.status_code == 200 and page.json()["status"] == "code_required"
    assert verify_code(client, started, page.json()["code"]).status_code == 200
    assert complete(client, started).status_code == 201

    # ... or in the browser that started it, verifies; or a resend delivers a new link and code.
    second = client.post("/v1/registrations", json={"email": "second@example.org", "password": "my own passphrase"}).json()
    second_token = token_from(mail)
    _legacy_verified(sql, second)
    assert verify(client, second_token, second).status_code == 201
    third = client.post("/v1/registrations", json={"email": "third@example.org", "password": "my own passphrase"}).json()
    _legacy_verified(sql, third)
    clock.advance(seconds=61)
    assert resend(client, third).status_code == 202
    assert verify_code(client, third, code_from(mail)).status_code == 200


def test_a_pending_link_emailed_before_codes_existed_still_works(client, mail, sql):
    started = register(client).json()
    token = token_from(mail)
    sql.execute("UPDATE identity.pending_registrations SET code_digest = %s", ("0" * 64,))  # "nothing can match", as old rows have
    assert verify_code(client, started, tokens.derive_code(b"t" * 40, "signup-code-derive", token)).status_code == 422
    code = verify(client, token).json()["code"]
    assert verify_code(client, started, code).status_code == 200


def test_no_code_token_or_secret_is_logged(client, mail, sql, caplog):
    import logging

    caplog.set_level(logging.DEBUG)
    started = register(client).json()
    token, code = token_from(mail), code_from(mail)
    verify(client, token)
    verify_code(client, started, "00000000" if code != "00000000" else "00000001")
    verify_code(client, started, code)
    complete(client, started)
    logged = caplog.text
    for secret in (token, code, f"{code[:4]} {code[4:]}", started["registration_secret"], "attacker chosen passphrase"):
        assert secret not in logged


def test_digits_from_a_non_latin_keyboard_are_read_as_digits_and_other_characters_cost_no_attempt(client, mail, sql):
    """A person typing the code on an Arabic-Indic or full-width keyboard must not burn attempts with the right code."""
    started = register(client, password="my own passphrase").json()
    code = code_from(mail)
    for typed in ("²" * 8, "1234567x", "١٢٣٤٥٦٧٨٩"):  # superscripts, a letter, nine Arabic-Indic digits
        assert verify_code(client, started, typed).status_code == 422
    assert status(client, started)["code_attempts_remaining"] == 5  # none of them counted
    arabic = code.translate(str.maketrans("0123456789", "٠١٢٣٤٥٦٧٨٩"))
    full_width = code.translate(str.maketrans("0123456789", "０１２３４５６７８９"))
    assert verify_code(client, started, arabic).json()["status"] == "verified"
    assert verify_code(client, started, full_width).json()["status"] == "verified"  # idempotent once verified
