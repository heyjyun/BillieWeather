import { localToday } from "@billie/finance-core";
import { vi } from "vitest";
import { cryptoPositionRows, localCryptoValues, refreshLocalCryptoPrices } from "../src/services/localCryptoPortfolio";
import { newStore } from "./helpers";

// The valuation is per local day and the test looks 31 minutes ahead, so the clock is pinned to midday: run within
// 31 minutes before local midnight, the "later" moment fell on the next day and the test failed (found by the release
// regression, 2026-12-06). Only Date is faked; timers and promises stay real.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const noon = new Date();
  noon.setHours(12, 0, 0, 0);
  vi.setSystemTime(noon);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
it("values local crypto using public price ids, includes archived owned accounts, and preserves unknown prices offline", async () => {
  const { store } = await newStore();
  const make = (name: string, includeInNetWorth: boolean, quantity: string) => store.ledger.createAccount({ name, type: "investment", cryptoKind: "exchange", currency: "USD",
    openingBalanceCents: 0, includeInNetWorth, cryptoHoldings: [{ cryptoAssetId: "btc", quantity }] });
  const held = await make("Owned", true, "0.25");
  await make("Excluded", false, "1000");
  await store.ledger.setAccountArchived(held.id, true);
  const today = localToday();
  await expect(store.ledger.netWorth(today)).rejects.toThrow();
  const at = Date.now() - 1000;
  const quote = { asset_id: "btc", price_usd: "1000", source: "stub", status: "recent", last_updated: new Date(at - 5000).toISOString() };
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ prices: [quote] })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ prices: [{ ...quote, price_usd: null }] })));
  vi.stubGlobal("fetch", fetcher);
  await refreshLocalCryptoPrices(store.sql, "owner-token", at);
  expect(fetcher.mock.calls[0][0]).toMatch(/asset_ids%5B%5D=btc$/);
  expect(fetcher.mock.calls[0][1].body).toBeUndefined();
  expect(await store.ledger.netWorth(today)).toMatchObject({ netWorthMinor: 25000 });
  expect(cryptoPositionRows(await localCryptoValues(store.sql, today))).toHaveLength(1);
  expect(await refreshLocalCryptoPrices(store.sql, "owner-token", at + 100)).toBe(false);
  await refreshLocalCryptoPrices(store.sql, "owner-token", at + 60000);
  const stale = await localCryptoValues(store.sql, today, at + 31 * 60000);
  expect(stale[0]).toMatchObject({ status: "stale", value: "250.00" });
  expect(await localCryptoValues(store.sql, "2001-01-01")).toEqual([]);
  const reviewed = await store.ledger.cryptoHoldings(held.id);
  await store.ledger.setCryptoHoldings(held.id, [{ cryptoAssetId: "btc", quantity: "2" }], "user", reviewed);
  await expect(store.ledger.setCryptoHoldings(held.id, [], "user", reviewed)).rejects.toThrow();
  expect((await store.ledger.cryptoHoldings(held.id))[0].quantity).toBe("2");
});

it("consolidates account summary using dated rates and separates excluded cash from net worth", async () => {
  const { localAccountSummary } = await import("../src/services/fxLedger");
  const { store } = await newStore();
  await store.ledger.createAccount({ name: "Euro", type: "checking", currency: "EUR", openingBalanceCents: 10000 });
  await store.ledger.createAccount({ name: "Dollar", type: "cash", currency: "USD", openingBalanceCents: 2500, includeInNetWorth: false });
  const accounts = await store.ledger.accounts();
  const sheet = { base: "EUR", effective_on: "2026-11-02", rates: { EUR: "1", USD: "1.25" }, observed_on: { EUR:"2026-11-02", USD:"2026-11-02" }, rate_type: "daily_reference" as const, provider: "test", id:"test", published_at: null, fetched_at:"2026-11-02T16:00:00Z" };
  expect(await localAccountSummary(store.sql, accounts, [], "USD", "2026-11-02", sheet)).toMatchObject({ net:"125.00", liquid:"150.00", complete:true });
  expect(await localAccountSummary(store.sql, accounts, [], "USD", "2026-11-02", null)).toMatchObject({ net:null, liquid:"25.00", complete:false, unconverted:1 });
});
