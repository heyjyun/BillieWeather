import { expect, it } from "vitest";
import type { FxSnapshot } from "@billie/finance-core";
import { valueHoldings } from "../src/services/cryptoValuation";
import type { PricePoint } from "../src/services/marketDataApi";
import fixture from "../../../packages/finance-core/fixtures/fx.json";

const sheet: FxSnapshot = { ...fixture, id: "0".repeat(64), observed_on: {}, published_at: null, rate_type: "daily_reference" };

function point(assetId: string, priceUsd: string | null, status: PricePoint["status"] = "live"): PricePoint {
  return { assetId, priceUsd, source: "coingecko", status, lastUpdated: "2026-12-02T12:00:00Z" };
}

it("values a holding in USD by quantity times price, with no FX leg needed", () => {
  const result = valueHoldings([{ cryptoAssetId: "bitcoin", quantity: "0.5" }], [point("bitcoin", "50000.00")], "USD", "2024-01-01", sheet);
  expect(result).toMatchObject({ complete: true, total: "25000.000", currency: "USD" });
  expect(result.rows[0]).toMatchObject({ assetId: "bitcoin", value: "25000.000", complete: true, status: "live" });
});

it("converts the USD value into the display currency using the supplied FX snapshot", () => {
  const result = valueHoldings([{ cryptoAssetId: "bitcoin", quantity: "1" }], [point("bitcoin", "100")], "EUR", sheet.effective_on, sheet);
  expect(result.complete).toBe(true);
  expect(result.rows[0]).toMatchObject({ currency: "EUR", value: "80.00" });
});

it("never reports a holding with no price as a zero value, and marks the whole account incomplete", () => {
  const result = valueHoldings(
    [{ cryptoAssetId: "bitcoin", quantity: "1" }, { cryptoAssetId: "ethereum", quantity: "2" }],
    [point("bitcoin", "50000"), point("ethereum", null, "unavailable")],
    "USD", "2024-01-01", sheet,
  );
  expect(result.complete).toBe(false);
  expect(result.total).toBeNull();
  const [btc, eth] = result.rows;
  expect(btc).toMatchObject({ value: "50000", complete: true });
  expect(eth).toMatchObject({ value: null, complete: false, status: "unavailable" });
});

it("treats an asset with no price row at all the same as an explicit unavailable price", () => {
  const result = valueHoldings([{ cryptoAssetId: "solana", quantity: "10" }], [], "USD", "2024-01-01", sheet);
  expect(result.complete).toBe(false);
  expect(result.total).toBeNull();
  expect(result.rows[0]).toMatchObject({ value: null, complete: false, status: "unavailable" });
});

it("is incomplete (never a zero total) when the display currency has no usable FX rate", () => {
  const result = valueHoldings([{ cryptoAssetId: "bitcoin", quantity: "1" }], [point("bitcoin", "100")], "ZZZ", "2024-01-01", sheet);
  expect(result.complete).toBe(false);
  expect(result.total).toBeNull();
  expect(result.rows[0].value).toBeNull();
});

it("sums multiple complete holdings exactly, including fractional quantities", () => {
  const result = valueHoldings(
    [{ cryptoAssetId: "bitcoin", quantity: "0.25" }, { cryptoAssetId: "ethereum", quantity: "3.5" }],
    [point("bitcoin", "40000"), point("ethereum", "2000.50")],
    "USD", "2024-01-01", sheet,
  );
  expect(result.complete).toBe(true);
  // Decimal scale is preserved rather than reduced (quantity scale + price scale), matching how
  // Finance::MarketData::Valuation's BigDecimal multiplication keeps full precision on the Rails side.
  expect(result.total).toBe("17001.750");
});

it("returns an empty, complete valuation for an account with no crypto holdings", () => {
  const result = valueHoldings([], [], "USD", "2024-01-01", sheet);
  expect(result).toMatchObject({ rows: [], total: "0", complete: true });
});
