#!/usr/bin/env python3
"""Confirm that every BAIE managed-intelligence key is independent across layers AND environments.

The runtime key registry already refuses a key shared between tiers of one environment, but its fingerprints
are environment-salted, so it cannot see a Production key reused in Development. This tool reads the latest
enabled version of each of the six key secrets into memory, compares SHA-256 digests, and prints only secret
names. Values and digests are never printed or written. Missing versions are reported as PENDING.

  python3 ops/cloud-run/baie_distinct.py          # exit 0 when no key is shared, 1 when any is
"""
from __future__ import annotations

import hashlib
import itertools
import json
import sys

from verify_gemini import SECRETS, Verifier, gcloud_token, http

KEYS = [f"billie-{env}-baie-{slot}-api-key" for env in ("prod", "dev") for slot in ("s1-gemini", "s2-gemini", "s3-gemini")]


def latest_enabled(verifier, name):
    url = SECRETS.format(project="billieweather", name=name, version="").rstrip("/") + "?filter=state:ENABLED"
    status, payload, _ = verifier.transport("GET", url, verifier.gcp_headers())
    if status == 404:
        return None
    if status != 200:
        raise RuntimeError(f"could not list {name} (HTTP {status})")
    numbers = [int(v["name"].rsplit("/", 1)[1]) for v in (payload or {}).get("versions", [])]
    return max(numbers) if numbers else None


def main(transport=http, token=gcloud_token, out=sys.stdout):
    verifier = Verifier(type("Args", (), {"project": "billieweather"})(), transport=transport, token=token, out=out)
    digests, pending = {}, []
    for name in KEYS:
        version = latest_enabled(verifier, name)
        if version is None:
            pending.append(name)
            continue
        digests[name] = hashlib.sha256(verifier.secret_value(name, version).encode()).digest()
    shared = [(a, b) for a, b in itertools.combinations(digests, 2) if digests[a] == digests[b]]
    for a, b in shared:
        print(json.dumps({"result": "FAIL", "shared": [a, b]}), file=out)
    for name in pending:
        print(json.dumps({"result": "PENDING", "secret": name, "detail": "no enabled version"}), file=out)
    print(json.dumps({"summary": "SHARED" if shared else "DISTINCT", "compared": len(digests), "pending": len(pending)}), file=out)
    return 1 if shared else 0


if __name__ == "__main__":
    sys.exit(main())
