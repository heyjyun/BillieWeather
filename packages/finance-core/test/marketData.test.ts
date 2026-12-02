import {
  DEFAULT_REFRESH_INTERVAL, PROVIDERS, pricingStatus, refreshIntervalSeconds,
} from "../src/marketData";

describe("Market Data Engine config (accounts-redesign §15/§16)", () => {
  it("defaults the display refresh to 30 seconds", () => {
    expect(DEFAULT_REFRESH_INTERVAL).toBe("30s");
    expect(refreshIntervalSeconds(DEFAULT_REFRESH_INTERVAL)).toBe(30);
  });

  it("manual refresh has no fixed interval", () => {
    expect(refreshIntervalSeconds("manual")).toBeNull();
  });

  it("lists Coinbase as primary and CoinGecko as fallback, in that order", () => {
    expect(PROVIDERS.map((p) => p.id)).toEqual(["coinbase", "coingecko"]);
    expect(PROVIDERS[0].kind).toBe("primary");
    expect(PROVIDERS[1].kind).toBe("fallback");
  });

  it("reflects the same freshness bands as the Ruby side (Finance::MarketData::Domain)", () => {
    expect(pricingStatus(5)).toBe("live");
    expect(pricingStatus(45)).toBe("recent");
    expect(pricingStatus(200)).toBe("cached");
    expect(pricingStatus(1000)).toBe("delayed");
    expect(pricingStatus(10_000_000)).toBe("stale");
    expect(pricingStatus(null)).toBe("unavailable");
  });
});
