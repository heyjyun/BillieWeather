"""Let only the BillieWeather edge Worker (ops/cloudflare/worker.mjs) reach the Cloud Run origin directly.

Off unless BILLIE_ORIGIN_AUTH_SECRET is set. When on:

* a request without the matching ``x-billie-origin-auth`` header gets 403 (constant-time comparison;
  BILLIE_ORIGIN_AUTH_SECRET_PREVIOUS is also accepted during rotation);
* only GET/HEAD ``/health`` is exempt, because Cloud Run's startup probe reaches the container directly;
* for an authenticated request the Worker's ``x-billie-client-ip`` replaces ``x-forwarded-for`` (and the
  other client-supplied forwarding headers are dropped), so ``client_ip(request, TRUSTED_PROXY_HOPS=1)``
  sees the real client instead of a Cloudflare egress address shared by every user;
* the edge's standby headers (``x-billie-standby``, ``x-billie-epoch``, ``x-billie-writer``,
  ``x-billie-standby-age-seconds``) are always removed and, only for an authenticated request, published as
  ``scope["billie_edge"]`` for StandbyMiddleware, so a client can never set them;
* ``x-forwarded-host`` must be listed in BILLIE_PUBLIC_HOSTS when that is set.

Pure ASGI, so request bodies stream through untouched. Values are never logged.
"""
from __future__ import annotations

import hmac
import ipaddress
import os
import re
from collections.abc import Mapping

AUTH = b"x-billie-origin-auth"
CLIENT_IP = b"x-billie-client-ip"
DROP = {AUTH, CLIENT_IP, b"x-forwarded-for", b"x-real-ip", b"forwarded", b"client-ip", b"true-client-ip"}
EDGE_HEADERS = {b"x-billie-standby": "standby", b"x-billie-epoch": "epoch", b"x-billie-writer": "writer",
                b"x-billie-standby-age-seconds": "age"}
HEALTH_PATHS = {"/health"}
MINIMUM = 32


class OriginGuardMiddleware:
    def __init__(self, app, environ: Mapping[str, str] | None = None):  # noqa: ANN001
        environ = os.environ if environ is None else environ
        current = environ.get("BILLIE_ORIGIN_AUTH_SECRET", "")
        previous = environ.get("BILLIE_ORIGIN_AUTH_SECRET_PREVIOUS", "")
        if previous and not current:
            raise ValueError("BILLIE_ORIGIN_AUTH_SECRET_PREVIOUS needs BILLIE_ORIGIN_AUTH_SECRET")
        self.secrets = [s.encode() for s in (current, previous) if s]
        if any(len(s) < MINIMUM for s in self.secrets):
            raise ValueError(f"BILLIE_ORIGIN_AUTH_SECRET must be at least {MINIMUM} bytes")
        self.hosts = {h.strip().lower() for h in environ.get("BILLIE_PUBLIC_HOSTS", "").split(",") if h.strip()}
        self.app = app

    @property
    def enabled(self) -> bool:
        return bool(self.secrets)

    async def __call__(self, scope, receive, send):  # noqa: ANN001
        if scope["type"] not in ("http", "websocket"):
            return await self.app(scope, receive, send)
        headers = scope.get("headers", [])
        edge = {name: v.decode("latin-1").strip().lower() for k, v in headers if (name := EDGE_HEADERS.get(k))}
        stripped = [(k, v) for k, v in headers if k not in EDGE_HEADERS]
        scope = {key: value for key, value in scope.items() if key != "billie_edge"}
        if not self.enabled:
            return await self.app(dict(scope, headers=stripped), receive, send)
        if scope["type"] == "http" and scope["method"] in ("GET", "HEAD") and scope["path"] in HEALTH_PATHS:
            return await self.app(dict(scope, headers=stripped), receive, send)
        headers = stripped
        given = next((v for k, v in headers if k == AUTH), b"")
        # Compare against every secret so timing does not reveal which matched.
        matched = [hmac.compare_digest(secret, given) for secret in self.secrets]
        host = next((v for k, v in headers if k == b"x-forwarded-host"), b"").decode("latin-1")
        host = re.sub(r":\d+$", "", host.split(",")[0].strip().lower())
        if not any(matched) or (self.hosts and host not in self.hosts):
            return await self._deny(scope, send)
        client = next((v for k, v in headers if k == CLIENT_IP), b"").decode("latin-1").strip()
        kept = [(k, v) for k, v in headers if k not in DROP]
        if _ip(client):
            kept.append((b"x-forwarded-for", client.encode()))
        return await self.app(dict(scope, headers=kept, billie_edge=edge), receive, send)

    @staticmethod
    async def _deny(scope, send):  # noqa: ANN001
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        await send({"type": "http.response.start", "status": 403,
                    "headers": [(b"content-type", b"application/json"), (b"cache-control", b"no-store")]})
        await send({"type": "http.response.body", "body": b'{"error":"forbidden"}'})


def _ip(value: str) -> bool:
    try:
        ipaddress.ip_address(value)
        return True
    except ValueError:
        return False
