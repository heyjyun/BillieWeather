"""Wiring for install, configure, export, import, upgrade and uninstall (portable deployment, workstream W9/W5)."""
from __future__ import annotations

COMMANDS = ("install", "configure", "export", "import", "upgrade", "uninstall")


def add_parsers(sub, common):
    p = sub.add_parser("install", parents=[common], help="bootstrap a fresh Mac from this checkout (idempotent, resumable)")
    p.add_argument("--reset", action="store_true", help="forget the checkpoint and re-verify every step")
    p.add_argument("--skip", action="append", help="skip a step by name (e.g. logins, postgres-cluster)")

    p = sub.add_parser("configure", parents=[common], help="write $BASE/secrets from Secret Manager (values never printed)")
    p.add_argument("--project", help="Google Cloud project (default from migration/secrets.json)")
    p.add_argument("--allow-partial", action="store_true", help="write what could be read even if required secrets are missing")

    p = sub.add_parser("export", parents=[common], help="encrypted migration package of this Mac's local Production")
    p.add_argument("--output", help="package path (default ~/BillieWeather-Migration/billie-migration-<ts>.tar.gpg)")
    p.add_argument("--to", help="stream to ssh://[user@]host[:port]/absolute/path instead of a local file")
    p.add_argument("--recipient", help="GPG recipient (default: the backup recipient)")
    p.add_argument("--symmetric", action="store_true", help="passphrase from a TTY instead of a public key")
    p.add_argument("--passphrase-file", help="read the symmetric passphrase from this file")
    p.add_argument("--sign", metavar="KEY", help="also sign the package with this local secret key")
    p.add_argument("--include-secrets", action="store_true", help="include $BASE/secrets inside the encrypted package")
    p.add_argument("--fence", action="store_true", help="fence this Mac first (failover --fence-local); needed for import --take-ownership")
    p.add_argument("--skip-verify", action="store_true", help="skip the scratch-cluster restore verification of the dump")

    p = sub.add_parser("import", parents=[common], help="restore a migration package into the local cluster")
    p.add_argument("package")
    p.add_argument("--passphrase-file")
    p.add_argument("--symmetric", action="store_true", help="passphrase from a TTY")
    p.add_argument("--expect-sha256", help="sha256 printed by export; refuses a different file")
    p.add_argument("--require-signature", action="store_true")
    p.add_argument("--signer", help="expected signer key fingerprint/ID (implies --require-signature)")
    p.add_argument("--verify-only", action="store_true", help="decrypt and verify the package, restore nothing")
    p.add_argument("--replace", action="store_true", help="allow replacing an existing local primary (old database is renamed, never dropped)")
    p.add_argument("--take-ownership", action="store_true", help="after restore: fence the old Mac, claim write ownership, start services")
    p.add_argument("--old-mac", help="ssh://host of the old Mac to fence (package then needs --accept-stale-package)")
    p.add_argument("--old-unreachable", action="store_true", help="old Mac is down: wait for its lease to expire at the coordinator")
    p.add_argument("--accept-stale-package", action="store_true", help="package was not exported with --fence")
    p.add_argument("--wait-timeout", type=int, default=900)

    p = sub.add_parser("upgrade", parents=[common], help="plan or apply a release upgrade of local Production")
    p.add_argument("--sha", required=True, help="commit to upgrade to")
    p.add_argument("--apply", action="store_true", help="execute the local steps (default: plan only)")
    p.add_argument("--neon", action="store_true", help="with --apply: also run ops/release.sh migrate for the Neon standby")
    p.add_argument("--reviewed", action="store_true", help="the owner reviewed migrations the safety gate flagged")
    p.add_argument("--rails-image-commit")
    p.add_argument("--identity-image-commit")

    p = sub.add_parser("uninstall", parents=[common], help="stop services; keep data unless --purge-data")
    p.add_argument("--purge-data", action="store_true", help="delete pgdata, storage, secrets, state, releases (never backups)")
    p.add_argument("--confirm", help="the typed confirmation text (otherwise asked on the TTY)")


def dispatch(cmd, ctx, args):
    if cmd == "install":
        from . import install
        return install.run(ctx, args)
    if cmd == "configure":
        from . import configure
        return configure.run(ctx, args)
    if cmd == "export":
        from . import package
        return package.export(ctx, args)
    if cmd == "import":
        from . import package
        return package.import_package(ctx, args)
    if cmd == "upgrade":
        from . import upgrade
        return upgrade.run(ctx, args)
    if cmd == "uninstall":
        from . import uninstall
        return uninstall.run(ctx, args)
    return None
