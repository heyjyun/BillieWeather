// Market Data Engine configuration (docs/architecture/accounts-redesign.md §15/§16). Mirrors
// app/services/finance/market_data/domain.rb's CONFIG section.
import data from "../schema/market-data.json";

export type RefreshIntervalKey = keyof typeof data.refresh_intervals;
export type PricingStatus = keyof typeof data.pricing_statuses;

export const REFRESH_INTERVALS = data.refresh_intervals;
export const DEFAULT_REFRESH_INTERVAL = data.default_refresh_interval as RefreshIntervalKey;
export const PRICING_STATUSES = Object.keys(data.pricing_statuses) as PricingStatus[];
export const PROVIDERS = data.providers;
/** Providers considered and not used, with the reason (Settings → Market Data, read-only). */
export const EXCLUDED_PROVIDERS: Readonly<Record<string, string>> = data.excluded_providers;

export function refreshIntervalSeconds(key: RefreshIntervalKey): number | null {
  return REFRESH_INTERVALS[key]?.seconds ?? null;
}

/** Live(<10s) / Recent(<60s) / Cached(<5m) / Delayed(<30m) / Stale(older) / Unavailable(never fetched).
 *  Mirrors Finance::MarketData::Domain.pricing_status so both sides never disagree about a status. */
export function pricingStatus(ageSeconds: number | null): PricingStatus {
  if (ageSeconds === null) return "unavailable";
  for (const [status, bounds] of Object.entries(data.pricing_statuses)) {
    const maxAge = (bounds as { max_age_seconds: number | null }).max_age_seconds;
    if (maxAge !== null && ageSeconds <= maxAge) return status as PricingStatus;
  }
  return "stale";
}
