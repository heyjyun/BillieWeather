# BillieWeather Identity API

A standalone FastAPI service that lets the BillieWeather apps (macOS, Windows, iOS, Android: the
shared React client in `clients/universal`) create accounts **in the app**, without opening the
Rails website. It writes Devise-compatible accounts into the existing database, so every account,
wherever it was created, signs in through the existing Rails endpoint (`POST /api/client/v1/session`).

It does not import Ruby, start Rails, or proxy to Rails. Scope: registration, email verification,
Google sign-up, linking, and the signed assertion behind passwordless "Sign in with Google" in the apps.
Sessions (including the Google one), password reset and everything else stay in Rails.

## Architecture

```
Universal Client (React/Tauri) ──► identity-api (FastAPI)  ──► Neon Postgres: public.users / teams / memberships (insert only)
        │                               │                                      identity.* (its own schema)
        │                               └──► Postmark (verification link email), Google OAuth, HIBP range API
        └────────────────────────────────► Rails /api/client/v1/session (sign-in, unchanged)
Local SQLite (financial data) never leaves the device during registration.
```

| Module | Responsibility |
| --- | --- |
| `config.py` | Environment settings; production refuses unsafe values |
| `schema.py` + `migrations/` | Additive `identity` schema migrations; Rails schema compatibility check |
| `accounts.py` | The only code that touches Rails tables: account creation (user + team + admin membership), Google linking, failed-attempt counting |
| `registration.py` | Email/password sign-up: emailed link and code, proof by the registering client, status, resend, cancel |
| `devices.py` | Fixed-vocabulary label of the device that started a sign-up |
| `google.py` | Google OAuth (code + PKCE + nonce), ID-token verification, app polling, linking |
| `assertions.py` | Ed25519 single-use sign-in assertions for Rails `POST /api/client/v1/session/google` |
| `passwords.py` | Devise-compatible bcrypt, Have I Been Pwned check |
| `tokens.py` | Secrets, codes, HMAC digests, PKCE helpers |
| `mailer.py` | Postmark / outbox / memory delivery, localized copy (6 languages) |
| `ratelimit.py`, `logs.py`, `main.py` | Limits, redacting logs, HTTP layer |

## Compatibility with existing accounts (verified)

What the Rails sign-up does, and what this service reproduces in **one transaction**:

| Rails / Devise behavior | Here |
| --- | --- |
| `database_authenticatable`: `BCrypt::Password.create(pw, cost: 11)`, no pepper, `$2a$` | `bcrypt` with `prefix=2a`, cost 11, explicit 72-byte truncation (same as Ruby's bcrypt) |
| `validatable`: email stripped + downcased, `/\A[^@\s]+@[^@\s]+\z/` (ASCII `\s`), unique; password 8..128 | Same rules (emails also limited to 254 chars, no control chars: stricter, never looser) |
| `pwned_password` (on outside development): reject if seen ≥1 time; fail open | Same, k-anonymity range API |
| `User`: nickname squished, required (≥ 1 visible character, no control characters) ≤ 40; `usage_region` required, in `UsageRegion::CODES` (incl. `XG` Global Citizen) | Same; region list tested against `app/models/usage_region.rb` and the DB check constraint |
| `create_default_team`: team "Your Team", membership `role_ids ["admin"]` + `user_email`, `current_team_id` | Same rows; `ability_cache = {}`; timestamps UTC without zone |
| `finance_owner_uid` | Left to the database default `gen_random_uuid()` |
| `lockable` (20 attempts) | Google linking counts failures in `users.failed_attempts`; refuses at the limit (Rails then locks and emails the unlock link) |
| `GoogleSignIn` rules | Same: verified email only, `sub` is the identity, linking needs the password, refused for locked / differently linked / agent accounts |

Verified by `tests/test_compat.py` (with `IDENTITY_RAILS_COMPAT=1`): accounts created here are
loaded by the real Rails app, which confirms `valid?`, `valid_password?`, `active_for_authentication?`,
one team, admin membership, `needs_usage_region? == false`, and **an actual `POST /api/client/v1/session`
returning 201 with a token that authenticates**. Rails-created accounts are recognized as duplicates,
and their Devise passwords link Google.

**Not reproduced**
- The optional welcome email (`UserMailer.welcome`): the verification email replaces it.
- `real_emails_only` (only active when `REALEMAIL_API_KEY` is set; not set in this app's config).
- Invitations (`invitation_uuid`): in-app sign-up never joins another team; invitations stay on the website.

## Email verification design

Rails has no `:confirmable`, so a `users` row can sign in as soon as it exists. Therefore the Rails row is
created **only after** the client that started the sign-up has itself proven the mailbox and then asked to
finish. Until then the sign-up lives in `identity.pending_registrations`. Full design and threat model:
[docs/architecture/email-verification.md](../../docs/architecture/email-verification.md).

- A registration is verified only by a request that carries both the registration secret (held by the client
  that registered) and proof of the mailbox: the link token (the link opened in the browser that started the
  sign-up) or the 8-digit code from the email (typed into the client that started it). A link opened anywhere
  else changes nothing and shows the code, the starting device and the starting time.
- The link token (256 bits) and the code derived from it are stored only as HMAC digests and expire 24 hours
  after they were sent. Five wrong codes end the registration.
- Verifying never creates the account and never signs anyone in. The registering client calls `/complete`
  and then signs in through Rails with the password it holds.
- Resend: 60 s apart, 5 emails in total, only the newest link and code work. Per-IP and per-address windows on top.
- No enumeration: an address that already has an account gets the same 202 response; the owner
  receives a "you already have an account" email with no link and no code.
- Only HMAC-SHA256 digests of secrets and tokens are stored; the password hash is erased when the
  registration ends; `purge()` deletes old rows.

### Verification by environment

Development creates email/password accounts immediately and returns `201 created` with
`email_verified: false`. The account can sign in through Rails. Identity records the address as
`unverified` in `identity.email_verifications` without generating or sending a verification link.
The automated test environment defaults to the link flow.

`identity.email_verifications` is an **audit record only** (PWA-217): Rails never reads it, and accounts created by
the website (Devise invitations, Google on the website) have no row. It is not a gate because no unverified account
can exist in Production: Identity refuses `EMAIL_VERIFICATION_REQUIRED=false` there and creates an account only after
the registering client proved the mailbox (or Google asserted `email_verified`); invitations go to the mailbox.
Development may hold unverified accounts by design. A Rails-readable `users.email_confirmed_at` would be needed only
if that ever changes.

- To test the link flow in Dev, set `EMAIL_VERIFICATION_REQUIRED=true` and use `MAIL_DELIVERY=outbox`
  (see the configured outbox directory). Tests may use the in-memory mailer. Both modes are
  local and the app reports that no email was sent. With the real provider, the app shows
  Check your email.
- To limit non-production immediate signup, set `EMAIL_VERIFICATION_REQUIRED=false` and specify
  `EMAIL_VERIFICATION_BYPASS_EMAILS` as addresses or whole domains prefixed with `@`.
- Production requires email verification for email/password signup. It refuses to start with
  `EMAIL_VERIFICATION_REQUIRED=false`, including when an allowlist is supplied. Email/password signup
  needs the real mail adapter (`MAIL_DELIVERY=postmark` with `POSTMARK_API_TOKEN` and `MAIL_FROM`).
  Without a mail provider set `MAIL_DELIVERY=unavailable` (production only): the service starts, Google
  sign-up and sign-in keep working, `/v1/config` reports `email_verification: "unavailable"`,
  `email_registration_open: false` and `mail_delivery: "unavailable"`, and `/v1/registrations`, its
  `/verify` and `/resend` answer `503 {"error": "email_unavailable"}`. Nothing falls back to
  outbox/memory or to unverified email sign-ups. A partial Postmark configuration, or outbox/memory, is
  refused in production. Google is optional and the China mainland (`CN`) region accepts ordinary
  email/password registration. Delivery and network reachability from mainland China still require
  end-to-end acceptance with the live service.
- An authenticated account and a verified address are separate. The state is attached to the user and
  normalized address. The link flow or verified Google linking can establish proof of mailbox ownership.
  A pending link signup for an address created immediately in Dev is superseded.
- Rails operator privileges require `BILLIE_ADMIN_OWNER_IDS`, a comma-separated list of existing
  account owner UUIDs administered outside registration. Both login credentials and this explicit grant
  are required. Before deploying this code, confirm which existing administrators should receive grants.
  The previous email-based setting has no effect under this code.

### Proposed Stable experience before mailbox verification

Offer an explicitly selected, device-only SQLite ledger before sign-in. Generate a local identifier
unrelated to the entered email and keep that ledger isolated from every account-owned ledger.
Allow local manual bookkeeping and import. Require a verified account before attaching the ledger
to an account, enabling sync and cloud features, or using the email as a recovery credential.

On successful verification and subsequent sign-in, offer a one-time, explicit backup and claim of
the device-only ledger into the account's immutable owner ID. Separately verify any change to the
mailbox while the current user re-authenticates. Reuse expiring, single-use, rate-limited proof tied
to the exact address for a future existing-account verification flow. Keep administrator grants
outside that flow. The desktop currently gates the ledger behind sign-in, so this needs its own
device-only mode and owner-binding tests. Review the separate legacy Rails web registration route
before treating Identity's verification policy as platform-wide.

[OWASP email verification guidance](https://cheatsheetseries.owasp.org/cheatsheets/Email_Validation_and_Verification_Cheat_Sheet.html)
and [OWASP authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html).

## Google design

The app generates a verifier, sends only its S256 challenge, and opens Google in the **system
browser** (no WebView). This service is the OAuth client: authorization code + its own PKCE + state +
nonce, redirect URI `{PUBLIC_URL}/v1/google/callback`; the ID token is verified (RS256 JWKS, `iss`,
`aud`, `exp`, `nonce`, `email_verified`). The app polls `/status` with its verifier; nothing travels
through a deep link (the browser page only offers `billieweather://open`, which carries no data).

### Passwordless sign-in: signed assertions, sessions stay in Rails

App session tokens are issued, checked and revoked only by Rails (`ClientApi::SessionToken`, rows in
`user_sessions`). This service never mints or reads a session token. Instead, once a flow has verified a
Google identity for an account, it signs a **sign-in assertion** that the app exchanges once at Rails
`POST /api/client/v1/session/google` (`app/services/client_api/google_assertion.rb`) for the normal session.

- Compact JWS, `alg: EdDSA` (Ed25519), header `kid` = first 16 hex of SHA-256(SPKI DER) of the key pair.
  Claims: `iss` (this service's public origin), `aud: "billieweather-client-session"`, `sub` (users.id as
  a string), `google_uid`, `email`, `env` (`IDENTITY_ENV`: production / development / test), `iat`,
  `exp = iat + 60`, `jti` (random).
- This service holds the private key (`GOOGLE_ASSERTION_PRIVATE_KEY`); Rails holds only the public key
  (`BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY`), so Rails can verify but never mint. One key pair **per
  environment**, and Rails requires `env` to equal its own environment (`BILLIE_DB_ENV`), so a Development
  assertion is refused by Production even if keys were mixed up.
- Rails pins the algorithm, checks signature, `aud`, `env`, `exp - iat <= 120 s` (10 s leeway), that the
  user still exists with this `google_uid` and email and may sign in (agent and locked accounts are refused),
  and then claims the `jti` once in the shared cache (`unless_exist`).
- One assertion per flow: `/complete` (new account) and `/link` (existing account, after its password)
  return it directly; an already linked identity calls `/assertion`. Each of these moves the flow to
  `completed`, and a further `/assertion` answers `409 assertion_used`.
- Without a key the service still works as before (`google_sign_in: false` in `/v1/config`; `/assertion`
  answers `503 sign_in_unavailable`). Production refuses to start with Google enabled but no key.
- New accounts: `/complete` no longer needs a password. Without one, a random 48-character password is
  hashed (like `Devise.friendly_token(48)` in Rails `GoogleSignIn`); the person signs in with Google or
  sets a password with the website's reset. A password that is sent is validated (and HIBP-checked) as before.
- Already linked accounts: refused for agent and locked accounts (`outcome: unavailable`,
  `failure: account_unavailable | locked`), as the website's `GoogleSignIn` does (two-factor was removed). `/assertion` re-checks this at issue time.
  Linking rules are unchanged (password required; refused for locked, agent and differently linked accounts).
- No Google path sends email.

## API (v1)

| Method & path | Body | Success |
| --- | --- | --- |
| `GET /v1/config` | – | `registration_open`, `email_registration_open`, `google_available`, `google_sign_in`, password limits, `verification: link`, `resend_interval`, `mail_delivery` |
| `POST /v1/registrations` | `email, password, locale?` (older clients may add `password_confirmation, usage_region, nickname`; still validated) | 202 `registration_id, registration_secret, verification: link, resend_available_at, resends_remaining, expires_at`; with the bypass: 201 `status: created, email, nickname, email_verified: false` |
| `POST /v1/registrations/verify` | `token` (from the link fragment) | 201 `{status: verified, email}`; 404 `invalid_link`, 409 `link_used`/`email_taken`, 410 `link_expired`/`link_replaced` |
| `POST /v1/registrations/{id}/status` | `registration_secret` | `status: pending/verified/expired` |
| `POST /v1/registrations/{id}/resend` | `registration_secret` | 202 (new link) |
| `POST /v1/registrations/{id}/cancel` | `registration_secret` | 204 ("Change email") |
| `POST /v1/registrations/{id}/confirmation` | – | 410 `verification_method_changed` (typed codes retired) |
| `POST /v1/google/flows` | `code_challenge, code_challenge_method: S256, locale?` | 201 `flow_id, authorization_url` |
| `GET /v1/google/callback` | (from Google) | HTML page |
| `POST /v1/google/flows/{id}/status` | `code_verifier` | `status, outcome?, email?, failure?`; for `already_linked`: `sign_in_available` |
| `POST /v1/google/flows/{id}/complete` | `code_verifier, usage_region, nickname, password?, password_confirmation?` | 201 `status, email, password_set, assertion?, assertion_expires_at?` |
| `POST /v1/google/flows/{id}/link` | `code_verifier, password` | 200 `status, email, assertion?, assertion_expires_at?` |
| `POST /v1/google/flows/{id}/assertion` | `code_verifier` | 200 `status: signed_in, email, assertion, assertion_expires_at` (already linked identity, once; 409 `assertion_used` / `flow_not_ready`, 503 `sign_in_unavailable`) |
| `POST /v1/google/flows/{id}/cancel` | `code_verifier` | 204 |
| `GET /health` | – | 200 when the DB, Rails schema and identity schema are ready |

Errors are `{"error": code, "fields"?: {field: [code]}, ...}`; submitted values are never echoed.

## Database changes

Only additive, in a separate schema (Rails' schema dumper ignores it, so `db/schema.rb` is unchanged):
`identity.schema_migrations`, `identity.pending_registrations`, `identity.oauth_flows`, `identity.email_verifications`.
No Rails table is altered. The service only INSERTs users/teams/memberships and UPDATEs
`users.current_team_id`, `users.google_uid`, `users.failed_attempts` (linking).

Recommended production role (least privilege):

```sql
CREATE ROLE identity_api LOGIN PASSWORD '...';
GRANT USAGE ON SCHEMA public TO identity_api;
GRANT SELECT, INSERT ON public.users, public.teams, public.memberships TO identity_api;
GRANT UPDATE (current_team_id, google_uid, failed_attempts, updated_at) ON public.users TO identity_api;
GRANT USAGE ON SEQUENCE public.users_id_seq, public.teams_id_seq, public.memberships_id_seq TO identity_api;
GRANT CREATE ON DATABASE <db> TO identity_api;  -- once, for CREATE SCHEMA identity (or create it as owner)
```

### Delivery guarantees

- Sending is **synchronous**: `POST /v1/registrations` and `/resend` return 202 only after Postmark
  answered `ErrorCode: 0` with a `MessageID` (logged as `mail_accepted message_id=...`). That is
  Postmark accepting the message, not the inbox receiving it; check Postmark › Activity for the
  final status.
- Network errors, 429 and 5xx are retried (3 attempts, short backoff), then `503 mail_unavailable`.
- Permanent recipient rejections (Postmark 300 invalid address, 406 inactive/bounced/suppressed)
  are not retried: `422 mail_rejected`. Bad token / unverified sender (401, 422 other codes) fail
  without retry as `503 mail_unavailable` and are logged with the Postmark error code.
- A failed first send marks the pending registration `failed`; no usable sign-up is left behind.
- Message bodies, codes and the token are never logged.

## Local development

```bash
cd services/identity-api
uv sync
# A LOCAL database with the Rails schema (never Neon):
createdb billieweather_identity_development
(cd ../.. && RAILS_ENV=development DATABASE_URL=postgres://localhost/billieweather_identity_development bin/rails db:schema:load)
export DATABASE_URL=postgresql://localhost/billieweather_identity_development
uv run python -m identity_api.schema migrate
uv run uvicorn identity_api.main:app --port 8100 --no-access-log
# Codes are written to tmp/outbox/*.json (MAIL_DELIVERY=outbox). NOTHING is emailed; the log line
# mail_not_sent_written_to_outbox shows the file, and the app shows a "not emailed" notice.
```

Email modes (`MAIL_DELIVERY`): `outbox` (default; JSON files), `memory` (tests), `postmark`
(real email for end-to-end testing; refuses to start without `POSTMARK_API_TOKEN` and `MAIL_FROM`), `unavailable`
(production only: email sign-up answers 503 `email_unavailable`, Google keeps working).

Client: `VITE_BILLIE_IDENTITY_URL=http://localhost:8100 npm run dev` in `clients/universal`
(desktop builds: `BILLIE_IDENTITY_URL=... npm run desktop:build`, which adds the origin to the CSP).

## Tests

```bash
IDENTITY_TEST_DATABASE_URL=postgresql://localhost/billieweather_identity_test uv run pytest   # required: no default database; creates it (subset schema)
createdb billieweather_identity_compat
(cd ../.. && RAILS_ENV=test DATABASE_URL=postgres://localhost/billieweather_identity_compat bin/rails db:schema:load)
IDENTITY_TEST_DATABASE_URL=postgresql://localhost/billieweather_identity_compat IDENTITY_RAILS_COMPAT=1 uv run pytest   # + real Rails cross-check
```
The harness refuses any database that is not local and named `*_test` / `*_compat`.

## Deployment (Render, manual)

1. Verify the target and apply the approved schema release using the [database release runbook](../../docs/audits/render-neon-release-runbook.md).
2. Configure the separate Render Blueprint at `services/identity-api/render.yaml` with automatic deploys off. Startup checks schema readiness and serves `/health`.
3. Set the verified pooled runtime `DATABASE_URL`, `PUBLIC_URL`,
   `POSTMARK_API_TOKEN`, `MAIL_FROM` (optional: without them only email signup is off), optional
   `GOOGLE_CLIENT_ID/SECRET` (add the redirect URI `{PUBLIC_URL}/v1/google/callback` to the Google client)
   together with `GOOGLE_ASSERTION_PRIVATE_KEY`, and the matching `BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY` on Rails.
   `WEB_ORIGIN` (the website that verification links open and that may call this service through CORS)
   defaults to `https://billieweather.com` in production, which is also the only value production accepts;
   development defaults to `http://localhost:3000`.

### Assertion keys (one pair per environment)

| Variable | Where | Format |
| --- | --- | --- |
| `GOOGLE_ASSERTION_PRIVATE_KEY` | identity-api only | Ed25519 private key, unencrypted PKCS#8 PEM (a PEM block labelled `PRIVATE KEY`). Required in production when Google is configured. Literal `\n` escapes are accepted. Never logged (`repr=False`). |
| `BILLIE_IDENTITY_ASSERTION_PUBLIC_KEY` | Rails only | The matching Ed25519 public key, SPKI PEM (`-----BEGIN PUBLIC KEY-----`). A private key is refused. Unset: `POST /api/client/v1/session/google` answers `503 google_unavailable`. |

Generate each pair offline (`openssl genpkey -algorithm ed25519 -out private.pem` and
`openssl pkey -in private.pem -pubout -out public.pem`) and store them only in the secret manager; never
reuse a Development pair in Production. No client embeds either key or the Google client secret.
4. Build the apps with `BILLIE_IDENTITY_URL=https://<service>.onrender.com` (and `BILLIE_API_URL`).
5. If the website uses `INVITATION_KEYS`, set `REGISTRATION_ENABLED=false`.

### Postmark setup (required before anyone can register)

1. Postmark › Servers › create a server (e.g. "BillieWeather"); copy its **Server API token**
   (not the Account token) into `POSTMARK_API_TOKEN` here and on the Rails `web` service.
2. Postmark › Sender Signatures › add your domain (e.g. `billieweather.app`). Add the DNS records
   it shows at your DNS host: the **DKIM** TXT record and the **Return-Path** CNAME
   (`pm-bounces.<domain>` → `pm.mtasv.net`). Wait until both show "Verified".
3. SPF: Postmark's Return-Path makes SPF align automatically; no `include:` is needed in your root SPF.
   DMARC: add `_dmarc.<domain>` TXT `v=DMARC1; p=none; rua=mailto:dmarc@<domain>` (tighten later).
4. Set `MAIL_FROM` to an address on that verified domain, e.g. `BillieWeather <no-reply@billieweather.app>`.
   A free-mail sender (gmail.com, 163.com, ...) cannot be verified with DKIM and will be refused.
5. A new Postmark account is in **test approval mode**: it only delivers to addresses on your own
   verified domain until you request approval (Account › "Request approval"). Until then, sign-ups
   with other addresses fail with `mail_unavailable` (Postmark error 412).
6. Check: `curl https://<service>.onrender.com/health` is `ok`, register once, then look for
   `mail_accepted message_id=...` in the Render log and the same message in Postmark › Activity.

### Scaling

The per-IP/per-address windows (`identity_api/ratelimit.py`) live in PostgreSQL, in
`identity.rate_limit_windows` (migration `0003`), so they hold across every instance; no Redis is
needed. Per-registration limits (resend spacing, code attempts) are stored with the registration.

- One row per (limit, key). The IP address or email is stored only as an HMAC-SHA-256 digest under
  `TOKEN_HMAC_KEY` (rotating the key resets the windows).
- Each hit is one atomic `INSERT ... ON CONFLICT DO UPDATE ... WHERE` statement: concurrent hits on a
  key serialize on its row, and refused hits are not counted. Eight processes racing on one key
  accept exactly the limit.
- Semantics: sliding-window counter. Within one window the limit is exact. Across a boundary the
  previous window's count is weighted by the unelapsed fraction, so bursts are bounded by roughly the
  limit (not the 2x of a fixed window). The in-memory limiter is an exact sliding log.
- Fails closed: if the database cannot answer, the request gets `503 service_unavailable` with
  `Retry-After: 5`. It is never let through unlimited.
- Expired rows (older than two windows) are removed by a bounded `FOR UPDATE SKIP LOCKED` cleanup on
  about one hit in 200.
- The runtime role needs `SELECT, INSERT, UPDATE, DELETE` on `identity.rate_limit_windows` and
  `USAGE` on the `identity` schema.
- `RATE_LIMIT_STORE=memory` keeps the windows in one process (development only; production refuses it).
