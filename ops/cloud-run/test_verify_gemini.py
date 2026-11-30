"""Offline tests for verify_gemini.py: a mocked transport stands in for Secret Manager and Gemini."""
import base64
import hashlib
import io
import json
import unittest

import verify_gemini
from verify_gemini import Verifier, model_family_ok, parse

KEY = "synthetic-gemini-key-S3"
MODEL = "gemini-fixture-flash"


def b64(text):
    return {"payload": {"data": base64.b64encode(text.encode()).decode()}}


def registry(key=KEY, tier="S3", environment="production"):
    digest = hashlib.sha256(f"BAIE:{environment}:{key}".encode()).hexdigest()
    return json.dumps({"environment": environment, "bindings": {tier: {"sha256": digest, "generation": "0" * 36}}})


class FakeTransport:
    def __init__(self, overrides=None):
        self.calls = []
        self.routes = {
            "secret-meta": (200, {"state": "ENABLED"}),
            "secret:billie-prod-baie-s3-gemini-api-key": (200, b64(KEY)),
            "secret:billie-prod-gemini-model": (200, b64(MODEL)),
            "secret:billie-prod-baie-key-registry": (200, b64(registry())),
            "model": (200, {"name": f"models/{MODEL}", "inputTokenLimit": 1048576, "outputTokenLimit": 65536,
                            "supportedGenerationMethods": ["generateContent", "countTokens"]}),
            "tokens": (200, {"totalTokens": 11}),
            "generate": (200, {"choices": [{"message": {"content": "OK"}}], "model": MODEL,
                               "usage": {"prompt_tokens": 11, "completion_tokens": 1}}),
        }
        self.routes.update(overrides or {})

    def __call__(self, method, url, headers, body=None, timeout=20):
        self.calls.append((method, url, dict(headers), body))
        if "secretmanager" in url:
            if url.endswith(":access"):
                name = url.split("/secrets/")[1].split("/")[0]
                route = "secret:" + name
            else:
                route = "secret-meta"
        elif url.endswith(":countTokens"):
            route = "tokens"
        elif url.endswith("/openai/chat/completions"):
            route = "generate"
        else:
            route = "model"
        status, payload = self.routes[route]
        return status, payload, 5


def run(argv, transport=None):
    transport = transport or FakeTransport()
    out = io.StringIO()
    code = Verifier(parse(argv), transport=transport, token=lambda: "synthetic-gcp-token", out=out).run()
    rows = [json.loads(line) for line in out.getvalue().splitlines()]
    return code, rows, out.getvalue(), transport


BASE = ["--secret", "billie-prod-baie-s3-gemini-api-key", "--version", "1", "--tier", "S3"]


class VerifyGeminiTest(unittest.TestCase):
    def test_full_live_path_passes_and_never_prints_the_key(self):
        code, rows, text, transport = run(BASE + ["--model-secret", "billie-prod-gemini-model:1",
                                                   "--registry", "billie-prod-baie-key-registry:1", "--generate"])
        self.assertEqual(0, code)
        self.assertEqual("LIVE_VERIFIED", rows[-1]["summary"])
        self.assertEqual(["secret", "model-secret", "registry-secret", "registry", "model", "tokens", "generate"],
                         [r["check"] for r in rows[:-1]])
        model = next(r for r in rows if r["check"] == "model")
        self.assertEqual((1048576, 65536), (model["input_token_limit"], model["output_token_limit"]))
        self.assertNotIn(KEY, text)
        provider_calls = [c for c in transport.calls if "generativelanguage" in c[1]]
        self.assertTrue(all(KEY not in c[1] for c in provider_calls), "the key must travel in headers, not URLs")
        self.assertEqual(KEY, provider_calls[0][2]["x-goog-api-key"])
        self.assertEqual("Bearer " + KEY, provider_calls[-1][2]["Authorization"])
        self.assertEqual(8, provider_calls[-1][3]["max_tokens"])

    def test_dry_run_reads_metadata_only(self):
        code, rows, _, transport = run(BASE + ["--model", MODEL, "--dry-run"])
        self.assertEqual(0, code)
        self.assertEqual("DRY_RUN_OK", rows[-1]["summary"])
        self.assertTrue(all(not c[1].endswith(":access") and "generativelanguage" not in c[1] for c in transport.calls))

    def test_missing_secret_version_fails_without_provider_access(self):
        transport = FakeTransport({"secret-meta": (404, {"error": {"status": "NOT_FOUND"}})})
        code, rows, _, _ = run(BASE + ["--model", MODEL], transport)
        self.assertEqual(1, code)
        self.assertEqual("FAILED", rows[-1]["summary"])
        self.assertFalse(any("generativelanguage" in c[1] for c in transport.calls))

    def test_unknown_model_fails_and_provider_text_is_scrubbed(self):
        transport = FakeTransport({"model": (404, {"error": {"message": f"model not found for {KEY}"}})})
        code, rows, text, _ = run(BASE + ["--model", MODEL], transport)
        self.assertEqual(1, code)
        self.assertEqual("FAIL", next(r for r in rows if r["check"] == "model")["result"])
        self.assertNotIn(KEY, text)
        self.assertIn("[redacted]", text)

    def test_registry_mismatch_and_reuse_fail(self):
        transport = FakeTransport({"secret:billie-prod-baie-key-registry": (200, b64(registry(key="different")))})
        code, rows, _, _ = run(BASE + ["--model", MODEL, "--registry", "billie-prod-baie-key-registry:1"], transport)
        self.assertEqual(1, code)
        self.assertEqual("no matching registry binding", next(r for r in rows if r["check"] == "registry")["detail"])
        manifest = json.loads(registry())
        manifest["bindings"]["S2"] = dict(manifest["bindings"]["S3"])
        transport = FakeTransport({"secret:billie-prod-baie-key-registry": (200, b64(json.dumps(manifest)))})
        code, rows, _, _ = run(BASE + ["--model", MODEL, "--registry", "billie-prod-baie-key-registry:1"], transport)
        self.assertEqual("key reused by another tier", next(r for r in rows if r["check"] == "registry")["detail"])

    def test_model_secret_with_wrong_family_stops_before_key_access(self):
        transport = FakeTransport({"secret:billie-prod-gemini-model": (200, b64("gemini-fixture-flash-lite"))})
        code, rows, _, transport = run(BASE + ["--model-secret", "billie-prod-gemini-model:1"], transport)
        self.assertEqual(1, code)
        self.assertEqual("family", rows[-2]["check"])
        self.assertFalse(any("gemini-api-key" in c[1] and c[1].endswith(":access") for c in transport.calls))

    def test_malformed_key_fails(self):
        transport = FakeTransport({"secret:billie-prod-baie-s3-gemini-api-key": (200, b64("bad key"))})
        code, rows, _, _ = run(BASE + ["--model", MODEL], transport)
        self.assertEqual(1, code)
        self.assertEqual("key-format", rows[-2]["check"])

    def test_family_rules_mirror_layer_config(self):
        self.assertTrue(model_family_ok("S2", "gemini-2.5-flash-lite"))
        self.assertFalse(model_family_ok("S2", "gemini-2.5-flash"))
        self.assertTrue(model_family_ok("S3", "gemini-2.5-flash"))
        self.assertTrue(model_family_ok("S3", "gemini-2.5-pro"))
        self.assertFalse(model_family_ok("S3", "gemini-2.5-flash-lite"))
        self.assertFalse(model_family_ok("S3", "gpt-4o"))

    def test_argument_validation(self):
        for argv in (["--secret", "other-secret", "--model", MODEL],
                     ["--secret", "billie-prod-x", "--version", "0", "--model", MODEL],
                     ["--secret", "billie-prod-x", "--model", "gpt-4o"],
                     ["--secret", "billie-prod-x", "--model", MODEL, "--registry", "billie-prod-baie-key-registry"],
                     ["--secret", "billie-prod-x", "--tier", "S2", "--model", MODEL]):
            with self.assertRaises(SystemExit):
                parse(argv)


if __name__ == "__main__":
    unittest.main()
