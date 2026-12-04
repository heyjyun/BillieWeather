import type { ReceivablesAnalysis } from "../components/receivables/api";
import { InvoiceActions, PendingMatchActions } from "../components/receivables/actions";
import { interpolate, useI18n } from "../i18n";
import messages from "../i18n/receivables.json";

export function Receivables({ data, token, onChanged }: { data: ReceivablesAnalysis | null; token?: string | null; onChanged?: () => void }) {
  const { locale } = useI18n();
  const labels = messages[locale];
  const refresh = onChanged ?? (() => {});

  if (!data) return <p role="status">{labels.unavailable}</p>;

  const open = data.invoices.filter((invoice) => invoice.classification !== "paid");
  const percentage = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const daysOverdue = new Intl.PluralRules(locale);
  const money = (currency: string, amount: string | number | null) =>
    amount === null || amount === undefined ? labels.insufficientData
      : new Intl.NumberFormat(locale, { style: "currency", currency, currencyDisplay: "code" }).format(Number(amount));
  const date = (iso: string) => new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }).format(Date.parse(iso + "T00:00:00Z"));
  const pendingMatches = data.pending_payment_matches ?? [];
  const evaluation = data.evaluation;
  const HORIZONS = ["30", "60", "90"] as const;

  return (
    <section className="bw-panel" aria-labelledby="receivables-title">
      <h1 id="receivables-title">{labels.title}</h1>
      <p className="bw-pill">{data.model.name} · {labels.uncalibrated}</p>
      {data.status === "insufficient_data" && (
        <p role="status">{data.invoices.length ? interpolate(labels.insufficientNotice, { minimum: data.model.minimum_settled_invoices }) : labels.empty}</p>
      )}
      {pendingMatches.length > 0 && (
        <section aria-labelledby="receivables-pending-matches-title">
          <p id="receivables-pending-matches-title" role="status" className="bw-balance-notice">{interpolate(labels.pendingMatchesNotice, { count: pendingMatches.length })}</p>
          {token && (
            <ul className="bw-plain-list">
              {pendingMatches.map((match) => (
                <li key={match.id}>
                  {match.customer_name} · {match.transaction_description} · {match.transaction_amount} · {date(match.transaction_booked_on)}
                  <PendingMatchActions match={match} token={token} onChanged={refresh} />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <dl className="bw-metrics">
        <div><dt>{labels.total}</dt><dd>{money(data.currency, data.totals.total_receivables)}</dd></div>
        <div><dt>{labels.overdue}</dt><dd>{money(data.currency, data.totals.overdue)}</dd></div>
        <div><dt>{labels.expected90}</dt><dd>{money(data.currency, data.totals.expected_collections_90)}</dd></div>
        <div><dt>{labels.estimatedLoss}</dt><dd>{money(data.currency, data.totals.estimated_loss)}</dd></div>
      </dl>
      <div className="bw-table-scroll">
        <table className="bw-table">
          <thead><tr><th scope="col">{labels.customer}</th><th scope="col">{labels.amountDue}</th><th scope="col">{labels.status}</th><th scope="col">{labels.collect90}</th><th scope="col">{labels.risk}</th>{token && <th scope="col">{labels.actions.actionsHeader}</th>}</tr></thead>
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
                  <td>{labels.classifications[invoice.classification]}{days > 0 ? ` (${interpolate(overdue, { count: days })})` : ""}{invoice.promised_payment_on ? ` · ${interpolate(labels.promiseActive, { date: date(invoice.promised_payment_on) })}` : ""}</td>
                  <td>{invoice.classification === "bad_debt" ? "—" : (probability === null ? labels.insufficientData : percentage.format(probability))}</td>
                  <td>{risk ?? "—"}</td>
                  {token && <td><InvoiceActions invoice={invoice} token={token} onChanged={refresh} /></td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {data.customers.length > 0 && (
        <section aria-labelledby="receivables-customer-intelligence-title">
          <h2 id="receivables-customer-intelligence-title">{labels.customerIntelligence.title}</h2>
          <ul className="bw-plain-list">
            {data.customers.map((customer) => {
              const intel = customer.intelligence;
              if (!intel || intel.recent_behavior === "insufficient_data") {
                return <li key={customer.id}>{customer.name} — {labels.customerIntelligence.recentBehavior.insufficient_data}</li>;
              }
              return (
                <li key={customer.id}>
                  {customer.name} — {labels.customerIntelligence.recentBehavior[intel.recent_behavior]}
                  {intel.promise_fulfillment_rate !== null && ` · ${interpolate(labels.customerIntelligence.promiseFulfillment, { percent: percentage.format(intel.promise_fulfillment_rate) })}`}
                  {intel.observations.map((observation) => (
                    <span key={observation.key}>
                      {" · "}
                      {interpolate(
                        (labels.observations as Record<string, string>)[observation.key] ?? "",
                        observation.params ?? {},
                      )}
                    </span>
                  ))}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {evaluation && (
        <section aria-labelledby="receivables-performance-title">
          <h2 id="receivables-performance-title">{labels.performance.title}</h2>
          <p>
            {interpolate(labels.performance.coverage, { scored: evaluation.scored_predictions, generated: evaluation.generated_predictions })}
            {" · "}{interpolate(labels.performance.modelVersion, { version: evaluation.model_version })}
          </p>
          {HORIZONS.map((horizon) => {
            const metrics = evaluation.by_horizon[horizon];
            if (metrics.status === "insufficient_data") {
              return <p key={horizon} role="status">{interpolate(labels.performance.horizonDays, { days: horizon })}: {labels.performance.insufficientData}</p>;
            }
            return (
              <p key={horizon}>
                {interpolate(labels.performance.horizonDays, { days: horizon })}
                {" · "}{interpolate(labels.performance.brierScore, { score: metrics.brier_score ?? 0 })}
                {" · "}{labels.performance.collectionRateLabel}: {interpolate(labels.performance.collectionRate, {
                  predicted: percentage.format(metrics.predicted_collection_rate ?? 0), observed: percentage.format(metrics.observed_collection_rate ?? 0),
                })}
                {" · "}{labels.performance.lossLabel}: {interpolate(labels.performance.loss, {
                  estimated: money(data.currency, metrics.estimated_loss ?? null), realized: money(data.currency, metrics.realized_loss ?? null),
                })}
              </p>
            );
          })}
        </section>
      )}
    </section>
  );
}
