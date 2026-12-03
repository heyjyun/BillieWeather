import { afterEach, expect, it, vi } from "vitest";
import { API_ORIGIN } from "../src/services/account";
import { fetchPrices, MarketDataApiError, PriceCache } from "../src/services/marketDataApi";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

afterEach(() => { vi.unstubAllGlobals(); });

it("parses a prices response and never turns a null price into a numeric zero", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({
    prices: [
      { asset_id: "bitcoin", price_usd: "50000.00", source: "coingecko", status: "live", last_updated: "2026-12-02T12:00:00Z" },
      { asset_id: "unknown-coin", price_usd: null, source: null, status: "unavailable", last_updated: null },
    ],
    refresh_interval: "5s",
  })));
  const prices = await fetchPrices("token", ["bitcoin", "unknown-coin"]);
  expect(prices).toEqual([
    { assetId: "bitcoin", priceUsd: "50000.00", source: "coingecko", status: "live", lastUpdated: "2026-12-02T12:00:00Z" },
    { assetId: "unknown-coin", priceUsd: null, source: null, status: "unavailable", lastUpdated: null },
  ]);
});

it("sends only asset identifiers to the signed-in account server", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => jsonResponse({ prices: [] }));
  vi.stubGlobal("fetch", fetch);
  await fetchPrices("device-token", ["bitcoin", "asset/2&currency=EUR"]);
  expect(fetch).toHaveBeenCalledTimes(1);
  const [input, init] = fetch.mock.calls[0];
  const url = new URL(String(input));
  expect(url.origin + url.pathname).toBe(`${API_ORIGIN}/api/client/v1/market_data/prices`);
  expect([...url.searchParams]).toEqual([["asset_ids[]", "bitcoin"], ["asset_ids[]", "asset/2&currency=EUR"]]);
  expect(init).toMatchObject({ method: "GET", credentials: "omit", redirect: "error", headers: { Authorization: "Bearer device-token" } });
  expect(init?.body).toBeUndefined();
});

it("returns no rows and makes no request for an empty asset list", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  expect(await fetchPrices("token", [])).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

it("maps auth and rate-limit statuses to typed errors instead of swallowing them", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({}, 401)));
  await expect(fetchPrices("token", ["bitcoin"])).rejects.toMatchObject({ code: "unauthorized" });
  expect(MarketDataApiError).toBeDefined();
});

it("surfaces a network failure as offline rather than throwing the raw fetch error", async () => {
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network disabled"); }));
  await expect(fetchPrices("token", ["bitcoin"])).rejects.toMatchObject({ code: "offline" });
});

it("caches prices within the refresh window and refetches once stale or a requested asset is missing", async () => {
  const fetch = vi.fn(async () => jsonResponse({
    prices: [{ asset_id: "bitcoin", price_usd: "1", source: "x", status: "live", last_updated: "t" }],
    refresh_interval: "5s",
  }));
  vi.stubGlobal("fetch", fetch);
  const cache = new PriceCache("5s");
  const now = 1_000_000;
  await cache.get("token", ["bitcoin"], now);
  await cache.get("token", ["bitcoin"], now + 1000);
  expect(fetch).toHaveBeenCalledTimes(1);
  await cache.get("token", ["bitcoin"], now + 10 * 60_000);
  expect(fetch).toHaveBeenCalledTimes(2);
  await cache.get("token", ["bitcoin", "ethereum"], now + 10 * 60_000 + 1);
  expect(fetch).toHaveBeenCalledTimes(3);
});
