# Data processing audit (evidence for the Privacy Policy and Terms)

## US academic beta release review, November 30, 2026 (Central time)

This review supersedes the dated hosting, credential, backup and sign-in assumptions in the historical audit below. Public drafting covers the website and WebApp. The public GitHub repository lists zero releases, and the recorded client checklist lists Apple signing and notarization as pending for distribution. An owner-installed macOS bundle is not evidence of public distribution. No production team-sharing, app-download or two-factor-enrollment promise is included.

| Topic | Evidence and publication consequence |
| --- | --- |
| Hosting | Live Cloud Run lists production Rails and Identity in us-east5 with ready revisions. The release preflight independently found the legacy Render web service active on main with auto-deploy disabled. Cloudflare delivers the public site. A ready private origin does not establish public routing or successful login. |
| Accounts | The two Cloud Run services contain Postmark and Google OAuth bindings. Rails also has all three Active Record encryption key bindings. Successful public OAuth, outbound delivery and 2FA enrollment require end-to-end tests. The document describes optional sign-in when offered and omits a 2FA availability claim. Identity migration 0005 retains the accepted policy version and submission time after verified registration. |
| Mail | Live Cloudflare rule for support@billieweather.com is enabled and forwards to Gmail. Public DNS has Cloudflare MX records. The earlier inbound delivery and header verification are documented in [email infrastructure](../infrastructure/EMAIL.md). Use the support address for private security reports. |
| External AI | Production Rails showed no BAIE layer bindings or key volumes. Secret Manager metadata shows an enabled version for each layer S1–S3 and the registry. The hosting project has billing enabled. That does not establish each key’s issuing project, billing or applicable data terms. No credential values were retrieved. The last production backup manifest reports zero rows in ai_connections. Opt-in is the owner’s policy. The reviewed pre-change schema default allowed managed AI, so verify effective behavior for existing and new accounts before enabling any cloud route for real financial data. [Gemini API terms](https://ai.google.dev/gemini-api/terms) |
| Retention | Cloud Logging has only default project sinks: ordinary bucket 30 days, required audit bucket 400. Other hosts and infrastructure may retain logs separately. Support mail target 180 days with legal and security exceptions, AI usage target 90 days with account deletion is not a verified scheduled purge. Since Privacy Policy v1.1 (2026-12-01) login history and sign-in IPs are kept five years (`LoginEvents::Retention`, run by `billie:privacy:cleanup`, which is not yet scheduled in Production). Expired demo accounts become eligible at 24 hours. The Cloud Scheduler API is disabled in this project. No operating cadence for demo or identity cleanup was observed. |
| Database | The verified production project is in AWS Ohio with 604800 seconds of point-in-time history. Neon documents AES-256 at rest and TLS for connections. Local release and daily copies include plaintext 0600 files in 0700 directories. Daily retention is 30 days, always preserving the newest seven. Historical release and rehearsal copies have separate lifetimes. The local restricted inventory covers historical branches, recovery files, and the interrupted archive without inspecting private records. [Neon security](https://neon.com/security) |
| Payments and license | No enabled support payment setting was present in the inspected production Rails template. The beta is free. The repository includes Bullet Train’s copyright and MIT license, and the vendored tauri-plugin-sql package includes MIT and Apache 2.0 license texts and SPDX declarations. GitHub reports no recognized repository-wide license. Preserve third-party grants without declaring the BillieWeather product MIT-licensed. |
| Consumer rights | Illinois is the proposed governing law. The draft expressly preserves mandatory protections. Illinois’s Consumer Fraud and Deceptive Business Practices Act includes a nonwaiver provision. [815 ILCS 505/10c](https://www.ilga.gov/Legislation/PublicActs/PrinterFriendly/093-0400) |

## Historical audit

Audit date: 2026-11-30, against `main` at `df34ee6` plus the working tree at that time. Read-only code and
documentation review. No Production system, Neon branch or Render dashboard was queried in this pass;
deployment facts below come from the repository's own infrastructure documents, which were themselves
produced by read-only checks on 2026-11-29/30. Paths are relative to the repository root.

Status words: **Production** = reachable in the code path the public website or Stable app runs;
**Prepared** = implemented but not live; **Dev-only** = compiled or enabled only in Development / the
Mac Dev app; **Inherited** = Bullet Train template code that is present but not configured.

## 1. Hosting and storage

| Disclosure | Evidence | Status |
| --- | --- | --- |
| Production Rails runs on Render, free plan, Oregon | `docs/releases/2026-12-01-production-takeover.md:3-5`; `docs/infrastructure/README.md` Render table (`web`, free / oregon); `render.yaml`; `ops/release-targets.env:3` | Production |
| Google Cloud Run (`us-east5`) is prepared, not live | `ops/cloud-run/service.py:9-11`; `ops/cloud-run/README.md:14`; takeover doc lines 13-15 | Prepared |
| Neon Postgres, Production project, AWS us-east-2 | `docs/infrastructure/README.md:10-23` | Production |
| DB connections use TLS `sslmode=verify-full` | `render.yaml` comment; `docs/infrastructure/README.md` (`DATABASE_URL` "verify-full") | Production |
| Receipt files and payment QR images stored as bytes in Postgres (`private_database` service) | `app/models/finance/receipt.rb:30`; `app/models/community/payment_method.rb:17`; `config/storage.yml` `private_database` | Production |
| Uploaded statements are not stored; only rows | `app/services/finance/data_deletion.rb:3-5` | Production |
| Desktop SQLite in app config dir; not encrypted (no SQLCipher) | `clients/universal/src-tauri/src/lib.rs:37-44,89`; `clients/universal/src-tauri/Cargo.toml` | Production (apps) |
| App session token in Keychain / Credential Manager | `clients/universal/src-tauri/src/session.rs:1-11,26-53` | Production (apps) |
| Secrets in Google Secret Manager (Cloud Run) / Render env (current) | `docs/security/CREDENTIALS.md:15-16`; `ops/cloud-run/README.md:65,103-114`; `docs/infrastructure/README.md` Render env list | Production / Prepared |
| Cloudflare: DNS, Email Routing to owner's personal Gmail, DMARC reports; Worker proxy prepared | `docs/infrastructure/DOMAIN_AND_CLOUDFLARE.md:3-26,54-68`; `docs/infrastructure/EMAIL.md:3-20,72`; `ops/cloudflare/worker.mjs` | DNS/Email Production; Worker Prepared |
| Backups: Neon PITR 7 days; daily `pg_dump` kept 30 days (newest 7 always) on the owner's MacBook | `docs/infrastructure/BACKUP_AND_RECOVERY.md:7-9,16`; `ops/backup-daily.sh:17,29,80-89` | Production |

## 2. Authentication and Google

| Disclosure | Evidence |
| --- | --- |
| Website OAuth scopes `openid,email,profile`, PKCE, `access_type: online` | `config/initializers/devise.rb:8-18` |
| Identity API (apps) requests `openid email` only | `services/identity-api/identity_api/google.py:84` |
| One Tap: ID token verified (RS256, Google JWKS, iss, aud, nonce, `email_verified`) | `app/services/google_id_token_verifier.rb:3-66` |
| Only Google `sub` and verified email are kept; names/pictures deliberately dropped; no access/refresh tokens retained | `app/services/google_id_token_verifier.rb:68-76`; `app/services/google_sign_in.rb:17-19,66-71`; `services/identity-api/identity_api/google.py:10-19` |
| Linking an existing email requires that account's password | `app/services/google_sign_in.rb:52-56,97-114` |
| Nickname and usage region required at sign-up | `app/services/google_sign_in.rb:60-71`; `app/models/usage_region.rb`; `db/schema.rb` `users_usage_region_allowed` |
| Devise modules incl. `trackable` (stores current/last sign-in IP, timestamps, count), `lockable`, `pwned_password` | Bullet Train 1.45.1 `app/models/concerns/users/base.rb:11-23`; `db/schema.rb:1183-1226` |
| Have I Been Pwned k-anonymity check active outside development | `config/initializers/bullet_train.rb:5`; `services/identity-api/identity_api/passwords.py:55,64` |
| bcrypt cost 11; lock after 20 failures, unlock in 1 hour or by email | `config/initializers/devise.rb:136,204-221` |
| Remember-me 2 weeks; all remember tokens expire on sign-out | `config/initializers/devise.rb:174,177` |
| Server sessions: SHA-256 digest only, no IP/UA; 30-day lifetime, 14-day idle, 90-day retention of ended rows; password change invalidates | `app/models/user_session.rb:1-60`; `db/schema.rb:1163-1181` |
| Cookies `_billieweather_session`, `billie_locale` (1 yr), `billie_google_signed_out` (1 day) | `config/initializers/session_store.rb:6`; `app/controllers/application_controller.rb:32-34`; `app/helpers/google_one_tap_helper.rb:5`; `app/controllers/sessions_controller.rb:57-59` |
| No analytics or tracking scripts; Google `gsi/client` only on sign-in pages when configured | `app/views/layouts/billie.html.erb`; `public/billie-google-one-tap.js:22`; `app/views/devise/shared/_google_sign_in.html.erb:8-21` |
| HTTPS + HSTS (`force_ssl`) | `config/environments/production.rb:28,31` |
| Capture tokens: SHA-256 digest only, 365-day lifetime, receipts only | `app/models/finance/capture_token.rb:1-25` |

## 3. AI processing

| Disclosure | Evidence |
| --- | --- |
| Only managed provider is Google Gemini Developer API (`generativelanguage.googleapis.com`), tiers S1-S3 | `app/services/ai/layer_config.rb:3-9,108-109`; `app/services/ai/managed.rb:10-17`; `app/services/ai/router.rb:24,34-37`; `app/services/ai/policy.rb:9,13` |
| OpenAI/Anthropic entries kept only for historical records; not routable | `app/services/ai/managed.rb:2-4`; `app/services/ai/provider_catalog.rb:2-5` |
| Whole request refused if a 13-19 digit run or credential pattern appears (block, not redact) | `app/services/ai/gateway.rb:17`; `app/services/finance/provider_privacy.rb:4-18` |
| No name/email/user ID in prompts; only API-key header | `app/services/ai/adapters/base.rb:69`; `app/services/ai/adapters/gemini_decision.rb:21,38-39` |
| Categorize: cleaned description (no `@` tokens, digits, symbols; 80 chars), in/out, category paths | `app/services/finance/ai_categorizer.rb:56-61,106-108,265-274`; `clients/universal/src/services/aiCategorize.ts:1-13` |
| Insights/tax: aggregates, 12 months of totals, tax country and taxpayer type | `app/services/finance/insight_generator.rb:221-245,253-271` |
| Ask Billie chat: user messages (12 turns x 2,000 chars) + aggregates | `app/services/finance/insight_chat.rb:77-97,112-148` |
| Ask Billie agent tools: balances, category names, forecasts, budgets, recurring rules (names, amounts), FX positions (account removed), tax profile | `app/services/ai/agent.rb:58`; `app/services/ai/financial_reads.rb:82-159`; `app/services/finance/smart_command/read_handlers.rb:50-105`; `app/services/ai/tools.rb:84-87` |
| Monthly AI review sends two booleans; opt-in; 90-day authorization | `app/services/finance/cloud_learning.rb:26-41,61-76` |
| Per-request consent required | `app/services/finance/ai_categorizer.rb:208`; `app/controllers/finance/insights_controller.rb:18,36`; `app/controllers/client_api/v1/ai_controller.rb:47`; `app/controllers/client_api/v1/finance_controller.rb:219` |
| BillieWeather AI on by default (opt-out switch) | `db/schema.rb:146`; `app/models/ai/preference.rb:2-3,25` |
| Receipts and statements never sent to AI | `app/services/finance/receipt_parser.rb:6-8`; `app/services/finance/local_ocr.rb:3-5`; `app/services/finance/pdf_statement_extractor.rb` (no `Ai::` calls) |
| Prompts/replies not stored; usage events store metadata only | `app/services/ai/usage_meter.rb:24-28,67-88,120-129`; `db/schema.rb:181-217`; `app/services/finance/insight_chat.rb:10-13` |
| Insight text and category proposals (with cleaned descriptions) stored | `app/services/finance/insight_generator.rb:141`; `app/services/finance/ai_categorizer.rb:259-260` |
| Custom AI Connections, local AI, ChatGPT sign-in: Mac Dev app only (build feature + bundle id gate) | `clients/universal/src-tauri/Cargo.toml:17-21`; `clients/universal/src-tauri/src/lib.rs:2-16,120-164`; `clients/universal/src-tauri/src/variant.rs:14-20`; `clients/universal/scripts/tauri.mjs:129-141`; `ops/release-build.sh:76`; `config/routes.rb` AI settings scope comment ("The website has no AI Connections") |
| `ai_privacy.rs` is a Dev-build Rust mirror of `ProviderPrivacy` | `clients/universal/src-tauri/src/ai_privacy.rs:1-5,46-49` |
| No model training anywhere in the repo | repository-wide search (no training or fine-tuning code) |

## 4. Learning and categorization memory

| Disclosure | Evidence |
| --- | --- |
| Merchant rules are per-account, never shared | `app/models/finance/merchant_rule.rb:4` |
| Knowledge revisions: match key, category, up to 3 evidence IDs; 3 confirmations to activate; expiry 90 days / 1 year; patterns stored as months only | `app/services/finance/knowledge.rb:2,15,26,169,198-207`; `db/schema.rb:501-519` |
| Global knowledge is a hard-coded three-merchant list, not user-derived | `app/services/finance/reviewed_knowledge.rb:2-6,30-46`; `app/services/finance/learning_orchestrator.rb:152-155` |
| Default categorizer is local rules | `app/services/finance/categorizer.rb:2-6` |

## 5. Devices and apps

| Disclosure | Evidence |
| --- | --- |
| Automatic device report allowlist incl. device (computer) name | `clients/universal/src/services/localReport.ts:1-14`; `clients/universal/src-tauri/src/device.rs:1-35`; `db/schema.rb` `finance_local_devices`, `finance_local_database_reports` |
| Read-only download of web data into the app | `clients/universal/src/services/webSync.ts:1-3` |
| User-initiated statement and receipt upload (receipt image only if at most 8 MB) | `clients/universal/src/services/cloudUpload.ts:1-3`; `clients/universal/src/services/receiptUpload.ts:1-12` |
| On-device OCR (Apple Vision, ML Kit, bundled Tesseract; CDN fallback refused) | `clients/universal/src-tauri/src/ocr.rs:1-4`; `clients/universal/src/services/ocr/nativeEngines.ts`; `clients/universal/src/services/ocr/tesseractEngine.ts:5,102` |
| No updater, crash reporting or telemetry | `clients/universal/src-tauri/Cargo.toml`; `clients/universal/package.json` (none present) |

## 6. Third parties

| Provider | Evidence | Status |
| --- | --- | --- |
| Postmark (open/link tracking off) | `app/services/billie_postmark_delivery.rb:10,78-80`; `config/initializers/billie_postmark.rb:4-8`; `config/environments/production.rb:125-126`; `services/identity-api/identity_api/mailer.py`; `docs/infrastructure/EMAIL.md:48-67` | Verified on Cloud Run setup; **not in the Render env list** |
| Google Sign-In | see section 2; `docs/infrastructure/GOOGLE_SIGN_IN.md:24,38` | Code ready; **not configured on Render** per README env list |
| Google Gemini | see section 3; takeover doc `:34,95-115` (S1 key has no version) | Keys only for Cloud Run |
| Have I Been Pwned | see section 2 | Production |
| Frankfurter / ECB FX (no user data sent) | `app/services/finance/fx/providers.rb:32,70` | Production |
| Render Key Value (Redis) cache/rate limits | `config/environments/production.rb:174-175`; `render.yaml:4-8` | Production (Render) |
| Prophet forecasting in-process | `app/services/finance/prophet_projector.rb:1-4`; `Gemfile:275` | Production, no third party |
| BillieForecast (Chronos-2) | `app/services/finance/billie_forecast_client.rb:13,43-66` | Not deployed |
| Stripe, Cloudinary, S3, Mailgun, Sentry, ruby-openai, Sidekiq, Doorkeeper API, webhooks, Avo | `config/initializers/{stripe,sentry,openai,sidekiq,doorkeeper,avo}.rb`; `config/storage.yml`; `config/environments/production.rb:90-161` | Inherited, not configured |
| Payment services for voluntary support (Alipay, WeChat Pay, Zelle, Venmo); no processing; off unless `SUPPORT_PAYMENTS_ENABLED` | `app/models/community.rb:1-30`; `app/models/community/*.rb` | Feature-flagged |
| Supporter nicknames shown publicly only if opted in | `app/controllers/public/home_controller.rb:22`; `app/controllers/finance/settings_controller.rb:64-66` | Production |

## 7. Retention, deletion and export

| Disclosure | Evidence |
| --- | --- |
| Delete financial data: listed models, receipt blobs purged, forecast cache cleared, one transaction | `app/services/finance/data_deletion.rb:10-61`; `app/controllers/finance/financial_data_controller.rb` |
| Delete account: typed email + password (password accounts), refused for shared teams / Stripe integration / platform agents; removes one-member teams | `app/services/account_deletion.rb:13-69` |
| Remaining user-owned rows removed via `dependent:` / `ON DELETE CASCADE` | `app/models/user.rb:31-70`; `db/schema.rb:1312-1403` |
| Export: CSV transactions and XLSX report | `app/controllers/finance/reports_controller.rb:17-29` |
| In-app copy already tells users backups expire on provider schedule and devices keep their own copies | `config/locales/billie_export.en.yml:224,236` |

## 8. Security measures actually present

- HTTPS/HSTS, DB TLS verify-full, bcrypt, HIBP, lockable, hashed session and capture tokens, encrypted session cookie, `ProviderPrivacy` gate, least-privilege runtime DB roles (`docs/infrastructure/README.md`), extensive log parameter filtering (`config/initializers/filter_parameter_logging.rb:6-20`), Identity API log redaction (`services/identity-api/identity_api/logs.py:1-54`), Rails `rate_limit` on sign-in endpoints (`app/controllers/client_api/v1/sessions_controller.rb:12-14`; `app/controllers/account/oauth/google_one_tap_controller.rb:18`).
- Active Record encryption: only `encrypts :secret` on `Ai::Connection` (`app/models/ai/connection.rb:11`) plus devise-two-factor's OTP secret, and only when `AI_CREDENTIALS_*` keys are present (`config/initializers/ai_credentials.rb:5-35`). Those keys are bound on Cloud Run but **not** in the Render env list. Financial data has no application-level encryption. The policy therefore makes no "encrypted at rest" claim for financial data.
- No error tracker (Sentry gem not installed).

## 9. Surprising findings (things users might not expect, or that need owner action)

1. **Deleted accounts still exist in copies.** Users deleted from Production on 2026-11-28 remain in three Neon rehearsal branches and an encrypted 11-25 dump whose key sits beside it (`docs/infrastructure/README.md:29-33`, cleanup proposal table). This contradicts any permanent-deletion statement until the cleanup is approved and executed.
2. **Production backups live on the owner's personal MacBook**, unencrypted until GPG key setup, with an optional iCloud copy (`docs/infrastructure/BACKUP_AND_RECOVERY.md:31-34,46`). The policy discloses the 30-day backup but not the location; the owner should encrypt them and decide how to describe this.
3. **"Delete my financial data" does not delete Gemini AI usage events** (only local S0 events, `data_deletion.rb:35`). They contain metadata only and are removed on account deletion, but have no time limit.
4. **Ask Billie agent sends more than totals**: recurring-rule names, budget labels, balances, forecasts. Code comment in `insight_chat.rb:10-13` describes a narrower set. The policy discloses the wider set.
5. **User-typed names (categories, budgets, recurring rules) are sent unredacted** to Gemini on the server; only the Dev app scrubs category names.
6. **BillieWeather AI defaults to on** (opt-out), though each feature asks for consent per request.
7. **Gemini Developer API (AI Studio keys), not Vertex AI.** Whether Google may use content to improve products depends on the billing tier of the keys; the code cannot show it.
8. **Stale code comments** claim OpenAI with `store: false` (`ai_categorizer.rb:6-7`, `insight_chat.rb:7-8`) and `clients/universal/README.md:122` says the server "holds the OpenAI key". Actual routing is Gemini. Do not copy those claims.
9. **Legacy encrypted user AI keys may remain** in Production `ai_connections`; cleanup needs a separate approved release (`app/services/ai/legacy_credential_cleanup.rb:14-15`).
10. **The apps send the computer's name** to the server automatically (disclosed in policy section 1.5).
11. **IP addresses are stored** (Devise trackable and, since 2026-12-01, `login_events`, five years) and appear in Rails request logs (Cloud Logging, 30 days).
12. **Password hash prefixes go to Have I Been Pwned.**
13. **Support email is forwarded to the owner's personal Gmail** via Cloudflare Email Routing.
14. **Two-factor authentication and AI credential encryption are probably unavailable on Render** (no `AI_CREDENTIALS_*` keys in the env list). The policy marks 2FA as "confirm before publishing".
15. **Render currently has no Postmark or Google OAuth settings** per the 2026-11-30 env audit, so emails and Google sign-in may not work on the live host. The policy describes the intended setup; confirm before publishing.
16. **Data crosses the US**: Render in Oregon, Neon in Ohio.
17. **Profile photo uploads (inherited Bullet Train) would land on Render's ephemeral local disk**; the Billie UI does not appear to expose them, so the policy does not mention profile photos.
18. **Doorkeeper REST API is CORS-open** (`config/initializers/cors.rb:40-44`), inherited; not a disclosure item but worth a security review.
