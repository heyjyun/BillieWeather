import { CRYPTO_ASSETS, findCryptoAsset, searchCryptoAssets } from "../src/cryptoAssets";

describe("Cryptocurrency asset registry (accounts-redesign §13.2)", () => {
  it("finds a known asset by its stable id, not its symbol", () => {
    expect(findCryptoAsset("btc")?.symbol).toBe("BTC");
    expect(findCryptoAsset("BTC")).toBeUndefined();
  });

  it("searches by symbol or name, case-insensitively", () => {
    expect(searchCryptoAssets("eth").map((a) => a.id)).toContain("eth");
    expect(searchCryptoAssets("Bitcoin").map((a) => a.id)).toContain("btc");
  });

  it("marks stablecoins distinctly rather than assuming every asset floats", () => {
    expect(findCryptoAsset("usdt")?.is_stablecoin).toBe(true);
    expect(findCryptoAsset("btc")?.is_stablecoin).toBe(false);
  });

  it("every seeded asset has a stable, unique id", () => {
    const ids = CRYPTO_ASSETS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("an empty query returns a bounded page instead of nothing", () => {
    expect(searchCryptoAssets("", 5)).toHaveLength(5);
  });
});
