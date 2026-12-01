# Credentials and the public repository

`heyjyun/BillieWeather` is public. Treat every tracked file, commit, CI log, image and release artifact as
published. No credential value and no credential file belongs in Git, **including encrypted ones**: a key that
leaks elsewhere turns a published ciphertext into plaintext, and Git history cannot be withdrawn.

## Where credentials live

| Scope | Credential | Location | Protection |
| --- | --- | --- | --- |
| Development (Mac) | BAIE S1/S2/S3 managed keys, models, limits, enable switches | `~/.billieweather-dev/baie/layers.json.enc` | Authenticated encryption (`ActiveSupport::EncryptedFile`), directory 0700, file written atomically under a lock |
| Development (Mac) | Key for that vault | `~/.config/billieweather/development/baie/master.key` | Separate directory (0700), file 0600, created with `O_EXCL` on first save, never beside the ciphertext. Back it up separately |
| Development (Mac) | Optional local Keychain copy of a BAIE key; personal AI Connections keys (Dev app only) | macOS Keychain, services of the Dev bundle `com.billieweather.client.dev` (BAIE copies under `com.billieweather.client.dev.baie.development`) | Keychain. The app returns presence only |
| Development (Mac) | Neon `development` connection strings | `.env.local` (git-ignored, written by `ops/neon-dev-env.sh`) | Owner-only file, never in snapshots that leave the Mac |
| Production | Database URLs, `BILLIE_SECRET_KEY_BASE`, Postmark, BAIE S1/S2/S3 keys, key registry, origin secret | Google Secret Manager (`billie-prod-*`), mounted per service | IAM per secret; read into process memory only. See [ops/cloud-run/README.md](../../ops/cloud-run/README.md) |
| Cloud Development | Same names with `billie-dev-*` | Google Secret Manager | As Production, separate project scope |

Nothing in the cloud depends on a file on the Mac, and nothing on the Mac is uploaded to the cloud automatically.
Moving a key to Secret Manager is an owner action (`gcloud secrets versions add … --data-file=-` from a hidden
prompt).

## Entering keys safely

- **Mac Development BAIE keys:** BillieWeather Dev → **Settings → Features & Sidebar → AI Connections →
  Development credentials and intelligence layers**. Step-by-step instructions are in
  [baie-layer-configuration.md](../architecture/baie-layer-configuration.md). A save encrypts at once. It does not
  test the key, enable the layer, call a provider, or touch another layer. A blank field keeps the stored key.
  Budgets default to 0, which blocks spending.
- **Production / cloud keys:** use a hidden prompt so the value never reaches shell history, arguments or output:

  ```sh
  read -rs KEY && printf '%s' "$KEY" | gcloud secrets versions add billie-prod-baie-s2-gemini-api-key --data-file=- ; unset KEY
  ```

  Then rebuild the fingerprint registry with `ops/cloud-run/baie_key_fingerprints.py`, which also prompts without echo.
- Never paste a key into an AI session, an issue, a commit message, a document or a command argument.

## Guards

`ops/lib/secret-guard.sh` holds one rule set, used in three places:

- `.githooks/pre-commit`, on every commit, including those made through `ops/main-commit.sh`.
- `ops/git-sync.sh check|push`, before anything is published.
- `.github/workflows/secret-scan.yml`, on every push and pull request.

It refuses credential-shaped values (OpenAI, Anthropic, Google `AIza…`, OAuth client secrets, GitHub, Slack, AWS,
Neon passwords, connection strings with passwords, private keys, service-account JSON, `NAME=<value>` for the known
secret variables). It also refuses credential and data files: `*.enc`, `*.gpg`, `*.age`, `*.key`, `*.pem`,
`*.p12`, `.env*`, `master.key`, `secrets.yml`, databases, statements and build output. Findings name the file,
never the value. Reviewed false positives go in `ops/git-sync.allow`. `.gitignore` and `.dockerignore` repeat the
file rules as a second layer. Run `ops/lib/secret-guard.sh tree` to check everything that is tracked now.

## Audit, 2026-11-30

- **Full-history scan** (every commit on every ref, values never printed). No plaintext credential was found. The
  only matches were synthetic fixtures in the AI redaction tests (`sk-test-…`, a placeholder AWS key ID,
  `rails:password@localhost`), now listed as reviewed exceptions.
- **`config/credentials.yml.enc`** was tracked from 2026-11-07 (`6900b98`; changed in `46efc1c`). It holds a
  `secret_key_base` and an OpenAI API key, encrypted. `config/master.key` was **never committed** on any ref, so
  the published ciphertext cannot be decrypted without the key on this Mac. No deployment reads the file: Production
  signs with `BILLIE_SECRET_KEY_BASE` from Secret Manager, the runtime check expects the credentials to hold no
  `secret_key_base`, and no code reads the OpenAI entry. It is no longer tracked. The local copy stays in place
  and is ignored, and it is excluded from images. The ciphertext remains in public history. Rewriting history
  would need a force-push and is not done.
  **Owner action:** revoke that OpenAI key at the provider if nothing outside this repository uses it (it is unused
  here). If the master key could ever have been exposed (a backup, another machine), also treat the old
  `secret_key_base` as compromised. Production does not use it.
- **`config/secrets.yml`** (Bullet Train template, literal development/test `secret_key_base` values; production
  reads the environment) is ignored by Rails 8. It is no longer tracked, and the local copy stays.
- On the second Mac, the next `git pull` deletes those two files from its working tree, which is expected. Neither
  is used by any environment.
