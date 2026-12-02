// Tax Overview (native): Overview · Obligations · Payments, as on the website (/app/tax/overview).
import { useState } from "react";
import { interpolate, useI18n } from "../../i18n";
import { AssessmentStatus, formatDate, formatMoney, StatusBadge, TaxTabs, useTaxMessages } from "../../components/tax/common";
import { FactForm } from "../../components/tax/FactForm";
import { TaxLayout } from "../../components/tax/TaxLayout";
import { useTax } from "../../components/tax/useTax";
import type { TaxSnapshot } from "../../services/tax/snapshot";

const TABS = ["overview", "obligations", "payments"] as const;
type Tab = (typeof TABS)[number];

export type TaxPageTarget = "taxOverview" | "taxProfile" | "taxPlanning" | "taxPreparation";

function OverviewTab({ snapshot, tax, open }: { snapshot: TaxSnapshot; tax: ReturnType<typeof useTax>; open?: (page: TaxPageTarget) => void }) {
  const { t, locale } = useTaxMessages();
  const a = snapshot.assessment;
  const currency = a.currency ?? snapshot.currency;
  const money = (value: string | null | undefined) => formatMoney(locale, value, currency, t.common.unknown);
  const position = a.position;
  const paid = position ? (Number(position.paid) + Number(position.withholding)).toFixed(2) : null;
  const questions = snapshot.questions.map((question) => snapshot.profile.facts.find((fact) => fact.key === question.key)).filter((fact): fact is NonNullable<typeof fact> => !!fact);
  const reasons = Object.fromEntries(snapshot.questions.map((question) => [question.key, question.reason_label]));
  const fact = (key: string) => snapshot.profile.facts.find((row) => row.key === key);
  return <>
    {questions.length > 0 && (
      <section className="bw-panel" aria-labelledby="tax-questions-title" id="tax-questions">
        <h2 id="tax-questions-title">{t.questions.title}</h2>
        <FactForm key={snapshot.revision} tax={tax} facts={questions} reasons={reasons} submitLabel={t.questions.save} />
      </section>
    )}
    <AssessmentStatus snapshot={snapshot} />
    <dl className="bw-metrics" id="tax-metrics">
      <div className="bw-metric"><dt>{t.overview.estimated_liability}</dt><dd>{money(a.results?.total_tax)}</dd><small className="bw-caption">{a.results?.total_tax ? t.app.notOfficial : ""} {a.rule_pack ? t.overview.federal_note : ""}</small></div>
      <div className="bw-metric"><dt>{t.overview.paid}</dt><dd>{money(paid)}</dd><small className="bw-caption">{t.overview.paid_note}</small></div>
      <div className="bw-metric"><dt>{t.overview.remaining}</dt><dd>{money(position?.remaining)}</dd><small className="bw-caption">{t.overview.remaining_note}</small></div>
      <div className="bw-metric"><dt>{t.overview.reserve}</dt><dd>{money(position?.monthly_reserve)}</dd><small className="bw-caption">{t.overview.reserve_note}</small></div>
    </dl>
    <div className="bw-tax-grid">
      <section className="bw-panel" aria-labelledby="tax-profile-summary">
        <h2 id="tax-profile-summary">{t.overview.profile_summary}</h2>
        {snapshot.profile.classifications.length > 0
          ? <p className="bw-tax-actions">{snapshot.profile.classifications.map((label) => <span key={label.code} className="bw-tag">{label.label}</span>)}</p>
          : <p className="bw-caption">{t.overview.no_profile}</p>}
        <dl className="bw-tax-lines">
          {["residency.country", "filing.status"].map((key) => fact(key) && <div key={key}><dt>{fact(key)!.label}</dt><dd>{fact(key)!.value_label ?? t.common.unknown}</dd></div>)}
        </dl>
        {open && <button type="button" className="bw-link-button" onClick={() => open("taxProfile")}>{t.common.edit}</button>}
      </section>
      <section className="bw-panel" aria-labelledby="tax-readiness-title" id="tax-readiness">
        <h2 id="tax-readiness-title">{t.readiness.title} <span className="bw-tag">{interpolate(t.readiness.score, { score: snapshot.readiness.score })}</span></h2>
        <ul className="bw-tax-list">{snapshot.readiness.items.filter((item) => item.status !== "not_applicable").map((item) => <li key={item.code}><StatusBadge status={item.status} label={item.status_label} /> {item.label}</li>)}</ul>
      </section>
    </div>
    {open && (
      <section className="bw-panel" aria-labelledby="tax-next-title">
        <h2 id="tax-next-title">{t.overview.next_steps}</h2>
        <div className="bw-tax-actions">
          <button type="button" className="bw-button bw-button-outline" onClick={() => open("taxPlanning")}>{t.overview.links.planning}</button>
          <button type="button" className="bw-button bw-button-outline" onClick={() => open("taxPreparation")}>{t.overview.links.preparation}</button>
        </div>
      </section>
    )}
  </>;
}

function ObligationsTab({ snapshot }: { snapshot: TaxSnapshot }) {
  const { t, locale } = useTaxMessages();
  const currency = snapshot.assessment.currency ?? snapshot.currency;
  const est = snapshot.obligations.estimated;
  const threshold = est ? formatMoney(locale, est.threshold, currency, est.threshold) : "";
  return (
    <section className="bw-panel" aria-labelledby="tax-obligations-title" id="tax-obligations">
      <h2 id="tax-obligations-title">{t.obligations.title}</h2>
      {est ? <>
        <p className="bw-caption">{interpolate(est.required ? t.obligations.estimated_required : t.obligations.estimated_not_required, { threshold })}</p>
        <div className="bw-table-scroll"><table className="bw-table">
          <thead><tr><th scope="col">{t.obligations.due}</th><th scope="col">{t.obligations.what}</th><th scope="col" className="is-number">{t.obligations.amount}</th></tr></thead>
          <tbody>{est.due_dates.map((date, index) => {
            const upcoming = est.upcoming.includes(date);
            return <tr key={date} className={upcoming ? undefined : "is-past"}><td>{formatDate(locale, date)}</td><td>{interpolate(t.obligations.installment, { number: index + 1 })}</td>
              <td className="is-number">{upcoming ? formatMoney(locale, est.per_installment, currency, t.common.unknown) : "—"}</td></tr>;
          })}</tbody>
        </table></div>
        <p className="bw-caption">{t.obligations.safe_harbor[est.safe_harbor_basis as keyof typeof t.obligations.safe_harbor]} {est.source_url && <a className="bw-tax-link" href={est.source_url} target="_blank" rel="noopener noreferrer">{t.common.official_source}</a>}</p>
      </> : <p className="bw-caption">{t.obligations.no_rules}</p>}
      <h3>{t.obligations.yours}</h3>
      {snapshot.obligations.yours.length === 0 ? <p className="bw-caption">{t.obligations.none}</p>
        : <ul className="bw-tax-list">{snapshot.obligations.yours.map((row) => <li key={row.id}><StatusBadge status={row.status === "done" ? "completed" : "open"} label={row.status === "done" ? "✓" : "•"} /> {formatDate(locale, row.due_on)} · {row.title}</li>)}</ul>}
      <p className="bw-caption">{t.app.readOnlyObligations}</p>
      <p className="bw-caption">{snapshot.labels.obligations_disclaimer}</p>
    </section>
  );
}

function PaymentsTab({ snapshot }: { snapshot: TaxSnapshot }) {
  const { t, locale } = useTaxMessages();
  const currency = snapshot.assessment.currency ?? snapshot.currency;
  const excluded = snapshot.assessment.position?.payments_excluded_currency ?? 0;
  return (
    <section className="bw-panel" aria-labelledby="tax-payments-title" id="tax-payments">
      <h2 id="tax-payments-title">{t.payments.title}</h2>
      {snapshot.payments.length === 0 ? <p className="bw-caption">{t.payments.none}</p> : (
        <div className="bw-table-scroll"><table className="bw-table">
          <thead><tr><th scope="col">{t.payments.date}</th><th scope="col">{t.payments.kind}</th><th scope="col" className="is-number">{t.payments.amount}</th><th scope="col">{t.payments.source}</th></tr></thead>
          <tbody>{snapshot.payments.map((row) => <tr key={row.id}><td>{formatDate(locale, row.paid_on)}</td><td>{row.kind_label}</td><td className="is-number">{formatMoney(locale, row.amount, row.currency ?? currency, t.common.unknown)}</td><td>{row.source_label}</td></tr>)}</tbody>
        </table></div>
      )}
      {excluded > 0 && <p className="bw-caption bw-tax-review">{interpolate(t.payments.excluded_currency, { count: excluded })}</p>}
      <p className="bw-caption">{t.app.readOnlyPayments}</p>
      <p className="bw-caption">{snapshot.labels.payments_disclaimer}</p>
    </section>
  );
}

export function TaxOverview({ open }: { open?: (page: TaxPageTarget) => void }) {
  const tax = useTax();
  const { t } = useTaxMessages();
  const { m } = useI18n();
  const [tab, setTab] = useState<Tab>("overview");
  return (
    <TaxLayout module="tax_overview" tax={tax} tabs={<TaxTabs label={m.modules.names.tax_overview} tabs={TABS} names={t.tabs.tax_overview} active={tab} onChange={setTab} />}>
      {(snapshot) => tab === "overview" ? <OverviewTab snapshot={snapshot} tax={tax} open={open} /> : tab === "obligations" ? <ObligationsTab snapshot={snapshot} /> : <PaymentsTab snapshot={snapshot} />}
    </TaxLayout>
  );
}
