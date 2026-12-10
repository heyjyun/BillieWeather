"""users.password_chosen_at (Rails migration 20261210040000): set only when a person chose the password.

Rails asks for the password before an irreversible action only when this is known; NULL means "not known" and
requires a stronger proof (docs/architecture/account-reauthentication.md). Mail delivery is mocked."""
from __future__ import annotations

import pytest

from identity_api import accounts
from registration_helpers import code_from, complete, verify_code

DETAILS = {"email": "chooser@example.org", "password": "a passphrase I chose", "locale": "en"}


@pytest.fixture(autouse=True)
def provenance_column(sql):
    # A test database created before the column existed (the fixture schema is only loaded into an empty one).
    sql.execute("ALTER TABLE public.users ADD COLUMN IF NOT EXISTS password_chosen_at timestamp(6) without time zone")
    accounts._provenance_column = None
    yield
    accounts._provenance_column = None


def test_email_sign_up_records_that_the_person_chose_the_password(client, mail, sql):
    started = client.post("/v1/registrations", json=DETAILS).json()
    assert verify_code(client, started, code_from(mail)).status_code == 200
    assert complete(client, started).status_code == 201
    user = sql.execute("SELECT password_chosen_at, created_at FROM public.users").fetchone()
    assert user["password_chosen_at"] is not None
    assert abs((user["password_chosen_at"] - user["created_at"]).total_seconds()) < 5  # UTC without zone, like created_at


def test_development_sign_up_without_verification_records_it_too(make_client, sql):
    client = make_client(email_verification_required=False, identity_env="development")
    assert client.post("/v1/registrations", json=DETAILS).status_code == 201
    assert sql.execute("SELECT password_chosen_at FROM public.users").fetchone()["password_chosen_at"] is not None


def test_an_account_created_without_saying_so_stays_unknown(db, sql):
    """The default: a generated password (Google sign-up without one) is never recorded as chosen."""
    with db.transaction() as conn:
        created = accounts.create_account(conn, email="generated@example.org", encrypted_password="$2a$04$" + "x" * 53, usage_region=None,
                                          nickname=None, locale=None, google_uid="google-uid-1")
    assert sql.execute("SELECT password_chosen_at FROM public.users WHERE id = %s", (created.user_id,)).fetchone()["password_chosen_at"] is None
    with db.transaction() as conn:
        accounts.mark_password_chosen(conn, created.user_id)  # e.g. the person typed the password to link Google
    assert sql.execute("SELECT password_chosen_at FROM public.users WHERE id = %s", (created.user_id,)).fetchone()["password_chosen_at"] is not None


def test_sign_up_still_works_when_this_service_is_released_before_the_rails_migration(client, mail, sql):
    sql.execute("ALTER TABLE public.users RENAME COLUMN password_chosen_at TO password_chosen_at_not_yet")
    accounts._provenance_column = None
    try:
        started = client.post("/v1/registrations", json=DETAILS).json()
        assert verify_code(client, started, code_from(mail)).status_code == 200
        assert complete(client, started).status_code == 201
        assert sql.execute("SELECT count(*) AS n FROM public.users").fetchone()["n"] == 1
    finally:
        sql.execute("ALTER TABLE public.users RENAME COLUMN password_chosen_at_not_yet TO password_chosen_at")
