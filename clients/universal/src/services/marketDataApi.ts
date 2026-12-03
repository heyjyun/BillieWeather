// Live cryptocurrency spot prices, matching the website's only network path for the same data
// (app/controllers/client_api/v1/market_data_controller.rb, the same shared price cache as
// app/controllers/finance/market_data_controller.rb — never a second upstream connection for the
// same asset). Prices are always USD; the caller applies its own quantity/FX math, exactly like the
// website (see Finance::MarketData::Valuation for the Rails equivalent of ./cryptoValuation.ts).
import { API_ORIGIN } from "./account";
// Not yet re-exported from @billie/finance-core's barrel (packages/finance-core/src/index.ts is
// claimed by another session) -- same workaround as settings/MarketDataSection.tsx.
import { DEFAULT_REFRESH_INTERVAL, refreshIntervalSeconds, type PricingStatus, type RefreshIntervalKey } from "../../../../packages/finance-core/src/marketData";

const MARKET_DATA = `${API_ORIGIN}/api/client/v1/market_data`;

export type MarketDataApiErrorCode = "offline" | "unauthorized" | "rate_limited" | "unavailable" | "unknown";

export class MarketDataApiError extends Error {
  constructor(readonly code: MarketDataApiErrorCode) {
    super(code);
    this.name = "MarketDataApiError";
  }
}

export interface PricePoint {
  assetId: string;
  priceUsd: string | null;
  source: string | null;
  status: PricingStatus;
  lastUpdated: string | null;
}

interface PricesResponse {
  prices: Array<{ asset_id: string; price_usd: string | null; source: string | null; status: string; last_updated: string | null }>;
  refresh_interval: string;
}

function parse(payload: PricesResponse): PricePoint[] {
  return payload.prices.map((row) => ({
    assetId: row.asset_id,
    priceUsd: row.price_usd,
    source: row.source,
    status: (row.status as PricingStatus) ?? "unavailable",
    lastUpdated: row.last_updated,
  }));
}

/** Fetches live USD spot prices for a set of asset ids. Never throws for an individual unpriced
 *  asset — that comes back as its own row with `priceUsd: null`, `status: "unavailable"`. Only
 *  network/auth failures of the whole request throw. */
export async function fetchPrices(token: string, assetIds: string[], signal?: AbortSignal): Promise<PricePoint[]> {
  if (assetIds.length === 0) return [];
  const params = new URLSearchParams();
  for (const id of assetIds.slice(0, 50)) params.append("asset_ids[]", id);
  let response: Response;
  try {
    response = await fetch(`${MARKET_DATA}/prices?${params.toString()}`, {
      method: "GET",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new MarketDataApiError("offline");
  }
  if (response.status === 401) throw new MarketDataApiError("unauthorized");
  if (response.status === 429) throw new MarketDataApiError("rate_limited");
  if (!response.ok) throw new MarketDataApiError(response.status >= 500 ? "unavailable" : "unknown");
  const payload = (await response.json().catch(() => null)) as PricesResponse | null;
  if (!payload || !Array.isArray(payload.prices)) throw new MarketDataApiError("unknown");
  return parse(payload);
}

/** A small in-memory cache so repeated renders within one refresh window don't refetch. Not
 *  persisted — a fresh process starts with nothing cached, same as any other in-flight price feed. */
export class PriceCache {
  private entries = new Map<string, PricePoint>();
  private fetchedAtMs = 0;

  constructor(private readonly refreshIntervalKey: RefreshIntervalKey = DEFAULT_REFRESH_INTERVAL) {}

  private get ttlMs(): number {
    const seconds = refreshIntervalSeconds(this.refreshIntervalKey);
    return seconds ? seconds * 1000 : 60_000;
  }

  private stale(now: number): boolean {
    return this.entries.size === 0 || now - this.fetchedAtMs > this.ttlMs;
  }

  /** Returns cached prices for every requested id when the cache is fresh and complete; otherwise
   *  fetches, replaces the cache wholesale (so a dropped asset never lingers), and returns the fresh set. */
  async get(token: string, assetIds: string[], now: number = Date.now(), signal?: AbortSignal): Promise<PricePoint[]> {
    const missing = assetIds.some((id) => !this.entries.has(id));
    if (!this.stale(now) && !missing) return assetIds.map((id) => this.entries.get(id)!).filter(Boolean);
    const fresh = await fetchPrices(token, assetIds, signal);
    this.entries = new Map(fresh.map((point) => [point.assetId, point]));
    this.fetchedAtMs = now;
    return fresh;
  }
}
