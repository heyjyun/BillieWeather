"""Offline tests for website.py: python3 -I ops/cloudflare/site/test_website.py  (no network)."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import website as site  # noqa: E402

PORKBUN = [
    {"id": "a1", "type": "A", "name": "billieweather.com", "content": "207.207.210.23", "proxied": True, "ttl": 1, "meta": {}},
    {"id": "a2", "type": "A", "name": "billieweather.com", "content": "207.207.210.36", "proxied": True, "ttl": 1, "meta": {}},
    {"id": "mx", "type": "MX", "name": "billieweather.com", "content": "route1.mx.cloudflare.net", "meta": {"read_only": True}},
    {"id": "txt", "type": "TXT", "name": "billieweather.com", "content": "v=spf1 ~all", "meta": {}},
]
WWW = [{"id": "w1", "type": "CNAME", "name": "www.billieweather.com", "content": "uixie.porkbun.com", "proxied": True,
        "ttl": 1, "meta": {}}]


class FakeCloudflare:
    def __init__(self, entrypoint=None, domains=None):
        self.account, self.zone = "acct", "zone"
        self.calls = []
        self.store = {"billieweather.com": list(PORKBUN), "www.billieweather.com": list(WWW)}
        self.entrypoint = entrypoint
        self._domains = domains or []

    def call(self, method, path, body=None, missing_ok=False):
        self.calls.append((method, path, body))
        return {"id": "new"}

    def records(self, name):
        return self.store.get(name, [])

    def domains(self):
        return self._domains

    def redirect_entrypoint(self):
        return self.entrypoint


class SiteTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        for patch in (mock.patch.object(site, "STATE_DIR", Path(self.tmp.name)),
                      mock.patch.object(site, "fetch", return_value=(302, "https://billieweather-com.l.ink", {})),
                      mock.patch.object(site, "say")):
            patch.start()
            self.addCleanup(patch.stop)

    def test_conflicting_keeps_mail_and_txt(self):
        self.assertEqual([r["id"] for r in site.conflicting(PORKBUN)], ["a1", "a2"])
        self.assertEqual([r["id"] for r in site.conflicting(WWW)], ["w1"])
        self.assertEqual(site.conflicting([{"type": "A", "meta": {"read_only": True}}]), [])

    def test_prepare_records_state_then_deletes_only_forwarding_records(self):
        cf = FakeCloudflare()
        path = site.prepare(cf, "OWNER-OK-1", "c0ffee")
        state = json.loads(path.read_text())
        self.assertEqual(oct(path.stat().st_mode & 0o777), "0o600")
        self.assertEqual(state["approval"], "OWNER-OK-1")
        self.assertEqual(state["commit"], "c0ffee")
        deleted = [c[1] for c in cf.calls if c[0] == "DELETE"]
        self.assertEqual(deleted, ["/zones/zone/dns_records/a1", "/zones/zone/dns_records/a2", "/zones/zone/dns_records/w1"])
        self.assertEqual(len(state["deleted_records"]), 3)
        self.assertNotIn("id", state["deleted_records"][0])
        self.assertIn("https://api.billieweather.com/up", state["public"])
        self.assertNotIn("TOKEN", path.read_text())

    def test_install_rule_creates_entrypoint_when_zone_has_none(self):
        cf = FakeCloudflare(entrypoint=None)
        self.assertEqual(site.install_rule(cf), "created")
        method, path, body = cf.calls[0]
        self.assertEqual((method, path), ("PUT", "/zones/zone/rulesets/phases/http_request_dynamic_redirect/entrypoint"))
        self.assertEqual(body["rules"][0]["ref"], site.RULE_REF)

    def test_install_rule_appends_without_replacing_other_rules(self):
        cf = FakeCloudflare(entrypoint={"id": "rs", "rules": [{"id": "other", "ref": "someone_else"}]})
        self.assertEqual(site.install_rule(cf), "added")
        self.assertEqual(cf.calls[0][:2], ("POST", "/zones/zone/rulesets/rs/rules"))
        cf = FakeCloudflare(entrypoint={"id": "rs", "rules": [{"id": "ours", "ref": site.RULE_REF}]})
        self.assertEqual(site.install_rule(cf), "updated")
        self.assertEqual(cf.calls[0][:2], ("PATCH", "/zones/zone/rulesets/rs/rules/ours"))

    def test_rule_is_scoped_to_apex_and_www(self):
        expr = site.RULE["expression"]
        self.assertIn('http.host eq "www.billieweather.com"', expr)
        self.assertIn('http.host eq "billieweather.com" and not ssl', expr)
        self.assertNotIn("api.", expr)
        self.assertNotIn("id.", expr)
        params = site.RULE["action_parameters"]["from_value"]
        self.assertEqual(params["status_code"], 301)
        self.assertTrue(params["preserve_query_string"])

    def test_rollback_restores_records_and_removes_only_our_pieces(self):
        cf = FakeCloudflare()
        path = site.prepare(cf, "OK", "c0ffee")
        cf = FakeCloudflare(
            entrypoint={"id": "rs", "rules": [{"id": "other", "ref": "x"}, {"id": "ours", "ref": site.RULE_REF}]},
            domains=[{"id": "d1", "hostname": "billieweather.com", "service": "billieweather-site"},
                     {"id": "d2", "hostname": "www.billieweather.com", "service": "billieweather-site"},
                     {"id": "d3", "hostname": "status.billieweather.com", "service": "billieweather-site"}])
        cf.store = {"billieweather.com": [PORKBUN[2], PORKBUN[3]], "www.billieweather.com": []}
        site.rollback(cf, str(path), delete_worker=False)
        calls = [(m, p) for m, p, _b in cf.calls]
        self.assertIn(("DELETE", "/zones/zone/rulesets/rs/rules/ours"), calls)
        self.assertNotIn(("DELETE", "/zones/zone/rulesets/rs/rules/other"), calls)
        self.assertIn(("DELETE", "/accounts/acct/workers/domains/d1"), calls)
        self.assertIn(("DELETE", "/accounts/acct/workers/domains/d2"), calls)
        self.assertNotIn(("DELETE", "/accounts/acct/workers/domains/d3"), calls)
        restored = [b for m, p, b in cf.calls if m == "POST" and p == "/zones/zone/dns_records"]
        self.assertEqual(sorted(r["content"] for r in restored), ["207.207.210.23", "207.207.210.36", "uixie.porkbun.com"])
        self.assertFalse(any("workers/scripts" in p for _m, p in calls))

    def test_verify_requires_api_and_id_unchanged(self):
        state = {"public": {"https://api.billieweather.com/up": [302, "https://billieweather-com.l.ink"]}}
        headers = {h: "x" for h in site.REQUIRED_HEADERS}

        def fake(url):
            if url.startswith("https://www."):
                return 301, url.replace("www.", "", 1), {}
            if url.startswith("http://"):
                return 301, url.replace("http://", "https://", 1), {}
            if "no-such-page" in url:
                return 404, "", headers
            if url.startswith("https://api.") or url.startswith("https://id."):
                return 302, "https://billieweather-com.l.ink", {}
            return 200, "", headers

        with mock.patch.object(site, "fetch", side_effect=fake):
            site.verify(state)
        state["public"]["https://api.billieweather.com/up"] = [200, ""]
        with mock.patch.object(site, "fetch", side_effect=fake), self.assertRaises(site.Failure):
            site.verify(state)
        with mock.patch.object(site, "fetch", side_effect=lambda u: (200, "", {})), self.assertRaises(site.Failure):
            site.verify(None)  # pages without the security headers fail

    def test_public_only_verify_expects_policies_only_when_published(self):
        headers = {h: "x" for h in site.REQUIRED_HEADERS}

        def fake(policies):
            def fetch(url):
                if url.startswith("https://www."):
                    return 301, url.replace("www.", "", 1), {}
                if url.startswith("http://"):
                    return 301, url.replace("http://", "https://", 1), {}
                if "no-such-page" in url or "/users/" in url or (not policies and url.endswith(("/privacy", "/terms"))):
                    return 404, "", headers
                return 200, "", headers
            return fetch

        with mock.patch.object(site, "fetch", side_effect=fake(True)):
            site.verify({"public_only": True, "public_legal": True})
        with mock.patch.object(site, "fetch", side_effect=fake(False)), self.assertRaises(site.Failure):
            site.verify({"public_only": True, "public_legal": True})
        with mock.patch.object(site, "fetch", side_effect=fake(False)):
            site.verify({"public_only": True})
        with mock.patch.object(site, "fetch", side_effect=fake(True)), self.assertRaises(site.Failure):
            site.verify({"public_only": True})


if __name__ == "__main__":
    unittest.main()
