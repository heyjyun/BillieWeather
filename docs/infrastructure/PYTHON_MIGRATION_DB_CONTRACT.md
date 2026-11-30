# Python Migration: Database and Contract Inventory

Status: reference only. Nothing here is implemented yet. It lists what a future Python backend must keep
so that it can replace Rails on the same PostgreSQL databases without a data migration or an
infrastructure redesign. Facts are taken from the code at the paths cited (2026-11-29).

Environments (one database each, shared by Rails and identity-api):

| Environment | Neon project | Database |
| --- | --- | --- |
| Production | sparkling-sun-34139417 | neondb |
| Development | odd-firefly-71205607 | billieweather_development |

## 1. Migration ownership

| Schema | Owner | Source of truth | History table |
| --- | --- | --- | --- |
| `public` | Rails | `db/migrate/` (178 files, 2016-11-15 to 2026-11-29), dumped to `db/schema.rb` (version `2026_11_29_210000`, 70 tables, 71 check constraints) | `public.schema_migrations`, `public.ar_internal_metadata` |
| `identity` | identity-api | `services/identity-api/identity_api/migrations/0001_identity_schema.sql`, `0002_email_verifications.sql`, applied by `schema.py#migrate` under `pg_advisory_xact_lock(0x1DE717A1)` | `identity.schema_migrations (version varchar(64), applied_at timestamptz)` |
| `billie_release` | Release operator | `ops/neon-release-provision.sql` (phase `marker`, then `roles`) | none (singleton row) |

Notes:
- `db/schema.rb` dumps only `public`; there is no `structure.sql`. Extensions: `plpgsql`, `pgcrypto`.
- Production migrations run only through `rake billie:release:migrate` (`lib/tasks/neon.rake`): direct
  (non-pooler) URL, `BILLIE_RELEASE_APPROVAL` set, and it aborts if `schema_migrations` is missing. It
  never loads a schema dump into production. Other `db:*` tasks are blocked in production.
- Startup (`billie:release:check`) calls `ActiveRecord::Migration.check_all_pending!`, so a version in
  `db/migrate` that is not in `schema_migrations` stops the web process.
- The runtime role cannot write `schema_migrations` or `ar_internal_metadata` (provision SQL, phase roles).
- identity-api writes rows into `public.users`, `public.teams`, `public.memberships` but never alters
  `public`. `identity_api/schema.py` checks the column types it depends on at startup.

Recommended transition rule:
1. Freeze `db/migrate` at the cutover version. Every later change goes into one language-neutral SQL
   directory (for example `db/sql-migrations/`), named with the same 14-digit timestamp format.
2. The new runner records each version in the existing `public.schema_migrations(version)` so history is
   continuous and Rails could still read it during a rollback window. Keep `ar_internal_metadata`
   (`environment` key) untouched until Rails is retired.
3. Keep `identity` on its own runner and history table; keep `billie_release` out of every migration set.
4. Migrations stay additive and are applied only by the approved release path with the owner role.

## 2. Rails-specific database dependencies

| Area | What exists | What Python must do |
| --- | --- | --- |
| Primary keys | Most tables `bigint` identity. `users`, `teams`, `memberships`, `invitations` are `serial` (integer). `finance_fx_snapshots.id` is `string(64)` (SHA-256 of content), `finance_fx_sync_states.id` is string. Many finance tables also carry `uuid` (`gen_random_uuid()`); `users.finance_owner_uid` is a unique uuid. Several foreign keys are `bigint` pointing at integer `users.id`. | Keep existing sequences and types. Never renumber. Use `uuid`/`finance_owner_uid` where clients already rely on them. |
| Polymorphic columns | `action_text_rich_texts.record_type`, `active_storage_attachments.record_type`, `addresses.addressable_type` store Ruby class names. `finance_audit_events.subject_type` stores a demodulized name (`app/models/finance/audit_event.rb:21`). | Read and write the same strings (for example `Finance::Receipt`). Do not rename. |
| STI | No `type` column found in `db/schema.rb`. | None. |
| Enums | Stored as strings, enforced by check constraints (account types, statuses, kinds). The finance vocabulary is in `packages/finance-core/schema/financial-schema.json`, loaded by `app/models/finance/domain.rb`. | Reuse the JSON file. No integer enums to decode. |
| ActiveStorage | `active_storage_blobs/attachments/variant_records`; bytes kept in Postgres by `lib/active_storage/service/private_database_service.rb` (`private_storage_files`), used by receipts and payment QR codes. Checksums are base64 MD5 (ActiveStorage default). | Reproduce the blob key, checksum and service-name conventions to read existing files. |
| ActionText | `action_text_rich_texts` exists (Bullet Train). | Keep the table; render or ignore by record_type. |
| Devise passwords | `users.encrypted_password` is bcrypt, cost 11 (`config/initializers/devise.rb:136`), `$2a$` prefix, 72-byte limit. identity-api already writes compatible hashes (`identity_api/passwords.py`). Devise also uses `failed_attempts`, `locked_at`, `reset_password_token` (Devise-digested), `remember_created_at`, `sign_in_count`. | Verify bcrypt as-is; keep lockout rules (20 attempts, 1 hour). |
| Two-factor | `users.encrypted_otp_secret`, `_iv`, `_salt` (attr_encrypted via devise-two-factor) and `otp_secret`; enabled only if `two_factor_authentication_enabled?`. | Confirm whether any row uses it; if so, port the attr_encrypted key and cipher. |
| ActiveRecord::Encryption | `encrypts :secret` in `app/models/ai/connection.rb`. Keys from `AI_CREDENTIALS_*` env or credentials (`config/initializers/ai_credentials.rb`); locally derived with `key_generator` from secret_key_base. | Implement Rails' encrypted-attribute JSON envelope (AES-256-GCM, PBKDF2-derived key) or re-encrypt in a controlled step. |
| secret_key_base | `config.secret_key_base = BILLIE_SECRET_KEY_BASE` (`config/application.rb:23`). Used for the encrypted session cookie (`_billieweather_session`, JSON serializer), Devise secret, and HMACs in `app/services/finance/smart_command/executor.rb` (tenant id, undo tokens, fingerprints). | Keep the same secret. Web cookies can be dropped at cutover (forces web re-sign-in); the HMAC-derived values cannot change silently. |
| Sessions and tokens | `user_sessions`: only `SHA-256(secret)` hex stored in `token_digest`; app tokens prefixed `bwa_`; `credential_fingerprint = SHA-256("user-session:<id>:<authenticatable_salt>")` (salt = bcrypt salt of the password); 30-day lifetime, 14-day idle, 90-day retention (`app/models/user_session.rb`). `finance_capture_tokens` store SHA-256 digests (check constraint `^[0-9a-f]{64}$`). Doorkeeper `oauth_*` tables exist. | Same digest, prefix and fingerprint formulas so existing app tokens remain valid. |
| Serialized columns | No `serialize` (YAML) found; structured data is `jsonb`. `memberships.role_ids` and `users.ability_cache` are Bullet Train jsonb. | Keep JSON shapes. |
| Counter caches | None found. `finance_local_database_reports` has plain count columns. | None. |
| Triggers/functions | None in `db/schema.rb`. Defaults use `gen_random_uuid()`. 71 check constraints. | Expect constraint errors as part of normal validation. |
| Locks | Row locks (`with_lock`/`lock`, about 63 call sites), e.g. per-user lock in `app/services/finance/module_preference_sync.rb`. Rails migration advisory locks are disabled on `-pooler` URLs (`config/database.yml`). | Keep per-user `SELECT ... FOR UPDATE` ordering. Run migrations on the direct endpoint. |
| Jobs, cache, cable | Production jobs run `:inline` (`config/environments/production.rb:165`); Sidekiq is configured earlier but overridden. Redis only for cache/rate limits and ActionCable (`config/cable.yml`). | No durable job state to migrate. Rate-limit counters may be reset. |
| Timestamps | UTC `timestamp without time zone`; 42 legacy columns have `precision: nil`, newer ones microsecond. identity-api writes `timezone('utc', now())`. `users.time_zone` holds the display zone. | Always write naive UTC. |

## 3. Contracts to preserve

Client API, `config/routes.rb:241` (`/api/client/v1`, JSON, bearer `bwa_` token):

| Resource | Routes |
| --- | --- |
| Session | `POST/DELETE session`, `POST session/revocations` (revoke by digest), `DELETE sessions` (others) |
| Account | `GET/PATCH account`, `GET/PATCH assistant_preferences` |
| AI | `GET ai`, `PATCH ai/features`, `PATCH ai/language`, `POST client/v1/ai/ask` (`config/routes/api/v1.rb`) |
| Sync | `GET/PATCH module_preferences`; `PUT/DELETE devices/:device_id/databases/:database_id`, `DELETE devices/:device_id` |
| Finance | `GET/PATCH/DELETE finance`, `GET/POST finance/statements`, `DELETE finance/statements/:id`, `GET finance/transactions`, `GET finance/rules`, `GET finance/categories`, `POST finance/categorize`, `GET finance/fx` |
| Receipts | `POST finance/receipts`, `GET finance/receipts/:id` (session or capture token) |

Sync protocol details:
- Module preferences (format 2): per-row `revision` (bigint, > 0, max 2^53-1), account revision = sum of
  revisions, `base_revision` checks, idempotency via `finance_module_preference_mutations(user_id,
  mutation_id)` with a SHA-256 `request_hash`; both `sidebar_visible` and legacy `enabled` accepted;
  `sidebar_order` with `expected_revision`. Gated by `BILLIE_MODULE_SYNC=1`.
- Transactions page by `after_id` / `next_after_id` (ordered by id).
- `finance` and `finance/fx` return a `version` = SHA-256 of canonical JSON parts; clients compare it,
  so the canonical serialization must match byte for byte.
- Local database reports are one-way metadata keyed by device and database ids.

Identity service contract (`services/identity-api/README.md`): there is no token exchange between
identity-api and Rails. Trust is the shared database. identity-api inserts Devise-compatible rows into
`users`, `teams` ("Your Team"), `memberships` (`role_ids ["admin"]`) and sets `current_team_id`;
the apps then sign in through `POST /api/client/v1/session`. identity secrets and codes are stored as
HMAC-SHA256 digests keyed by the service's own key. A Python backend must keep the same column set
(checked by `identity_api/schema.py`) and the same sign-in endpoint.

Startup database guards to replicate:
- `lib/billie_database_target.rb` `release_url!`: `BILLIE_DB_ENV` in production/staging/local;
  `BILLIE_DB_HOST` equals the URL host (direct Neon host, or its `-pooler` form for runtime only);
  `BILLIE_DB_NAME` equals the URL database; `BILLIE_DB_TARGET_ID` 12-128 safe characters;
  `sslmode=verify-full`; only whitelisted URL options; libpq env overrides refused; `local` refused on Render.
- `verify!`: `billie_release.target` must return the same database, role, target id and environment;
  the runtime role must have no CREATE, no ownership, no privileged role membership and no write on the
  marker. Expected runtime role: `billie_rails_runtime` (identity uses `billie_identity_runtime`).
- Development: `config/initializers/billie_development_database.rb` checks the marker
  (`environment = 'development'`) on every new connection; local and test runs refuse production
  endpoints and non-`_development` / `_test` names.
- `bin/render-start.sh` runs `rake billie:release:check` before Puma; `lib/billie_runtime_settings.rb`
  requires `BILLIE_SECRET_KEY_BASE`.

## 4. Python cutover checklist

1. Freeze Rails migrations; create the SQL migration directory and a runner that writes `public.schema_migrations`.
2. Port the database target guard and marker check; fail closed before serving.
3. Create a new runtime role with the same grants as `billie_rails_runtime` (or reuse it).
4. Port password verification, `user_sessions` digest and fingerprint rules, capture tokens.
5. Port ActiveRecord::Encryption for `ai_connections.secret`, or re-encrypt under an approved change.
6. Port the PrivateDatabase ActiveStorage reader and polymorphic type strings.
7. Contract-test every `/api/client/v1` route against recorded Rails responses, including `version` digests.
8. Run Rails and Python against a Neon development branch copy; compare row-level results.
9. Keep Rails deployable read-only for a rollback window; do not drop Rails tables.

## Risks (highest first)

| Severity | Risk |
| --- | --- |
| Critical | Wrong database target: losing the marker/pin guards could point a dev process at production. |
| Critical | `ai_connections.secret` becomes unreadable if the Rails encryption envelope or keys are not reproduced. |
| High | Changing `BILLIE_SECRET_KEY_BASE` or the HMAC formulas breaks smart-command undo tokens, tenant ids and fingerprints. |
| High | Different token digest or `credential_fingerprint` formula signs out every app or accepts stale sessions. |
| High | Two migration histories diverge; `check_all_pending!` or a Python runner applies or skips changes. |
| High | Sync `version` digests or revision math change, causing endless resync or lost preference edits. |
| Medium | Polymorphic class-name strings and ActiveStorage keys orphan attachments (receipts, QR codes). |
| Medium | Integer `users.id` vs bigint foreign keys; a type change in either backend breaks identity-api's schema check. |
| Medium | The provision SQL accepts only `local`, `staging`, `production`, while development needs a `development` marker. That procedure is not written down. |
| Low | Naive-UTC timestamp handling, string-enum check constraints, rate-limit counters reset in Redis. |
