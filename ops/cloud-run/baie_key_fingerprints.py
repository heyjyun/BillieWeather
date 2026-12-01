"""Prepare a cloud BAIE key registry. Writes digests and generation IDs only, never a key.

Two ways to supply the keys:
  interactive   python3 baie_key_fingerprints.py ENV OUTPUT S1 S2 S3           (hidden prompt per tier)
  Secret Mgr    python3 baie_key_fingerprints.py ENV - S1 S2 S3 --from-secret-manager [--publish]
                reads the latest enabled version of billie-{dev,prod}-baie-sN-gemini-api-key into memory only,
                keeps the generation of every binding whose key is unchanged in the current registry version, and
                with --publish adds the result as the next version of billie-{dev,prod}-baie-key-registry. Without
                --publish it prints only which tiers would change. No provider is contacted.
The digest is SHA-256("BAIE:<environment>:" + key), the formula Ai::LayerConfig.attest! checks.
"""
import argparse
import base64
import getpass
import hashlib
import json
import os
import sys
import uuid

PROJECT = "billieweather"
SHORT = {"development": "dev", "production": "prod"}


def digest_for(environment, key):
    if not key or any(ch.isspace() or not ch.isprintable() for ch in key):
        raise ValueError("invalid key")
    return hashlib.sha256(f"BAIE:{environment}:{key}".encode()).hexdigest()


def build_bindings(environment, tiers, keys, previous, renew):
    """keys: tier -> callable returning the key (so each key lives only while it is digested)."""
    bindings, seen = {}, set()
    for tier in tiers:
        digest = digest_for(environment, keys[tier]())
        if digest in seen:
            raise ValueError("each tier requires a different key")
        seen.add(digest)
        old = previous.get(tier, {})
        generation = old.get("generation") if old.get("sha256") == digest and tier not in renew else None
        bindings[tier] = {"sha256": digest, "generation": generation or str(uuid.uuid4())}
    return {"environment": environment, "bindings": bindings}


def from_secret_manager(environment, tiers, renew, publish, transport=None, token=None, out=sys.stdout):
    from types import SimpleNamespace
    from verify_gemini import SECRETS, Verifier, gcloud_token, http
    from baie_distinct import latest_enabled
    verifier = Verifier(SimpleNamespace(project=PROJECT), transport=transport or http, token=token or gcloud_token, out=sys.stderr)
    env = SHORT[environment]
    registry = f"billie-{env}-baie-key-registry"
    current = latest_enabled(verifier, registry)
    previous = {}
    if current is not None:
        existing = json.loads(verifier.secret_value(registry, current))
        if existing.get("environment") != environment:
            raise ValueError(f"{registry} version {current} belongs to another environment")
        previous = existing.get("bindings") or {}
    keys = {}
    for tier in tiers:
        name = f"billie-{env}-baie-{tier.lower()}-gemini-api-key"
        version = latest_enabled(verifier, name)
        if version is None:
            raise ValueError(f"{name} has no enabled version")
        keys[tier] = (lambda n=name, v=version: verifier.secret_value(n, v))
    manifest = build_bindings(environment, tiers, keys, previous, renew)
    changed = sorted(t for t in tiers if previous.get(t) != manifest["bindings"][t]) + sorted(set(previous) - set(tiers))
    if not changed:
        print(json.dumps({"registry": registry, "result": "UNCHANGED", "version": current}), file=out)
        return 0
    if not publish:
        print(json.dumps({"registry": registry, "result": "WOULD_PUBLISH", "changed_tiers": changed}), file=out)
        return 0
    data = base64.b64encode((json.dumps(manifest) + "\n").encode()).decode()
    url = SECRETS.format(project=PROJECT, name=registry, version="").rsplit("/versions/", 1)[0] + ":addVersion"
    status, payload, _ = verifier.transport("POST", url, {**verifier.gcp_headers(), "Content-Type": "application/json"},
                                            {"payload": {"data": data}})
    if status != 200:
        raise RuntimeError(f"could not add a version to {registry} (HTTP {status})")
    version = str((payload or {}).get("name", "")).rsplit("/", 1)[-1]
    print(json.dumps({"registry": registry, "result": "PUBLISHED", "version": version, "changed_tiers": changed}), file=out)
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("environment", choices=("development", "production"))
    parser.add_argument("output", help="new private file outside Git")
    parser.add_argument("tiers", nargs="+", choices=("S1", "S2", "S3"))
    parser.add_argument("--previous", help="current registry file when rotating an existing binding")
    parser.add_argument("--renew", action="append", choices=("S1", "S2", "S3"), default=[],
                        help="create a fresh generation for this tier even if restoring its previous key")
    parser.add_argument("--from-secret-manager", action="store_true",
                        help="read the environment's key secrets into memory instead of prompting (OUTPUT must be -)")
    parser.add_argument("--publish", action="store_true", help="with --from-secret-manager: add the registry version")
    args = parser.parse_args()
    if len(set(args.tiers)) != len(args.tiers):
        parser.error("specify each authorized tier once")
    if args.from_secret_manager:
        if args.output != "-" or args.previous:
            parser.error("--from-secret-manager writes no file and reads the current registry itself; use OUTPUT -")
        try:
            return from_secret_manager(args.environment, args.tiers, args.renew, args.publish)
        except (ValueError, RuntimeError, KeyError) as error:
            parser.error(str(error))
    if args.publish:
        parser.error("--publish needs --from-secret-manager")
    previous = {}
    if args.previous:
        with open(args.previous, encoding="utf-8") as existing:
            current = json.load(existing)
        if current.get("environment") != args.environment:
            parser.error("previous registry belongs to a different environment")
        previous = current["bindings"]
    if not sys.stdin.isatty() or not sys.stderr.isatty():
        parser.error("use a private interactive terminal")
    keys = {tier: (lambda t=tier: getpass.getpass(f"Enter the independently issued {t} key: ")) for tier in args.tiers}
    try:
        manifest = build_bindings(args.environment, args.tiers, keys, previous, args.renew)
    except ValueError as error:
        parser.error(str(error))
    with os.fdopen(os.open(args.output, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as output:
        json.dump(manifest, output)
        output.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
