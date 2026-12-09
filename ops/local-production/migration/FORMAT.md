# Migration package, format version 1

Produced by `billie-production export`, read by `billie-production import` (code: `lib/billie_prod/package.py`).
Reading refuses any `format_version` other than 1; a future format bumps the number and keeps the reader for version 1.

Outer layer: one OpenPGP message (`billie-migration-<UTC stamp>.tar.gpg`, 0600, with a `.sha256` sidecar).
Public-key (`--recipient`, default the backup recipient) or symmetric AES256 (`--symmetric` TTY prompt, or
`--passphrase-file`). `--sign KEY` adds a signature that `import --require-signature [--signer FPR]` enforces.

Inner layer: an uncompressed PAX tar stream, regular files only (import rejects links, devices, absolute or `..` paths):

| Member | Content |
| --- | --- |
| `CREDENTIALS.md` | which Secret Manager names to re-fetch (`billie-production configure`), what is never packaged, logins |
| `db/production.dump` | `pg_dump -Fc` under one REPEATABLE READ snapshot; restored into a scratch cluster at export time and compared per table (rows + md5) |
| `storage/**` | `$BASE/storage` |
| `services/deploy.json`, `services/launchd/*.plist`, `services/production.env.example`, `services/secrets-inventory.json` | service definitions and deploy state; the inventory lists file and variable NAMES only |
| `checkpoints/sync.json` | local logical slots with `confirmed_flush_lsn`, WAL LSN at the snapshot, agent status file when present |
| `checkpoints/coordinator.json` | coordinator record and epoch (when a coordinator client exists), `fenced_at_export` |
| `secrets/**` | only with `--include-secrets` |
| `manifest.json` | last member: magic, `format_version`, `package_id`, source host/hardware/versions (PostgreSQL, ruby, python, macOS), release sha, table fingerprints, constraint/index/sequence counts, storage counts, `members` = `{path: {sha256, size}}` for every other member |

Integrity: GnuPG's MDC/AEAD protection rejects any modification of the ciphertext; the manifest then catches member-level
changes inside a validly encrypted package (substituted, truncated, missing or extra members). `import` also compares the
restored database with the manifest fingerprints before it switches. A holder of the passphrase or recipient key could
re-encrypt a forged package, so use `--sign` plus `--require-signature --signer` (or `--expect-sha256`) across machines.

LSNs in `checkpoints/sync.json` belong to the exporting cluster's WAL. They document where the old standby stood; the new
cluster gets a new slot and the Neon standby is re-seeded.
