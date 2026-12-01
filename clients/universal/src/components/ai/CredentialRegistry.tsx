import { useEffect, useRef, useState } from "react";
import { useAccount } from "../../hooks/useAccount";
import {
  deleteDevelopmentLayerKey, layerKeychain, listDevelopmentLayers, saveDevelopmentLayer,
  type DevelopmentRegistry, type Family, type LayerMetrics, type LayerSettings, type LayerStats, type LayerSystem, type Tier,
} from "../../services/ai/backendRegistry";

const tiers = ["S1", "S2", "S3"] as const;
const details = {
  S1: { title: "Decision Intelligence", provider: "Google Gemini Decisions", families: ["decision"] },
  S2: { title: "Lightweight Intelligence", provider: "Google Gemini", families: ["flash-lite"] },
  S3: { title: "Advanced Reasoning", provider: "Google Gemini", families: ["flash", "pro"] },
} satisfies Record<Tier, { title: string; provider: string; families: Family[] }>;
const families: Record<Family, string> = { decision: "Decision", "flash-lite": "Flash-Lite", flash: "Flash", pro: "Pro (Preview)" };
const defaultModels: Record<Family, string> = { decision: "gemini-decision-1", "flash-lite": "gemini-3.1-flash-lite", flash: "gemini-3.6-flash", pro: "gemini-3.1-pro-preview" };
const limits = { requests_per_minute: "Requests per minute across all users (0 = no limit)", monthly_requests: "Monthly request limit (0 = no limit)", monthly_tokens: "Monthly token limit (0 = no limit)", monthly_cost_micros: "Monthly spend limit, USD micros (0 = no limit)" } as const;
const numbers = new Intl.NumberFormat("en", { maximumFractionDigits: 3 });
const money = new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
function format(value: number | null | undefined, unit?: "percent" | "money") {
  if (value == null || !Number.isFinite(value)) return "Unavailable";
  if (unit === "money") return money.format(value / 1_000_000);
  return unit === "percent" ? numbers.format(value * 100) + "%" : numbers.format(value);
}
function units(values: Record<string, number>) {
  return Object.entries(values ?? {}).map(([key, value]) => `${key}: ${format(value)}`).join(", ") || "Unavailable";
}
type StatRow = [string, (s: LayerStats) => string];
const statRows: StatRow[] = [
  ["Requests", s => format(s.requests)], ["Provider attempts", s => format(s.attempts)], ["Blocked", s => format(s.blocked)], ["Successful", s => format(s.successes)],
  ["Failed", s => format(s.failures)], ["Success rate", s => format(s.success_rate, "percent")],
  ["Failure rate", s => format(s.failure_rate, "percent")],
  ["Rate-limited", s => format(s.rate_limited)], ["Quota exhausted", s => format(s.quota_exhausted)], ["Input tokens", s => format(s.input_tokens)], ["Output tokens", s => format(s.output_tokens)],
  ["Estimated tokens", s => format(s.estimated_tokens)], ["Estimated cost", s => format(s.estimated_cost_micros, "money")],
  ["Reported actual cost", s => format(s.actual_cost_micros, "money")], ["Actual cost reports", s => format(s.actual_cost_reports)], ["Mean latency (ms)", s => format(s.latency_ms?.mean)],
  ["Median latency (ms)", s => format(s.latency_ms?.p50)], ["95th percentile latency (ms)", s => format(s.latency_ms?.p95)],
  ["99th percentile latency (ms)", s => format(s.latency_ms?.p99)], ["Mean decision confidence", s => format(s.mean_confidence, "percent")],
  ["Validated outcomes", s => format(s.validated_outcomes)], ["Validated classification accuracy", s => format(s.classification_accuracy, "percent")],
  ["Contributions promoted to S0", s => format(s.learning_promotions)],
  ["Provider-reported billing units", s => units(s.billing_units)], ["Estimated billing units", s => units(s.estimated_billing_units)],
  ["Token reports", s => format(s.token_reports)], ["Cost estimates", s => format(s.cost_estimates)],
];

function Metrics({ metrics }: { metrics: LayerMetrics | null }) {
  if (!metrics) return <p>Usage statistics unavailable.</p>;
  return <details><summary>Usage and cost · last {metrics.days} days</summary>
    <p>Activity for the signed-in owner in this environment.</p>
    <table><thead><tr><th scope="col">Metric</th><th scope="col">Live</th><th scope="col">Simulated</th></tr></thead>
      <tbody>{statRows.map(([label, read]) => <tr key={label}><th scope="row">{label}</th>
        <td>{read(metrics.live)}</td><td>{read(metrics.simulated)}</td></tr>)}</tbody></table>
    {!!metrics.history.length && <details><summary>Daily history</summary><table>
      <thead><tr>{["Date", "Execution", "Requests", "Persisted S0 classifications", "Learned-rule subset", "Applied external classifications", "Promotions", "Input tokens", "Output tokens", "Estimated cost", "Reported actual cost"].map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{metrics.history.map(row => <tr key={row.date + row.simulated}><th scope="row">{row.date}</th><td>{row.simulated ? "Simulated" : "Live"}</td>
        <td>{row.requests}</td><td>{row.s0_decisions}</td><td>{row.learned_decisions}</td><td>{row.external_decisions}</td><td>{row.learning_promotions}</td>
        <td>{format(row.input_tokens)}</td><td>{format(row.output_tokens)}</td><td>{format(row.estimated_cost_micros, "money")}</td><td>{format(row.actual_cost_micros, "money")}</td></tr>)}</tbody>
    </table></details>}
  </details>;
}

function Keychain({ tier }: { tier: Tier }) {
  const password = useRef<HTMLInputElement>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    layerKeychain(tier, "status").then(result => { if (active) setConfigured(result.configured); }, () => {
      if (active) setStatus("Keychain status unavailable.");
    });
    return () => { active = false; };
  }, [tier]);
  async function update(action: "save" | "remove") {
    const secret = password.current?.value.trim();
    if (password.current) password.current.value = "";
    if (busy || (action === "save" && !secret)) return;
    setBusy(true);
    try {
      const result = await layerKeychain(tier, action, action === "save" ? secret : undefined);
      setConfigured(result.configured); setStatus(action === "save" ? "Saved in this Mac’s Keychain." : "Removed from this Mac’s Keychain.");
    } catch { setStatus("Keychain operation failed. Check Keychain access and use a distinct key for each system."); }
    finally { setBusy(false); }
  }
  return <details><summary>Mac Keychain · {configured == null ? "status unknown" : configured ? "configured ••••" : "empty"}</summary>
    <p>Stores a separate local credential on this Mac. Managed inference uses the encrypted backend entry above.</p>
    <form onSubmit={event => { event.preventDefault(); void update("save"); }}>
      <fieldset disabled={busy}><label className="bw-field">Mac Keychain API key <input ref={password} type="password" autoComplete="new-password" maxLength={1024} required spellCheck={false} /></label>
        <button className="bw-button">Save to Mac Keychain</button>
        {configured && <button type="button" className="bw-link-button" onClick={() => void update("remove")}>Delete Mac Keychain key</button>}
      </fieldset></form><p role="status">{status}</p>
  </details>;
}

function Layer({ system, busy, save, remove, showMacKeychain }: { system: LayerSystem; busy: boolean; showMacKeychain: boolean;
  save: (tier: Tier, settings: LayerSettings, secret?: string) => void; remove: (tier: Tier) => void }) {
  const { tier } = system;
  const info = details[tier];
  const { family, model, enabled, project, requests_per_minute, monthly_requests, monthly_tokens, monthly_cost_micros } = system;
  const [form, setForm] = useState<LayerSettings>({ family, model: model || defaultModels[family], enabled, project: project ?? "", requests_per_minute: requests_per_minute ?? 0,
    monthly_requests, monthly_tokens, monthly_cost_micros });
  const password = useRef<HTMLInputElement>(null);
  return <section className="bw-panel" aria-labelledby={`baie-title-${tier}`}>
    <h3 id={`baie-title-${tier}`}>{tier} — {info.title}</h3>
    <p>{info.provider} · {families[system.family]} · <code>{system.reference}</code></p>
    <p>Managed credential · {system.configured ? "configured ••••" : "empty"}{system.source && ` · ${system.source}`} · {system.enabled ? "layer enabled" : "layer disabled"}</p>
    {system.source === "deployment" && <p>The deployment supplies this credential. Edit its secure configuration to change it.</p>}
    <form onSubmit={event => {
      event.preventDefault();
      const secret = password.current?.value.trim() || undefined;
      if (password.current) password.current.value = "";
      save(tier, form, secret);
    }}><fieldset disabled={busy || system.source === "deployment"}>
      {tier === "S3" && <label className="bw-field">Model family <select value={form.family} onChange={e => { const family = e.target.value as Family; setForm({ ...form, family, model: defaultModels[family] }); }}>
        {info.families.map(family => <option key={family} value={family}>{families[family]}</option>)}</select></label>}
      <label className="bw-field">Provider model identifier <input maxLength={120} required={form.enabled} value={form.model} onChange={e => setForm({ ...form, model: e.target.value })} /></label>
      <label className="bw-field">Google Cloud project ID <input maxLength={128} value={form.project} onChange={e => setForm({ ...form, project: e.target.value })} /></label>
      <label className="bw-field">Managed backend API key <input ref={password} type="password" autoComplete="new-password" maxLength={1024} spellCheck={false} /></label>
      <small>Leave blank to keep the current credential.</small>
      {(Object.keys(limits) as Array<keyof typeof limits>).map(key => <label key={key} className="bw-field">{limits[key]}
        <input type="number" min={0} max={key === "requests_per_minute" ? 1000000 : 2147483647} step={1} required value={Number.isFinite(form[key]) ? form[key] : ""}
          onChange={e => setForm({ ...form, [key]: e.target.valueAsNumber })} /></label>)}
      <label className="bw-check"><input type="checkbox" checked={form.enabled} onChange={e => setForm({ ...form, enabled: e.target.checked })} /> Enable {tier}</label>
      <button className="bw-button">Save {tier} backend settings</button>
      {system.configured && <button type="button" className="bw-link-button" onClick={() => {
        if (password.current) password.current.value = "";
        remove(tier);
      }}>Delete {tier} backend key</button>}
    </fieldset></form>
    {showMacKeychain && <Keychain tier={tier} />}<Metrics metrics={system.metrics} />
  </section>;
}

function Settings({ token, showMacKeychain }: { token: string; showMacKeychain: boolean }) {
  const [data, setData] = useState<DevelopmentRegistry | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    let active = true;
    listDevelopmentLayers(token).then(result => {
      if (!active) return;
      if (Array.isArray(result?.systems) && tiers.every(tier => result.systems.filter(s => s.tier === tier).length === 1)) setData(result);
      else setStatus("This Development backend does not expose the three-tier registry.");
    }, () => {
      if (active) setStatus("Developer registry unavailable.");
    });
    return () => { active = false; };
  }, [token]);
  async function update(action: () => Promise<DevelopmentRegistry>, message: string) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setStatus("");
    try { setData(await action()); setStatus(message); }
    catch { setStatus("The backend rejected this change. Check the model, credential and limits."); }
    finally { pending.current = false; setBusy(false); }
  }
  return <>
    <p>S0 uses local deterministic rules and approved knowledge. It requires no external credential.</p>
    {data && <p>{data.live_enabled ? "Live inference is permitted by this Development backend." : "External inference is disabled on this Development backend."} Saving configuration makes no provider request.</p>}
    {tiers.map(tier => {
      const system = data?.systems.find(row => row.tier === tier);
      return system && <Layer key={JSON.stringify([tier, system.family, system.model, system.project, system.enabled, system.configured,
        system.requests_per_minute, system.monthly_requests, system.monthly_tokens, system.monthly_cost_micros])} system={system} busy={busy} showMacKeychain={showMacKeychain}
        save={(id, form, secret) => void update(() => saveDevelopmentLayer(token, id, form, secret), `${id} backend settings saved.`)}
        remove={id => void update(() => deleteDevelopmentLayerKey(token, id), `${id} backend credential removed.`)} />;
    })}
    <p role="status">{status || (!data ? "Loading intelligence systems…" : "")}</p>
  </>;
}

export function CredentialRegistry({ showMacKeychain = true }: { showMacKeychain?: boolean } = {}) {
  const { getToken, offline } = useAccount();
  const [open, setOpen] = useState(false);
  const token = offline ? null : getToken?.();
  return <details className="bw-panel" onToggle={event => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); }}>
    <summary>Development credentials and intelligence layers</summary>
    {open && (token ? <Settings key={token} token={token} showMacKeychain={showMacKeychain} /> : <p>Sign in to the Development backend to configure its intelligence systems.</p>)}
  </details>;
}
