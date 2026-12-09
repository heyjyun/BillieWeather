"""HMAC-signed client for the Worker control API (FAILOVER_PROTOCOL.md section 6).

S = "BILLIE-EDGE-V1\\n" + METHOD + "\\n" + PATH + "\\n" + TIMESTAMP + "\\n" + NONCE + "\\n" + hex(SHA-256(raw body))
signature = lowercase hex HMAC-SHA256(COORDINATOR_HMAC_KEY, S). Timestamp: Unix ms (13 digits), within +-60 s of edge
time; heartbeats must carry a strictly increasing timestamp. Nonce: single use, 16-64 chars of [A-Za-z0-9_-].
"""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from . import util

MAX_SKEW_CORRECTION_MS = 50_000


def signing_string(method, path, ts, nonce, body: bytes) -> str:
    return "BILLIE-EDGE-V1\n%s\n%s\n%s\n%s\n%s" % (method, path, ts, nonce, hashlib.sha256(body).hexdigest())


def sign(key: str, method, path, ts, nonce, body: bytes) -> str:
    return hmac.new(key.encode(), signing_string(method, path, ts, nonce, body).encode(), hashlib.sha256).hexdigest()


class ControlError(Exception):
    def __init__(self, status, body=None, reason=""):
        super().__init__("control call failed: %s %s" % (status, reason))
        self.status, self.body, self.reason = status, body, reason


class ControlClient:
    def __init__(self, base_url, key, state_file=None, timeout=8.0, opener=None):
        self.base_url = base_url if base_url.endswith("/") else base_url + "/"
        self.key = key
        self.timeout = timeout
        self.state_file = state_file
        self.lock = threading.Lock()
        st = util.read_json(state_file, {}) if state_file else {}
        self.last_ts = int(st.get("last_ts", 0))
        self.offset_ms = int(st.get("offset_ms", 0))      # edge time - local wall time, learned from answers
        self.opener = opener or urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def _next_ts(self, increasing):
        now = int(time.time() * 1000) + max(-MAX_SKEW_CORRECTION_MS, min(MAX_SKEW_CORRECTION_MS, self.offset_ms))
        if increasing:
            now = max(now, self.last_ts + 1)
            self.last_ts = now
            if self.state_file:
                util.write_json(self.state_file, {"last_ts": self.last_ts, "offset_ms": self.offset_ms})
        return now

    def call(self, method, name, body=None, timeout=None, increasing=False):
        if not self.key:
            raise ControlError(0, reason="coordinator key not configured")
        url = urllib.parse.urljoin(self.base_url, name)
        path = urllib.parse.urlsplit(url).path
        raw = b"" if method == "GET" else json.dumps(body or {}, separators=(",", ":"), sort_keys=True).encode()
        with self.lock:
            ts = str(self._next_ts(increasing))
        nonce = secrets.token_urlsafe(24)                  # 32 chars of [A-Za-z0-9_-]
        headers = {"x-billie-timestamp": ts, "x-billie-nonce": nonce,
                   "x-billie-signature": sign(self.key, method, path, ts, nonce, raw),
                   "user-agent": "billie-mac-agent/1"}
        if method != "GET":
            headers["content-type"] = "application/json"
        req = urllib.request.Request(url, data=raw if method != "GET" else None, method=method, headers=headers)
        sent = time.time()
        try:
            with self.opener.open(req, timeout=timeout or self.timeout) as resp:
                status, data = resp.status, resp.read()
        except urllib.error.HTTPError as e:
            status, data = e.code, e.read() if e.fp else b""
        except (urllib.error.URLError, OSError, ValueError) as e:
            raise ControlError(0, reason=type(e).__name__)
        try:
            parsed = json.loads(data.decode() or "{}")
        except ValueError:
            parsed = None
        if status != 200 or not isinstance(parsed, dict):
            raise ControlError(status, parsed, "http %s" % status)
        st = parsed.get("server_time")
        if isinstance(st, (int, float)):
            local_mid = (sent + time.time()) / 2 * 1000
            with self.lock:
                self.offset_ms = int(st - local_mid)
        return parsed

    def heartbeat(self, body, timeout=None):
        return self.call("POST", "heartbeat", body, timeout=timeout, increasing=True)

    def reconciled(self, body, timeout=None):
        return self.call("POST", "reconciled", body, timeout=timeout)

    def status(self, timeout=None):
        return self.call("GET", "status", timeout=timeout)
