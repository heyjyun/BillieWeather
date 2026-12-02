// Tax Advisor and Tax Filing (native): "Coming soon" only, matching the website's placeholders
// (finance/tax/coming_soon). No forms, no invitations, no sharing and no filing; nothing is sent anywhere.
import { useI18n } from "../../i18n";
import { useTaxMessages } from "../../components/tax/common";
import "../../components/tax/tax.css";

export function TaxComingSoon({ module }: { module: "tax_advisor" | "tax_filing" }) {
  const { m } = useI18n();
  const { t } = useTaxMessages();
  const copy = module === "tax_advisor" ? t.comingSoon.advisor : t.comingSoon.filing;
  return (
    <div className="bw-tax" data-tax-page={module}>
      <header className="bw-tax-header"><div><h1 id="tax-title">{m.modules.names[module]}</h1><p className="bw-caption">{t.intro[module]}</p></div></header>
      <section className="bw-panel bw-tax-coming" aria-labelledby="tax-coming-title" id="tax-coming-soon">
        <p><span className="bw-badge bw-badge-soon">{t.comingSoon.badge}</span></p>
        <h2 id="tax-coming-title">{copy.title}</h2>
        <p>{copy.body}</p>
        <h3>{t.comingSoon.planned}</h3>
        <ul>{copy.items.map((item) => <li key={item}>{item}</li>)}</ul>
        <p className="bw-caption">{copy.not_yet}</p>
        <p className="bw-caption">{t.app.comingSoonNow}</p>
      </section>
      <p className="bw-tax-disclaimer">{t.common.disclaimer}</p>
    </div>
  );
}
