import { AsyncButton, InlineFeedback, StatusIndicator, useInteractionCopy, useOperation } from "../components/Interaction";
import { useState } from "react";
import { valuationCurrencies } from "@billie/finance-core";
import { useFx } from "../hooks/useFx";
import { updateAccount } from "../services/account";
import type { FxPreferences } from "../services/webSync";

import { useI18n } from "../i18n";
import translations from "../i18n/fx.json";

export function CurrencySection() {
  const feedback = useInteractionCopy();
  const {locale} = useI18n();
  const copy = translations[locale];
  const {state, token, refresh, refreshing} = useFx();
  const [error, setError] = useState(false);
  const op = useOperation();
  const busy = op.active !== null;
  async function save(change: Partial<FxPreferences>) {
    if (!token) return;
    if (!op.begin("save")) return;
    try {
      await updateAccount(token, {fx:change});
      setError(false);
      refresh();
    } catch { setError(true); }
    finally { op.end(); }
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
    <AsyncButton type="button" className="bw-link-button" pending={refreshing} loadingLabel={feedback.fx} onClick={refresh}>{copy.refresh}</AsyncButton>
    {busy && <StatusIndicator>{feedback.save}</StatusIndicator>}
    {error && <InlineFeedback tone="error">{copy.save_error}</InlineFeedback>}
  </section>;
}
