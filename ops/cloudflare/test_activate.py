"""Offline tests for activate.py: python3 -I ops/cloudflare/test_activate.py  (no network)."""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import activate  # noqa: E402

TOKEN = "tok_" + "x" * 36


class FakeCloudflare:
    def __init__(self, records=None, routes=None):
        self.account, self.zone, self.token = "acct", "zone", TOKEN
        self.calls = []
        self._records = records or {}
        self._routes = routes or []
        self.counter = 0

    def call(self, method, path, body=None, content_type="application/json"):
        self.calls.append((method, path, body if isinstance(body, dict) else None, content_type))
        self.counter += 1
        return {"id": f"id{self.counter}"}

    def records(self, name):
        return self._records.get(name, [])

    def routes(self):
        return self._routes


class ActivateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        patches = [
            mock.patch.object(activate, "STATE_DIR", Path(self.tmp.name)),
            mock.patch.object(activate, "cloud_run_status", return_value={"billie-prod-rails": "ready",
                                                                          "billie-prod-identity": "ready"}),
            mock.patch.object(activate, "origin_secret", return_value="s" * 64),
            mock.patch.object(activate, "verify"),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.settings = activate.config()

    def test_config_has_no_secrets_and_points_at_run_app(self):
        v = self.settings["vars"]
        self.assertEqual(set(v), {"RAILS_HOST", "IDENTITY_HOST", "RAILS_ORIGIN", "IDENTITY_ORIGIN"})
        self.assertTrue(v["RAILS_ORIGIN"].endswith(".run.app"))

    def test_apply_records_state_uploads_secret_and_creates_records_and_routes(self):
        old = {"id": "r-old", "type": "CNAME", "name": "api.billieweather.com", "content": "x.example",
               "proxied": True, "ttl": 1}
        cf = FakeCloudflare(records={"api.billieweather.com": [old]})
        with mock.patch("builtins.print") as printed:
            activate.apply(cf, self.settings, create_secret=False)
        output = " ".join(str(c) for c in printed.call_args_list)
        self.assertNotIn("s" * 64, output)
        self.assertNotIn(TOKEN, output)
        methods = [(m, p.split("/")[-1] if "secrets" in p else p) for m, p, _, _ in cf.calls]
        self.assertIn(("PUT", "/accounts/acct/workers/scripts/billie-prod-edge"), methods)
        secret_call = next(c for c in cf.calls if c[1].endswith("/secrets"))
        self.assertEqual(secret_call[2]["name"], "ORIGIN_AUTH_SECRET")
        self.assertIn(("PUT", "/zones/zone/dns_records/r-old"), methods)
        self.assertIn(("POST", "/zones/zone/dns_records"), methods)
        routes = [c[2]["pattern"] for c in cf.calls if c[1] == "/zones/zone/workers/routes"]
        self.assertEqual(routes, ["api.billieweather.com/*", "id.billieweather.com/*"])
        state_files = list(Path(self.tmp.name).glob("state-*.json"))
        self.assertEqual(len(state_files), 1)
        self.assertEqual(oct(state_files[0].stat().st_mode & 0o777), "0o600")
        state = json.loads(state_files[0].read_text())
        self.assertEqual(state["records"]["api.billieweather.com"][0]["content"], "x.example")
        self.assertEqual(len(state["created"]["routes"]), 2)
        self.assertNotIn("s" * 64, state_files[0].read_text())

    def test_refuses_when_cloud_run_is_not_ready(self):
        with mock.patch.object(activate, "cloud_run_status", return_value={"billie-prod-rails": "ready, origin guard not bound", "billie-prod-identity": "ready"}), \
                self.assertRaises(SystemExit), mock.patch("sys.stderr"):
            activate.apply(FakeCloudflare(), self.settings, create_secret=False)

    def test_rollback_deletes_created_routes_and_restores_records(self):
        state = {"hosts": ["api.billieweather.com"], "routes": [],
                 "records": {"api.billieweather.com": [{"type": "CNAME", "name": "api.billieweather.com",
                                                        "content": "x.example", "proxied": True, "ttl": 1}]},
                 "created": {"records": ["n1"], "routes": ["route1"]}}
        path = Path(self.tmp.name) / "state.json"
        path.write_text(json.dumps(state))
        cf = FakeCloudflare(records={"api.billieweather.com": [{"id": "n1", "comment": activate.COMMENT}]})
        with mock.patch("builtins.print"):
            activate.rollback(cf, str(path))
        self.assertEqual(cf.calls[0][:2], ("DELETE", "/zones/zone/workers/routes/route1"))
        self.assertIn(("DELETE", "/zones/zone/dns_records/n1"), [c[:2] for c in cf.calls])
        restore = [c for c in cf.calls if c[0] == "POST"][0]
        self.assertEqual(restore[2]["content"], "x.example")

    def test_missing_environment_refuses_without_printing(self):
        with mock.patch.dict(os.environ, {"CLOUDFLARE_API_TOKEN": ""}, clear=False), \
                self.assertRaises(SystemExit), mock.patch("sys.stderr"):
            activate.Cloudflare()


if __name__ == "__main__":
    unittest.main()
