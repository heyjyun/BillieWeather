"""baie_key_fingerprints.py --from-secret-manager against an in-memory Secret Manager (no network, synthetic keys)."""
import base64
import hashlib
import io
import json
import unittest

import baie_key_fingerprints as tool

KEYS = {"S1": "synthetic-decision-key-0001", "S2": "synthetic-lite-key-0002", "S3": "synthetic-flash-key-0003"}


class FakeSecretManager:
    def __init__(self, env, keys, registry=None):
        self.versions = {f"billie-{env}-baie-{t.lower()}-gemini-api-key": [v] for t, v in keys.items()}
        self.versions[f"billie-{env}-baie-key-registry"] = [registry] if registry else []
        self.published = []

    def __call__(self, method, url, headers, body=None, timeout=20):
        assert headers["Authorization"] == "Bearer synthetic-token"
        name = url.split("/secrets/")[1].split("/")[0].split(":")[0].split("?")[0]
        if method == "POST" and url.endswith(":addVersion"):
            self.published.append(base64.b64decode(body["payload"]["data"]).decode())
            self.versions[name].append(self.published[-1])
            return 200, {"name": f"projects/p/secrets/{name}/versions/{len(self.versions[name])}"}, 1
        if "?filter=state:ENABLED" in url:
            return 200, {"versions": [{"name": f"x/versions/{i + 1}"} for i in range(len(self.versions[name]))]}, 1
        if url.endswith(":access"):
            number = int(url.rsplit("/versions/", 1)[1].split(":")[0])
            data = self.versions[name][number - 1]
            return 200, {"payload": {"data": base64.b64encode(data.encode()).decode()}}, 1
        raise AssertionError(url)


def run(sm, environment="development", publish=True, renew=()):
    out = io.StringIO()
    tool.from_secret_manager(environment, ["S1", "S2", "S3"], list(renew), publish, transport=sm, token=lambda: "synthetic-token", out=out)
    return json.loads(out.getvalue())


class FromSecretManagerTest(unittest.TestCase):
    def test_publishes_the_digests_rails_attests_and_never_a_key(self):
        sm = FakeSecretManager("dev", KEYS)
        result = run(sm)
        self.assertEqual(("PUBLISHED", "1", ["S1", "S2", "S3"]), (result["result"], result["version"], result["changed_tiers"]))
        manifest = json.loads(sm.published[0])
        self.assertEqual("development", manifest["environment"])
        for tier, key in KEYS.items():
            # Ai::LayerConfig.attest!: Digest::SHA256.hexdigest("BAIE:#{environment}:" + secret)
            self.assertEqual(hashlib.sha256(f"BAIE:development:{key}".encode()).hexdigest(), manifest["bindings"][tier]["sha256"])
            self.assertRegex(manifest["bindings"][tier]["generation"], r"^[0-9a-f-]{36}$")
            self.assertNotIn(key, sm.published[0])

    def test_an_unchanged_key_keeps_its_generation_and_nothing_is_republished(self):
        sm = FakeSecretManager("prod", KEYS)
        run(sm, "production")
        first = json.loads(sm.published[0])
        self.assertEqual("UNCHANGED", run(sm, "production")["result"])
        sm.versions["billie-prod-baie-s2-gemini-api-key"].append("synthetic-lite-key-rotated")
        self.assertEqual(["S2"], run(sm, "production")["changed_tiers"])
        second = json.loads(sm.published[-1])
        self.assertEqual(first["bindings"]["S1"], second["bindings"]["S1"])
        self.assertNotEqual(first["bindings"]["S2"]["generation"], second["bindings"]["S2"]["generation"])

    def test_dry_run_publishes_nothing(self):
        sm = FakeSecretManager("dev", KEYS)
        self.assertEqual("WOULD_PUBLISH", run(sm, publish=False)["result"])
        self.assertEqual([], sm.published)

    def test_a_key_shared_by_two_tiers_or_another_environment_registry_is_refused(self):
        with self.assertRaises(ValueError):
            run(FakeSecretManager("dev", {**KEYS, "S3": KEYS["S2"]}))
        wrong = json.dumps({"environment": "production", "bindings": {}})
        with self.assertRaises(ValueError):
            run(FakeSecretManager("dev", KEYS, registry=wrong))


if __name__ == "__main__":
    unittest.main()
