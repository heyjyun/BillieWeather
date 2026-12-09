"""Job lease enforcement (D4): signed lease file, epoch, expiry, tampering, clock skew, lease lost mid-job, Cloud fence."""
from __future__ import annotations

import json
import os
import time

import pytest
from job_lease_helper import KEY, write_lease

from identity_api import job_guard, maintenance, mailer


@pytest.fixture(autouse=True)
def _clean_enforcement():
    job_guard.stop_enforcing()
    yield
    job_guard.stop_enforcing()


def env_for(path, epoch="7", **extra):
    return {"BILLIE_JOB_EPOCH": epoch, "BILLIE_JOB_LEASE_FILE": path, "BILLIE_DB_PROVIDER": "local-production", **extra}


def test_valid_lease_with_integrity_field_and_with_hmac(tmp_path):
    assert job_guard.verify_lease(write_lease(tmp_path), 7)["epoch"] == 7
    path = write_lease(tmp_path, key=KEY)
    keyed = {"BILLIE_JOB_LEASE_KEY": KEY.decode()}
    assert job_guard.verify_lease(path, 7, env=keyed)["sig"].startswith("hmac-sha256:")


def test_hmac_key_present_rejects_unkeyed_and_wrong_key(tmp_path):
    keyed = {"BILLIE_JOB_LEASE_KEY": KEY.decode()}
    with pytest.raises(job_guard.Refused, match="signature"):
        job_guard.verify_lease(write_lease(tmp_path), 7, env=keyed)  # sha256 integrity only: not accepted when a key exists
    with pytest.raises(job_guard.Refused, match="signature"):
        job_guard.verify_lease(write_lease(tmp_path, key=b"another-key-another-key-another-k"), 7, env=keyed)
    with pytest.raises(job_guard.Refused, match="signature"):
        job_guard.verify_lease(write_lease(tmp_path, key=KEY), 7)  # file keyed but the reader has no key


def test_expired_missing_wrong_epoch_closed(tmp_path):
    with pytest.raises(job_guard.Refused, match="expired"):
        job_guard.verify_lease(write_lease(tmp_path, valid_for=-1), 7)
    with pytest.raises(job_guard.Refused, match="cannot be read"):
        job_guard.verify_lease(str(tmp_path / "missing.json"), 7)
    with pytest.raises(job_guard.Refused, match="epoch"):
        job_guard.verify_lease(write_lease(tmp_path), 6)
    with pytest.raises(job_guard.Refused, match="epoch"):
        job_guard.verify_lease(write_lease(tmp_path, epoch=8), 7)
    with pytest.raises(job_guard.Refused, match="not local|closed"):
        job_guard.verify_lease(write_lease(tmp_path, writable=False), 7)


def test_min_epoch_mode_for_long_running_services(tmp_path):
    env = {"BILLIE_JOB_EPOCH_MODE": "min"}
    assert job_guard.verify_lease(write_lease(tmp_path, epoch=9), 7, env=env)["epoch"] == 9
    with pytest.raises(job_guard.Refused, match="older"):
        job_guard.verify_lease(write_lease(tmp_path, epoch=6), 7, env=env)


@pytest.mark.parametrize("field,value", [("epoch", 8), ("valid_until_ms", 99999999999999), ("writable", False), ("writer", "cloud")])
def test_tampered_file_is_refused(tmp_path, field, value):
    path = write_lease(tmp_path, mutate=lambda d: d.update({field: value}))
    with pytest.raises(job_guard.Refused):
        job_guard.verify_lease(path, 8 if field == "epoch" else 7)


def test_garbage_and_permissions(tmp_path):
    bad = tmp_path / "bad.json"
    bad.write_text("{not json")
    os.chmod(bad, 0o644)
    with pytest.raises(job_guard.Refused, match="JSON"):
        job_guard.verify_lease(str(bad), 7)
    bad.write_text(json.dumps({"epoch": 7}))
    with pytest.raises(job_guard.Refused, match="malformed"):
        job_guard.verify_lease(str(bad), 7)
    loose = write_lease(tmp_path, name="loose.json")
    os.chmod(loose, 0o666)
    with pytest.raises(job_guard.Refused, match="writable by others"):
        job_guard.verify_lease(loose, 7)


def test_clock_skew_and_stale_files(tmp_path):
    with pytest.raises(job_guard.Refused, match="future"):
        job_guard.verify_lease(write_lease(tmp_path, issued_offset=30), 7)       # agent clock ahead of ours
    assert job_guard.verify_lease(write_lease(tmp_path, issued_offset=2), 7)       # within the 5 s tolerance
    with pytest.raises(job_guard.Refused, match="stale"):
        job_guard.verify_lease(write_lease(tmp_path, issued_offset=-120, valid_for=300), 7)   # agent stopped refreshing
    with pytest.raises(job_guard.Refused, match="implausibly"):
        job_guard.verify_lease(write_lease(tmp_path, valid_for=3600), 7)
    # a wall clock that jumped forward past the lease makes it expire for the reader
    path = write_lease(tmp_path, valid_for=30)
    with pytest.raises(job_guard.Refused, match="stale|expired"):
        job_guard.verify_lease(path, 7, now=time.time() + 100)


def test_check_in_job_process_and_exit_codes(db, tmp_path):
    path = write_lease(tmp_path)
    assert job_guard.check(db, env_for(path)) == 7
    with pytest.raises(job_guard.Refused):
        job_guard.check(db, env_for(path, epoch="6"))
    assert job_guard.refused_exit_code(env_for(path)) == 3
    assert job_guard.refused_exit_code({"BILLIE_JOB_FENCE": "1", "BILLIE_JOB_EPOCH": "4"}) == 0


def test_lease_lost_mid_job_rolls_back_without_commit(db, tmp_path):
    path = write_lease(tmp_path)
    job_guard.enforce(env_for(path))
    with db.transaction() as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS public.job_lease_probe (n int)")
        conn.execute("DELETE FROM public.job_lease_probe")
    try:
        with db.transaction() as conn:           # lease valid: commits
            conn.execute("INSERT INTO public.job_lease_probe VALUES (1)")
        write_lease(tmp_path, writable=False)    # the agent revokes the lease while the job runs
        with pytest.raises(job_guard.Refused):
            with db.transaction() as conn:
                conn.execute("INSERT INTO public.job_lease_probe VALUES (2)")
    finally:
        job_guard.stop_enforcing()
        with db.transaction() as conn:
            rows = [r["n"] for r in conn.execute("SELECT n FROM public.job_lease_probe ORDER BY n").fetchall()]
            conn.execute("DROP TABLE public.job_lease_probe")
    assert rows == [1]


def test_side_effect_guard_blocks_email_after_lease_loss(tmp_path):
    path = write_lease(tmp_path)
    sent = []

    class Client:
        def post(self, *a, **k):
            sent.append(1)
            raise AssertionError("must not be reached")

    m = mailer.PostmarkMailer("token", "noreply@example.com", client=Client())
    msg = mailer.Message(to="a@example.com", subject="s", text="t", html="h", kind="verification")
    job_guard.enforce(env_for(path))
    write_lease(tmp_path, valid_for=-1)
    with pytest.raises(job_guard.Refused, match="e-mail"):
        m.send(msg)
    assert sent == []
    job_guard.stop_enforcing()
    job_guard.guard_side_effect("e-mail")  # not enforcing: no-op


def test_cloud_fence_epoch_mismatch_exits_zero_without_effects(db):
    with db.transaction() as conn:
        conn.execute("CREATE SCHEMA IF NOT EXISTS billie_release")
        conn.execute("DROP TABLE IF EXISTS billie_release.write_fence")
        conn.execute("CREATE TABLE billie_release.write_fence (id int PRIMARY KEY, epoch bigint, writer text)")
        conn.execute("INSERT INTO billie_release.write_fence VALUES (1, 4, 'cloud')")
        conn.execute("CREATE TABLE IF NOT EXISTS public.job_fence_probe (n int)")
        conn.execute("DELETE FROM public.job_fence_probe")
    try:
        fence = {"BILLIE_JOB_EPOCH": "4", "BILLIE_JOB_FENCE": "1"}
        assert job_guard.check(db, fence) == 4
        job_guard.enforce(fence)
        with db.transaction() as conn:
            conn.execute("INSERT INTO public.job_fence_probe VALUES (1)")
        with db.transaction() as conn:   # the Mac fails back: epoch bumped, writer none
            conn.execute("UPDATE billie_release.write_fence SET epoch = 5, writer = 'none'")
        with pytest.raises(job_guard.Refused):
            with db.transaction() as conn:
                conn.execute("INSERT INTO public.job_fence_probe VALUES (2)")
        with pytest.raises(job_guard.Refused):
            job_guard.check(db, fence)
        assert job_guard.refused_exit_code(fence) == 0
        with pytest.raises(job_guard.Refused):
            job_guard.check(db, fence | {"BILLIE_JOB_EPOCH": "5"})   # right epoch, but writer is not cloud
    finally:
        job_guard.stop_enforcing()
        with db.transaction() as conn:
            rows = [r["n"] for r in conn.execute("SELECT n FROM public.job_fence_probe").fetchall()]
            conn.execute("DROP TABLE public.job_fence_probe")
            conn.execute("DROP SCHEMA billie_release CASCADE")
    assert rows == [1]


def test_maintenance_refused_returns_exit_code(monkeypatch, tmp_path):
    called = []
    monkeypatch.setattr(maintenance, "purge_registrations", lambda *a: called.append(1) or 0)
    monkeypatch.setenv("BILLIE_JOB_EPOCH", "7")
    monkeypatch.setenv("BILLIE_JOB_LEASE_FILE", str(tmp_path / "missing.json"))
    monkeypatch.setenv("IDENTITY_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", os.environ["IDENTITY_TEST_DATABASE_URL"])
    assert maintenance.main(["--apply"]) == 3
    assert called == []
