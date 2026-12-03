import { localToday, type FxHolding } from "@billie/finance-core";
import { findCryptoAsset } from "../../../../packages/finance-core/src/cryptoAssets";
import { DEFAULT_REFRESH_INTERVAL, pricingStatus, refreshIntervalSeconds } from "../../../../packages/finance-core/src/marketData";
import { valueHoldings, type HoldingValuation } from "./cryptoValuation";
import { fetchPrices, type PricePoint } from "./marketDataApi";
import type { SqlDriver } from "./store";

const priceKey = "website_market_prices";
type PriceBook = { checked: number; points: PricePoint[]; requested: string[] };
const empty = (): PriceBook => ({ checked: 0, points: [], requested: [] });
const requests = new WeakMap<SqlDriver, Promise<boolean>>();
export type LocalHoldingValue = HoldingValuation & { accountId: number; accountName: string; included: boolean };
const validPrice = (row: PricePoint) => row && findCryptoAsset(row.assetId) && typeof row.priceUsd === "string" && /^\d{1,20}(\.\d{1,10})?$/.test(row.priceUsd)
  && !/^0+(\.0+)?$/.test(row.priceUsd) && typeof row.lastUpdated === "string" && Number.isFinite(Date.parse(row.lastUpdated));

async function readPrices(db: SqlDriver): Promise<PriceBook> {
  const [row] = await db.select<{value: string}>("SELECT value FROM settings WHERE key=?", [priceKey]);
  if (!row) return empty();
  try {
    const book = JSON.parse(row.value);
    if (Number.isFinite(book.checked) && Array.isArray(book.points) && Array.isArray(book.requested)) return { ...book, points: book.points.filter(validPrice) };
  } catch { /* Disposable quote metadata can be fetched again. */ }
  return empty();
}

/** The server receives public asset identifiers. Quantities, account references and book data remain on the device. */
export function refreshLocalCryptoPrices(db: SqlDriver, token: string, now = Date.now()): Promise<boolean> {
  const pending = requests.get(db);
  if (pending) return pending;
  const call = async () => {
    const rows = await db.select<{id:string}>("SELECT DISTINCT crypto_asset_id AS id FROM crypto_holdings ORDER BY crypto_asset_id");
    const ids = rows.map(row => row.id).filter(id => findCryptoAsset(id));
    if (!ids.length) return false;
    const before = await readPrices(db);
    const ttl = (refreshIntervalSeconds(DEFAULT_REFRESH_INTERVAL) ?? 60) * 1000;
    if (before.checked <= now && now - before.checked < ttl && ids.every(id => before.requested.includes(id))) return false;
    const points = new Map(before.points.map(point => [point.assetId, point]));
    for (let start = 0; start < ids.length; start += 50) {
      const batch = ids.slice(start, start + 50);
      for (const row of await fetchPrices(token, batch)) {
        const previous = points.get(row.assetId);
        if (batch.includes(row.assetId) && validPrice(row) && Date.parse(row.lastUpdated!) <= now &&
            (!previous || Date.parse(row.lastUpdated!) >= Date.parse(previous.lastUpdated!))) points.set(row.assetId, row);
      }
    }
    await db.execute("INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      [priceKey, JSON.stringify({ checked: now, requested: ids, points: [...points.values()] })]);
    return true;
  };
  const result = call().finally(() => requests.delete(db));
  requests.set(db, result);
  return result;
}

/** Web reports add spot holdings only for today. An earlier report never uses a later price or current quantity. */
export async function localCryptoValues(db: SqlDriver, day: string, now = Date.now()): Promise<LocalHoldingValue[]> {
  if (day !== localToday(new Date(now))) return [];
  const rows = await db.select<{ account_id: number; name: string; include_in_net_worth: number; crypto_asset_id: string; quantity: string }>(
    "SELECT h.account_id,a.name,a.include_in_net_worth,h.crypto_asset_id,h.quantity FROM crypto_holdings h JOIN accounts a ON a.id=h.account_id ORDER BY a.id,h.id");
  if (!rows.length) return [];
  const { points } = await readPrices(db);
  const prices = points.filter(point => Date.parse(point.lastUpdated!) <= now)
    .map(point => ({ ...point, status: pricingStatus((now - Date.parse(point.lastUpdated!)) / 1000) }));
  return rows.map(row => {
    const holding = { cryptoAssetId: row.crypto_asset_id, quantity: row.quantity };
    const result = valueHoldings([holding], /^\d{1,20}(?:\.\d{1,10})?$/.test(holding.quantity) ? prices : [], "USD", day, null).rows[0];
    if (result.value !== null && !/^\d{1,30}(?:\.\d{1,30})?$/.test(result.value)) {
      result.value = null;
      result.complete = false;
    }
    return { ...result, accountId: row.account_id, accountName: row.name, included: row.include_in_net_worth === 1 };
  });
}
export function cryptoPositionRows(values: LocalHoldingValue[]): FxHolding[] {
  return values.filter(row => row.included).map(row => ({ account: row.accountName + " · " + (findCryptoAsset(row.assetId)?.symbol ?? row.assetId),
    amount: row.value, currency: "USD", liability: false }));
}
