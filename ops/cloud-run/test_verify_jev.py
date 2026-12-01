"""Offline tests for verify_jev.py and baie_distinct.py. A mocked transport stands in for Secret Manager and
TypeSafe; nothing here reaches a provider, so these results are MOCKED, not live verification."""
import base64
import hashlib
import io
import json
import unittest

import baie_distinct
from verify_jev import JevVerifier, parse

KEY = "synthetic-jev-key-S1"


def b64(text):
    return {"payload": {"data": base64.b64encode(text.encode()).decode()}}


def registry(key=KEY, tier="S1", environment="production", extra=None):
    bindings = {tier: {"sha256": hashlib.sha256(f"BAIE:{environment}:{key}".encode()).hexdigest(), "generation": "0" * 36}}
    bindings.update(extra or {})
    return json.dumps({"environment": environment, "bindings": bindings})


class FakeTransport:
    def __init__(self, overrides=None, secrets=None):
        self.calls = []
        self.secrets = {"billie-prod-baie-s1-jev-api-key": KEY, "billie-prod-baie-key-registry": registry()}
        self.secrets.update(secrets or {})
        self.routes = {
            "secret-meta": (200, {"state": "ENABLED"}),
            "models": (200, {"models": [{"name": "jev-latest", "description": "General-purpose system one model.",
                                         "release_date": "2026-09-15"}]}),
            "decide": (200, {"model": "jev-1.14.0", "usage": {"input_tokens": 120, "output_tokens": 4},
                             "answers": {"m0": {"type": "choice", "choice": "c0", "confidence": 0.97,
                                                "probabilities": {"c0": 0.97, "c1": 0.03}}}}),
        }
        self.routes.update(overrides or {})

    def __call__(self, method, url, headers, body=None, timeout=20):
        self.calls.append((method, url, dict(headers), body))
        if "secretmanager" in url:
            name = url.split("/secrets/")[1].split("/")[0]
            if url.endswith(":access"):
                return (200, b64(self.secrets[name]), 5) if name in self.secrets else (404, {}, 5)
            if "?filter=" in url:
                return (200, {"versions": [{"name": f"x/versions/3"}]} if name in self.secrets else {}, 5)
            return (*self.routes["secret-meta"], 5)
        if url == "https://api.typesafe.ai/v1/models":
            return (*self.routes["models"], 5)
        if url == "https://api.typesafe.ai/v1/systemone":
            return (*self.routes["decide"], 5)
        raise AssertionError(f"unexpected provider call {url}")


def run(argv, transport=None):
    transport = transport or FakeTransport()
    out = io.StringIO()
    code = JevVerifier(parse(argv), transport=transport, token=lambda: "gcp-token", out=out).run()
    return code, [json.loads(line) for line in out.getvalue().splitlines()], transport


BASE = ["--secret", "billie-prod-baie-s1-jev-api-key", "--version", "1"]


class VerifyJevTest(unittest.TestCase):
    def test_key_checked_with_list_call_only_by_default(self):
        code, rows, transport = run(BASE + ["--registry", "billie-prod-baie-key-registry:1"])
        self.assertEqual(code, 0)
        self.assertEqual(rows[-1]["summary"], "LIVE_VERIFIED")
        provider = [c for c in transport.calls if "typesafe" in c[1]]
        self.assertEqual([(m, u) for m, u, _, _ in provider], [("GET", "https://api.typesafe.ai/v1/models")])
        self.assertEqual(provider[0][2]["Authorization"], "Bearer " + KEY)
        self.assertNotIn(KEY, json.dumps(rows))
        self.assertFalse(any("googleapis.com/v1beta" in c[1] for c in transport.calls))  # never Gemini

    def test_decide_sends_the_adapter_shape_and_validates_the_answer(self):
        code, rows, transport = run(BASE + ["--decide"])
        self.assertEqual(code, 0)
        body = transport.calls[-1][3]
        self.assertEqual(body["model"], "jev-latest")
        self.assertEqual(body["questions"]["m0"]["type"], "choice")
        self.assertEqual(set(body["questions"]["m0"]["criteria"]), {"c0", "c1"})
        decide = next(r for r in rows if r["check"] == "decide")
        self.assertEqual((decide["reported_model"], decide["input_tokens"], decide["confidence"]), ("jev-1.14.0", 120, 0.97))

    def test_invalid_key_fails_without_echoing_it(self):
        transport = FakeTransport({"models": (401, {"detail": f"bad key {KEY}"})})
        code, rows, _ = run(BASE + ["--decide"], transport)
        self.assertEqual(code, 1)
        self.assertEqual(rows[-1]["summary"], "FAILED")
        self.assertNotIn(KEY, json.dumps(rows))
        self.assertFalse(any(r.get("check") == "decide" for r in rows))  # no billable call after an auth failure

    def test_unlisted_alias_fails_but_versioned_id_passes(self):
        self.assertEqual(run(BASE + ["--model", "jev-preview"])[0], 1)
        self.assertEqual(run(BASE + ["--model", "jev-1.14.0"])[0], 0)

    def test_out_of_range_choice_fails(self):
        transport = FakeTransport({"decide": (200, {"model": "jev-1.14.0", "usage": {}, "answers": {"m0": {"type": "choice", "choice": "zz", "confidence": 0.9}}})})
        self.assertEqual(run(BASE + ["--decide"], transport)[0], 1)

    def test_registry_rejects_a_key_registered_to_another_tier(self):
        reused = registry(extra={"S2": {"sha256": hashlib.sha256(f"BAIE:production:{KEY}".encode()).hexdigest(), "generation": "1" * 36}})
        code, rows, _ = run(BASE + ["--registry", "billie-prod-baie-key-registry:1"], FakeTransport(secrets={"billie-prod-baie-key-registry": reused}))
        self.assertEqual(code, 1)
        self.assertEqual(next(r for r in rows if r["check"] == "registry")["detail"], "key reused by another tier")

    def test_only_s1_secrets_and_same_environment_registries_are_accepted(self):
        for argv in (["--secret", "billie-prod-baie-s2-gemini-api-key"],
                     BASE + ["--registry", "billie-dev-baie-key-registry:1"],
                     BASE + ["--model", "gemini-3.1-flash-lite"]):
            with self.assertRaises(SystemExit):
                parse(argv)


class DistinctTest(unittest.TestCase):
    def run_distinct(self, secrets):
        out = io.StringIO()
        code = baie_distinct.main(transport=FakeTransport(secrets=secrets), token=lambda: "t", out=out)
        return code, [json.loads(line) for line in out.getvalue().splitlines()]

    def test_six_distinct_keys_pass(self):
        code, rows = self.run_distinct({name: f"key-{i}" for i, name in enumerate(baie_distinct.KEYS)})
        self.assertEqual((code, rows[-1]["summary"], rows[-1]["compared"]), (0, "DISTINCT", 6))

    def test_a_production_key_reused_in_development_fails_without_printing_it(self):
        secrets = {name: f"key-{i}" for i, name in enumerate(baie_distinct.KEYS)}
        secrets["billie-dev-baie-s1-jev-api-key"] = secrets["billie-prod-baie-s1-jev-api-key"]
        code, rows = self.run_distinct(secrets)
        self.assertEqual(code, 1)
        self.assertIn({"result": "FAIL", "shared": ["billie-prod-baie-s1-jev-api-key", "billie-dev-baie-s1-jev-api-key"]}, rows)
        self.assertNotIn("key-0", json.dumps(rows))

    def test_missing_versions_are_pending(self):
        code, rows = self.run_distinct({"billie-prod-baie-s1-jev-api-key": "a", "billie-dev-baie-s1-jev-api-key": "b"})
        self.assertEqual((code, rows[-1]["pending"]), (0, 4))


if __name__ == "__main__":
    unittest.main()
