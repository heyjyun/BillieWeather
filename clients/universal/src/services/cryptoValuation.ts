// Holding quantity × latest valid market price × applicable FX conversion — the native-client
// mirror of Finance::MarketData::Valuation (app/services/finance/market_data/valuation.rb). Pure:
// takes already-fetched prices and an already-loaded FX snapshot, so it has no network or database
// access of its own and is trivial to test. Callers are responsible for sourcing `prices` (see
// ./marketDataApi.ts) and `sheet` (see ./fxCache.ts's FxCache#asOf) and for finding the holdings to
// value (ledger.ts's LedgerStore#cryptoHoldings()).
//
// A holding whose price is unavailable, or whose USD value cannot be converted to the display
// currency, is never counted as 0: its own row carries `value: null, complete: false`, and the
// aggregate's `total` is null whenever any one row is incomplete (spec §13.3) so a partial total is
// never silently presented as the whole picture.
import { convertFx, type FxSnapshot } from "@billie/finance-core";
// Not yet re-exported from @billie/finance-core's barrel (same reason as marketDataApi.ts).
import type { PricingStatus } from "../../../../packages/finance-core/src/marketData";
import type { PricePoint } from "./marketDataApi";

export interface CryptoHoldingLike {
  cryptoAssetId: string;
  quantity: string;
}

export interface HoldingValuation {
  assetId: string;
  quantity: string;
  value: string | null;
  currency: string;
  source: string | null;
  status: PricingStatus;
  lastUpdated: string | null;
  complete: boolean;
}

export interface AccountValuation {
  rows: HoldingValuation[];
  total: string | null;
  currency: string;
  complete: boolean;
}

function multiply(quantity: string, priceUsd: string): string {
  // Both inputs are already-validated decimal strings (ledger.ts's /^\d+(\.\d+)?$/ for quantity;
  // the server's BigDecimal#to_s("F") for price), so plain decimal multiplication by digit count is exact.
  const [qWhole, qFrac = ""] = quantity.split(".");
  const [pWhole, pFrac = ""] = priceUsd.split(".");
  const scale = qFrac.length + pFrac.length;
  const product = BigInt(qWhole + qFrac) * BigInt(pWhole + pFrac);
  const digits = product.toString().padStart(scale + 1, "0");
  return scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
}

function valueFor(holding: CryptoHoldingLike, point: PricePoint | undefined, displayCurrency: string, on: string, sheet: FxSnapshot | null): HoldingValuation {
  if (!point || point.priceUsd === null) {
    return { assetId: holding.cryptoAssetId, quantity: holding.quantity, value: null, currency: displayCurrency,
      source: point?.source ?? null, status: point?.status ?? "unavailable", lastUpdated: point?.lastUpdated ?? null, complete: false };
  }
  const usdValue = multiply(holding.quantity, point.priceUsd);
  const converted = displayCurrency === "USD" ? usdValue : convertFx(usdValue, "USD", displayCurrency, on, sheet).converted_amount;
  return { assetId: holding.cryptoAssetId, quantity: holding.quantity, value: converted, currency: displayCurrency,
    source: point.source, status: point.status, lastUpdated: point.lastUpdated, complete: converted !== null };
}

function sumDecimals(values: string[]): string {
  let scale = 0;
  for (const value of values) scale = Math.max(scale, (value.split(".")[1] ?? "").length);
  let total = 0n;
  for (const value of values) {
    const [whole, frac = ""] = value.split(".");
    const negative = whole.startsWith("-");
    const digits = (negative ? whole.slice(1) : whole) + frac.padEnd(scale, "0");
    const n = BigInt(digits);
    total += negative ? -n : n;
  }
  const negative = total < 0n;
  const digits = (negative ? -total : total).toString().padStart(scale + 1, "0");
  const text = scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
  return negative && total !== 0n ? `-${text}` : text;
}

/** Values every holding of one account. `on` is the valuation date (local day, ISO), matching the
 *  FX snapshot's own dating convention in fxLedger.ts/fxCache.ts. */
export function valueHoldings(holdings: CryptoHoldingLike[], prices: PricePoint[], displayCurrency: string, on: string, sheet: FxSnapshot | null): AccountValuation {
  const byAsset = new Map(prices.map((point) => [point.assetId, point]));
  const rows = holdings.map((holding) => valueFor(holding, byAsset.get(holding.cryptoAssetId), displayCurrency, on, sheet));
  const complete = rows.every((row) => row.complete);
  const total = complete && rows.length > 0 ? sumDecimals(rows.map((row) => row.value!)) : complete ? "0" : null;
  return { rows, total, currency: displayCurrency, complete };
}
