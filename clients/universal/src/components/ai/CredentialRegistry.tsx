import { useEffect, useRef, useState } from "react";
import { useAccount } from "../../hooks/useAccount";
import { developmentRegistry, testDevelopmentLayer, type DevelopmentRegistry, type LayerAssignment } from "../../services/ai/backendRegistry";

import { CLOUD_API_IDS, PROVIDER_INFO } from "../../services/ai/registry";
import type { AiProviderId } from "../../services/ai/contract";

const providers = [...CLOUD_API_IDS, "deepseek", "openrouter", "ollama", "lmstudio", "llamacpp"];
const local = new Set(["ollama", "lmstudio", "llamacpp"]);
const limits = ["monthly_requests", "monthly_tokens", "monthly_cost_micros"] as const;
const labels = ["Requests per month", "Tokens per month", "Monthly spend limit (USD micros)"];

function Layer({ tier, data, busy, save, verify }: {
  tier: string; data: DevelopmentRegistry; busy: boolean;
  save: (entry: LayerAssignment) => void; verify: (entry: LayerAssignment) => void;
}) {
  const current = data.layers[tier];
  const [entry, set] = useState<LayerAssignment>(current ?? { ref: data.records[0]?.id ?? 0, enabled: false, model: "", monthly_requests: 0, monthly_tokens: 0, monthly_cost_micros: 0 });
  return <form className="bw-form" onSubmit={event => { event.preventDefault(); save(entry); }}>
    <fieldset disabled={busy}><legend>{tier}</legend>
      <label>Credential reference <select required value={entry.ref || ""} onChange={event => set({ ...entry, ref: Number(event.target.value) })}>
        <option value="" disabled>Select a reference</option>{data.records.map(record => <option key={record.id} value={record.id}>{record.provider} #{record.id}</option>)}
      </select></label>
      <label>Model <input required maxLength={120} value={entry.model} onChange={event => set({ ...entry, model: event.target.value })} /></label>
      {limits.map((key, index) => <label key={key}>{labels[index]} <input type="number" min="0" max="2147483647" required value={entry[key]}
        onChange={event => set({ ...entry, [key]: event.target.valueAsNumber })} /></label>)}
      <label><input type="checkbox" checked={entry.enabled} onChange={event => set({ ...entry, enabled: event.target.checked })} /> Enable synthetic testing for this layer</label>
      <button className="bw-button" disabled={!entry.ref}>Save {tier}</button>
      {current?.enabled && data.live_enabled && <button type="button" className="bw-link-button" onClick={() => verify(current)}>Send a live test to {current.model}</button>}
    </fieldset>
  </form>;
}

function Settings({ token }: { token: string }) {
  const [data, setData] = useState<DevelopmentRegistry | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [provider, setProvider] = useState("gemini");
  const [selected, select] = useState(0);
  const [endpoint, setEndpoint] = useState("");
  const [limit, setLimit] = useState(0);
  const password = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let live = true;
    developmentRegistry(token, "list").then(result => { if (live) setData(result); },
      () => { if (live) setStatus("Developer registry unavailable"); });
    return () => { live = false; };
  }, [token]);
  async function run(operation: () => Promise<void>, message: string) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setStatus("Working…");
    try { await operation(); setStatus(message); }
    catch { setStatus("Request refused. Check the credential reference, limits and server authorization."); }
    finally { pending.current = false; setBusy(false); }
  }
  if (!data) return <p role="status">{status || "Loading credential references…"}</p>;
  const record = data.records.find(item => item.id === selected);
  const kind = record?.provider ?? provider;
  return <>
    <p>These encrypted backend references are for explicit synthetic tests. Product requests use managed routing. The device provider cards use this Mac’s Keychain.</p>
    <form className="bw-form" autoComplete="off" onSubmit={event => {
      event.preventDefault();
      const secret = password.current?.value;
      if (password.current) password.current.value = "";
      void run(async () => setData(await developmentRegistry(token, "save", { id: selected || undefined, provider: kind, secret, endpoint, monthly_requests: limit })), "Credential saved. Referencing layers must be enabled again for testing.");
    }}><fieldset disabled={busy}><legend>Development credential</legend>
      <label>Credential <select value={selected} onChange={event => { const id = Number(event.target.value); select(id); setEndpoint("");
        if (password.current) password.current.value = ""; const item = data.records.find(row => row.id === id); setLimit(item ? data.provider_caps[item.provider] ?? item.monthly_requests : 0); }}>
        <option value={0}>New credential</option>{data.records.map(row => <option key={row.id} value={row.id}>{row.provider} #{row.id} {row.has_secret ? "••••" : "(keyless)"}</option>)}
      </select></label>
      <label>Provider <select disabled={!!record} value={kind} onChange={event => { setProvider(event.target.value); setEndpoint(""); if (password.current) password.current.value = ""; }}>
        {providers.map(id => <option key={id}>{id}</option>)}</select></label>
      {!local.has(kind) && <label>API key <input ref={password} type="password" autoComplete="off" spellCheck={false} required={!selected} maxLength={4000} /></label>}
      {(local.has(kind) || PROVIDER_INFO[kind as AiProviderId]?.destination === "custom") && <label>Endpoint <input type="url" value={endpoint} required={!selected && PROVIDER_INFO[kind as AiProviderId]?.destination === "custom"} onChange={event => setEndpoint(event.target.value)} /></label>}
      <label>Monthly request cap for this provider and credential <input type="number" min="0" max="1000000" required value={limit} onChange={event => setLimit(event.target.valueAsNumber)} /></label>
      <button className="bw-button">Save credential</button>
      {record?.verified_at && <p>Last live verification: {record.verified_at}</p>}
      {record && <button type="button" className="bw-link-button" onClick={() => void run(async () => {
        setData(await developmentRegistry(token, "remove", { id: selected })); select(0);
      }, "Credential deleted")}>Delete credential #{selected}</button>}
    </fieldset></form>
    <p>S0 runs locally. {data.live_enabled ? "Live testing is enabled on this server." : "External inference is disabled on this server."}</p>
    {["S1", "S2", "S3"].map(tier => <Layer key={tier + JSON.stringify(data.layers[tier]) + data.records.map(row => row.id).join(",")}
      tier={tier} data={data} busy={busy} save={entry => void run(async () => setData(await developmentRegistry(token, "assign", { ...entry, tier })), "Layer saved")}
      verify={entry => void run(async () => {
        const ref = data.records.find(row => row.id === entry.ref);
        if (!ref) throw new Error();
        await testDevelopmentLayer(token, tier, ref.id, entry.model, ref.updated_at);
        setData(await developmentRegistry(token, "list"));
      }, "Live inference verified")} />)}
    <p role="status">{status}</p>
  </>;
}

export function CredentialRegistry() {
  const { getToken, offline } = useAccount();
  const [open, setOpen] = useState(false);
  const token = offline ? null : getToken?.();
  return <details className="bw-panel" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Development credentials and intelligence layers</summary>
    {open && (token ? <Settings key={token} token={token} /> : <p>Sign in to the Development backend to configure its layers.</p>)}
  </details>;
}
