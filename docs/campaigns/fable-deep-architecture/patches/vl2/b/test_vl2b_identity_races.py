"""VL2-b adversarial: identity-api rows 31-33 (NUL/control/overlong passwords; policy race; concurrent verify/complete).

Run from services/identity-api: IDENTITY_TEST_DATABASE_URL=... uv run --frozen pytest tests/test_vl2b_identity_races.py -q -s
"""
from __future__ import annotations

import threading
import time

from identity_api.errors import ApiError
from identity_api.registration import RegistrationInput, RegistrationService
from identity_api.validation import password_errors
from identity_api.passwords import hash_password, verify_password
from conftest import token_from


def test_password_rules_for_control_and_overlong_input():
    assert password_errors("abc\x00defghij", None) == {"password": ["invalid"]}
    # NUL after byte 72 (past bcrypt truncation) is still refused, matching Ruby (which raises on any NUL).
    assert password_errors("x" * 80 + "\x00", None) == {"password": ["invalid"]}
    print("control chars:", password_errors("abc\x01\x7f\u0085defgh", None), "overlong:", password_errors("x" * 129, None))
    # Multibyte: 128 chars of 4 bytes = 512 bytes, accepted by length rule; hash uses first 72 bytes.
    long_mb = "😀" * 100
    assert password_errors(long_mb, None) == {}
    h = hash_password(long_mb, 4)
    assert verify_password(long_mb, h)
    assert verify_password("😀" * 18 + "different tail", h), "bytes past 72 are ignored (same as Ruby bcrypt)"
    assert verify_password("abc\x00", h) is False


def _service(db, settings, mail, pwned, clock):
    return RegistrationService(db, settings, mail, pwned, clock)


def _start(service, mail, email):
    started = service.register(RegistrationInput(email=email, password="a unique passphrase", password_confirmation=None, usage_region=None))
    return started, token_from(mail)


def _run(*fns):
    outcomes = []
    lock = threading.Lock()

    def wrap(fn):
        try:
            r = fn()
            out = r.get("status") if isinstance(r, dict) else r
        except ApiError as e:
            out = e.code
        except Exception as e:  # noqa: BLE001 - a deadlock surfaces as a database error
            out = type(e).__name__
        with lock:
            outcomes.append(out)

    threads = [threading.Thread(target=wrap, args=(fn,)) for fn in fns]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    return outcomes


def _slow_load(service, delay=1.0):
    """complete() locks its row in _load, then takes the address lock. Widen that window deterministically."""
    original = service._load

    def slow(conn, registration_id, secret):
        row = original(conn, registration_id, secret)
        time.sleep(delay)
        return row

    service._load = slow


def test_relick_of_the_link_while_the_client_completes(db, settings, mail, pwned, clock, sql):
    service = _service(db, settings, mail, pwned, clock)
    started, link = _start(service, mail, "relick@example.org")
    assert service.verify(link)["status"] == "verified"
    completer = _service(db, settings, mail, pwned, clock)
    _slow_load(completer)

    def do_complete():
        return completer.complete(started["registration_id"], started["registration_secret"])

    def do_verify():
        time.sleep(0.3)  # complete() already holds the row lock, not yet the address lock
        return service.verify(link)

    outcomes = _run(do_complete, do_verify)
    print("re-click vs complete:", outcomes)
    assert sorted(outcomes) == ["completed", "link_used"], outcomes


def test_two_verified_registrations_completed_at_once(db, settings, mail, pwned, clock, sql):
    service = _service(db, settings, mail, pwned, clock)
    a, link_a = _start(service, mail, "twice@example.org")
    assert service.verify(link_a)["status"] == "verified"
    b, link_b = _start(service, mail, "twice@example.org")
    assert service.verify(link_b)["status"] == "verified"
    rows = sql.execute("SELECT status FROM identity.pending_registrations WHERE email = 'twice@example.org'").fetchall()
    print("statuses before complete:", sorted(r["status"] for r in rows))
    s1, s2 = _service(db, settings, mail, pwned, clock), _service(db, settings, mail, pwned, clock)
    _slow_load(s1)
    _slow_load(s2)
    outcomes = _run(lambda: s1.complete(a["registration_id"], a["registration_secret"]),
                    lambda: s2.complete(b["registration_id"], b["registration_secret"]))
    print("two completes:", outcomes)
    n = sql.execute("SELECT count(*) AS n FROM public.users").fetchone()["n"]
    assert n == 1
    assert "completed" in outcomes and all(o in ("completed", "email_taken", "registration_expired") for o in outcomes), outcomes


def test_policy_changes_between_register_and_verify_and_app_registrations(db, settings, mail, pwned, clock, sql):
    old = settings.model_copy(update={"billie_web_policy_version": "a" * 64})
    new = settings.model_copy(update={"billie_web_policy_version": "b" * 64})
    s_old, s_new = _service(db, old, mail, pwned, clock), _service(db, new, mail, pwned, clock)
    started = s_old.register(RegistrationInput(email="pol@example.org", password="a unique passphrase", password_confirmation=None,
                                               usage_region=None, accepted_policy_version="a" * 64))
    link = token_from(mail)
    try:
        s_new.verify(link)
        verified = "verified"
    except ApiError as e:
        verified = e.code
    assert verified == "link_expired"
    # A registration with no accepted version (app client) completes and records no acceptance at all.
    s2 = s_old.register(RegistrationInput(email="app@example.org", password="a unique passphrase", password_confirmation=None, usage_region=None))
    s_new.verify(token_from(mail))
    s_new.complete(s2["registration_id"], s2["registration_secret"])
    rec = sql.execute("SELECT accepted_policy_version FROM identity.email_verifications ev JOIN public.users u ON u.id = ev.user_id "
                      "WHERE u.email = 'app@example.org'").fetchone()
    print("app-started registration accepted_policy_version:", rec)
