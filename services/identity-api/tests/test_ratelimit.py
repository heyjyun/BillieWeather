"""The shared PostgreSQL rate limiter: atomicity across processes, window semantics, cleanup, failure."""
from __future__ import annotations

import multiprocessing
import time
from contextlib import contextmanager
from datetime import UTC, datetime

import psycopg
import pytest

from identity_api.db import Database
from identity_api.ratelimit import LIMITS, LimiterUnavailable, PostgresRateLimiter, RateLimited, retry_after

KEY = b"k" * 40
# A fixed instant 30 s into a 600 s window and an hour window, so no test crosses a boundary by accident.
START = 1_795_000_000 - (1_795_000_000 % 3600) + 30


class Pinned:
    def __init__(self, at: float):
        self.at = at

    def __call__(self) -> datetime:
        return datetime.fromtimestamp(self.at, UTC)


@pytest.fixture
def limiter(db):
    with db.pool.connection() as conn:
        conn.execute("TRUNCATE identity.rate_limit_windows")
    return PostgresRateLimiter(db, KEY, Pinned(START))


def accepted(limiter, name: str, key: str, times: int) -> int:
    count = 0
    for _ in range(times):
        try:
            limiter.hit(name, key)
            count += 1
        except RateLimited:
            pass
    return count


def test_exactly_count_per_window_and_refusals_do_not_count(limiter):
    assert accepted(limiter, "register_ip", "203.0.113.1", 25) == 10
    with pytest.raises(RateLimited) as refused:
        limiter.hit("register_ip", "203.0.113.1")
    assert refused.value.status == 429
    # The full window carries into the next one: 10 * (1 - f) <= 9 needs f >= 0.1, so 570 s + 60 s.
    assert refused.value.retry_after == 630
    assert accepted(limiter, "register_ip", "203.0.113.2", 1) == 1  # other keys are independent
    assert accepted(limiter, "confirm_ip", "203.0.113.1", 1) == 1   # and other limits


def test_sliding_estimate_carries_the_previous_window(limiter):
    limiter.clock.at = START - 30 + 590           # last 10 s of a window
    assert accepted(limiter, "register_ip", "ip", 10) == 10
    limiter.clock.at = START - 30 + 660           # 10 % into the next one: 10 * 0.9 = 9 still count
    assert accepted(limiter, "register_ip", "ip", 5) == 1
    with pytest.raises(RateLimited) as refused:
        limiter.hit("register_ip", "ip")
    # 1 + 10 * (1 - f) <= 9 needs f >= 0.2, i.e. 60 s more.
    assert refused.value.retry_after == 60
    limiter.clock.at += 60
    assert accepted(limiter, "register_ip", "ip", 1) == 1
    limiter.clock.at = START - 30 + 1800          # two windows later nothing is left
    assert accepted(limiter, "register_ip", "ip", 12) == 10


def test_retry_after_formula():
    limit = LIMITS["register_ip"]  # 10 per 600 s
    assert retry_after(limit, 0, 3, 0, 100) == 0
    assert retry_after(limit, 0, 10, 0, 100) == 560
    assert retry_after(limit, 0, 10, 0, 1300) == 0
    assert retry_after(limit, 1, 1, 10, 660) == pytest.approx(60)
    assert retry_after(limit, 0, 10, 0, 650) == pytest.approx(10)  # row from the previous window
    assert retry_after(limit, 0, 10, 0, 700) == 0


def test_keys_are_stored_only_as_digests(limiter, sql):
    limiter.hit("register_email", "person@example.org")
    row = sql.execute("SELECT limit_name, key_digest, current_count, previous_count, expires_at FROM identity.rate_limit_windows").fetchone()
    assert row["limit_name"] == "register_email" and len(row["key_digest"]) == 32
    assert b"person" not in bytes(row["key_digest"]) and row["key_digest"] == limiter.digest("register_email", "person@example.org")
    assert limiter.digest("register_email", "x") != PostgresRateLimiter(None, b"other" * 8).digest("register_email", "x")
    assert row["expires_at"].timestamp() == (START // 3600 + 2) * 3600


def test_cleanup_is_bounded_and_removes_only_expired_rows(limiter, sql):
    for index in range(30):
        limiter.hit("google_start_ip", f"old-{index}")
    limiter.clock.at = START + 1200
    limiter.hit("google_start_ip", "fresh")
    assert limiter.cleanup(batch=20) == 20
    assert limiter.cleanup(batch=20) == 10
    assert limiter.cleanup() == 0
    assert sql.execute("SELECT count(*) AS n FROM identity.rate_limit_windows").fetchone()["n"] == 1


class BrokenPool:
    @contextmanager
    def connection(self):
        raise psycopg.OperationalError("connection refused")
        yield


class BrokenDb:
    pool = BrokenPool()


def test_database_errors_fail_closed(caplog):
    broken = PostgresRateLimiter(BrokenDb(), KEY)
    with pytest.raises(LimiterUnavailable) as refused:
        broken.hit("register_ip", "203.0.113.9")
    assert refused.value.status == 503 and refused.value.retry_after == 5
    assert "203.0.113.9" not in caplog.text and "OperationalError" in caplog.text
    assert broken.cleanup() == 0


def test_http_returns_503_when_the_limiter_cannot_decide(client):
    client.app.state.services.limiter = PostgresRateLimiter(BrokenDb(), KEY)
    response = client.post("/v1/registrations", json={"email": "a@example.org"})
    assert response.status_code == 503 and response.json()["error"] == "service_unavailable"
    assert response.headers["Retry-After"] == "5"


def _worker(url: str, name: str, key: str, hits: int, at: float, start, results) -> None:  # noqa: ANN001
    database = Database(url, max_size=2)
    database.open()
    limiter = PostgresRateLimiter(database, KEY, Pinned(at))
    start.wait()
    accepted_here = 0
    for _ in range(hits):
        try:
            limiter.hit(name, key)
            accepted_here += 1
        except RateLimited:
            pass
    database.close()
    results.put(accepted_here)


@pytest.mark.parametrize(("name", "processes", "hits"), [("google_start_ip", 8, 20), ("google_poll_ip", 8, 100)])
def test_processes_racing_on_one_key_accept_exactly_count(database_url, limiter, name, processes, hits):
    context = multiprocessing.get_context("spawn")
    start, results = context.Barrier(processes), context.Queue()
    workers = [context.Process(target=_worker, args=(database_url, name, "198.51.100.1", hits, START, start, results))
               for _ in range(processes)]
    began = time.perf_counter()
    for worker in workers:
        worker.start()
    totals = [results.get(timeout=120) for _ in workers]
    for worker in workers:
        worker.join(timeout=30)
    elapsed = time.perf_counter() - began
    assert sum(totals) == LIMITS[name].count, totals
    print(f"\n{name}: {processes} processes x {hits} hits -> {sum(totals)} accepted in {elapsed:.2f}s")
