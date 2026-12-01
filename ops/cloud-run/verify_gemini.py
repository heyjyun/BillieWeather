#!/usr/bin/env python3
"""Verify a Secret Manager Gemini key and model against the official Gemini API without exposing the key.

The key is read from Secret Manager into this process only (REST `:access` with the operator's gcloud
token). It is never written to disk, stdout, stderr or logs, and any provider text is scrubbed of it.

Checks, in order (each reported as PASS/FAIL with HTTP status and latency):
  secret      the secret version exists and is ENABLED (metadata only in --dry-run)
  registry    optional: the key's BAIE fingerprint matches the Production key registry entry for --tier
  model       GET  v1beta/models/{model}: the provider knows the model and it supports generateContent;
              reports inputTokenLimit/outputTokenLimit
  tokens      POST v1beta/models/{model}:countTokens with a fixed synthetic prompt (no generation charge)
  generate    optional (--generate): POST v1beta/openai/chat/completions, the exact endpoint and auth the
              Rails adapter (Ai::Adapters::OpenaiChat) uses, max 8 output tokens, synthetic prompt

Exit 0 when every selected check passed, 1 when any failed, 2 for invalid arguments.

  python3 ops/cloud-run/verify_gemini.py --secret billie-prod-baie-s3-gemini-api-key --version 1 \
      --tier S3 --model-secret billie-prod-gemini-model:1 --registry billie-prod-baie-key-registry:1 --generate
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import os
import re
import ssl
import subprocess
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, HTTPSHandler, Request, build_opener

PROJECT = "billieweather"
SECRETS = "https://secretmanager.googleapis.com/v1/projects/{project}/secrets/{name}/versions/{version}"
GEMINI = "https://generativelanguage.googleapis.com/v1beta"
SYNTHETIC_PROMPT = "Synthetic BillieWeather connectivity check. Reply with OK."
SECRET_NAME = re.compile(r"billie-(prod|dev)-[a-z0-9-]{1,200}")
VERSION = re.compile(r"[1-9][0-9]{0,8}|latest")
MODEL = re.compile(r"gemini-[a-z0-9][a-z0-9._-]{0,110}")
FAMILIES = {"S1": ("decision",), "S2": ("flash-lite",), "S3": ("flash", "pro")}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # noqa: ANN002, ANN003
        return None


def tls_context():
    """Verified TLS. python.org macOS builds may lack a CA bundle, so fall back to the system bundle."""
    cafile = os.environ.get("SSL_CERT_FILE") or ("/etc/ssl/cert.pem" if os.path.exists("/etc/ssl/cert.pem") else None)
    return ssl.create_default_context(cafile=cafile)


def http(method, url, headers, body=None, timeout=20):
    """Return (status, parsed JSON or None, latency_ms). Never raises for HTTP status codes."""
    data = json.dumps(body).encode() if body is not None else None
    request = Request(url, data=data, method=method, headers=headers)
    started = time.monotonic()
    try:
        with build_opener(NoRedirect, HTTPSHandler(context=tls_context())).open(request, timeout=timeout) as response:
            status, raw = response.status, response.read(1_000_000)
    except HTTPError as error:
        status, raw = error.code, error.read(1_000_000)
    except (URLError, TimeoutError, OSError) as error:
        return 0, {"error": {"message": type(error).__name__}}, round((time.monotonic() - started) * 1000)
    latency = round((time.monotonic() - started) * 1000)
    try:
        return status, json.loads(raw or b"null"), latency
    except ValueError:
        return status, None, latency


def gcloud_token():
    result = subprocess.run(["gcloud", "auth", "print-access-token"], capture_output=True, text=True, check=False)
    token = result.stdout.strip()
    if result.returncode != 0 or not token:
        raise RuntimeError("gcloud could not provide an access token; run `gcloud auth login` as the owner")
    return token


def parse_ref(value):
    name, _, version = value.partition(":")
    return name, version or "latest"


def model_family_ok(tier, model):
    """Mirror Ai::LayerConfig.valid_model? for Gemini tiers."""
    if not MODEL.fullmatch(model):
        return False
    tokens = model.split("-")
    if tier == "S1":  # Gemini Decision models only (the Decisions API); never a generative model
        return re.fullmatch(r"gemini-decision(?:-[a-z0-9.]+)*", model) is not None
    if tier == "S2":
        return "-flash-lite" in model and "lite" in tokens and "pro" not in tokens
    if tier == "S3":
        flash = "flash" in tokens and not ({"lite", "pro"} & set(tokens))
        pro = "pro" in tokens and not ({"flash", "lite"} & set(tokens))
        return flash or pro
    return True


class Verifier:
    def __init__(self, args, transport=http, token=gcloud_token, out=sys.stdout):
        self.args = args
        self.transport = transport
        self.token = token
        self.out = out
        self.results = []
        self._key = None

    # ── reporting ────────────────────────────────────────────────────────────────────────────────
    def scrub(self, text):
        text = str(text)[:300]
        if self._key:
            text = text.replace(self._key, "[redacted]")
        return text

    def record(self, check, ok, **details):
        row = {"check": check, "result": "PASS" if ok else "FAIL"}
        row.update({k: (self.scrub(v) if isinstance(v, str) else v) for k, v in details.items()})
        self.results.append(row)
        print(json.dumps(row, sort_keys=True), file=self.out, flush=True)
        return ok

    def provider_error(self, payload):
        if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
            error = payload["error"]
            return self.scrub(error.get("status") or error.get("message") or "error")
        return "error"

    # ── Secret Manager ───────────────────────────────────────────────────────────────────────────
    def secret_url(self, name, version):
        return SECRETS.format(project=self.args.project, name=name, version=version)

    def gcp_headers(self):
        return {"Authorization": "Bearer " + self.token(), "x-goog-user-project": self.args.project,
                "Accept": "application/json"}

    def secret_metadata(self, check, name, version):
        status, payload, latency = self.transport("GET", self.secret_url(name, version), self.gcp_headers())
        state = payload.get("state") if isinstance(payload, dict) else None
        details = {"secret": name, "version": version, "http_status": status, "state": state or "unknown",
                   "latency_ms": latency}
        if status != 200:
            details["error"] = self.provider_error(payload)
        return self.record(check, status == 200 and state == "ENABLED", **details)

    def secret_value(self, name, version):
        status, payload, _ = self.transport("GET", self.secret_url(name, version) + ":access", self.gcp_headers())
        if status != 200 or not isinstance(payload, dict):
            raise RuntimeError(f"could not access {name} version {version} (HTTP {status})")
        return base64.b64decode(payload["payload"]["data"], validate=True).decode().strip()

    # ── checks ───────────────────────────────────────────────────────────────────────────────────
    def resolve_model(self):
        if self.args.model:
            return self.args.model
        name, version = parse_ref(self.args.model_secret)
        model = self.secret_value(name, version)
        if not MODEL.fullmatch(model):
            raise RuntimeError(f"{name} does not hold a Gemini model identifier")
        return model

    def registry_check(self, key):
        name, version = parse_ref(self.args.registry)
        manifest = json.loads(self.secret_value(name, version))
        environment = "production" if self.args.secret.startswith("billie-prod-") else "development"
        binding = (manifest.get("bindings") or {}).get(self.args.tier) if manifest.get("environment") == environment else None
        digest = hashlib.sha256(f"BAIE:{environment}:{key}".encode()).hexdigest()
        expected = binding.get("sha256", "") if isinstance(binding, dict) else ""
        others = [t for t, b in (manifest.get("bindings") or {}).items()
                  if t != self.args.tier and isinstance(b, dict) and b.get("sha256") == digest]
        ok = bool(expected) and hmac.compare_digest(expected, digest) and not others
        reason = "matches" if ok else ("key reused by another tier" if others else "no matching registry binding")
        return self.record("registry", ok, registry=name, version=version, tier=self.args.tier, detail=reason)

    def model_check(self, model, key):
        status, payload, latency = self.transport("GET", f"{GEMINI}/models/{model}",
                                                  {"x-goog-api-key": key, "Accept": "application/json"})
        payload = payload if isinstance(payload, dict) else {}
        methods = payload.get("supportedGenerationMethods") or []
        # S1 decision models are served by POST v1beta/decisions, not generateContent.
        decision = self.args.tier == "S1"
        ok = status == 200 and payload.get("name") == f"models/{model}" and (decision or "generateContent" in methods)
        details = {"model": model, "http_status": status, "latency_ms": latency}
        if status == 200:
            details.update(input_token_limit=payload.get("inputTokenLimit"),
                           output_token_limit=payload.get("outputTokenLimit"),
                           supports_generate_content="generateContent" in methods,
                           supports_count_tokens="countTokens" in methods)
        else:
            details["error"] = self.provider_error(payload)
        return self.record("model", ok, **details)

    def tokens_check(self, model, key):
        body = {"contents": [{"role": "user", "parts": [{"text": SYNTHETIC_PROMPT}]}]}
        status, payload, latency = self.transport("POST", f"{GEMINI}/models/{model}:countTokens",
                                                  {"x-goog-api-key": key, "Content-Type": "application/json"}, body)
        count = payload.get("totalTokens") if isinstance(payload, dict) else None
        ok = status == 200 and isinstance(count, int) and count > 0
        details = {"http_status": status, "latency_ms": latency, "total_tokens": count}
        if not ok:
            details["error"] = self.provider_error(payload)
        return self.record("tokens", ok, **details)

    def generate_check(self, model, key):
        body = {"model": model, "max_tokens": 8,
                "messages": [{"role": "user", "content": SYNTHETIC_PROMPT}]}
        status, payload, latency = self.transport("POST", f"{GEMINI}/openai/chat/completions",
                                                  {"Authorization": "Bearer " + key, "Content-Type": "application/json"},
                                                  body, timeout=30)
        payload = payload if isinstance(payload, dict) else {}
        choices = payload.get("choices") or []
        usage = payload.get("usage") or {}
        ok = status == 200 and bool(choices)
        details = {"endpoint": "openai-compatible chat/completions", "http_status": status, "latency_ms": latency,
                   "prompt_tokens": usage.get("prompt_tokens"), "completion_tokens": usage.get("completion_tokens"),
                   "reported_model": payload.get("model")}
        if not ok:
            details["error"] = self.provider_error(payload)
        return self.record("generate", ok, **details)

    def run(self):
        args = self.args
        secret_ok = self.secret_metadata("secret", args.secret, args.version)
        if args.model_secret:
            name, version = parse_ref(args.model_secret)
            secret_ok = self.secret_metadata("model-secret", name, version) and secret_ok
        if args.registry:
            name, version = parse_ref(args.registry)
            secret_ok = self.secret_metadata("registry-secret", name, version) and secret_ok
        if args.dry_run or not secret_ok:
            return self.summary(live=False)
        try:
            model = self.resolve_model()
            if args.tier and not model_family_ok(args.tier, model):
                self.record("family", False, tier=args.tier, model=model,
                            detail="model does not belong to the tier's family (see Ai::LayerConfig.valid_model?)")
                return self.summary(live=False)
            self._key = self.secret_value(args.secret, args.version)
            if not self._key or any(ch.isspace() or not ch.isprintable() for ch in self._key):
                self.record("key-format", False, detail="secret is empty or contains whitespace/control characters")
                return self.summary(live=False)
            if args.registry:
                self.registry_check(self._key)
            if self.model_check(model, self._key) and args.tier != "S1":
                self.tokens_check(model, self._key)
                if args.generate:
                    self.generate_check(model, self._key)
        except (RuntimeError, ValueError, KeyError) as error:
            self.record("error", False, detail=self.scrub(error))
        finally:
            self._key = None
        return self.summary(live=True)

    def summary(self, live):
        ok = bool(self.results) and all(row["result"] == "PASS" for row in self.results)
        status = ("LIVE_VERIFIED" if ok else "FAILED") if live else ("DRY_RUN_OK" if ok else "FAILED")
        print(json.dumps({"summary": status, "checks": len(self.results)}), file=self.out, flush=True)
        return 0 if ok else 1


def parse(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--secret", required=True, help="Secret Manager secret holding the Gemini API key")
    parser.add_argument("--version", default="latest", help="numbered secret version (or 'latest')")
    model = parser.add_mutually_exclusive_group(required=True)
    model.add_argument("--model", help="Gemini model identifier, e.g. the S3 tier model")
    model.add_argument("--model-secret", help="NAME[:VERSION] of a secret holding the model identifier")
    parser.add_argument("--tier", choices=sorted(FAMILIES), help="BAIE tier; validates the model family")
    parser.add_argument("--registry", help="NAME[:VERSION] of the BAIE key registry; compares fingerprints (needs --tier)")
    parser.add_argument("--generate", action="store_true", help="also send an 8-token synthetic completion")
    parser.add_argument("--dry-run", action="store_true", help="validate arguments and secret versions only")
    parser.add_argument("--project", default=PROJECT)
    args = parser.parse_args(argv)
    refs = [args.secret] + [parse_ref(v)[0] for v in (args.model_secret, args.registry) if v]
    if not all(SECRET_NAME.fullmatch(name) for name in refs):
        parser.error("secret names must be billie-prod-* or billie-dev-* Secret Manager names")
    versions = [args.version] + [parse_ref(v)[1] for v in (args.model_secret, args.registry) if v]
    if not all(VERSION.fullmatch(v) for v in versions):
        parser.error("versions must be positive numbers or 'latest'")
    if args.model and not MODEL.fullmatch(args.model):
        parser.error("--model must be a Gemini model identifier (gemini-...)")
    if args.generate and args.tier == "S1":
        parser.error("--generate is not available for S1: a decision request is a billable inference")
    if args.model and args.tier and not model_family_ok(args.tier, args.model):
        parser.error(f"--model is not in the {args.tier} family {FAMILIES[args.tier]}")
    if args.registry and not args.tier:
        parser.error("--registry requires --tier")
    return args


def main(argv=None):
    return Verifier(parse(argv)).run()


if __name__ == "__main__":
    sys.exit(main())
