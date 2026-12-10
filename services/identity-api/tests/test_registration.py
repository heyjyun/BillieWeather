"""Email/password registration: validation, single use, expiry, resend, change of address, limits, enumeration
safety, scanners and logging. In these tests the emailed link is opened in the browser that started the
registration (`verify(client, token, started)`); every other case is in test_registration_ownership.py.
Mail delivery is mocked (MemoryMailer)."""
from __future__ import annotations

import logging

import pytest

from conftest import VALID
from registration_helpers import complete, token_from, verify
from identity_api import maintenance
from identity_api.config import Settings
from identity_api.passwords import verify_password

MINIMAL = {"email": "New.Person@Example.org ", "password": "a unique passphrase", "locale": "ja"}


def register(client, **changes):
    return client.post("/v1/registrations", json={**VALID, **changes})


def register_minimal(client, **changes):
    return client.post("/v1/registrations", json={**MINIMAL, **changes})


def status(client, started, secret=None):
    return client.post(f"/v1/registrations/{started['registration_id']}/status",
                       json={"registration_secret": started["registration_secret"] if secret is None else secret})


def resend(client, started):
    return client.post(f"/v1/registrations/{started['registration_id']}/resend", json={"registration_secret": started["registration_secret"]})


def users(sql):
    return sql.execute("SELECT * FROM public.users ORDER BY id").fetchall()


# 1. Successful email registration --------------------------------------------------------------

def test_register_then_verify_link_only_proves_ownership_then_complete_creates_the_account(client, mail, sql):
    response = register_minimal(client)
    assert response.status_code == 202
    started = response.json()
    assert started["email"] == "new.person@example.org" and started["verification"] == "link_code"
    assert set(started) == {"registration_id", "registration_secret", "email", "verification", "resend_available_at", "resends_remaining", "expires_at",
                            "code_attempts_remaining"}
    assert users(sql) == []  # nothing can sign in before the link is used

    [message] = mail.sent
    assert message.to == "new.person@example.org" and message.kind == "signup_link"
    assert message.subject == "メールアドレスの確認 · BillieWeather"  # the registrant's language (ja)
    token = token_from(mail)
    assert token not in message.subject
    assert f"http://localhost:3000/users/verify-email#token={token}" in message.text
    assert f'href="http://localhost:3000/users/verify-email#token={token}"' in message.html
    assert message.html.startswith("<!DOCTYPE html>") and 'lang="ja"' in message.html
    pending = sql.execute("SELECT * FROM identity.pending_registrations").fetchone()
    stored = str(pending.values())
    assert started["registration_secret"] not in stored and token not in stored
    assert pending["link_digest"] and len(pending["link_digest"]) == 64
    assert status(client, started).json()["status"] == "pending"

    response = verify(client, token, started)
    assert response.status_code == 201, response.text
    assert response.json() == {"status": "verified", "email": "new.person@example.org"}
    # The link alone creates nothing and signs no one in: no account exists yet.
    assert users(sql) == []
    verified_row = sql.execute("SELECT status, verified_at, confirmed_at, encrypted_password FROM identity.pending_registrations").fetchone()
    assert verified_row["status"] == "verified" and verified_row["verified_at"] is not None and verified_row["confirmed_at"] is None
    assert verified_row["encrypted_password"] != ""  # still needed by complete()
    assert status(client, started).json()["status"] == "verified"

    # Re-following the same link again does nothing further (single use).
    assert verify(client, token, started).status_code == 409

    # Only the registering client's own explicit "Sign Up" (complete) creates the account.
    response = complete(client, started)
    assert response.status_code == 201, response.text
    assert response.json() == {"status": "completed", "email": "new.person@example.org"}
    assert status(client, started).json()["status"] == "completed"

    [user] = users(sql)
    assert user["email"] == "new.person@example.org"
    assert user["nickname"] is None  # not asked at sign-up; the email is shown until one is chosen
    assert user["usage_region"] is None and user["usage_region_pending"] is True  # optional: no region until the person chooses one
    assert user["locale"] == "ja"
    assert user["encrypted_password"].startswith("$2a$04$")  # Devise format (cost 4 in tests, 11 in production)
    assert verify_password("a unique passphrase", user["encrypted_password"])
    assert user["finance_owner_uid"] is not None and user["ability_cache"] == {}
    assert user["sign_in_count"] == 0 and user["failed_attempts"] == 0 and user["google_uid"] is None
    [team] = sql.execute("SELECT * FROM public.teams").fetchall()
    assert team["name"] == "Your Team" and user["current_team_id"] == team["id"]
    [membership] = sql.execute("SELECT * FROM public.memberships").fetchall()
    assert (membership["user_id"], membership["team_id"], membership["user_email"], membership["role_ids"]) == (user["id"], team["id"], user["email"], ["admin"])
    row = sql.execute("SELECT status, encrypted_password, confirmed_at, user_id FROM identity.pending_registrations").fetchone()
    assert row["status"] == "confirmed" and row["encrypted_password"] == "" and row["confirmed_at"] is not None and row["user_id"] == user["id"]


def test_complete_requires_verification_first_and_is_single_use(client, mail, sql):
    started = register_minimal(client).json()
    # Calling Sign Up before the link has ever been clicked is refused.
    not_yet = complete(client, started)
    assert not_yet.status_code == 409 and not_yet.json() == {"error": "not_verified"}
    assert users(sql) == []

    verify(client, token_from(mail), started)
    assert complete(client, started).status_code == 201
    [user] = users(sql)

    # A second "Sign Up" click (double submit, or another tab) does not create a second account.
    again = complete(client, started)
    assert again.status_code == 409 and again.json() == {"error": "already_completed", "email": "new.person@example.org"}
    assert len(users(sql)) == 1 and users(sql)[0]["id"] == user["id"]


def test_concurrent_link_clicks_verify_exactly_once(client, mail, sql):
    from concurrent.futures import ThreadPoolExecutor

    started = register_minimal(client).json()
    token = token_from(mail)
    with ThreadPoolExecutor(max_workers=4) as pool:
        codes = sorted(response.status_code for response in pool.map(lambda _: verify(client, token, started), range(4)))
    assert codes == [201, 409, 409, 409]
    assert users(sql) == []  # still nothing to sign in to


def test_concurrent_clicks_on_two_links_for_one_address_never_deadlock(db, settings, mail, pwned, clock, sql):
    """Each verify() supersedes the other pending rows of its address. Without the per-address lock, two
    clicks on two links for one address each lock their own row and then wait for the other's: a deadlock."""
    import threading

    from identity_api.errors import ApiError
    from identity_api.registration import RegistrationInput, RegistrationService

    service = RegistrationService(db, settings, mail, pwned, clock)
    for attempt in range(6):
        email = f"race{attempt}@example.org"
        links = []
        for _ in range(2):
            started = service.register(RegistrationInput(email=email, password="a unique passphrase", password_confirmation=None,
                                                         usage_region=None))
            links.append((token_from(mail), started["registration_id"], started["registration_secret"]))
        barrier = threading.Barrier(2)
        outcomes: list[object] = []

        def click(link: tuple[str, str, str]) -> None:
            barrier.wait()
            try:
                outcomes.append(service.verify(*link)["status"])
            except ApiError as error:
                outcomes.append(error.code)
            except Exception as error:  # noqa: BLE001 - a deadlock surfaces as a database error
                outcomes.append(type(error).__name__)

        threads = [threading.Thread(target=click, args=(link,)) for link in links]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        assert sorted(outcomes) == ["link_replaced", "verified"], outcomes
        rows = sql.execute("SELECT status FROM identity.pending_registrations WHERE email = %s ORDER BY status", (email,)).fetchall()
        assert [row["status"] for row in rows] == ["superseded", "verified"]


def test_concurrent_sign_up_clicks_create_exactly_one_account(client, mail, sql):
    from concurrent.futures import ThreadPoolExecutor

    started = register_minimal(client).json()
    verify(client, token_from(mail), started)
    with ThreadPoolExecutor(max_workers=4) as pool:
        codes = sorted(response.status_code for response in pool.map(lambda _: complete(client, started), range(4)))
    assert codes == [201, 409, 409, 409]
    assert len(users(sql)) == 1


def test_optional_profile_fields_from_older_clients_are_still_validated_and_kept(client, mail, sql):
    started = register(client)  # nickname, region and confirmation, as the 0.9 app sends them
    assert started.status_code == 202
    assert verify(client, token_from(mail), started).status_code == 201
    assert complete(client, started.json()).status_code == 201
    [user] = users(sql)
    assert (user["nickname"], user["usage_region"], user["usage_region_pending"]) == ("Billie Fan", "JP", False)


def test_a_link_works_once_and_a_replay_creates_nothing(client, mail, sql):
    started = register_minimal(client).json()
    token = token_from(mail)
    assert verify(client, token, started).status_code == 201
    again = verify(client, token, started)
    assert again.status_code == 409 and again.json() == {"error": "link_used", "email": "new.person@example.org"}
    assert users(sql) == []  # a verified link alone still creates nothing
    assert complete(client, started).status_code == 201
    assert len(users(sql)) == 1


@pytest.mark.parametrize("token", ["", "short", "x" * 43 + "y", "not a token at all with spaces!!!!!!!!!!!!!", None, 12345])
def test_malformed_or_unknown_links_are_invalid(client, mail, token):
    response = client.post("/v1/registrations/verify", json={"token": token})
    assert response.status_code in (404, 422)
    if response.status_code == 404:
        assert response.json() == {"error": "invalid_link"}
    register_minimal(client)
    real = token_from(mail)
    forged = ("A" if real[0] != "A" else "B") + real[1:]
    assert verify(client, forged).json() == {"error": "invalid_link"}


def test_following_the_link_with_get_changes_nothing(client, mail, sql):
    """Link scanners GET the URL. The website page loads; this service never consumes on GET."""
    started = register_minimal(client).json()
    token = token_from(mail)
    for method in ("get", "head"):
        response = getattr(client, method)(f"/v1/registrations/verify?token={token}")
        assert response.status_code == 405
    assert users(sql) == []
    assert verify(client, token, started).status_code == 201


# 2. Duplicate email ------------------------------------------------------------------------

def test_existing_address_gets_an_identical_response_and_a_notice_instead_of_a_link(client, mail, sql):
    started = register_minimal(client).json()
    assert verify(client, token_from(mail), started).status_code == 201
    assert complete(client, started).status_code == 201
    mail.sent.clear()

    second = register_minimal(client, email="NEW.person@example.org", password="another passphrase")
    assert second.status_code == 202
    assert set(second.json()) == set(started)  # indistinguishable from a fresh sign-up
    [notice] = mail.sent
    assert notice.kind == "existing_account" and notice.to == "new.person@example.org"
    assert "/users/verify-email" not in notice.text and "verify-email" not in notice.html  # nothing to click
    assert status(client, second.json()).json()["status"] == "pending"  # never reveals the account to the registrant
    [user] = users(sql)
    assert verify_password("a unique passphrase", user["encrypted_password"])
    row = sql.execute("SELECT encrypted_password, link_digest FROM identity.pending_registrations WHERE existing_account").fetchone()
    assert row == {"encrypted_password": "", "link_digest": None}


def test_account_created_elsewhere_while_pending_is_reported_on_complete(client, mail, sql):
    started = register_minimal(client).json()
    # Google sign-up (or an invitation) creates the same address before "Sign Up" is clicked.
    sql.execute("INSERT INTO public.users (email, usage_region, created_at, updated_at) VALUES ('new.person@example.org', 'US', now(), now())")
    # The link itself only proves ownership; it does not touch the users table, so it still succeeds.
    assert verify(client, token_from(mail), started).status_code == 201
    response = complete(client, started)
    assert response.status_code == 409 and response.json() == {"error": "email_taken", "email": "new.person@example.org"}
    assert len(users(sql)) == 1


# 3./4./5. Validation --------------------------------------------------------------------------

@pytest.mark.parametrize(("changes", "fields"), [
    ({"email": ""}, {"email": ["blank"]}),
    ({"email": "no-at-sign"}, {"email": ["invalid"]}),
    ({"email": "two@@example.org"}, {"email": ["invalid"]}),
    ({"email": "space in@example.org"}, {"email": ["invalid"]}),
    ({"email": "a" * 250 + "@x.org"}, {"email": ["invalid"]}),
    ({"password": ""}, {"password": ["blank"]}),
    ({"password": "abcdefg"}, {"password": ["too_short"]}),
    ({"password": "x" * 129}, {"password": ["too_long"]}),
    ({"password": "nul\x00passphrase"}, {"password": ["invalid"]}),  # Ruby bcrypt raises on NUL: no Rails sign-in
    ({"password_confirmation": "different"}, {"password_confirmation": ["mismatch"]}),  # only when a client sends one
    ({"usage_region": "ZZ"}, {"usage_region": ["inclusion"]}),
    ({"usage_region": "Japan"}, {"usage_region": ["inclusion"]}),
    ({"usage_region": ["JP"]}, {"usage_region": ["invalid"]}),
    ({"nickname": "n" * 41}, {"nickname": ["too_long"]}),
    ({"nickname": "Bil\x07lie"}, {"nickname": ["invalid"]}),
    ({"nickname": ["Billie"]}, {"nickname": ["invalid"]}),
])
def test_invalid_input_is_rejected_with_field_codes(client, mail, sql, changes, fields):
    response = register_minimal(client, **changes)
    assert response.status_code == 422
    assert response.json() == {"error": "invalid", "fields": fields}
    assert mail.sent == [] and sql.execute("SELECT count(*) AS n FROM identity.pending_registrations").fetchone()["n"] == 0


@pytest.mark.parametrize("changes", [{"nickname": None}, {"nickname": ""}, {"nickname": " 　 "}, {"usage_region": None}, {"usage_region": "  "}])
def test_blank_optional_fields_are_accepted(client, mail, changes):
    assert register_minimal(client, **changes).status_code == 202


def test_password_rules_are_length_only(client, mail):
    """No composition rules: any 8+ character passphrase that is not known to be breached."""
    for password in ("abcdefgh", "ALLCAPSPASSWORD", "長いパスワードです", "        x"):
        assert register_minimal(client, email=f"p{len(mail.sent)}@example.org", password=password).status_code == 202


def test_errors_never_echo_submitted_values(client):
    response = client.post("/v1/registrations", json={**MINIMAL, "password": ["not", "a", "string"]})
    assert response.status_code == 422
    assert "not" not in response.text and "a unique passphrase" not in response.text
    assert response.json() == {"error": "invalid", "fields": {"password": ["invalid"]}}


@pytest.mark.parametrize("nickname", ["小雨", "ジュン", "윤", "José María", "Ana 🌤", "n" * 40])
def test_unicode_nicknames_are_kept_as_typed(client, mail, sql, nickname):
    started = register(client, nickname=f"  {nickname} ")
    assert started.status_code == 202, started.text
    assert verify(client, token_from(mail), started).status_code == 201
    assert complete(client, started.json()).status_code == 201
    [user] = users(sql)
    assert user["nickname"] == nickname


@pytest.mark.parametrize(("locale", "subject"), [
    ("en", "Verify your email · BillieWeather"), ("zh-CN", "验证你的邮箱 · BillieWeather"), ("zh-TW", "驗證你的信箱 · BillieWeather"),
    ("ja", "メールアドレスの確認 · BillieWeather"), ("ko", "이메일 인증 · BillieWeather"), ("es", "Verifica tu correo · BillieWeather"),
])
def test_the_email_is_in_the_registration_language(client, mail, sql, locale, subject):
    started = register_minimal(client, locale=locale).json()
    assert mail.sent[0].subject == subject and f'lang="{locale}"' in mail.sent[0].html
    verify(client, token_from(mail), started)
    complete(client, started)
    assert users(sql)[0]["locale"] == locale


def test_unknown_locale_falls_back_to_english_mail_and_no_saved_locale(client, mail, sql):
    started = register_minimal(client, locale="fr").json()
    assert mail.sent[0].subject == "Verify your email · BillieWeather" and 'lang="en"' in mail.sent[0].html
    verify(client, token_from(mail), started)
    complete(client, started)
    assert users(sql)[0]["locale"] is None


def test_breached_passwords_are_refused_like_devise_pwned_password(client, pwned_list, mail):
    pwned_list.add("password123")
    response = register_minimal(client, password="password123")
    assert response.status_code == 422 and response.json()["fields"] == {"password": ["pwned"]}
    assert mail.sent == []


def test_closed_registration(make_client):
    response = register(make_client(registration_enabled=False))
    assert response.status_code == 403 and response.json() == {"error": "registration_closed"}


def test_closing_registration_also_stops_sign_ups_verified_before_it_closed(make_client, mail, sql):
    started = register_minimal(make_client()).json()
    assert verify(make_client(), token_from(mail), started).status_code == 201
    closed = make_client(registration_enabled=False)
    assert closed.get("/v1/config").json()["registration_open"] is False
    response = complete(closed, started)
    assert response.status_code == 403 and response.json() == {"error": "registration_closed"}
    assert users(sql) == []
    # Reopening (the reversible switch) lets the same verified sign-up finish.
    assert complete(make_client(), started).status_code == 201
    assert len(users(sql)) == 1


def test_mail_outage_is_reported_and_leaves_nothing_usable(client, mail, sql):
    mail.fail = True
    response = register_minimal(client)
    assert response.status_code == 503 and response.json() == {"error": "mail_unavailable"}
    row = sql.execute("SELECT status, encrypted_password, link_digest FROM identity.pending_registrations").fetchone()
    assert row == {"status": "failed", "encrypted_password": "", "link_digest": None}


def test_permanently_rejected_address_is_reported_distinctly(client, mail, sql):
    mail.reject = True
    response = register_minimal(client)
    assert response.status_code == 422 and response.json() == {"error": "mail_rejected"}
    assert sql.execute("SELECT status FROM identity.pending_registrations").fetchone() == {"status": "failed"}


# 6. Expiry, replacement, change of address -----------------------------------------------------

def test_the_link_expires_after_24_hours(client, mail, clock, sql):
    started = register_minimal(client).json()
    token = token_from(mail)
    clock.advance(hours=24, seconds=1)
    assert verify(client, token).json() == {"error": "link_expired"}
    assert status(client, started).json()["status"] == "expired"
    assert resend(client, started).json() == {"error": "registration_expired"}
    assert users(sql) == []


def test_resend_replaces_the_link_and_restarts_its_24_hours(client, mail, clock, sql):
    started = register_minimal(client).json()
    old = token_from(mail)
    clock.advance(hours=23)
    resent = resend(client, started)
    assert resent.status_code == 202 and resent.json()["resends_remaining"] == 3  # 5 sends in total
    new = token_from(mail)
    assert new != old and mail.sent[-1].kind == "signup_link"
    assert verify(client, old).json() == {"error": "invalid_link"}  # only the newest link works
    clock.advance(hours=2)  # 25 h after the first email, 2 h after the second
    assert verify(client, new, started).status_code == 201


def test_change_email_cancels_the_pending_registration_and_its_link(client, mail, sql):
    started = register_minimal(client).json()
    token = token_from(mail)
    cancelled = client.post(f"/v1/registrations/{started['registration_id']}/cancel", json={"registration_secret": started["registration_secret"]})
    assert cancelled.status_code == 204
    assert verify(client, token).json() == {"error": "link_replaced"}
    assert status(client, started).json()["status"] == "expired"
    # The corrected address starts a new registration.
    corrected = register_minimal(client, email="corrected@example.org").json()
    assert verify(client, token_from(mail), corrected).json() == {"status": "verified", "email": "corrected@example.org"}
    assert complete(client, corrected).status_code == 201
    assert [user["email"] for user in users(sql)] == ["corrected@example.org"]


def test_change_email_also_invalidates_an_already_verified_registration(client, mail, sql):
    """Changing the address after the link was already clicked (but before "Sign Up") must still
    invalidate that verification: nothing short of re-verifying the new address can complete it."""
    started = register_minimal(client).json()
    assert verify(client, token_from(mail), started).status_code == 201
    assert status(client, started).json()["status"] == "verified"
    cancelled = client.post(f"/v1/registrations/{started['registration_id']}/cancel", json={"registration_secret": started["registration_secret"]})
    assert cancelled.status_code == 204
    assert status(client, started).json()["status"] == "expired"
    not_verified = complete(client, started)
    assert not_verified.status_code == 410 and not_verified.json() == {"error": "registration_expired"}
    assert users(sql) == []


def test_the_secret_is_required_for_status_resend_cancel_and_complete(client, mail):
    started = register_minimal(client).json()
    for action in ("status", "resend", "cancel", "complete"):
        for secret in ("wrong", "", None):
            response = client.post(f"/v1/registrations/{started['registration_id']}/{action}", json={"registration_secret": secret})
            assert response.status_code == 404 and response.json() == {"error": "not_found"}, action
        assert client.post(f"/v1/registrations/not-a-uuid/{action}", json={"registration_secret": "x"}).status_code == 404


def test_someone_else_starting_a_signup_for_my_address_never_gets_my_session(client, mail, sql):
    """Pre-account-takeover: an attacker registers the victim's address with the attacker's password.
    The attacker never sees the link or the code, and the victim opening the attacker's link verifies nothing
    (test_registration_ownership.py). The victim's own registration, verified with its own link in its own
    browser, wins and closes the attacker's."""
    attacker = register_minimal(client, password="attacker password").json()
    attacker_link = token_from(mail)
    victim = register_minimal(client).json()
    victim_link = token_from(mail)
    assert attacker_link != victim_link
    assert verify(client, victim_link, victim).status_code == 201
    assert complete(client, victim).status_code == 201
    [user] = users(sql)
    assert verify_password("a unique passphrase", user["encrypted_password"])
    assert not verify_password("attacker password", user["encrypted_password"])
    assert status(client, attacker).json()["status"] == "expired"
    assert verify(client, attacker_link).json() == {"error": "link_replaced"}
    assert "assertion" not in str(status(client, victim).json())  # verification never hands out a session


def test_retired_code_confirmation_answers_older_clients_clearly(client, mail):
    started = register_minimal(client).json()
    response = client.post(f"/v1/registrations/{started['registration_id']}/confirmation",
                           json={"registration_secret": started["registration_secret"], "code": "12345678"})
    assert response.status_code == 410 and response.json() == {"error": "verification_method_changed"}


# 7. Resend and rate limits --------------------------------------------------------------------

def test_resend_is_spaced_and_capped(client, mail, clock):
    started = register_minimal(client).json()
    too_soon = resend(client, started)
    assert too_soon.status_code == 429 and too_soon.json()["error"] == "resend_too_soon"
    assert 1 <= int(too_soon.headers["Retry-After"]) <= 60
    for _ in range(4):
        clock.advance(seconds=61)
        assert resend(client, started).status_code == 202
    clock.advance(seconds=61)
    assert resend(client, started).json() == {"error": "resend_limit"}
    assert len(mail.sent) == 5


def test_resend_after_verification(client, mail, clock):
    started = register_minimal(client).json()
    verify(client, token_from(mail), started)
    clock.advance(seconds=61)
    response = resend(client, started)
    assert response.status_code == 409 and response.json() == {"error": "already_confirmed"}


def test_registrations_are_rate_limited_per_address_and_per_ip(client):
    for _ in range(5):
        assert register_minimal(client).status_code == 202
    limited = register_minimal(client)
    assert limited.status_code == 429 and limited.json()["error"] == "rate_limited" and "Retry-After" in limited.headers
    for index in range(4):  # the refused request above also counted against this IP
        assert register_minimal(client, email=f"other{index}@example.org").status_code == 202
    assert register_minimal(client, email="one-more@example.org").status_code == 429  # 10 per IP per 10 minutes


def test_link_attempts_are_rate_limited_per_ip(client):
    for _ in range(30):
        assert verify(client, "A" * 43).status_code == 404
    limited = verify(client, "A" * 43)
    assert limited.status_code == 429 and limited.json()["error"] == "rate_limited"


def test_trusted_proxy_hops_use_the_proxy_appended_address(make_client):
    client = make_client(trusted_proxy_hops=1)
    # Spoofed left-most entries do not create fresh buckets: the right-most (proxy-added) entry counts.
    responses = [client.post("/v1/registrations", json={**MINIMAL, "email": f"q{i}@example.org"},
                             headers={"X-Forwarded-For": f"10.0.0.{i}, 198.51.100.9"}) for i in range(11)]
    assert [r.status_code for r in responses].count(429) == 1


# Logging, headers, CORS, readiness -----------------------------------------------------------

def test_logs_never_contain_secrets_tokens_passwords_or_addresses(client, mail, caplog):
    caplog.set_level(logging.DEBUG)
    started = register_minimal(client).json()
    token = token_from(mail)
    verify(client, token)
    status(client, started)
    complete(client, started)
    text = "\n".join(record.getMessage() for record in caplog.records)
    for secret in ("a unique passphrase", started["registration_secret"], token, "new.person@example.org", "example.org"):
        assert secret not in text
    assert "route=/v1/registrations" in text and "route=/v1/registrations/verify" in text
    assert "route=/v1/registrations/{registration_id}/complete" in text


def test_security_headers_and_cors(client):
    for origin in ("tauri://localhost", "http://localhost:3000"):  # the app and this environment's website
        preflight = client.options("/v1/registrations/verify", headers={"Origin": origin, "Access-Control-Request-Method": "POST",
                                                                        "Access-Control-Request-Headers": "content-type"})
        assert preflight.status_code == 200 and preflight.headers["access-control-allow-origin"] == origin
        assert "access-control-allow-credentials" not in preflight.headers
    evil = client.options("/v1/registrations", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
    assert "access-control-allow-origin" not in evil.headers
    response = client.get("/v1/config")
    assert response.headers["cache-control"] == "no-store" and response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["referrer-policy"] == "no-referrer"
    assert response.json() == {"registration_open": True, "email_registration_open": True, "google_available": False, "google_sign_in": False,
                               "google": {"deliveries": ["loopback", "app", "browser"], "sign_in": False},
                               "password": {"min": 8, "max": 128}, "verification": "link_code", "resend_interval": 60,
                               "mail_delivery": "memory", "email_verification": "required"}


def test_links_point_to_the_website_of_this_environment(make_client, mail):
    client = make_client(web_origin="https://dev.billieweather.test/")
    register_minimal(client)
    assert "https://dev.billieweather.test/users/verify-email#token=" in mail.sent[-1].text
    assert client.options("/v1/registrations/verify", headers={"Origin": "https://dev.billieweather.test", "Access-Control-Request-Method": "POST"}
                          ).headers["access-control-allow-origin"] == "https://dev.billieweather.test"


def test_oversized_bodies_are_refused(client):
    response = client.post("/v1/registrations", content=b"{" + b" " * 20000 + b"}", headers={"Content-Type": "application/json"})
    assert response.status_code == 413


def test_not_ready_when_the_identity_schema_is_missing(client, sql):
    services = client.app.state.services
    services.ready, services.problems = False, ("identity schema not migrated",)
    sql.execute("ALTER TABLE identity.schema_migrations RENAME TO schema_migrations_hidden")
    try:
        assert register(client).json() == {"error": "service_not_ready"}
        assert verify(client, "A" * 43).json() == {"error": "service_not_ready"}
        assert client.get("/health").status_code == 503
    finally:
        sql.execute("ALTER TABLE identity.schema_migrations_hidden RENAME TO schema_migrations")
    assert client.get("/health").status_code == 503  # cached until the next write re-checks
    assert register(client).status_code == 202
    assert client.get("/health").json()["status"] == "ok"


def test_purge_erases_expired_password_hashes(client, mail, clock, sql):
    register_minimal(client)
    clock.advance(days=2)
    client.app.state.services.registrations.purge()
    assert sql.execute("SELECT encrypted_password FROM identity.pending_registrations").fetchone()["encrypted_password"] == ""
    clock.advance(days=8)
    client.app.state.services.registrations.purge()
    assert sql.execute("SELECT count(*) AS n FROM identity.pending_registrations").fetchone()["n"] == 0


def test_purge_removes_deleted_user_records_and_keeps_live_and_unlinked_records(client, mail, clock, sql):
    for address in ("removed@example.org", "active@example.org"):
        started = register_minimal(client, email=address).json()
        assert verify(client, token_from(mail), started).status_code == 201
        assert complete(client, started).status_code == 201
    assert register_minimal(client, email="unlinked@example.org").status_code == 202
    removed, active = (user["id"] for user in users(sql))
    for digest, user_id in (("a" * 64, removed), ("b" * 64, active), ("c" * 64, None)):
        sql.execute(
            "INSERT INTO identity.oauth_flows (state_digest, nonce, client_challenge, user_id, expires_at) "
            "VALUES (%s, 'nonce', 'challenge', %s, %s + interval '1 hour')",
            (digest, user_id, clock()),
        )
    sql.execute("DELETE FROM public.memberships WHERE user_id = %s", (removed,))
    sql.execute("DELETE FROM public.users WHERE id = %s", (removed,))

    purge = client.app.state.services.registrations.purge
    assert purge() == 3
    assert purge() == 0
    for table in ("pending_registrations", "oauth_flows"):
        rows = sql.execute(f"SELECT user_id FROM identity.{table} ORDER BY user_id NULLS LAST").fetchall()
        assert [row["user_id"] for row in rows] == [active, None]
    assert sql.execute("SELECT user_id FROM identity.email_verifications").fetchall() == [{"user_id": active}]


def test_retention_command_requires_apply_before_loading_settings(monkeypatch):
    monkeypatch.setattr(maintenance, "get_settings", lambda: pytest.fail("settings loaded without --apply"))
    with pytest.raises(SystemExit, match="2"):
        maintenance.main([])


def test_production_retention_requires_approval_and_restricted_runtime(monkeypatch):
    settings = Settings(identity_env="production", database_url="postgresql://owner@localhost/identity_test")
    monkeypatch.setattr(maintenance, "get_settings", lambda: settings)
    monkeypatch.setenv("BILLIE_DB_ENV", "production")
    monkeypatch.delenv("BILLIE_RELEASE_APPROVAL", raising=False)
    with pytest.raises(RuntimeError, match="BILLIE_RELEASE_APPROVAL"):
        maintenance.main(["--apply"])
    monkeypatch.setenv("BILLIE_RELEASE_APPROVAL", "synthetic-test-reference")
    with pytest.raises(RuntimeError, match="restricted Identity runtime role"):
        maintenance.main(["--apply"])


def test_browser_registration_requires_current_policy_and_retains_acceptance(make_client, mail, sql):
    version = "a" * 64
    browser = {"Origin": "https://billieweather.com"}
    client = make_client(billie_web_policy_version=version)
    for missing in ({}, {"accepted_policy_version": "b" * 64}):
        result = client.post("/v1/registrations", json={**MINIMAL, **missing}, headers=browser)
        assert result.status_code == 422
    assert mail.sent == []
    started = client.post("/v1/registrations", json={**MINIMAL, "accepted_policy_version": version}, headers=browser)
    assert started.status_code == 202
    assert users(sql) == []
    assert verify(client, token_from(mail), started).status_code == 201
    assert complete(client, started.json()).status_code == 201
    receipt = sql.execute("SELECT accepted_policy_version, policy_accepted_at FROM identity.email_verifications").fetchone()
    assert receipt["accepted_policy_version"] == version and receipt["policy_accepted_at"] is not None


def test_a_link_issued_under_older_policies_must_be_requested_again(make_client, mail, sql):
    browser = {"Origin": "https://billieweather.com"}
    old = make_client(billie_web_policy_version="a" * 64)
    old.post("/v1/registrations", json={**MINIMAL, "accepted_policy_version": "a" * 64}, headers=browser)
    token = token_from(mail)
    updated = make_client(billie_web_policy_version="b" * 64)
    assert verify(updated, token).json() == {"error": "link_expired"}
    assert users(sql) == []


def test_a_policy_change_between_verification_and_sign_up_must_be_accepted_again(make_client, mail, sql):
    """An account must never record acceptance of a policy that was superseded before it was created."""
    browser = {"Origin": "https://billieweather.com"}
    old = make_client(billie_web_policy_version="a" * 64)
    started = old.post("/v1/registrations", json={**MINIMAL, "accepted_policy_version": "a" * 64}, headers=browser).json()
    assert verify(old, token_from(mail), started).status_code == 201
    updated = make_client(billie_web_policy_version="b" * 64)
    response = complete(updated, started)
    assert response.status_code == 410 and response.json() == {"error": "registration_expired"}
    assert users(sql) == [] and sql.execute("SELECT count(*) AS n FROM identity.email_verifications").fetchone()["n"] == 0
    row = sql.execute("SELECT status, encrypted_password FROM identity.pending_registrations").fetchone()
    assert row == {"status": "failed", "encrypted_password": ""}
    assert status(updated, started).json()["status"] == "expired"
