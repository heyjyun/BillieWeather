# Valuation providers — availability review (2026-12-02)

Scope: candidate market-data sources for the Fixed Assets Valuation Engine. **None is integrated.** No account was
created, no credential requested, no paid request made, and no scraping is implemented (owner rules). Each candidate
is registered in `Finance::FixedAssets::Valuation::Registry::EXTERNAL` as an unavailable `ExternalProvider` with the
reason below, and the asset page shows that reason.

The assessment is based on the providers' publicly known developer programmes as of the model's knowledge (no live
verification was possible in this unattended run). **Verify each item before any integration decision.**

| Provider | Asset types | Status / blocker | What the owner would need to do |
| --- | --- | --- | --- |
| eBay (Marketplace Insights / sold items) | electronics, cameras, watches, collectibles, vehicles | Sold-item data is a restricted API that needs eBay partner approval; Browse API gives active listings (asking prices) only | Apply to the eBay Developer Program and request Marketplace Insights access; confirm licence terms for displaying derived values |
| Swappa | phones, laptops, tablets | No public data API | Partnership request |
| Back Market | refurbished electronics | No public pricing API | Partnership request |
| MPB | cameras, lenses | No public pricing API | Partnership request |
| KEH | cameras, lenses | No public pricing API | Partnership request |
| Kelley Blue Book | vehicles (US) | Commercial data licence | Commercial agreement and budget |
| Edmunds | vehicles (US) | Former public API closed; commercial licence | Commercial agreement |
| Chrono24 | watches | No public API | Partnership request |
| WatchCharts | watches | Paid API | Owner authorization for the paid plan |
| Zillow (Zestimate) | US residential | Bridge/partner APIs with use restrictions | Partner approval; check display/attribution and storage restrictions |
| Redfin | US residential | No public API | — |
| Local property records | real estate | Differs by jurisdiction; often bulk/paid | Choose jurisdictions and sources |

## Architecture (provider-independent, 2026-12-02)

Code: `app/services/finance/fixed_assets/valuation/` and `ValuationEngine`. No network calls, no scraping, no paid API.

| Piece | Role |
| --- | --- |
| `Valuation::Provider` | Interface: `key`, `asset_types` (capabilities `real_estate`, `vehicle`, `equipment`, `valuables`, `other`; category `precious_metals` → `valuables`), `available?` + `unavailable_reason`, `internal?`, `fetch(asset, request)` → `Array<Evidence>`. Raise `Provider::Error` for an expected failure. |
| `Valuation::ExternalProvider` | A real provider that is registered but unavailable (reason from `REASONS`). `fetch` raises `Unavailable`. |
| Internal sources | `UserComparables` (completed sales / asking prices the person typed in), `AppraisalRecord` (latest confirmed appraisal), `UserEstimateRecord` (the person's own latest confirmed estimate). Available, `internal? == true`. |
| `Valuation::Registry` | `Registry.default(today:, currency:, comparables:)` = internal sources + `EXTERNAL`. `Registry.providers_for(category)` feeds the page. Tests and future integrations pass their own list to `Registry.new`. |
| `Valuation::Request` | What a provider may see: capability, category, asset type, currency, as-of date and an allowlist of descriptive details. `Taxonomy::SENSITIVE_KEYS` (VIN, serial number, registration, property address, insurance policy) and private free text (notes, description, location, insurer…) are never copied; constructing a Request with one raises `Request::SensitiveField`. The asset's name, note and location columns are never included. |
| `Valuation::Evidence` | Normalized evidence: `kind` (`completed_sale`, `appraisal`, `asking_price`, `user_estimate`, `purchase_price_reference`, `book_value_reference`), `source` (provider key), `attribution`, `observed_at`, `currency`, `amount`, optional `url` (http/https only), `confidence_weight` (0..1, default per kind; references are always 0), `label`, `condition`, optional `range_low/high`. Validated on construction. |

Engine rules (`ValuationEngine#estimate`):

- Ranking: completed sales > appraisal > asking prices > the person's own estimate. Purchase price and book value are
  references only (`result.references`) and never become a market value, even when a provider returns them.
- Completed sales: median; range min–max (< 4 items) or interquartile; confidence from count, recency, dispersion and
  the average `confidence_weight`. Appraisal: its amount and range, `high` unless older than a year.
- Asking prices only: an estimate with `verified: false`, `label: "not_verified_market_value"`, always `low` confidence.
  The suggestion is shown with the badge "Not a verified market value".
- Own estimate only: status `user_estimate_only` (not `estimated?`), so it is never stored as a suggestion.
- Evidence in another currency or dated in the future is ignored (`currency_mismatch_ignored`). A provider failure adds
  `provider_error` and never a figure. `no_provider_connected` is present while no external provider is available.
- External providers get `nil` instead of the asset record, plus the sanitized `Request`. Internal sources get the asset.
- Persistence: `ValuationReview.suggest!` stores `Evidence#to_h` (string keys: kind, source, attribution, observed_at,
  currency, amount, url, confidence_weight, …) in `finance_fixed_asset_valuations.evidence` (jsonb, no migration).
  `Evidence.from_h` also reads the earlier shape (`kind` sold/asking, `date`).

## What works today (real, not mocked)

- Completed sales the person enters as comparables → median, interquartile (or min–max) range, confidence from count,
  recency and dispersion; asking prices are labelled as such and never treated as sales.
- A professional appraisal on record.
- The person's own estimate, labelled as not a verified market value.
- Purchase price and accounting book value are shown only as references, never as a market estimate.
- With no usable evidence the engine returns `insufficient_evidence` and says why.

## Adding a provider later (only after the owner authorizes the agreement, licence and budget)

1. Subclass `Finance::FixedAssets::Valuation::Provider` (do not change `ExternalProvider`). Implement `key`,
   `asset_types`, `available?` (true only when credentials are configured in Secret Manager-backed config, never in Git)
   and `unavailable_reason`, and `fetch(asset, request)`. `asset` is always `nil` for an external provider: build the
   query only from `request` (`capability`, `asset_type`, `currency`, `as_of`, `attributes`). Never read the asset record,
   and never add a sensitive key to `Request::ALLOWED_KEYS`.
2. Return `Valuation::Evidence` objects with the right `kind` (a listing is `asking_price`, never `completed_sale`), the
   provider `key` as `source`, the attribution text the licence requires, `observed_at`, the original `currency` and a
   `confidence_weight` you can justify. Raise `Provider::Error` on timeouts / HTTP errors; set an HTTP timeout.
3. Register it in `Registry::EXTERNAL` (replacing its unavailable entry) and keep `providers_for` output unchanged.
4. Respect the provider's rate limits and storage/display terms; cache per (request attributes hash, provider, day) if
   the terms allow it. `valuation_auto_apply` still applies only completed-sale or provider estimates with at least
   medium confidence (`ValuationReview::AUTO_METHODS`).
5. Tests: a MOCKED provider (see `FakeProvider` in `test/services/finance/fixed_assets/valuation_providers_test.rb`); no
   real request in CI. Assert that sensitive keys never reach the request and that the evidence is stored with its
   kind, source and timestamp.

## Free and public sources: research (2026-12-02, owner decision: no purchases, licences or subscriptions)

Desk research only: nothing was signed up for, bought, applied for, called from the app or scraped. Terms change;
re-read them before building an adapter. None of these gives the market value of a specific asset; they are
index or reference data. Used at all, they could only support an **estimated** (never verified) value, labelled
"index-adjusted estimate" with the index name, period and attribution.

| Source | What it is | Licence / terms found | Automated access | Fit |
| --- | --- | --- | --- | --- |
| FHFA House Price Index (US) | quarterly / monthly repeat-sales indexes by nation, state, metro, ZIP3/5 | free public download (CSV); data.gov lists CC0 1.0; FHFA holds trademarks on the index names (attribution without implying endorsement) | bulk files from fhfa.gov/data/hpi/datasets; FHFA publishes an API terms-of-service page (to read before use) | best candidate: index-adjust the person's own purchase price or last appraisal for US homes (estimate only) |
| HM Land Registry Price Paid Data (England & Wales) | every residential sale lodged since 1995 | Open Government Licence v3.0, commercial use allowed, required attribution statement; third-party rights (e.g. addresses) not covered | monthly bulk CSV (full file about 5 GB), monthly updates | real completed sales, but needs address matching (sensitive data must stay on the server) and large storage; not for Phase 1 |
| UK House Price Index (HM Land Registry / ONS) | regional indexes | Open Government Licence | downloadable CSV, linked-data endpoint | index-adjustment for UK homes (estimate only) |
| FRED (St. Louis Fed) | aggregator of many series | the FRED API terms forbid storing, caching or archiving content against their terms; third-party series carry their own copyright, e.g. S&P Case-Shiller needs written permission | API key required (a registration) | **not usable** without registering a key; use the original publishers instead |
| BLS CPI "Used cars and trucks" (CUUR0000SETA02) | US national price index for used vehicles | US government work; API terms ask to cite the retrieval date; service provided as is | v1 API needs no registration (small daily quota); v2 needs a key | weak signal for vehicles (national, not make/model); estimate only |
| NHTSA vPIC | VIN decoding (make, model, year, trim) from manufacturers' data | free public Open Data service, no registration; quotas and rate limits apply | REST API and downloadable standalone database | **no prices**; useful only to fill vehicle details the person agrees to send (VIN is sensitive, so it would need its own consent) |

Not usable without an agreement, a key or a paid plan (no action taken): commercial AVMs (Zillow, CoreLogic, ATTOM,
Redfin data feeds), vehicle guides (Kelley Blue Book, Edmunds, Black Book, J.D. Power), watch and jewellery
marketplaces, Japan's MLIT Real Estate Information Library API (requires applying for an API key).

Recommendation (for the owner, no action taken): if index-adjusted estimates are wanted, the first adapter would be FHFA
HPI from the bulk CSV, refreshed monthly by a scheduled job, stored as reference data. It would produce `model_estimate`
evidence with a confidence weight no higher than asking prices (never `completed_sale`), with attribution "Source: FHFA House
Price Index" plus the period, and always the "not a verified market value" label. It needs a storage table (a migration, so
a `db/schema.rb` claim) and an owner decision on showing index-based estimates at all. Until then no adapter was added:
an index applied to a single home is too easily read as that home's value.

Sources consulted: fhfa.gov HPI datasets, FAQs, "public usage of FHFA data" and API terms pages; catalog.data.gov FHFA
HPI entry; gov.uk Price Paid Data pages; fred.stlouisfed.org legal and API terms; bls.gov developers, FAQ and terms of
service; vpic.nhtsa.dot.gov API FAQ.
