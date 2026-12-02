# Accounts & Assets Redesign

Status: Phase 1–3 implemented and tested against a disposable Postgres cluster; not yet committed to
`main` (blocked on the `db/schema.rb` claim). Owner session `claude-acctredesign`.
Progress log and decisions: [docs/progress/ACCOUNTS_REDESIGN.md](../progress/ACCOUNTS_REDESIGN.md).

Core philosophy (owner spec, 2026-12-02): required information, minimal input, maximum automation,
full user customization. Three concepts that must never be conflated:

- **Financial nature** — `account_type`/`account_subtype`/`class` (`Finance::Domain`,
  `financial-schema.json`). Decides accounting treatment. Untouched by this redesign.
- **Account category** — user-organizational grouping (`Finance::AccountCategory`). Never affects
  accounting treatment; a category rename or deletion cannot change whether an account is an asset
  or a liability.
- **Tags** — free-form, reusable, multi-select labels (`Finance::Tag`, shared with transactions).

## Layers (code)

```
packages/finance-core/schema/           language-neutral contract (JSON), read directly by both sides
  institutions.json                     global institution registry (curated seed, ~45 entries)
  crypto-assets.json                    global crypto asset registry (15 entries)
  market-data.json                      provider config, refresh intervals, pricing-status bands
app/services/finance/
  institution_domain.rb                 reads institutions.json (Ruby mirror of institutions.ts)
  institution_search.rb                 ranked personal+global search, recent-first
  account_category_assignment.rb        deterministic (BAIE "S0") category auto-assignment
  market_data/
    domain.rb                           reads crypto-assets.json + market-data.json
    providers.rb                        Coinbase (primary) / CoinGecko (fallback)
    store.rb                            Rails.cache-first, DB-snapshot-throttled shared price cache
    synchronizer.rb                     failover + "never zero, mark stale on total failure"
    valuation.rb                        USD quote → Fx::Valuation → display currency; marks total
                                         incomplete rather than wrong when any price is unavailable
app/models/finance/
  user_institution.rb, account_category.rb, account_tag.rb, crypto_holding.rb, market_price.rb
  bank_account.rb (extended)            global_institution_id/user_institution_id, account_category_id
                                         + category_auto_assigned, crypto_kind, balance_source
packages/finance-core/src/              TypeScript mirror of the JSON-reading services above
  institutions.ts, cryptoAssets.ts, marketData.ts
clients/universal/src-tauri/migrations/ local SQLite equivalents (see "Cross-platform" below)
clients/universal/src/accounts/         InstitutionSelect/AccountCategorySelect/AccountTagsInput/
                                         CryptoHoldings React components + QuickAdd.tsx integration
```

## Data model

| Table | Scope | Purpose |
| --- | --- | --- |
| `finance_user_institutions` | per-user | Personal (never-published) institutions; unique per user, case-insensitive |
| `finance_account_categories` | per-user | 2-level hierarchy; `built_in_key` marks a seeded default (liquid/financial/crypto/liabilities/other) so renaming detaches it and "restore defaults" only recreates what's missing |
| `finance_account_tags` | per-user (denormalized) | Join table, composite PK `[account_id, tag_id]`, reuses `finance_tags` |
| `finance_crypto_holdings` | per-account | `(bank_account_id, crypto_asset_id)` unique; `quantity decimal(30,10)`, never a float |
| `finance_market_prices` | **global, shared** | One row per `(asset_id, vs_currency)` for every user — not one row per user (spec §15.2) |
| `finance_bank_accounts` (extended) | — | `global_institution_id` XOR `user_institution_id` (check constraint), `account_category_id` + `category_auto_assigned`, `crypto_kind` (investment-only, check constraint), `balance_source` |

No global table for institutions or crypto assets — both are JSON, read identically by Ruby and
TypeScript, matching the precedent `Finance::Fx::Registry` already set for `currencies.json`. This
keeps the registry usable fully offline and makes a future bulk-import pipeline (GLEIF/FDIC/NCUA) a
loader swap, not a schema change.

## Auto-fill and auto-assignment (BAIE "System 0", deterministic — no LLM)

- **Institution → type/currency/category hints**: `institutions.json`'s `default_account_type_hint`,
  `recommended_currency`, `category_hint`, `crypto_kind` per entry. Only set when reliable — e.g.
  Alipay → `payment_app`/CNY/liquid (auto-selected); Chase → `null` (ambiguous across checking/savings/
  credit, the person must choose). Ported from the 20 hardcoded banks in
  `BillieCommand::Intelligence::AccountDescription::INSTITUTIONS` rather than duplicating them.
- **Type/category → account category**: `Finance::AccountCategoryAssignment.built_in_key_for` —
  crypto→crypto, any liability→liabilities, checking/savings/cash/payment_app→liquid, investment/
  receivable→financial, else→other. Applied only while `category_auto_assigned` stays true; a manual
  pick (Quick Add or Settings) clears the flag permanently for that account.
- Every auto-filled value stays editable and nothing is overwritten once a person changes it — the
  single rule enforced throughout (`before_validation` bank_name fill only when blank, category
  auto-assignment gated on the flag, balance defaults distinguishable from a typed zero via
  `balance_source`).

## Market Data Engine

Shared cache (`Finance::MarketData::Store`), not per-user: `Rails.cache` serves the configured
display refresh (default 30s); the DB table is written at most once per
`snapshot_persist_interval_seconds` (1h), as a durable fallback/history snapshot, not a per-poll write.
`Synchronizer.refresh!` tries providers in order (Coinbase → CoinGecko); if every provider fails, the
**last valid price is kept and marked stale** — valuations never silently show zero.
`Valuation#value_for_account` returns `complete: false, total: nil` (not a wrong number) when any
holding's price is unavailable. The crypto-to-display-currency conversion reuses the existing
`Finance::Fx::Valuation` engine directly for the FX leg, rather than re-implementing conversion.

Providers: Coinbase Exchange (primary, no key) and CoinGecko (fallback, no key). Binance is excluded
(HTTP 451 from US-region GCP). Kraken is excluded (its public-API notice requires prior written
permission for non-personal commercial use) — both exclusions and their reasons live in
`market-data.json`'s `excluded_providers` and are shown verbatim in Settings → Market Data, pending
owner/legal review before scaling past this MVP.

## Settings integration

New sections under the existing `transactions` category (`packages/shared-types/schema/settings-registry.json`,
contract-pinned by `packages/shared-types/fixtures/settings-registry-cases.json`): `financial_institutions`,
`account_categories`, `account_tags`, `market_data`. **Web-only for now** (`surfaces: ["web"]`) — the
app-side panels and their local-SQLite-backed renderers are deferred until the universal client's
local persistence layer supports these concepts (see "Cross-platform"). No new top-level Settings tab
was added (that needs product-owner approval per the registry's own comment); the existing `account`
category (order 40, "Account Settings") is the **login account** tab (profile/sessions/password), a
naming collision with "financial accounts" flagged for the owner, not resolved by renaming it.

## Cross-platform (Web / macOS / Windows)

The Rails web form (`app/views/finance/accounts/_form.html.erb` + `Finance::AccountsController`) is
the fully working reference implementation. The universal client's local-SQLite path
(`clients/universal/src/services/ledger.ts`, `src/accounts/localBackend.ts`) mirrors the same model —
see the progress log for exact status, since this piece was blocked by a concurrent claim for most of
the session and only unblocked late; treat its "Status" section, not this file, as authoritative for
what has actually landed there by the time you read this.

## Security and precision

No bank account numbers or crypto private keys are collected anywhere in this feature. All money and
quantity values are `BigDecimal` server-side and decimal strings at rest client-side — never floats.
Tenant isolation: every new table is scoped by `user_id` (or, for the one genuinely global table,
`finance_market_prices`, scoped by asset/currency only — it holds no user data at all).
