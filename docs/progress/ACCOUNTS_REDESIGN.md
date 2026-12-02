# Accounts & Assets Redesign — progress / handoff

Owner session label: `claude-acctredesign`. Resume by re-reading this file, `ops/main-commit.sh claims`
for current state, and `git log --oneline -20` for what has actually landed.

## Scope (owner-approved 2026-12-02, phased, no reduction)

Phase 1 core architecture → Phase 2 institution registry → Phase 3 crypto + market data →
Phase 4 cross-platform/localization → Phase 5 verification + Dev deploy. Full spec: the pasted
"Accounts & Assets Redesign" brief given by the owner on 2026-12-02. Do not stop at a vertical
slice; continue until the spec is implemented or genuinely blocked.

## Key constraint discovered at start

This checkout is shared live with other concurrent agent sessions (see `ops/main-commit.sh claims`).
At session start, **`db/schema.rb`** and **`config/routes.rb`** were claimed by `codex-account-sync`
(since 2026-12-01, looked stale but was NOT force-released — claims are a social contract, never
steal one), and **`packages/finance-core/schema/financial-schema.json` /
`packages/finance-core/src/ledger/domain.ts` / `app/models/finance/domain.rb`** were claimed by
`claude-ca67ea63` (budget engine). Design decision: avoid touching all four entirely by using
purely additive new tables/columns and a side-channel route-loading pattern that already exists in
this repo (see below), instead of extending the shared enums. Re-check
`ops/main-commit.sh claims` periodically; if `db/schema.rb` frees up, claim it immediately to land
pending migrations (see "Blocked" below).

## Architectural decisions (as actually implemented — this section superseded an earlier plan)

- **Global institution registry is a JSON file, not a database table**:
  `packages/finance-core/schema/institutions.json`, read by both
  `app/services/finance/institution_domain.rb` (Ruby) and `packages/finance-core/src/institutions.ts`
  (TS) — the exact pattern `Finance::Fx::Registry` already uses for `currencies.json`. No new global
  table, so a future GLEIF/FDIC bulk-import pipeline can replace the loader without a schema change,
  and the registry works fully offline on every client. Curated seed of ~45 institutions (ported the
  20 banks already hardcoded in `BillieCommand::Intelligence::AccountDescription`, plus brokerages,
  digital wallets/payment platforms, crypto exchanges and self-custody wallet providers), each with
  `id, display_name{en,zh-CN}, aliases[], country, type, default_account_type_hint, crypto_kind?,
  recommended_currency, category_hint`. Only **personal** (user-created) institutions get a table:
  `finance_user_institutions`. `finance_bank_accounts` gets two mutually-exclusive nullable columns,
  `global_institution_id` (string, references the JSON id) and `user_institution_id` (FK) — a check
  constraint enforces at most one is set. `bank_name` is kept for back-compat and auto-fills from the
  resolved institution only when blank (never overwritten).
- **Crypto accounts reuse `account_type = "investment"`** (already correct financial nature — no
  enum change, `financial-schema.json`/`domain.rb`/`domain.ts` untouched). New nullable
  `finance_bank_accounts.crypto_kind` (`exchange|self_custody|other`) with two check constraints:
  the enum, and `crypto_kind IS NULL OR account_type = 'investment'`. UI presents these as first-class
  choices ("Crypto Exchange", "Self-custody Wallet", "Other Crypto Holdings").
- **Account categories** (user-organizational, never accounting): new 2-level `finance_account_categories`
  (mirrors `Finance::FixedAssetCategory`'s shape), nullable `finance_bank_accounts.account_category_id`
  + `category_auto_assigned` (boolean, default true). `Finance::AccountCategoryAssignment` is the
  deterministic (BAIE "S0", no LLM) auto-assignment rule: crypto→crypto, liability types→liabilities,
  checking/savings/cash/payment_app→liquid, investment/receivable→financial, else→other — applied only
  while `category_auto_assigned` stays true; a manual pick (via Quick Add or Settings) clears the flag
  and is never overwritten again. `remove!`/`merge_into!` always reassign accounts and promote
  subcategories rather than destroying anything (spec §9). Locked in by a test asserting a category
  rename never changes a credit card's liability status.
- **Account tags**: new join table `finance_account_tags` (composite PK `[account_id, tag_id]`,
  mirrors `Finance::TransactionTag`'s shape) on the existing `Finance::Tag` — tags are now shared
  between transactions and accounts (one list, `Tag.find_or_create_for`), not a duplicate concept.
- **Crypto holdings / market data**: `finance_crypto_holdings` (bank_account_id, crypto_asset_id —
  the JSON registry's stable id, never the ticker symbol alone — quantity as `decimal(30,10)`,
  cost_basis). The crypto **asset** registry is also JSON (`packages/finance-core/schema/crypto-assets.json`,
  mirrored by `app/services/finance/market_data/domain.rb` and `packages/finance-core/src/cryptoAssets.ts`),
  15 seeded assets. `finance_market_prices` is the one DB table for market data: a **shared, global**
  cache (asset_id + vs_currency, one row for every user, per spec §15.2 — never one row per user).
  `Finance::MarketData::{Domain,Providers,Store,Synchronizer,Valuation}` mirrors the existing
  `Finance::Fx::*` architecture; `Store` serves `Rails.cache` first and only persists to the DB table
  at most once per `snapshot_persist_interval_seconds` (1h); `Synchronizer.refresh!` fails over
  Coinbase→CoinGecko and, if every provider fails, **keeps the last valid price and marks it stale**
  rather than ever zeroing it; `Valuation#value_for_account` marks a total `complete: false` (not a
  wrong number) when any holding's price is unavailable. Crypto's FX leg (converting the USD quote to
  the account's display currency) reuses the existing, already-tested `Finance::Fx::Valuation` engine
  directly rather than re-implementing conversion.
- **Routes without touching `config/routes.rb`**: `config/initializers/accounts_redesign.rb` appends
  `config/routes/accounts_redesign.rb` to `Rails.application.routes_reloader.paths` — the same
  pattern already used by Tax, Demo Studio and Login History.
- **Settings**: added new *sections* (not a new top-level tab, which needs product-owner approval)
  under the existing `transactions` category in `packages/shared-types/schema/settings-registry.json`:
  `financial_institutions`, `account_categories`, `account_tags`, `market_data`. **Web-only for now**
  (`surfaces: ["web"]`) — see "Blocked items". Rails renders them as ordinary Settings panels
  (`app/views/finance/settings/sections/_*.html.erb`, wired into `Finance::SettingsController`):
  personal institutions can be renamed/merged/removed, categories renamed/removed/restored-to-defaults,
  tags renamed/removed, and Market Data shows the active/excluded providers and the default refresh
  interval (read-only; there is no persisted per-user refresh-interval preference yet). The existing
  `account` category (order 40, "Account Settings") is the **login account** (profile/sessions/
  password) tab, not financial accounts — a naming collision flagged for the owner, not resolved by
  renaming that tab (broader impact, needs product-owner sign-off).
- **Market data providers**: Coinbase Exchange public REST as primary (no key, narrowest ToS risk),
  CoinGecko public endpoint as fallback. Binance excluded (451 geo-block from US-region GCP). Kraken
  excluded (ToS requires prior written permission for commercial use) — both recorded in
  `market-data.json`'s `excluded_providers` and surfaced verbatim in the Settings Market Data panel,
  flagged for owner/legal review before scaling past this MVP.
- **Institution seed data**: curated, hand-compiled (not a GLEIF/FDIC bulk pipeline yet) — no single
  free dataset covers retail brand names + digital wallets + crypto exchanges with aliases (verified
  via research). The JSON-loader shape is deliberately pipeline-ready (stable `id`, `source` field per
  entry) so GLEIF/FDIC/Wikidata can be layered in later as an additional loader without a redesign;
  the bulk-import pipeline itself is not yet built (see "Remaining / not yet done" below).

## Status (2026-12-02, this session)

Verified against a disposable scratch Postgres cluster (own cluster on a throwaway port/socket dir —
*not* the shared default-port Postgres instance other sessions' `untitled_application_test_*`
databases live on; discovered that `bin/rails db:migrate`/`db:test:prepare` against an empty DB can
silently **stamp** migration versions as applied from a stale `db/schema.rb` without ever running
their `change` method — worked around with a direct `ActiveRecord::MigrationContext#migrate` call,
not an issue for the real `db/schema.rb` commit since that will be generated by actually running
these migrations):

- All 7 migrations run cleanly, in order, on a fresh database.
- Rails: 44/44 new unit/service tests pass (institutions, user institutions, account categories,
  crypto holdings, category auto-assignment, institution search, market data engine). Fixed two real
  bugs found only by running them: `AccountCategory#display_name` pointed at the wrong i18n key
  (`billie.account_categories.built_in.*` instead of the locale files' actual
  `billie.accounts_redesign.categories.built_in.*`), and a 2-level-nesting test exercised a no-op
  instead of the actual 3-level-rejection path.
  Also fixed: this app's Minitest is v6, which dropped `Minitest::Mock`/`Object#stub` entirely (no
  mocking gem is installed anywhere in the Gemfile) — `market_data_test.rb`'s provider-failover tests
  were rewritten to fake `Providers.chain_for` via a manual `define_singleton_method` swap instead of
  the (nonexistent) `.stub` method. No other test file in this repo used `.stub`, so this was a latent
  trap for the next person to write one, not a regression.
  8/8 new integration tests pass for the Settings panels (`test/integration/accounts_redesign_settings_test.rb`).
- Regression sweep: the full `test/models/finance/` + `test/services/finance/` trees (808 tests) and
  every pre-existing accounts-related integration test (overview, table, balances, taxonomy,
  deletion, assistant, dashboard redirect, security notifications, account capture, statement
  identity, account settings) pass. The only failures in that sweep (13, in
  `test/models/finance/module_catalog_test.rb`) are pre-existing and caused by the in-flight Tax
  Department feature (`claude-ebdfd0-tax*`), unrelated to this work — left untouched, not this
  session's to fix.
- TypeScript: 19/19 new vitest tests pass for `institutions.ts`/`cryptoAssets.ts`/`marketData.ts`
  (`packages/finance-core/test/*.test.ts`, run via `clients/universal`'s vitest, which already globs
  `../../packages/*/test/**/*.test.{ts,tsx}` — no vite.config.ts edit needed). The shared
  `settings-registry.json` contract tests (Ruby `settings_registry_test.rb` + TS
  `settingsRegistry.test.ts`/`settingsCenter.test.tsx`) pass after updating
  `packages/shared-types/fixtures/settings-registry-cases.json` in lockstep, per that file's own
  "both platforms change together" rule.
- Locales: all 6 (`en`, `es`, `ja`, `ko`, `zh-CN`, `zh-TW`) `billie_accounts_redesign.*.yml` files
  exist, parse, and use the spec's exact zh-CN terminology (金融机构/账户类型/分类/自动归类/标签/
  数字货币资产/数字货币持仓/市场价值/行情来源/更新频率/最后更新).

See `git log --oneline` for what has actually landed on `main` — nothing has landed yet (see
"Blocked items"); everything above is verified in the working tree / scratch DB only.

## Remaining / not yet done

- **Universal client (clients/universal)**: `InstitutionSelect.tsx`, `AccountCategorySelect.tsx`,
  `AccountTagsInput.tsx`, `CryptoHoldings.tsx` are claimed but not yet written. Blocked on
  `clients/universal/src/services/ledger.ts` and `clients/universal/src/accounts/localBackend.ts`
  (local SQLite write path + its undo/history trigger system), both claimed throughout this session
  by `claude-e7c99098`. The 4 new Settings sections are deliberately `surfaces: ["web"]` only for the
  same reason — there is no local-SQLite-backed CRUD to wire an app-side panel to yet. Recheck claims
  periodically; the moment `ledger.ts`/`localBackend.ts` free up, build the local SQLite migration
  (new tables mirroring the Rails ones), the 4 React components, and flip these sections to
  `surfaces: ["web", "app"]` with renderers in `clients/universal/src/settings/registry.tsx`.
- **GLEIF/FDIC/NCUA bulk-import pipeline**: not built. Only the curated JSON seed + a pipeline-ready
  shape (stable id, `source` field) exist. FDIC/NCUA public-domain status was researched but not
  confirmed by the owner; GLEIF (confirmed CC0) lacks consumer brand names so is lower priority than
  it first appears. Full writeup: [docs/research/institution-registry-sources.md](../research/institution-registry-sources.md).
- **Kraken / Binance**: excluded from the live provider chain (see above) pending owner/legal
  decisions, not a technical gap.
- **client_api/v1 counterparts** for user_institutions/account_categories/account_tags (native-app
  token auth) are not built — only `institutions#search` and `market_data#prices` exist under
  `api/client/v1`. Needed once the app-side Settings panels and Quick Add are wired to local SQLite.

## Blocked items (recheck `ops/main-commit.sh claims` periodically)

- **`db/schema.rb` / `config/routes.rb`**, claimed by `codex-account-sync` since before this session
  started and still held. This blocks committing *anything* in this chunk of work, not just the
  7 migrations themselves: `app/models/finance/bank_account.rb`, `tag.rb` and `user.rb` all declare
  new associations/validations against columns that do not exist in Development's actual database
  without these migrations, and `Finance::SettingsController#load_user` now unconditionally calls
  `user.finance_user_institutions`/`finance_account_categories`/`finance_tags` on every Settings page
  view — committing any of that without the migrations landing in the same breath would 500 every
  BankAccount save and the Settings page in Development. The whole interdependent unit (migrations +
  those model edits + the new controllers/views that get wired into already-committed routes) must
  land together once the claim frees, not piecemeal.
  What's safe to commit right now, with zero DB dependency and not wired into any already-committed
  request path: the 3 JSON schema files, the 3 TS modules + their tests, and
  `app/services/finance/institution_domain.rb` (reads the JSON only). Committing those now so they
  are not lost to a session interruption; everything else waits for the claim.
