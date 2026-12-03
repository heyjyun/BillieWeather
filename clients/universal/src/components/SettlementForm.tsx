import { useState } from "react";
import { multiCurrencyCopy } from "../i18n/multiCurrency";
import type { ManualSettlement } from "../services/localSettlements";

export function SettlementForm({ locale, currency, day, partners, bankRows, disabled, onSubmit }: {
  locale: string; currency: string; day: string; partners: { id: number; description: string; day: string }[];
  bankRows?: { id: number; description: string; day: string; currency: string; amount: string; revision: string }[]; disabled: boolean; onSubmit: (value: ManualSettlement) => void;
}) {
  const c = multiCurrencyCopy(locale).review;
  const [mode, setMode] = useState("full");
  const [selected, setSelected] = useState<number[]>([]);
  return <form onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const get = (key: string) => String(data.get(key) ?? "").trim();
    const source = bankRows?.find(row => String(row.id) === get("source"));
    onSubmit({
      statementRow: source?.id, sourceRevision: source?.revision, amount: get("amount"), currency: get("currency").toUpperCase(), on: get("on"), rate: get("rate"), fee: get("fee"),
      originalPortion: mode === "partial" ? get("portion") : undefined,
      parts: mode === "group" ? selected.map(id => ({ id, amount: get("part-" + id) })) : undefined
    });
  }}>
    <fieldset disabled={disabled}><legend>{c.manual}</legend>
      <label>{c.manual} <select value={mode} onChange={event => setMode(event.target.value)}>
        <option value="full">{c.full}</option><option value="partial">{c.partial}</option>
        {partners.length > 0 && <option value="group">{c.group}</option>}
      </select></label>
      {bankRows && bankRows.length > 0 && <label>{c.evidence} <select name="source" defaultValue=""><option value="">—</option>
        {bankRows.map(row => <option key={row.id} value={row.id}>{row.day} · {row.description} · {row.amount} {row.currency}</option>)}</select></label>}
      <label>{c.amount} <input name="amount" required inputMode="decimal" /></label>
      <label>{c.currency} <input name="currency" required maxLength={3} defaultValue={currency} /></label>
      <label>{c.on} <input name="on" type="date" required defaultValue={day} /></label>
      {mode === "partial" && <label>{c.portion} <input name="portion" required inputMode="decimal" /></label>}
      {mode === "group" ? <fieldset><legend>{c.partners}</legend>{partners.map(partner => <div key={partner.id}>
        <label><input type="checkbox" checked={selected.includes(partner.id)} onChange={event =>
          setSelected(event.target.checked ? [...selected, partner.id] : selected.filter(id => id !== partner.id))} />
          {partner.day} · {partner.description}</label>
        {selected.includes(partner.id) && <label>{c.amount} <input name={"part-" + partner.id} required inputMode="decimal" /></label>}
      </div>)}</fieldset> : <>
        <label>{c.rate} <input name="rate" inputMode="decimal" /></label>
        <label>{c.fee} <input name="fee" inputMode="decimal" /></label>
      </>}
      <button type="submit" disabled={mode === "group" && selected.length === 0}>{c.manual}</button>
    </fieldset>
  </form>;
}
