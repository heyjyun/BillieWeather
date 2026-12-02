# Valuation providers — availability review (2026-12-02)

Scope: candidate market-data sources for the Fixed Assets Valuation Engine. **None is integrated.** No account was
created, no credential requested, no paid request made, and no scraping is implemented (owner rules). Each candidate
is registered in `Finance::FixedAssets::ValuationEngine::PROVIDERS` as unavailable with the reason below, and the
asset page shows that reason.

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

## What works today (real, not mocked)

- Completed sales the person enters as comparables → median, interquartile (or min–max) range, confidence from count,
  recency and dispersion; asking prices are labelled as such and never treated as sales.
- A professional appraisal on record.
- Purchase price and accounting book value are shown only as references, never as a market estimate.
- With no usable evidence the engine returns `insufficient_evidence` and says why.

## Adding a provider later

Implement an adapter that returns comparables (`kind`, `amount`, `currency`, `date`, `label`) and add it in
`ValuationEngine#estimate` before the asking-price branch; never pass `Taxonomy::SENSITIVE_KEYS` (serial number, VIN,
registration, address, policy number) to it; cache results per (asset attributes hash, provider, day); respect the
provider's rate limits; keep `valuation_auto_apply` limited to evidence of at least medium confidence.
