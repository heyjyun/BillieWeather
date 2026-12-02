// Crypto holdings (accounts-redesign spec §13): repeatable asset + quantity rows on a crypto account.
// Quantity/cost basis are decimal strings, never floats (ledger.ts/setCryptoHoldings validates them).
// Mirrors the website's `_form.html.erb` crypto-holdings fieldset, as repeatable rows instead of a
// fixed three.
import { CRYPTO_ASSETS } from "../../../../packages/finance-core/src/cryptoAssets";

export interface CryptoHoldingDraft { cryptoAssetId: string; quantity: string }

export function CryptoHoldings({ legend, holdings, onChange, quantityLabel, addLabel, assetPlaceholder, help, removeLabel }: {
  legend: string; holdings: readonly CryptoHoldingDraft[]; onChange(holdings: CryptoHoldingDraft[]): void;
  quantityLabel: string; addLabel: string; assetPlaceholder: string; help: string; removeLabel: string;
}) {
  const update = (index: number, patch: Partial<CryptoHoldingDraft>) => onChange(holdings.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const remove = (index: number) => onChange(holdings.filter((_, i) => i !== index));
  return (
    <fieldset className="qa-field qa-crypto-holdings">
      <legend>{legend}</legend>
      {holdings.map((holding, index) => (
        <div className="qa-crypto-row" key={index}>
          <select className="qa-input qa-select" value={holding.cryptoAssetId} onChange={(event) => update(index, { cryptoAssetId: event.target.value })}>
            <option value="" disabled>{assetPlaceholder}</option>
            {CRYPTO_ASSETS.map((asset) => <option key={asset.id} value={asset.id}>{asset.symbol} · {asset.name}</option>)}
          </select>
          <input className="qa-input" value={holding.quantity} inputMode="decimal" placeholder={quantityLabel} autoComplete="off" onChange={(event) => update(index, { quantity: event.target.value })} />
          <button type="button" className="qa-link" onClick={() => remove(index)} aria-label={removeLabel}>×</button>
        </div>
      ))}
      <button type="button" className="bw-button bw-button-outline bw-button-small" onClick={() => onChange([...holdings, { cryptoAssetId: "", quantity: "" }])}>{addLabel}</button>
      <small>{help}</small>
    </fieldset>
  );
}
