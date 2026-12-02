// Editing Tax Profile facts, as on the website (_fact_field.html.erb): an input by fact type, its status and
// source, "I don't know", and conflicts to resolve. Saving a change to a consequential fact (facts.json
// "consequential": residency, filing status, income sources...) first asks for confirmation; the server
// refuses it without that confirmation too.
import { useState } from "react";
import { interpolate } from "../../i18n";
import { saveTaxFacts, TaxApiError } from "../../services/tax/api";
import type { TaxFact } from "../../services/tax/snapshot";
import { StatusBadge, useTaxMessages } from "./common";
import type { TaxState } from "./useTax";

const asInput = (value: TaxFact["value"]) => value === null || value === undefined ? "" : String(value);

function FactInput({ fact, value, disabled, onChange, choose }: { fact: TaxFact; value: string; disabled: boolean; onChange: (value: string) => void; choose: string }) {
  const id = `tax-fact-${fact.key.replace(/\./g, "_")}`;
  if (fact.options) {
    return <select id={id} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="">{choose}</option>
      {fact.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>;
  }
  if (fact.type === "integer") return <input id={id} type="number" min={0} max={99999} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />;
  if (fact.type === "money") return <input id={id} inputMode="decimal" placeholder="0.00" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />;
  return <input id={id} maxLength={120} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />;
}

export function FactForm({ tax, facts, reasons, submitLabel }: { tax: TaxState; facts: TaxFact[]; reasons?: Record<string, string>; submitLabel: string }) {
  const { t } = useTaxMessages();
  const initial = () => Object.fromEntries(facts.map((fact) => [fact.key, asInput(fact.value)]));
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [unknown, setUnknown] = useState<Record<string, boolean>>(() => Object.fromEntries(facts.map((fact) => [fact.key, fact.answered && fact.status === "unknown"])));
  const [pending, setPending] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const disabled = !tax.online || busy;

  const changes = () => {
    const changed: Record<string, string> = {};
    const unknownKeys: string[] = [];
    for (const fact of facts) {
      const isUnknown = unknown[fact.key];
      if (isUnknown && !(fact.answered && fact.status === "unknown")) unknownKeys.push(fact.key);
      else if (!isUnknown && values[fact.key].trim() !== "" && (values[fact.key] !== asInput(fact.value) || fact.status === "contradicted")) changed[fact.key] = values[fact.key].trim();
    }
    return { changed, unknownKeys };
  };

  const save = async (confirmed: boolean) => {
    const { changed, unknownKeys } = changes();
    if (Object.keys(changed).length === 0 && unknownKeys.length === 0) return;
    const consequential = facts.filter((fact) => fact.consequential && (fact.key in changed || (unknownKeys.includes(fact.key) && fact.value !== null))).map((fact) => fact.key);
    if (!confirmed && consequential.length > 0) {
      setPending(consequential);
      return;
    }
    setBusy(true);
    try {
      await tax.write((token, context, revision) => saveTaxFacts(token, context, revision, changed, unknownKeys, confirmed));
    } catch (reason) {
      // The server asks for confirmation of facts this form did not know were consequential.
      if (reason instanceof TaxApiError && reason.code === "confirmation_required") setPending(reason.keys.length ? reason.keys : consequential);
    } finally {
      setBusy(false);
    }
    if (confirmed) setPending(null);
  };

  const labelOf = (key: string) => facts.find((fact) => fact.key === key)?.label ?? key;
  return (
    <form className="bw-tax-facts-form" onSubmit={(event) => { event.preventDefault(); void save(false); }}>
      <div className="bw-tax-facts">
        {facts.map((fact) => (
          <div className="bw-field bw-tax-fact" key={fact.key} data-fact={fact.key}>
            <label htmlFor={`tax-fact-${fact.key.replace(/\./g, "_")}`}>{fact.label}{fact.consequential && <span className="bw-sr-only"> ({t.proposals.consequential})</span>}</label>
            <FactInput fact={fact} value={values[fact.key]} disabled={disabled || unknown[fact.key]} choose={t.common.choose} onChange={(value) => setValues({ ...values, [fact.key]: value })} />
            <small className="bw-tax-fact-meta">
              {fact.answered && <StatusBadge status={fact.status} label={fact.status_label} />}
              {fact.source_label && <span>{fact.source_label}</span>}
              {reasons?.[fact.key] && <span>{reasons[fact.key]}</span>}
              <label className="bw-tax-include"><input type="checkbox" checked={unknown[fact.key]} disabled={disabled} onChange={(event) => setUnknown({ ...unknown, [fact.key]: event.target.checked })} /><span>{t.common.dont_know}</span></label>
            </small>
            {fact.conflicts.map((conflict, index) => <small key={index} className="bw-tax-review">{interpolate(t.profile.conflict, { value: conflict.value_label ?? "", source: conflict.source_label ?? "" })}</small>)}
          </div>
        ))}
      </div>
      {pending && (
        <div className="bw-tax-confirm" role="alertdialog" aria-labelledby="tax-confirm-title" id="tax-confirm">
          <h3 id="tax-confirm-title">{t.app.confirmTitle}</h3>
          <p>{interpolate(t.app.confirmBody, { facts: pending.map(labelOf).join(", ") })}</p>
          <div className="bw-tax-actions">
            <button type="button" className="bw-button" disabled={disabled} onClick={() => void save(true)}>{t.app.confirmYes}</button>
            <button type="button" className="bw-button bw-button-outline" onClick={() => setPending(null)}>{t.app.cancel}</button>
          </div>
        </div>
      )}
      <div className="bw-tax-actions"><button type="submit" className="bw-button bw-button-outline" disabled={disabled}>{submitLabel}</button></div>
      {!tax.online && <p className="bw-caption">{t.app.writesOffline}</p>}
    </form>
  );
}
