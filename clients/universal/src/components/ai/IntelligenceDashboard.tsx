import { useEffect, useState } from "react";
import { useAccount } from "../../hooks/useAccount";
import { fetchDevelopmentMetrics } from "../../services/ai/backendRegistry";

type Report = Record<string, Record<string, number | string | null>>;
const sections: Record<string, string> = {
  distribution: "Intelligence distribution", quality: "Evaluation", learning: "Continuous learning",
  usage: "API usage and cost", processors: "Live provider attempts by model", performance: "Live performance",
  simulations: "Simulated provider results",
  improvements: "Improvement opportunities",
};

export function IntelligenceDashboard() {
  const { getToken, offline } = useAccount();
  const token = offline ? null : getToken?.();
  const [result, setResult] = useState<{ token: string; report: Report | null } | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open || !token) return;
    const abort = new AbortController();
    fetchDevelopmentMetrics(token)
      .then(report => { if (!abort.signal.aborted) setResult({ token, report }); })
      .catch(() => { if (!abort.signal.aborted) setResult({ token, report: null }); });
    return () => abort.abort();
  }, [token, open]);
  const report = token && result?.token === token ? result.report : null;
  return <details className="bw-panel" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Intelligence dashboard</summary>
    {report ? Object.entries(sections).map(([key, label]) => <section key={key}>
      <h3>{label}</h3>
      {Object.keys(report[key] ?? {}).length ? <dl>{Object.entries(report[key]).map(([metric, value]) =>
        <div key={metric}><dt>{metric}</dt><dd>{value ?? "Insufficient data"}</dd></div>)}</dl> : <p>No events recorded</p>}
    </section>) : <p role="status">{token && result?.token !== token ? "Loading metrics…" : "Developer metrics unavailable"}</p>}
  </details>;
}
