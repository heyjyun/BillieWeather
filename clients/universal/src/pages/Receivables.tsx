// Receivables Risk (read-only), the same analysis as the website's Receivables Risk tab.
// Not yet in the app's navigation: the forecast module is website-only in the Feature Library catalog.
import { useEffect, useState } from "react";
import { fetchReceivables, percent, type ReceivablesAnalysis } from "../components/receivables/api";

const CLASS_LABELS: Record<string, string> = {
  current: "Current", overdue: "Overdue", temporary_non_collection: "Temporarily on hold", bad_debt: "Bad debt (written off)", paid: "Paid",
};

export function Receivables({ getToken }: { getToken: () => string | null }) {
  const [state, setState] = useState<{ kind: "loading" } | { kind: "off" } | { kind: "error" } | { kind: "ready"; data: ReceivablesAnalysis }>({ kind: "loading" });

  useEffect(() => {
    const token = getToken();
    if (!token) { setState({ kind: "error" }); return; }
    const controller = new AbortController();
    fetchReceivables(token, controller.signal)
      .then((data) => setState(data ? { kind: "ready", data } : { kind: "off" }))
      .catch(() => { if (!controller.signal.aborted) setState({ kind: "error" }); });
    return () => controller.abort();
  }, [getToken]);

  if (state.kind === "loading") return <p role="status">Loading receivables…</p>;
  if (state.kind === "off") return <p role="status">Receivables Risk is not available on this server yet.</p>;
  if (state.kind === "error") return <p role="alert">Receivables could not be loaded. Try again later.</p>;
  const { data } = state;
  const open = data.invoices.filter((invoice) => invoice.classification !== "paid");
  return (
    <section className="bw-panel" aria-labelledby="receivables-title">
      <h1 id="receivables-title">Receivables Risk</h1>
      <p className="bw-pill">{data.model.name} · Uncalibrated estimate</p>
      {data.status === "insufficient_data" && (
        <p role="status">Not enough payment history yet: a customer needs at least {data.model.minimum_settled_invoices} paid invoices before collection probabilities are estimated.</p>
      )}
      <dl className="bw-metrics">
        <div><dt>Total receivables</dt><dd>{data.currency} {String(data.totals.total_receivables)}</dd></div>
        <div><dt>Overdue</dt><dd>{data.currency} {String(data.totals.overdue)}</dd></div>
        <div><dt>Expected in 90 days</dt><dd>{data.currency} {String(data.totals.expected_collections_90)}</dd></div>
        <div><dt>Estimated losses</dt><dd>{data.totals.estimated_loss === null ? "Insufficient data" : `${data.currency} ${String(data.totals.estimated_loss)}`}</dd></div>
      </dl>
      <table className="bw-table">
        <thead><tr><th scope="col">Customer</th><th scope="col">Amount due</th><th scope="col">Status</th><th scope="col">Chance collected in 90 days</th><th scope="col">Risk</th></tr></thead>
        <tbody>
          {open.map((invoice) => (
            <tr key={invoice.id} data-classification={invoice.classification}>
              <td>{invoice.customer_name}{invoice.number ? ` · ${invoice.number}` : ""}</td>
              <td>{invoice.currency} {invoice.amount_due}</td>
              <td>{CLASS_LABELS[invoice.classification] ?? invoice.classification}{invoice.days_overdue > 0 ? ` (${invoice.days_overdue} days)` : ""}</td>
              <td>{invoice.classification === "bad_debt" ? "—" : percent(invoice.probability_collect_90)}</td>
              <td>{invoice.risk_level}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
