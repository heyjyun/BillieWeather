// Cryptocurrency asset registry (docs/architecture/accounts-redesign.md §crypto). Mirrors
// app/services/finance/market_data/domain.rb. `id` is the stable key everywhere (holdings,
// provider lookups) — `symbol` is shown to people but is never unique globally (spec §13.2).
import data from "../schema/crypto-assets.json";

export interface CryptoAsset {
  id: string;
  symbol: string;
  name: string;
  network: string | null;
  contract_address: string | null;
  is_stablecoin: boolean;
  provider_ids: Record<string, string | null>;
}

export const CRYPTO_ASSETS: CryptoAsset[] = data.assets as CryptoAsset[];
const BY_ID: Record<string, CryptoAsset> = Object.fromEntries(CRYPTO_ASSETS.map((asset) => [asset.id, asset]));

export function findCryptoAsset(id: string): CryptoAsset | undefined {
  return BY_ID[id];
}

export function searchCryptoAssets(query: string, limit = 20): CryptoAsset[] {
  const q = query.trim().toLowerCase();
  if (!q) return CRYPTO_ASSETS.slice(0, limit);
  return CRYPTO_ASSETS.filter(
    (asset) => asset.symbol.toLowerCase().includes(q) || asset.name.toLowerCase().includes(q)
  ).slice(0, limit);
}
