"""Offline tests for email_routing.py: python3 -I ops/cloudflare/test_email_routing.py  (no network, MOCKED Cloudflare)."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import email_routing as er  # noqa: E402

OWNER = "owner@example.test"
PORKBUN = [{"id": "mx1", "type": "MX", "name": "billieweather.com", "content": "fwd1.porkbun.com", "priority": 10, "ttl": 600},
           {"id": "mx2", "type": "MX", "name": "billieweather.com", "content": "fwd2.porkbun.com", "priority": 20, "ttl": 600},
           {"id": "spf", "type": "TXT", "name": "billieweather.com", "content": '"v=spf1 include:_spf.porkbun.com ~all"', "ttl": 600}]


class FakeCloudflare:
    def __init__(self, mx=None, txt=None, verified=False, rules=None, catch_all=None, settings=None, addresses=None):
        self.zone, self.account = "zone", "acct"
        self.calls = []
        self.mx = list(mx if mx is not None else [r for r in PORKBUN if r["type"] == "MX"])
        self.txt = list(txt if txt is not None else [r for r in PORKBUN if r["type"] == "TXT"])
        self.addresses = addresses if addresses is not None else ([{"email": OWNER, "verified": "2026-12-01T00:00:00Z" if verified else None}] if verified else [])
        self.rules = rules or []
        self.catch_all = catch_all or {"enabled": False, "matchers": [{"type": "all"}], "actions": [{"type": "drop"}]}
        self.settings = settings or {"enabled": False, "status": "unconfigured"}

    def call(self, method, path, body=None):
        self.calls.append((method, path, body))
        if method == "GET":
            if "type=MX" in path:
                return self.mx
            if "type=TXT" in path and "_domainkey" in path:
                return []
            if "type=TXT" in path:
                return [] if "_dmarc" in path else self.txt
            if path.endswith("/email/routing"):
                return self.settings
            if "/addresses" in path:
                return self.addresses
            if path.endswith("/catch_all"):
                return self.catch_all
            if "/rules" in path:
                return self.rules
        if method == "DELETE" and "/dns_records/" in path:
            ident = path.rsplit("/", 1)[1]
            self.mx = [r for r in self.mx if r["id"] != ident]
            self.txt = [r for r in self.txt if r["id"] != ident]
        if method == "POST" and path.endswith("/email/routing/dns"):
            self.settings = {"enabled": True, "status": "ready"}
            self.mx = [{"id": f"cf{i}", "type": "MX", "content": f"route{i}.mx.cloudflare.net"} for i in (1, 2, 3)]
            self.txt = [{"id": "cfspf", "type": "TXT", "content": '"v=spf1 include:_spf.mx.cloudflare.net ~all"'}]
        if method == "POST" and path.endswith("/addresses"):
            self.addresses.append({"email": body["email"], "verified": None})
        return {}

    def mutations(self):
        return [(m, p) for m, p, _ in self.calls if m != "GET"]


def run_apply(cf, replace=False):
    with tempfile.TemporaryDirectory() as tmp, mock.patch.object(er, "STATE_DIR", Path(tmp)), mock.patch.object(er, "say", lambda *_: None):
        er.apply(cf, er.inspect(cf), OWNER, replace)
        return [(json.loads(f.read_text()), f.stat().st_mode & 0o777) for f in Path(tmp).glob("email-state-*.json")]


class EmailRoutingTest(unittest.TestCase):
    def test_report_flags_porkbun_records_as_conflicts_and_makes_no_changes(self):
        cf = FakeCloudflare()
        rows = {name: status for status, name, _ in er.report(er.inspect(cf), OWNER)}
        self.assertEqual(rows["Porkbun MX"], "CONFLICT")
        self.assertEqual(rows["Email Routing"], "PENDING")
        self.assertEqual(cf.mutations(), [])

    def test_apply_without_approval_adds_the_destination_but_keeps_porkbun_mail(self):
        cf = FakeCloudflare()
        run_apply(cf)
        self.assertEqual(cf.mutations(), [("POST", "/accounts/acct/email/routing/addresses")])
        self.assertEqual(len(cf.mx), 2)

    def test_approved_replacement_saves_state_enables_routing_and_waits_for_verification(self):
        cf = FakeCloudflare()
        states = run_apply(cf, replace=True)
        self.assertEqual(len(states), 1)
        saved, mode = states[0]
        self.assertEqual((sorted(r["id"] for r in saved["removed"]), mode), (["mx1", "mx2", "spf"], 0o600))
        methods = cf.mutations()
        self.assertIn(("DELETE", "/zones/zone/dns_records/mx1"), methods)
        self.assertIn(("DELETE", "/zones/zone/dns_records/spf"), methods)
        self.assertIn(("POST", "/zones/zone/email/routing/dns"), methods)
        self.assertFalse(any(p.endswith("/email/routing/rules") for _, p in methods), "rules wait for a verified destination")

    def test_verified_destination_gets_exactly_four_literal_rules_and_reruns_add_none(self):
        cf = FakeCloudflare(mx=[], txt=[], verified=True, settings={"enabled": True, "status": "ready"})
        run_apply(cf)
        created = [b for m, p, b in cf.calls if m == "POST" and p.endswith("/email/routing/rules")]
        self.assertEqual(sorted(b["matchers"][0]["value"] for b in created),
                         [f"{p}@billieweather.com" for p in ("admin", "hello", "noreply", "support")])
        self.assertTrue(all(b["actions"] == [{"type": "forward", "value": [OWNER]}] and b["enabled"] for b in created))
        cf.rules = [{"enabled": True, "matchers": b["matchers"], "actions": b["actions"]} for b in created]
        cf.calls.clear()
        run_apply(cf)
        self.assertEqual(cf.mutations(), [])
        self.assertTrue(all(s == "PASS" for s, n, _ in er.report(er.inspect(cf), OWNER) if n.startswith("rule ")))

    def test_a_differing_rule_is_reported_not_overwritten(self):
        other = [{"enabled": True, "matchers": [{"type": "literal", "field": "to", "value": "admin@billieweather.com"}],
                  "actions": [{"type": "forward", "value": ["someone@else.test"]}]}]
        cf = FakeCloudflare(mx=[], txt=[], verified=True, rules=other, settings={"enabled": True, "status": "ready"})
        run_apply(cf)
        self.assertNotIn("admin@billieweather.com", [b["matchers"][0]["value"] for m, p, b in cf.calls if m == "POST" and p.endswith("/rules")])
        self.assertIn(("CONFLICT", "rule admin@billieweather.com"), [(s, n) for s, n, _ in er.report(er.inspect(cf), OWNER)])

    def test_unknown_mail_records_block_enabling_even_with_approval(self):
        cf = FakeCloudflare(mx=[{"id": "g", "type": "MX", "content": "aspmx.l.google.com", "priority": 1}], txt=[])
        run_apply(cf, replace=True)
        self.assertFalse(any(p.endswith("/email/routing/dns") or "/dns_records/" in p for _, p in cf.mutations()))

    def test_enabled_catch_all_is_disabled(self):
        cf = FakeCloudflare(mx=[], txt=[], settings={"enabled": True, "status": "ready"},
                            catch_all={"enabled": True, "matchers": [{"type": "all"}], "actions": [{"type": "forward", "value": ["x@y.test"]}]})
        run_apply(cf)
        put = [b for m, p, b in cf.calls if m == "PUT"]
        self.assertEqual([b["enabled"] for b in put], [False])


if __name__ == "__main__":
    unittest.main()
