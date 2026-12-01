#!/usr/bin/env python3
"""Verify a Secret Manager TypeSafe Jev (BAIE S1) key against the official API without exposing the key.

The key is read from Secret Manager into this process only. It is never written to disk, stdout, stderr or logs,
and any provider text is scrubbed of it. Gemini is never contacted: S1 has no substitute provider.

Checks, in order (each a JSON line with PASS/FAIL, HTTP status and latency):
  secret      the secret version exists and is ENABLED (metadata only in --dry-run)
  registry    optional: the key's BAIE fingerprint matches the registry entry for S1 and no other tier
  models      GET  https://api.typesafe.ai/v1/models: the key authenticates (list call, no inference). An alias
              such as jev-latest must be listed; a versioned ID (jev-1.14.0) is accepted even when unlisted
  decide      optional (--decide): POST /v1/systemone with one synthetic choice question in the exact shape
              Ai::Adapters::JevDecision sends. Billable (input tokens only, a few hundred at most)

  python3 ops/cloud-run/verify_jev.py --secret billie-prod-baie-s1-jev-api-key --version 1 --model jev-latest \
      --registry billie-prod-baie-key-registry:1 --decide
"""
from __future__ import annotations

import argparse
import re
import sys

from verify_gemini import SECRET_NAME, VERSION, Verifier, http, parse_ref

JEV = "https://api.typesafe.ai/v1"  # Ai::Managed "typesafe" base_url
MODEL = re.compile(r"jev(?:[-.][a-z0-9._-]{0,115})?")  # Ai::LayerConfig.valid_model? for S1
SYNTHETIC = {"state": {"m0": {"text": "SYNTHETIC COFFEE SHOP", "direction": "outflow"}},
             "criteria": {"c0": "Dining", "c1": "Uncategorized"}}


class JevVerifier(Verifier):
    def models_check(self, model, key):
        status, payload, latency = self.transport("GET", f"{JEV}/models",
                                                  {"Authorization": "Bearer " + key, "Accept": "application/json"})
        names = [m.get("name") for m in (payload or {}).get("models", []) if isinstance(m, dict)] if isinstance(payload, dict) else []
        alias = not re.search(r"\d", model)
        listed = model in names
        ok = status == 200 and (listed or not alias)
        details = {"model": model, "http_status": status, "latency_ms": latency, "listed": listed,
                   "available_models": ",".join(n for n in names if isinstance(n, str))[:200]}
        if status != 200:
            details["error"] = self.jev_error(status, payload)
        elif not ok:
            details["error"] = "alias not offered to this key"
        return self.record("models", ok, **details)

    def decide_check(self, model, key):
        body = {"model": model, "state": SYNTHETIC["state"],
                "questions": {"m0": {"type": "choice", "criteria": SYNTHETIC["criteria"],
                                     "instructions": "Classify the merchant in m0 respecting its direction; select Uncategorized if uncertain."}}}
        status, payload, latency = self.transport("POST", f"{JEV}/systemone",
                                                  {"Authorization": "Bearer " + key, "Content-Type": "application/json"},
                                                  body, timeout=30)
        payload = payload if isinstance(payload, dict) else {}
        answer = (payload.get("answers") or {}).get("m0") or {}
        usage = payload.get("usage") or {}
        confidence = answer.get("confidence")
        ok = (status == 200 and answer.get("type") == "choice" and answer.get("choice") in SYNTHETIC["criteria"]
              and isinstance(confidence, (int, float)) and 0 <= confidence <= 1)
        details = {"endpoint": "systemone", "http_status": status, "latency_ms": latency, "reported_model": payload.get("model"),
                   "choice_valid": answer.get("choice") in SYNTHETIC["criteria"], "confidence": confidence,
                   "input_tokens": usage.get("input_tokens"), "output_tokens": usage.get("output_tokens")}
        if not ok:
            details["error"] = self.jev_error(status, payload)
        return self.record("decide", ok, **details)

    def jev_error(self, status, payload):
        known = {401: "invalid or missing key", 422: "request rejected by validation", 429: "rate limited", 529: "provider overloaded"}
        if isinstance(payload, dict) and isinstance(payload.get("detail"), str):
            return self.scrub(f"{known.get(status, 'error')}: {payload['detail']}")
        return known.get(status, self.provider_error(payload))

    def run(self):
        args = self.args
        secret_ok = self.secret_metadata("secret", args.secret, args.version)
        if args.registry:
            name, version = parse_ref(args.registry)
            secret_ok = self.secret_metadata("registry-secret", name, version) and secret_ok
        if args.dry_run or not secret_ok:
            return self.summary(live=False)
        try:
            self._key = self.secret_value(args.secret, args.version)
            if not self._key or any(ch.isspace() or not ch.isprintable() for ch in self._key):
                self.record("key-format", False, detail="secret is empty or contains whitespace/control characters")
                return self.summary(live=False)
            if args.registry:
                self.registry_check(self._key)
            if self.models_check(args.model, self._key) and args.decide:
                self.decide_check(args.model, self._key)
        except (RuntimeError, ValueError, KeyError) as error:
            self.record("error", False, detail=self.scrub(error))
        finally:
            self._key = None
        return self.summary(live=True)


def parse(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--secret", required=True, help="Secret Manager secret holding the S1 Jev key")
    parser.add_argument("--version", default="latest")
    parser.add_argument("--model", default="jev-latest", help="Jev model identifier (alias or versioned)")
    parser.add_argument("--registry", help="NAME[:VERSION] of the BAIE key registry; compares the S1 fingerprint")
    parser.add_argument("--decide", action="store_true", help="also send one synthetic, billable choice decision")
    parser.add_argument("--dry-run", action="store_true", help="validate arguments and secret versions only")
    parser.add_argument("--project", default="billieweather")
    args = parser.parse_args(argv)
    if not re.fullmatch(r"billie-(prod|dev)-baie-s1-jev-api-key", args.secret):
        parser.error("--secret must be the environment's S1 Jev secret; S1 never uses another tier's key")
    refs = [args.secret] + ([parse_ref(args.registry)[0]] if args.registry else [])
    if not all(SECRET_NAME.fullmatch(name) for name in refs):
        parser.error("secret names must be billie-prod-* or billie-dev-* Secret Manager names")
    if args.registry and parse_ref(args.registry)[0].split("-")[1] != args.secret.split("-")[1]:
        parser.error("the registry must belong to the same environment as the key")
    if not all(VERSION.fullmatch(v) for v in [args.version] + ([parse_ref(args.registry)[1]] if args.registry else [])):
        parser.error("versions must be positive numbers or 'latest'")
    if not MODEL.fullmatch(args.model):
        parser.error("--model must be a Jev identifier such as jev-latest or jev-1.14.0")
    args.tier = "S1"
    return args


def main(argv=None, transport=http):
    return JevVerifier(parse(argv), transport=transport).run()


if __name__ == "__main__":
    sys.exit(main())
