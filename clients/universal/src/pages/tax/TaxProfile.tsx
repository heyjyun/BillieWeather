// Tax Profile (native): Profile · Income Sources · Business & Assets · History, as on the website. Facts keep
// their status and provenance; consequential changes ask for confirmation first.
import { useState } from "react";
import { useI18n } from "../../i18n";
import { formatDate, TaxTabs, useTaxMessages } from "../../components/tax/common";
import { FactForm } from "../../components/tax/FactForm";
import { TaxLayout } from "../../components/tax/TaxLayout";
import { useTax } from "../../components/tax/useTax";
import type { TaxSnapshot } from "../../services/tax/snapshot";

const TABS = ["profile", "income", "business", "history"] as const;
type Tab = (typeof TABS)[number];

function FactsTab({ snapshot, tab, tax }: { snapshot: TaxSnapshot; tab: Exclude<Tab, "history">; tax: ReturnType<typeof useTax> }) {
  const { t } = useTaxMessages();
  const dimensions = snapshot.profile.tabs[tab] ?? [];
  const facts = snapshot.profile.facts.filter((fact) => fact.relevant && dimensions.includes(fact.dimension));
  return <>
    {tab === "profile" && (
      <section className="bw-panel" aria-labelledby="tax-classifications-title">
        <h2 id="tax-classifications-title">{t.profile.classifications}</h2>
        <p className="bw-caption">{t.profile.classifications_help}</p>
        {snapshot.profile.classifications.length > 0
          ? <p className="bw-tax-actions">{snapshot.profile.classifications.map((label) => <span key={label.code} className="bw-tag">{label.label}</span>)}</p>
          : <p className="bw-caption">{t.overview.no_profile}</p>}
      </section>
    )}
    <section className="bw-panel" aria-labelledby="tax-facts-title" id="tax-facts">
      <h2 id="tax-facts-title">{t.tabs.tax_profile[tab]}</h2>
      <p className="bw-caption">{t.profile.status_legend}</p>
      {facts.length === 0 ? <p className="bw-caption">{t.app.noneInTab}</p> : <FactForm key={`${snapshot.revision}-${tab}`} tax={tax} facts={facts} submitLabel={t.profile.save} />}
    </section>
  </>;
}

function HistoryTab({ snapshot }: { snapshot: TaxSnapshot }) {
  const { t, locale } = useTaxMessages();
  return (
    <section className="bw-panel" aria-labelledby="tax-history-title" id="tax-history">
      <h2 id="tax-history-title">{t.profile.history_title}</h2>
      <p className="bw-caption">{t.profile.history_help}</p>
      {snapshot.history.length === 0 ? <p className="bw-caption">{t.profile.history_empty}</p> : (
        <div className="bw-table-scroll"><table className="bw-table">
          <thead><tr><th scope="col">{t.profile.revision}</th><th scope="col">{t.profile.change}</th><th scope="col">{t.profile.saved_at}</th></tr></thead>
          <tbody>{snapshot.history.map((row) => <tr key={row.revision}><td>{row.revision}</td><td>{row.label}</td><td>{formatDate(locale, row.saved_at)}</td></tr>)}</tbody>
        </table></div>
      )}
    </section>
  );
}

export function TaxProfile() {
  const tax = useTax();
  const { t } = useTaxMessages();
  const { m } = useI18n();
  const [tab, setTab] = useState<Tab>("profile");
  return (
    <TaxLayout module="tax_profile" tax={tax} tabs={<TaxTabs label={m.modules.names.tax_profile} tabs={TABS} names={t.tabs.tax_profile} active={tab} onChange={setTab} />}>
      {(snapshot) => tab === "history" ? <HistoryTab snapshot={snapshot} /> : <FactsTab snapshot={snapshot} tab={tab} tax={tax} />}
    </TaxLayout>
  );
}
