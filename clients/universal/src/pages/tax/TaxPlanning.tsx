// Tax Planning (native): Forecast · Opportunities · Scenarios, as on the website. The what-if calculator and the
// scenario preview run on this device with packages/tax-knowledge (also offline); saved scenarios are compared
// on the server by the same engine.
import { useState } from "react";
import { interpolate, useI18n } from "../../i18n";
import { AssessmentStatus, formatDate, formatMoney, StatusBadge, TaxTabs, useTaxMessages } from "../../components/tax/common";
import { TaxLayout } from "../../components/tax/TaxLayout";
import { useTax } from "../../components/tax/useTax";
import { createTaxScenario, deleteTaxScenario } from "../../services/tax/api";
import { localRulePack, recompute, scenarioChanges } from "../../services/tax/engine";
import type { TaxSnapshot } from "../../services/tax/snapshot";

const TABS = ["forecast", "opportunities", "scenarios"] as const;
type Tab = (typeof TABS)[number];
const MONEY = /^\d{1,12}(?:\.\d{1,2})?$/;

function WhatIf({ snapshot }: { snapshot: TaxSnapshot }) {
  const { t, locale } = useTaxMessages();
  const engine = snapshot.engine;
  const [wages, setWages] = useState(engine.wages ?? "0");
  const [seNet, setSeNet] = useState(engine.se_net ?? "0");
  const base = recompute(engine);
  const currency = snapshot.assessment.currency ?? snapshot.currency;
  const money = (value: string | null | undefined) => formatMoney(locale, value, currency, t.common.unknown);
  if (!base) return <section className="bw-panel" id="tax-whatif"><h2>{t.app.whatIfTitle}</h2><p className="bw-caption">{t.app.whatIfUnavailable}</p></section>;
  const valid = MONEY.test(wages) && MONEY.test(seNet);
  const result = valid ? recompute(engine, { wages, seNet }) : null;
  const delta = result ? (Number(result.total_tax) - Number(base.total_tax)).toFixed(2) : null;
  const pack = localRulePack(engine);
  return (
    <section className="bw-panel" aria-labelledby="tax-whatif-title" id="tax-whatif">
      <h2 id="tax-whatif-title">{t.app.whatIfTitle}</h2>
      <p className="bw-caption">{t.app.whatIfHelp}</p>
      <div className="bw-tax-facts">
        <label className="bw-field bw-tax-fact"><span>{t.app.whatIfWages}</span><input id="tax-whatif-wages" inputMode="decimal" value={wages} onChange={(event) => setWages(event.target.value.trim())} aria-invalid={!MONEY.test(wages)} /></label>
        <label className="bw-field bw-tax-fact"><span>{t.app.whatIfSe}</span><input id="tax-whatif-se" inputMode="decimal" value={seNet} onChange={(event) => setSeNet(event.target.value.trim())} aria-invalid={!MONEY.test(seNet)} /></label>
      </div>
      <dl className="bw-tax-lines" id="tax-whatif-result">
        <div><dt>{t.app.whatIfResult}</dt><dd>{result ? money(result.total_tax) : t.errors.invalid}</dd></div>
        <div><dt>{t.app.whatIfDelta}</dt><dd>{delta === null ? "—" : `${Number(delta) > 0 ? "+" : ""}${money(delta)}`}</dd></div>
      </dl>
      <div className="bw-tax-actions"><button type="button" className="bw-button bw-button-outline" onClick={() => { setWages(engine.wages ?? "0"); setSeNet(engine.se_net ?? "0"); }}>{t.app.whatIfReset}</button></div>
      <p className="bw-caption">{interpolate(t.app.localEstimate, { pack: pack ? `${pack.id} ${pack.version}` : "" })} {t.app.notOfficial}</p>
    </section>
  );
}

function ForecastTab({ snapshot }: { snapshot: TaxSnapshot }) {
  const { t, locale } = useTaxMessages();
  const a = snapshot.assessment;
  const currency = a.currency ?? snapshot.currency;
  const money = (value: string | null | undefined) => formatMoney(locale, value, currency, t.common.unknown);
  const est = a.position?.estimated_payments;
  const next = est?.upcoming[0];
  return <>
    <AssessmentStatus snapshot={snapshot} />
    <dl className="bw-metrics">
      <div className="bw-metric"><dt>{t.planning.annual_tax}</dt><dd>{money(a.results?.total_tax)}</dd><small className="bw-caption">{a.results?.marginal_rate ? interpolate(t.planning.marginal, { rate: `${(Number(a.results.marginal_rate) * 100).toFixed(0)}%` }) : t.app.notOfficial}</small></div>
      <div className="bw-metric"><dt>{t.planning.taxable_income}</dt><dd>{money(a.results?.taxable_income)}</dd><small className="bw-caption">{a.results?.adjusted_gross_income ? interpolate(t.planning.agi, { amount: money(a.results.adjusted_gross_income) }) : ""}</small></div>
      <div className="bw-metric"><dt>{t.planning.next_installment}</dt><dd>{next ? formatDate(locale, next) : t.planning.no_installment}</dd><small className="bw-caption">{next && est?.per_installment ? money(est.per_installment) : ""}</small></div>
      <div className="bw-metric"><dt>{t.overview.reserve}</dt><dd>{money(a.position?.monthly_reserve)}</dd><small className="bw-caption">{t.overview.reserve_note}</small></div>
    </dl>
    <section className="bw-panel" aria-labelledby="tax-how-title" id="tax-how">
      <h2 id="tax-how-title">{t.planning.how_calculated}</h2>
      <h3>{t.planning.inputs}</h3>
      <ul className="bw-tax-list">{Object.entries(a.inputs).map(([name, input]) => (
        <li key={name}><strong>{input.label}</strong> {name === "filing_status" ? (snapshot.profile.facts.find((fact) => fact.key === "filing.status")?.value_label ?? input.value ?? t.common.unknown) : money(input.value)}
          <StatusBadge status={input.status} label={input.status_label} />{input.source_label && <span className="bw-caption">{input.source_label}</span>}
          {input.year_to_date && <span className="bw-caption">{interpolate(t.planning.annualized, { ytd: money(input.year_to_date) })}</span>}</li>
      ))}</ul>
      <h3>{t.planning.steps}</h3>
      {a.steps.length === 0 ? <p className="bw-caption">{t.planning.no_steps}</p> : (
        <div className="bw-table-scroll"><table className="bw-table" id="tax-steps"><tbody>{a.steps.map((step) => (
          <tr key={step.code}><th scope="row">{step.label}</th><td className="is-number">{money(step.amount)}</td><td>{step.source_url && <a className="bw-tax-link" href={step.source_url} target="_blank" rel="noopener noreferrer">{t.common.official_source}</a>}</td></tr>
        ))}</tbody></table></div>
      )}
      {a.assumptions.length > 0 && <><h3>{t.planning.assumptions}</h3><ul>{a.assumptions.map((item) => <li key={item.code}>{item.label}</li>)}</ul></>}
      {a.not_calculated.length > 0 && <><h3>{t.planning.not_calculated}</h3><p className="bw-caption">{a.not_calculated.map((item) => item.label).join(" · ")}</p></>}
      {a.sources.length > 0 && <><h3>{t.planning.sources}</h3><ul>{a.sources.map((source) => <li key={source.url}><a className="bw-tax-link" href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a>{source.retrieved_on && <span className="bw-caption"> · {interpolate(t.planning.retrieved, { date: source.retrieved_on })}</span>}</li>)}</ul></>}
    </section>
    <WhatIf key={snapshot.revision} snapshot={snapshot} />
  </>;
}

function OpportunitiesTab({ snapshot }: { snapshot: TaxSnapshot }) {
  const { t } = useTaxMessages();
  return (
    <section className="bw-panel" aria-labelledby="tax-opportunities-title" id="tax-opportunities">
      <h2 id="tax-opportunities-title">{t.planning.opportunities_title}</h2>
      <p className="bw-caption">{t.planning.opportunities_help}</p>
      {snapshot.opportunities.length === 0 ? <p className="bw-caption">{t.planning.no_opportunities}</p> : (
        <ul className="bw-tax-list bw-tax-opportunities">{snapshot.opportunities.map((row) => (
          <li key={row.code} data-code={row.code}><div><strong>{row.title}</strong> <span className="bw-tag">{row.kind_label}</span><p className="bw-caption">{row.body}{row.reasons?.length ? ` (${row.reasons.join(", ")})` : ""}</p>
            {row.source_url && <a className="bw-tax-link" href={row.source_url} target="_blank" rel="noopener noreferrer">{t.common.official_source}</a>}</div></li>
        ))}</ul>
      )}
    </section>
  );
}

function ScenariosTab({ snapshot, tax }: { snapshot: TaxSnapshot; tax: ReturnType<typeof useTax> }) {
  const { t, locale } = useTaxMessages();
  const currency = snapshot.assessment.currency ?? snapshot.currency;
  const money = (value: string | null | undefined) => formatMoney(locale, value, currency, t.common.unknown);
  const [type, setType] = useState(snapshot.scenario_types[0]?.value ?? "");
  const [amount, setAmount] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const base = recompute(snapshot.engine);
  const changes = MONEY.test(amount) ? scenarioChanges(snapshot, type, amount) : null;
  const preview = base && changes ? recompute(snapshot.engine, changes) : null;
  const previewDelta = base && preview ? (Number(preview.total_tax) - Number(base.total_tax)).toFixed(2) : null;
  const add = async () => {
    if (!MONEY.test(amount) || Number(amount) <= 0) return tax.setNotice("invalid");
    setBusy(true);
    const saved = await tax.write((token, context, revision) => createTaxScenario(token, context, revision, type, amount, name.trim()));
    setBusy(false);
    if (saved) { setAmount(""); setName(""); }
  };
  return (
    <section className="bw-panel" aria-labelledby="tax-scenarios-title" id="tax-scenarios">
      <h2 id="tax-scenarios-title">{t.scenarios.title}</h2>
      <p className="bw-caption">{t.scenarios.help}</p>
      {snapshot.scenarios.length === 0 ? <p className="bw-caption">{t.scenarios.none}</p> : (
        <div className="bw-table-scroll"><table className="bw-table">
          <thead><tr><th scope="col">{t.scenarios.scenario}</th><th scope="col" className="is-number">{t.scenarios.cash}</th><th scope="col" className="is-number">{t.scenarios.tax_change}</th><th scope="col" className="is-number">{t.scenarios.after_tax}</th><th scope="col">{t.scenarios.notes}</th><th scope="col"><span className="bw-sr-only">{t.common.remove}</span></th></tr></thead>
          <tbody>{snapshot.scenarios.map((row) => (
            <tr key={row.id} data-scenario={row.id}>
              <td>{row.name ? `${row.name} · ` : ""}{row.type_label} ({money(row.amount)}) <StatusBadge status={row.status === "not_calculated" ? "unsupported" : row.status} label={row.status_label} /></td>
              <td className="is-number">{money(row.cash_effect)}</td>
              <td className="is-number">{row.tax_delta ? money(row.tax_delta) : "—"}</td>
              <td className="is-number">{row.after_tax_effect ? money(row.after_tax_effect) : "—"}</td>
              <td className="bw-caption">{row.assumptions.map((item) => item.label).join(" ")}</td>
              <td><button type="button" className="bw-button bw-button-outline bw-button-small" disabled={!tax.online} onClick={() => void tax.write((token, context, revision) => deleteTaxScenario(token, context, revision, row.id))}>{t.common.remove}</button></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      <form className="bw-tax-facts" onSubmit={(event) => { event.preventDefault(); void add(); }}>
        <label className="bw-field bw-tax-fact"><span>{t.scenarios.type}</span>
          <select id="tax-scenario-type" value={type} onChange={(event) => setType(event.target.value)}>{snapshot.scenario_types.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
        <label className="bw-field bw-tax-fact"><span>{t.scenarios.amount}</span><input id="tax-scenario-amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value.trim())} /></label>
        <label className="bw-field bw-tax-fact"><span>{t.scenarios.name}</span><input id="tax-scenario-name" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} /></label>
        <div className="bw-tax-actions"><button type="submit" className="bw-button bw-button-outline" disabled={!tax.online || busy}>{t.scenarios.add}</button></div>
      </form>
      {previewDelta !== null && <p className="bw-caption" id="tax-scenario-preview">{interpolate(t.app.scenarioPreview, { delta: `${Number(previewDelta) > 0 ? "+" : ""}${money(previewDelta)}` })} · {t.app.notOfficial}</p>}
      {!tax.online && <p className="bw-caption">{t.app.writesOffline}</p>}
      <p className="bw-caption">{snapshot.labels.scenarios_disclaimer}</p>
    </section>
  );
}

export function TaxPlanning() {
  const tax = useTax();
  const { t } = useTaxMessages();
  const { m } = useI18n();
  const [tab, setTab] = useState<Tab>("forecast");
  return (
    <TaxLayout module="tax_planning" tax={tax} tabs={<TaxTabs label={m.modules.names.tax_planning} tabs={TABS} names={t.tabs.tax_planning} active={tab} onChange={setTab} />}>
      {(snapshot) => tab === "forecast" ? <ForecastTab snapshot={snapshot} /> : tab === "opportunities" ? <OpportunitiesTab snapshot={snapshot} /> : <ScenariosTab snapshot={snapshot} tax={tax} />}
    </TaxLayout>
  );
}
