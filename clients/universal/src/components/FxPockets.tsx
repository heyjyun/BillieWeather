import { useEffect, useState, type FormEvent } from "react";
import { localToday, valuationCurrencies } from "@billie/finance-core";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import copy from "../i18n/fx.json";
import { currencyPockets, recordPocket, type LocalPocket } from "../services/fxLedger";
import type { Account } from "../services/ledger";

export function FxPockets({account, onSaved}: {account: Account; onSaved: () => void}) {
  const {store} = useFinance();
  const {locale, m} = useI18n();
  const labels = copy[locale];
  const [currency, setCurrency] = useState(account.currency === "USD" ? "EUR" : "USD");
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState(localToday());
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState(false);
  const [rows, setRows] = useState<LocalPocket[]>([]);
  useEffect(() => {
    let active = true;
    void currencyPockets(store.sql, localToday()).then(all => { if (active) setRows(all.filter(p => p.account_id === account.id)); });
    return () => { active = false; };
  }, [store, account.id, revision]);
  async function save(event: FormEvent) {
    event.preventDefault();
    try {
      await recordPocket(store.sql, account.id, currency, amount, day);
      setAmount(""); setRevision(n => n + 1); setError(false); onSaved();
    } catch { setError(true); }
  }
  return <details className="bw-panel"><summary>{labels.pocket}</summary>
    {rows.map(row => <p key={row.currency}>{row.currency} {row.amount} · {row.observed_on}</p>)}
    <form onSubmit={save}>
      <label>{labels.pocket}<select value={currency} onChange={e => setCurrency(e.target.value)}>
        {valuationCurrencies.filter(c => c !== account.currency).map(c => <option key={c}>{c}</option>)}</select></label>
      <label>{labels.balances}<input required value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal"/></label>
      <label>{m.ledger.accounts.openingOn}<input type="date" required max={localToday()} value={day} onChange={e => setDay(e.target.value)}/></label>
      <button type="submit">{m.ledger.common.save}</button>
      {error && <p role="status">{labels.save_error}</p>}
    </form>
  </details>;
}
