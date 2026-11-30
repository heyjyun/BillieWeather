"""Prepare a cloud BAIE key registry locally. Writes digests and generation IDs only."""
import argparse
import getpass
import hashlib
import json
import os
import sys
import uuid


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("environment", choices=("development", "production"))
    parser.add_argument("output", help="new private file outside Git")
    parser.add_argument("tiers", nargs="+", choices=("S1", "S2", "S3"))
    parser.add_argument("--previous", help="current registry file when rotating an existing binding")
    parser.add_argument("--renew", action="append", choices=("S1", "S2", "S3"), default=[],
                        help="create a fresh generation for this tier even if restoring its previous key")
    args = parser.parse_args()
    previous = {}
    if args.previous:
        with open(args.previous, encoding="utf-8") as existing:
            current = json.load(existing)
        if current.get("environment") != args.environment:
            parser.error("previous registry belongs to a different environment")
        previous = current["bindings"]
    if not sys.stdin.isatty() or not sys.stderr.isatty() or len(set(args.tiers)) != len(args.tiers):
        parser.error("use a private interactive terminal and specify each authorized tier once")
    bindings = {}
    seen = set()
    for tier in args.tiers:
        key = getpass.getpass(f"Enter the independently issued {tier} key: ")
        if not key or any(ch.isspace() or not ch.isprintable() for ch in key):
            parser.error("invalid key")
        digest = hashlib.sha256(f"BAIE:{args.environment}:{key}".encode()).hexdigest()
        del key
        if digest in seen:
            parser.error("each tier requires a different key")
        seen.add(digest)
        old = previous.get(tier, {})
        generation = old.get("generation") if old.get("sha256") == digest and tier not in args.renew else None
        bindings[tier] = {"sha256": digest, "generation": generation or str(uuid.uuid4())}
    with os.fdopen(os.open(args.output, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as output:
        json.dump({"environment": args.environment, "bindings": bindings}, output)
        output.write("\n")


if __name__ == "__main__":
    main()
