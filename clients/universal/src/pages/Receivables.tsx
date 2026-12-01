import type { ReceivablesAnalysis } from "../components/receivables/api";
import { interpolate, useI18n } from "../i18n";
import messages from "../i18n/receivables.json";

export function Receivables({ data }: { data: ReceivablesAnalysis | null }) {
  const { locale } = useI18n();
  const labels = messages[locale];

  if (!data) return <p role="status">{labels.unavailable}</p>;

  const open = data.invoices.filter((invoice) => invoice.classification !== "paid");
  const percentage = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const daysOverdue = new Intl.PluralRules(locale);
  const money = (currency: string, amount: string | number | null) =>
    amount === null || amount === undefined ? labels.insufficientData
      : new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "code" }).format(Number(amount));

  return (
    <section className="bw-panel" aria-labelledby="receivables-title">
      <h1 id="receivables-title">{labels.title}</h1>
      <p className="bw-pill">{data.model.name} · {labels.uncalibrated}</p>
      {data.status === "insufficient_data" && (
        <p role="status">{data.invoices.length ? interpolate(labels.insufficientNotice, { minimum: data.model.minimum_settled_invoices }) : labels.empty}</p>
      )}
      <dl className="bw-metrics">
        <div><dt>{labels.total}</dt><dd>{money(data.currency, data.totals.total_receivables)}</dd></div>
        <div><dt>{labels.overdue}</dt><dd>{money(data.currency, data.totals.overdue)}</dd></div>
        <div><dt>{labels.expected90}</dt><dd>{money(data.currency, data.totals.expected_collections_90)}</dd></div>
        <div><dt>{labels.estimatedLoss}</dt><dd>{money(data.currency, data.totals.estimated_loss)}</dd></div>
      </dl>
      <div className="bw-table-scroll">
        <table className="bw-table">
          <thead><tr><th scope="col">{labels.customer}</th><th scope="col">{labels.amountDue}</th><th scope="col">{labels.status}</th><th scope="col">{labels.collect90}</th><th scope="col">{labels.risk}</th></tr></thead>
          <tbody>
            {open.map((invoice) => {
              const days = invoice.days_overdue;
              const probability = invoice.probability_collect_90;
              const risk = labels.riskLevels[invoice.risk_level as keyof typeof labels.riskLevels];
              const overdue = daysOverdue.select(days) === "one" ? labels.oneDayOverdue : labels.daysOverdue;
              return (
                <tr key={invoice.id} data-classification={invoice.classification}>
                  <td>{invoice.customer_name}{invoice.number ? ` · ${invoice.number}` : ""}</td>
                  <td>{money(invoice.currency, invoice.amount_due)}</td>
                  <td>{labels.classifications[invoice.classification]}{days > 0 ? ` (${interpolate(overdue, { count: days })})` : ""}</td>
                  <td>{invoice.classification === "bad_debt" ? "—" : (probability === null ? labels.insufficientData : percentage.format(probability))}</td>
                  <td>{risk ?? "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
