import { useState } from "react";
import { valuationCurrencies } from "@billie/finance-core";
import { useFx } from "../hooks/useFx";
import { updateAccount } from "../services/account";
import type { FxPreferences } from "../services/webSync";

import { useI18n } from "../i18n";
import translations from "../i18n/fx.json";

export function CurrencySection() {
  const {locale} = useI18n();
  const copy = translations[locale];
  const {state, token, refresh} = useFx();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  async function save(change: Partial<FxPreferences>) {
    if (!token) return;
    setBusy(true);
    try {
      await updateAccount(token, {fx:change});
      setError(false);
      refresh();
    } catch { setError(true); }
    finally { setBusy(false); }
  }
  return <section className="bw-panel" id="settings-currency"><h2>{copy.heading}</h2>
    {state && <>
      <label>{copy.base} <select disabled={!token || busy} value={state.preferences.base_currency} onChange={e => void save({base_currency:e.target.value})}>
        {valuationCurrencies.map(code => <option key={code}>{code}</option>)}</select></label>
      {(["fx_auto_refresh","fx_show_original","fx_show_change"] as const).map(key =>
        <label className="bw-check" key={key}><input type="checkbox" disabled={!token || busy} checked={state.preferences[key]} onChange={e => void save({[key]:e.target.checked})}/>{copy[key]}</label>)}
      <p className="bw-caption">{state.offline && copy.offline + " · "}{state.sheet ? state.sheet.provider + " · " + copy.effective + " " + state.sheet.effective_on : copy.unavailable}</p>
      {state.lastSuccess && <p className="bw-caption">{copy.synced} {state.lastSuccess}</p>}
    </>}
    <button className="bw-link-button" onClick={refresh}>{copy.refresh}</button>
    {error && <p role="status">{copy.save_error}</p>}
  </section>;
}
