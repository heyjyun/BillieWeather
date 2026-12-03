import { useEffect, useState } from "react";
import { convertFx, localToday } from "@billie/finance-core";
import { CryptoHoldings, type CryptoHoldingDraft } from "../accounts/CryptoHoldings";
import type { CryptoHoldingRow } from "../services/ledger";
import { pageCopy } from "../accounts/pageMessages";
import { findCryptoAsset } from "../../../../packages/finance-core/src/cryptoAssets";
import { useAccount } from "../hooks/useAccount";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import { marketValuationMessages } from "../i18n/marketValuation";
import { FxCache } from "../services/fxCache";
import { localCryptoValues, refreshLocalCryptoPrices, type LocalHoldingValue } from "../services/localCryptoPortfolio";

export function LocalCryptoPortfolio({ editable }: { editable: boolean }) {
  const { store, accounts, currency, refresh, ownerKey } = useFinance();
  const { account, offline, getToken } = useAccount();
  const { m, locale } = useI18n();
  const [data, setData] = useState<{ store: typeof store; currency: string; rows: LocalHoldingValue[] }>();
  const today = localToday();
  const token = account?.ownerId && ownerKey === "id:" + account.ownerId && !offline ? getToken() : null;
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState<number | null>(null);
  const [original, setOriginal] = useState<CryptoHoldingRow[]>([]);
  const [draft, setDraft] = useState<(CryptoHoldingDraft & { costBasis?: string | null })[]>([]);
  const [problem, setProblem] = useState(false);
  const [saving, setSaving] = useState(false);
  const c = pageCopy(locale).crypto;
  useEffect(() => {
    if (!store?.sql || !accounts.some(a => a.cryptoKind)) return;
    let live = true;
    async function read() {
      const base = currency || "USD";
      const show = async () => {
        const values = await localCryptoValues(store.sql, today);
        const sheet = base === "USD" || !values.length ? null : await new FxCache(store.sql).asOf(today);
        const rows = values.map(row => ({ ...row, currency: base, value: convertFx(row.value, "USD", base, today, sheet).converted_amount }));
        if (live) setData({ store, currency: base, rows });
      };
      await show();
      if (live && token && await refreshLocalCryptoPrices(store.sql, token)) {
        await show();
        if (live) await refresh();
      }
    }
    void read().catch(() => undefined);
    return () => { live = false; };
  }, [accounts, currency, store, today, token, revision, refresh]);
  const cryptoAccounts = accounts.filter(a => a.cryptoKind);
  if (!cryptoAccounts.length || data?.store !== store || (!editable && !data.rows.length)) return null;
  async function edit(accountId: number) {
    const rows = await store.ledger.cryptoHoldings(accountId);
    setOriginal(rows); setDraft(rows); setEditing(accountId); setProblem(false);
  }
  async function save() {
    if (!editing || saving) return;
    setSaving(true);
    try {
      await store.ledger.setCryptoHoldings(editing, draft, "user", original);
      setEditing(null); setRevision(n => n + 1); await refresh();
    } catch { setProblem(true); }
    finally { setSaving(false); }
  }
  const copy = marketValuationMessages[locale];
  return <section className="bw-panel bw-section-gap">
    <h2>{c.holdings}</h2>
    <button className="bw-link-button" type="button" onClick={() => setRevision(n => n + 1)}>{copy.value} · ↻</button>
    {editable && cryptoAccounts.map(account => <button type="button" className="bw-link-button" key={account.id} onClick={() => void edit(account.id)}>{m.ledger.common.edit} · {account.name}</button>)}
    {editable && editing !== null && <form onSubmit={event => { event.preventDefault(); void save(); }}>
      <CryptoHoldings legend={c.holdings} holdings={draft} onChange={setDraft} quantityLabel={c.quantity} addLabel={pageCopy(locale).quick.addAsset} assetPlaceholder={c.assetPh} help={c.holdingsHelp} removeLabel={m.ledger.common.delete} />
      {draft.map((holding, index) => <label key={index}>{c.costBasis} · {holding.cryptoAssetId}<input inputMode="decimal" value={holding.costBasis ?? ""} onChange={event => setDraft(rows => rows.map((row, i) => i === index ? { ...row, costBasis: event.target.value || null } : row))} /></label>)}
      {problem && <p role="alert">{m.ledger.errors.unknown}</p>}
      <button type="submit" disabled={saving}>{m.ledger.common.save}</button><button type="button" onClick={() => setEditing(null)}>{m.ledger.common.cancel}</button>
    </form>}
    <ul>{data.rows.map(row => <li key={row.accountId + ":" + row.assetId}>
      {row.accountName} · {row.quantity} {findCryptoAsset(row.assetId)?.symbol ?? row.assetId} · {row.value === null ? copy.unavailable : row.value + " " + data.currency}
      {" · "}{copy.status[row.status]}{row.lastUpdated && " · " + copy.asOf.replace("{time}", row.lastUpdated)}
    </li>)}</ul>
  </section>;
}
