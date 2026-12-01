"""Per-IP and per-address rate limits.

`PostgresRateLimiter` (the default) keeps its windows in `identity.rate_limit_windows`, so the
limits hold across every instance of the service. `RateLimiter` keeps them in process memory and
is allowed only outside production (RATE_LIMIT_STORE=memory), for one-process development.

Window semantics. The in-memory limiter is an exact sliding log: at most `count` accepted hits in
any `seconds`-long interval. The shared limiter uses the sliding-window-counter estimate instead
(one row per key, one atomic statement per hit): a hit is accepted while

    hits in the current fixed window (including this one)
      + hits in the previous window * (1 - elapsed fraction of the current window)  <=  count

Within one window this is exactly `count`. Across a boundary it assumes the previous window's hits
were spread evenly, so a burst at the end of one window followed by a burst at the start of the
next is still bounded by roughly `count` (never the 2x of a plain fixed window). Refused hits are
not counted, as before.

Failure policy. Every endpoint these limits protect needs the database anyway, so a limiter that
cannot reach PostgreSQL fails closed: `LimiterUnavailable` (HTTP 503 with Retry-After). It never
lets a request through unlimited. Per-registration limits (resend spacing, code attempts) are
stored with the registration and are unaffected.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import math
import random
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

log = logging.getLogger("identity_api")


@dataclass(frozen=True)
class Limit:
    name: str
    count: int
    seconds: int


LIMITS = {
    "register_ip": Limit("register_ip", 10, 600),
    "register_email": Limit("register_email", 5, 3600),
    "verify_ip": Limit("verify_ip", 30, 600),
    "status_ip": Limit("status_ip", 600, 600),
    "resend_ip": Limit("resend_ip", 10, 600),
    "google_start_ip": Limit("google_start_ip", 20, 600),
    "google_poll_ip": Limit("google_poll_ip", 600, 600),
    "google_finish_ip": Limit("google_finish_ip", 20, 600),
}


class RateLimited(Exception):
    status = 429
    error = "rate_limited"

    def __init__(self, retry_after: float):
        super().__init__("rate limited")
        self.retry_after = max(1, math.ceil(retry_after))


class LimiterUnavailable(RateLimited):
    """The shared limiter could not decide (database error). Fails closed."""
    status = 503
    error = "service_unavailable"

    def __init__(self, retry_after: float = 5):
        super().__init__(retry_after)


class RateLimiter:
    """In-process exact sliding log. Development/tests only; one process, forgotten at restart."""

    def __init__(self, clock=time.monotonic):  # noqa: ANN001
        self._clock = clock
        self._hits: dict[tuple[str, str], deque[float]] = {}
        self._lock = threading.Lock()

    def hit(self, limit_name: str, key: str) -> None:
        limit = LIMITS[limit_name]
        now = self._clock()
        with self._lock:
            hits = self._hits.setdefault((limit_name, key), deque())
            while hits and hits[0] <= now - limit.seconds:
                hits.popleft()
            if len(hits) >= limit.count:
                raise RateLimited(hits[0] + limit.seconds - now)
            hits.append(now)
            if len(self._hits) > 50_000:  # bound memory under abuse
                self._prune(now)

    def _prune(self, now: float) -> None:
        longest = max(limit.seconds for limit in LIMITS.values())
        for key in [k for k, hits in self._hits.items() if not hits or hits[-1] <= now - longest]:
            del self._hits[key]

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


# `now` is the statement time unless a caller (tests) pins it. statement_timestamp() is stable within
# the statement, so every reference below sees the same instant.
_NOW = "COALESCE(%(now)s::double precision, extract(epoch FROM statement_timestamp()))"
_WINDOW = f"floor({_NOW} / %(seconds)s)::bigint"
_HIT = f"""
INSERT INTO identity.rate_limit_windows AS r
    (limit_name, key_digest, window_index, current_count, previous_count, expires_at)
VALUES (%(name)s, %(digest)s, {_WINDOW}, 1, 0, to_timestamp(({_WINDOW} + 2) * %(seconds)s::double precision))
ON CONFLICT (limit_name, key_digest) DO UPDATE SET
    window_index = EXCLUDED.window_index,
    current_count = CASE WHEN r.window_index = EXCLUDED.window_index THEN r.current_count + 1 ELSE 1 END,
    previous_count = CASE WHEN r.window_index = EXCLUDED.window_index THEN r.previous_count
                          WHEN r.window_index = EXCLUDED.window_index - 1 THEN r.current_count ELSE 0 END,
    expires_at = EXCLUDED.expires_at
WHERE (CASE WHEN r.window_index = EXCLUDED.window_index THEN r.current_count ELSE 0 END) + 1
    + (CASE WHEN r.window_index = EXCLUDED.window_index THEN r.previous_count
            WHEN r.window_index = EXCLUDED.window_index - 1 THEN r.current_count ELSE 0 END)
      * (1 - ({_NOW} - EXCLUDED.window_index * %(seconds)s::double precision) / %(seconds)s)
    <= %(count)s
RETURNING r.current_count
"""
_STATE = f"""
SELECT window_index, current_count, previous_count, {_NOW} AS now
FROM identity.rate_limit_windows WHERE limit_name = %(name)s AND key_digest = %(digest)s
"""
_CLEANUP = """
DELETE FROM identity.rate_limit_windows WHERE ctid IN (
    SELECT ctid FROM identity.rate_limit_windows
    WHERE expires_at < COALESCE(to_timestamp(%(now)s::double precision), statement_timestamp())
    LIMIT %(batch)s FOR UPDATE SKIP LOCKED)
"""


def retry_after(limit: Limit, window_index: int, current: int, previous: int, now: float) -> float:
    """Seconds until one more hit would be accepted, under the sliding-window estimate."""
    return max(0.0, _wait(limit, window_index, current, previous, now))


def _wait(limit: Limit, window_index: int, current: int, previous: int, now: float) -> float:
    width = limit.seconds
    start = window_index * width
    elapsed = (now - start) / width
    if elapsed >= 2:
        return 0.0
    if elapsed >= 1:  # the row is from the previous window: its current count is now "previous"
        previous, current, start, elapsed = current, 0, start + width, elapsed - 1
    room = limit.count - 1 - current
    if room >= 0:
        if previous <= room:
            return 0.0
        return start + width * (1 - room / previous) - now
    # The current window is full by itself: wait for the next one, where it becomes "previous".
    need = limit.count - 1
    return start + width + width * (1 - need / current) - now if current > need else start + width - now


class PostgresRateLimiter:
    """Shared limiter in `identity.rate_limit_windows` (see the module docstring)."""

    CLEANUP_EVERY = 200   # on average, one bounded cleanup per this many accepted hits
    CLEANUP_BATCH = 500

    def __init__(self, db, key: bytes, clock: Callable[[], datetime] | None = None):  # noqa: ANN001
        self._db = db
        self._key = key
        self.clock = clock

    def digest(self, limit_name: str, key: str) -> bytes:
        return hmac.new(self._key, f"{limit_name}\0{key}".encode(), hashlib.sha256).digest()

    def _now(self) -> float | None:
        return self.clock().timestamp() if self.clock is not None else None

    def hit(self, limit_name: str, key: str) -> None:
        limit = LIMITS[limit_name]
        params = {"name": limit.name, "digest": self.digest(limit.name, key), "seconds": limit.seconds,
                  "count": limit.count, "now": self._now()}
        try:
            with self._db.pool.connection() as conn:
                accepted = conn.execute(_HIT, params).fetchone()
                if accepted is None:
                    state = conn.execute(_STATE, params).fetchone()
                    wait = limit.seconds if state is None else retry_after(
                        limit, state["window_index"], state["current_count"], state["previous_count"], state["now"])
                    raise RateLimited(wait)
        except RateLimited:
            raise
        except Exception as error:  # noqa: BLE001 - fail closed, never print values
            log.error("rate_limiter_unavailable limit=%s error=%s", limit.name, type(error).__name__)
            raise LimiterUnavailable() from None
        if random.random() < 1 / self.CLEANUP_EVERY:  # noqa: S311 - scheduling, not security
            self.cleanup()

    def cleanup(self, batch: int | None = None) -> int:
        """Deletes up to `batch` expired rows; concurrent cleanups skip each other's rows. Never raises."""
        try:
            with self._db.pool.connection() as conn:
                return conn.execute(_CLEANUP, {"now": self._now(), "batch": batch or self.CLEANUP_BATCH}).rowcount
        except Exception as error:  # noqa: BLE001 - best effort
            log.warning("rate_limit_cleanup_failed error=%s", type(error).__name__)
            return 0

    def reset(self) -> None:
        with self._db.pool.connection() as conn:
            conn.execute("DELETE FROM identity.rate_limit_windows")
