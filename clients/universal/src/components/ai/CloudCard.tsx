// D. Cloud APIs (OpenAI, Anthropic, Gemini, custom endpoint) on BillieWeather Mac Dev App, with the
// developer's own keys. A typed key is handed straight to cloud_api_save_key (macOS Keychain) and the
// field is cleared at once; the WebView never reads a key back, only `hasKey`.
import { useRef, useState } from "react";
import { AiProviderError, type AiModel, type NativeCloudProvider } from "../../services/ai/contract";
import { cloudApi, PROVIDER_INFO } from "../../services/ai/registry";
import { clearProviderRoutes } from "../../services/ai/router";
import { useAiDevCopy } from "../../i18n/aiDev";
import { ErrorDetail, ModelPicker, StateBadge, UseForInsight, type Tested } from "./shared";

type Api = typeof cloudApi;

export function CloudCard({ row: initial, api = cloudApi }: { row: NativeCloudProvider; api?: Api }) {
  const x = useAiDevCopy();
  const meta = PROVIDER_INFO[initial.id];
  const [row, setRow] = useState(initial);
  const [endpoint, setEndpoint] = useState(initial.endpoint ?? "");
  const [models, setModels] = useState<AiModel[]>(initial.models ?? []);
  const [model, setModel] = useState(initial.models?.[0]?.id ?? "");
  const [tested, setTested] = useState<Tested>({ state: "not_connected" });
  const [failure, setFailure] = useState<AiProviderError | null>(null);
  const [pending, setPending] = useState<"save" | "remove" | "models" | "test" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const keyField = useRef<HTMLInputElement>(null);
  const [hasTyped, setHasTyped] = useState(false);
  const custom = meta.destination === "custom";
  const saved = row as NativeCloudProvider & { endpoint?: string; configRevision?: string };

  async function act<T>(kind: NonNullable<typeof pending>, action: () => Promise<T>): Promise<T | undefined> {
    setPending(kind); setFailure(null); setNotice(null);
    try { return await action(); } catch (error) { setFailure(error instanceof AiProviderError ? error : new AiProviderError("unknown")); return undefined; } finally { setPending(null); }
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const field = keyField.current;
    const secret = field?.value.trim() ?? "";
    // Clear the field before anything else, so the key is not left in the page while the call runs.
    if (field) field.value = "";
    setHasTyped(false);
    if (!secret) return;
    // A new key or endpoint is a new configuration: consent given for the old one no longer applies.
    const next = await act("save", () => api.saveKey(initial.id, secret, custom ? endpoint.trim() || undefined : undefined));
    if (next) { clearProviderRoutes(initial.id); setRow(next); setTested({ state: "not_connected" }); setModels([]); setModel(""); setNotice(x.cloud.saved); }
  }
  async function remove() {
    const next = await act("remove", () => api.removeKey(initial.id));
    if (next) { clearProviderRoutes(initial.id); setRow(next); setModels([]); setModel(""); setTested({ state: next.state }); setNotice(x.cloud.removed); }
  }
  async function findModels() {
    const list = await act("models", () => api.listModels(initial.id));
    if (list) { setModels(list); if (!list.some((item) => item.id === model)) { setModel(list[0]?.id ?? ""); setTested({ state: "not_connected" }); } }
  }
  async function test() {
    if (!model) return;
    setTested({ state: "testing" });
    const next = await act("test", () => api.test(initial.id, model));
    if (next) {
      setRow((current) => ({ ...current, errorCode: next.errorCode, detail: next.detail }));
      // "connected" only with the time of the successful real inference the native layer recorded.
      setTested({ state: next.state === "connected" && next.verifiedAt ? "connected" : next.state === "connected" ? "not_connected" : next.state, verifiedAt: next.verifiedAt });
    } else setTested({ state: "failed" });
  }

  const state = pending === "test" ? "testing" : tested.state;
  const busy = pending !== null;
  return (
    <article className="bw-ai-card" data-ai-provider={initial.id} data-ai-card-state={state} aria-labelledby={`ai-${initial.id}-name`}>
      <header className="bw-ai-card-head"><h4 id={`ai-${initial.id}-name`}>{meta.name}</h4><StateBadge state={state} /></header>
      <p className="bw-caption" data-ai-has-key={row.hasKey}>{row.hasKey ? x.cloud.hasKey : x.cloud.noKey}</p>
      <form className="bw-ai-key" onSubmit={(event) => void save(event)} autoComplete="off">
        {custom && (
          <label className="bw-field"><span>{x.cloud.endpoint}</span>
            <input type="url" value={endpoint} spellCheck={false} onChange={(event) => setEndpoint(event.target.value)} data-ai-endpoint={initial.id} />
          </label>
        )}
        <label className="bw-field"><span>{x.cloud.key}</span>
          <input ref={keyField} type="password" autoComplete="off" spellCheck={false} data-ai-key-field={initial.id} aria-describedby={`ai-${initial.id}-key-help`}
            onChange={(event) => setHasTyped(event.target.value.trim().length > 0)} />
          <small id={`ai-${initial.id}-key-help`}>{x.cloud.keyHelp}</small>
        </label>
        <div className="bw-db-actions">
          <button type="submit" className="bw-button bw-button-small" disabled={busy || !hasTyped}>{x.cloud.save}</button>
          {row.hasKey && <button type="button" className="bw-link-button" disabled={busy} onClick={() => void remove()}>{x.cloud.remove}</button>}
        </div>
      </form>
      {row.hasKey && (
        <>
          <button type="button" className="bw-link-button" disabled={busy} onClick={() => void findModels()}>{x.common.loadModels}</button>
          <ModelPicker id={initial.id} models={models} value={model} disabled={busy} onChange={(next) => { setModel(next); setTested({ state: "not_connected" }); }} />
          <button type="button" className="bw-button bw-button-outline bw-button-small" disabled={busy || !model} onClick={() => void test()}>
            {pending === "test" ? x.common.testing : x.common.test}
          </button>
          {tested.state === "connected" && <p className="bw-caption" data-ai-connected>{x.common.testOk}</p>}
          {/* Consent names only the endpoint the native layer saved and will send to, never an unsaved edit. */}
          {custom && endpoint.trim() !== (saved.endpoint ?? "") ? <p className="bw-caption" data-ai-endpoint-unsaved>{x.cloud.endpointUnsaved}</p>
            : <UseForInsight id={initial.id} model={model} tested={tested} endpoint={custom ? saved.endpoint : undefined} configRevision={saved.configRevision} />}
        </>
      )}
      {(failure || row.errorCode) && <ErrorDetail code={failure?.code ?? row.errorCode} detail={failure?.detail ?? row.detail} />}
      {notice && <p className="bw-caption" role="status">{notice}</p>}
    </article>
  );
}
