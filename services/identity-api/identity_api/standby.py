"""Read-only standby and fenced cloud writes for the Identity API (mirror of lib/billie_standby.rb and
lib/billie_write_fence.rb; docs/campaigns/local-first-production/APP_CHANGES.md).

The edge tells Cloud Run what it may do with ``x-billie-standby: readonly | write`` (+ ``x-billie-epoch``,
``x-billie-standby-age-seconds``). ``OriginGuardMiddleware`` publishes those only for a request that proved the origin
secret (``scope["billie_edge"]``). Modes:

* readonly: BILLIE_STANDBY_MODE=readonly, a trusted ``readonly`` header, or BILLIE_STANDBY_ROLE=standby without a
  trusted ``write`` header carrying a valid epoch.
* write: ``write`` + epoch. Every write transaction then checks the Neon fence (``check_fence``) and aborts unless
  ``billie_release.write_fence`` says that epoch is owned by ``cloud``.
* normal: everything else.

Read-only refuses every state-changing endpoint. Registration, the Google flows (including the browser callback, which
records the flow) and the sign-in assertion all write (rate-limit windows, registrations, oauth_flows, users), so
none of them can run on the standby copy. Sign-in itself happens in Rails against the same copy.
"""
from __future__ import annotations

import contextvars
import json
import os
import re
from collections.abc import Mapping

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
# GET endpoints that still write (the Google callback records the provider result in identity.oauth_flows).
WRITING_GETS = {"/v1/google/callback"}
RETRY_AFTER = 300
MAX_AGE = 366 * 24 * 3600
EDGE_HEADERS = {b"x-billie-standby": "standby", b"x-billie-epoch": "epoch", b"x-billie-writer": "writer",
                b"x-billie-standby-age-seconds": "age"}

# Epoch of the request being served while in write mode; read by Database.transaction.
FENCE_EPOCH: contextvars.ContextVar[int | None] = contextvars.ContextVar("billie_fence_epoch", default=None)


# True while a read-only request is served: Database.transaction then starts every transaction READ ONLY, so a GET
# that writes fails at the database instead of committing (transaction-scoped: nothing leaks through a pooler).
READONLY: contextvars.ContextVar[bool] = contextvars.ContextVar("billie_standby_readonly", default=False)


class Fenced(RuntimeError):
    """This instance no longer owns Production writes."""


def env_readonly(environ: Mapping[str, str]) -> bool:
    return environ.get("BILLIE_STANDBY_MODE", "").strip().lower() == "readonly"


def standby_role(environ: Mapping[str, str]) -> bool:
    return environ.get("BILLIE_STANDBY_ROLE", "").strip().lower() == "standby"


def parse_epoch(value: str | None) -> int | None:
    text = (value or "").strip()
    if not re.fullmatch(r"\d{1,18}", text):
        return None
    number = int(text)
    return number if 1 <= number <= 2**62 else None


def parse_age(value: str | None) -> int | None:
    text = (value or "").strip()
    return min(int(text), MAX_AGE) if re.fullmatch(r"\d{1,9}", text) else None


def message(age: int | None) -> str:
    if age is None:
        freshness = "data may be out of date"
    else:
        minutes = max(-(-age // 60), 1)
        freshness = f"data may be up to {minutes} {'minute' if minutes == 1 else 'minutes'} old"
    return f"BillieWeather is running on its standby copy; {freshness}; changes are paused."


def decide(edge: Mapping[str, str] | None, environ: Mapping[str, str]) -> tuple[str, int | None, int | None]:
    """(mode, epoch, age) for one request; mode is normal, readonly or write."""
    edge = edge or {}
    epoch = parse_epoch(edge.get("epoch"))
    age = parse_age(edge.get("age"))
    if env_readonly(environ) or edge.get("standby") == "readonly":
        return "readonly", epoch, age
    if edge.get("standby") == "write":
        return ("write" if epoch else "readonly"), epoch, age
    return ("readonly" if standby_role(environ) else "normal"), epoch, age


def check_fence(conn, epoch: int) -> None:  # noqa: ANN001
    """Inside the transaction: SELECT ... FOR SHARE, claim a newer epoch, then require epoch == ours and writer cloud."""
    row = conn.execute("SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1 FOR SHARE").fetchone()
    if row and epoch > int(row["epoch"]):
        conn.execute("UPDATE billie_release.write_fence SET epoch = %s, writer = 'cloud', updated_at = now() "
                     "WHERE id = 1 AND epoch < %s", (epoch, epoch))
        row = conn.execute("SELECT epoch, writer FROM billie_release.write_fence WHERE id = 1 FOR SHARE").fetchone()
    if not row or int(row["epoch"]) != epoch or row["writer"] != "cloud":
        raise Fenced("write fence: this instance no longer owns Production writes")


class StandbyMiddleware:
    """Pure ASGI. Sits just inside OriginGuardMiddleware."""

    def __init__(self, app, environ: Mapping[str, str] | None = None):  # noqa: ANN001
        self.app = app
        self.environ = os.environ if environ is None else environ

    async def __call__(self, scope, receive, send):  # noqa: ANN001
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        mode, epoch, age = decide(scope.get("billie_edge"), self.environ)
        if mode == "normal":
            return await self.app(scope, receive, send)
        writes = scope["type"] == "websocket" or scope["method"] not in SAFE_METHODS or scope["path"] in WRITING_GETS
        if mode == "readonly":
            if writes:
                return await self._refuse(scope, send, "standby_readonly", message(age))
            token = READONLY.set(True)
            try:
                return await self.app(scope, receive, send)
            finally:
                READONLY.reset(token)
        if not writes:
            return await self.app(scope, receive, send)  # reads are never fenced
        token = FENCE_EPOCH.set(epoch)
        try:
            await self.app(scope, receive, send)
        finally:
            FENCE_EPOCH.reset(token)

    @staticmethod
    async def _refuse(scope, send, error: str, text: str):  # noqa: ANN001
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1013})
            return
        body = json.dumps({"error": error, "message": text, "retry_after": RETRY_AFTER}).encode()
        await send({"type": "http.response.start", "status": 503, "headers": [
            (b"content-type", b"application/json"), (b"retry-after", str(RETRY_AFTER).encode()), (b"cache-control", b"no-store")]})
        await send({"type": "http.response.body", "body": body})
