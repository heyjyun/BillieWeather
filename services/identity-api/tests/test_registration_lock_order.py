"""Lock order of the sign-up steps (verification lead VL2-8, nightly row 33): every step that ends or supersedes
registrations of one address takes the address advisory lock first and the row lock second, so concurrent steps
can never wait on each other in a cycle. Adapted from docs/campaigns/fable-deep-architecture/patches/vl2/b/
test_vl2b_identity_races.py (which reproduced a DeadlockDetected with complete() taking the row first) to the
registration-ownership contract (verify needs the registration's id and secret). Mail is MOCKED (MemoryMailer)."""
from __future__ import annotations

import threading
import time

from identity_api.errors import ApiError
from identity_api.registration import RegistrationInput, RegistrationService
from conftest import token_from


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
    """Widen the window between loading the row (row lock) and the rest of the step, deterministically."""
    original = service._load

    def slow(conn, registration_id, secret):
        row = original(conn, registration_id, secret)
        time.sleep(delay)
        return row

    service._load = slow


def test_reclick_of_the_link_while_the_client_completes(db, settings, mail, pwned, clock, sql):
    service = _service(db, settings, mail, pwned, clock)
    started, link = _start(service, mail, "relick@example.org")
    assert service.verify(link, started["registration_id"], started["registration_secret"])["status"] == "verified"
    completer = _service(db, settings, mail, pwned, clock)
    _slow_load(completer)

    def do_complete():
        return completer.complete(started["registration_id"], started["registration_secret"])

    def do_verify():
        time.sleep(0.3)  # complete() already holds the row lock, not yet the address lock
        return service.verify(link, started["registration_id"], started["registration_secret"])

    outcomes = _run(do_complete, do_verify)
    print("re-click vs complete:", outcomes)
    assert sorted(outcomes) == ["completed", "link_used"], outcomes


def test_two_verified_registrations_completed_at_once(db, settings, mail, pwned, clock, sql):
    service = _service(db, settings, mail, pwned, clock)
    a, link_a = _start(service, mail, "twice@example.org")
    assert service.verify(link_a, a["registration_id"], a["registration_secret"])["status"] == "verified"
    b, link_b = _start(service, mail, "twice@example.org")
    assert service.verify(link_b, b["registration_id"], b["registration_secret"])["status"] == "verified"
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
