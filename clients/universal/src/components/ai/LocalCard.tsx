// B. Local Agents (Claude Code, Codex), C. Local Models (Ollama, Apple MLX, LM Studio) and
// E. Advanced Connections (OpenClaw) on BillieWeather Mac Dev App. What is shown comes from
// local_ai_detect: installed, version, sign-in and whether BillieWeather may run it, per provider terms.
import { useRef, useState } from "react";
import { AiProviderError, type AiModel, type NativeLocalProvider } from "../../services/ai/contract";
import { localAi, PROVIDER_INFO } from "../../services/ai/registry";
import { clearProviderRoutes } from "../../services/ai/router";
import { fill, useAiDevCopy } from "../../i18n/aiDev";
import { ErrorDetail, ModelPicker, StateBadge, UseForInsight, type Tested } from "./shared";

type Api = typeof localAi;

export function LocalCard({ row: initial, api = localAi }: { row: NativeLocalProvider; api?: Api }) {
  const x = useAiDevCopy();
  const [row, setRow] = useState(initial);
  const meta = PROVIDER_INFO[row.id];
  const agent = meta.kind === "local_cli";
  // OpenClaw's endpoint is saved with its token (below); the route binds to that saved endpoint.
  const gateway = meta.destination === "gateway";
  const [bound, setBound] = useState<{ endpoint?: string; configRevision?: string }>({});
  const [endpoint, setEndpoint] = useState(row.endpoint ?? "");
  const [models, setModels] = useState<AiModel[]>(row.models ?? []);
  const [model, setModel] = useState(row.models?.[0]?.id ?? "");
  const [tested, setTested] = useState<Tested>({ state: row.state });
  const [failure, setFailure] = useState<AiProviderError | null>(null);
  const [pending, setPending] = useState<"models" | "test" | null>(null);
  const usable = row.installed && row.execution === "available";
  const custom = !gateway && endpoint.trim() && endpoint.trim() !== row.endpoint ? endpoint.trim() : undefined;

  async function findModels() {
    setPending("models"); setFailure(null);
    try {
      const list = await api.listModels(row.id, custom ?? row.endpoint);
      setModels(list);
      if (!list.some((item) => item.id === model)) { setModel(list[0]?.id ?? ""); setTested({ state: "not_connected" }); }
    } catch (error) { setFailure(error instanceof AiProviderError ? error : new AiProviderError("unknown")); } finally { setPending(null); }
  }
  async function test() {
    if (!model) return;
    setPending("test"); setFailure(null); setTested({ state: "testing" });
    try {
      const result = await api.test(row.id, model, custom ?? row.endpoint);
      setBound({ endpoint: result.endpoint ?? custom ?? row.endpoint, configRevision: result.configRevision ?? row.configRevision });
      setTested({ state: result.state === "connected" && !result.verifiedAt ? "not_connected" : result.state, verifiedAt: result.verifiedAt });
      if (result.errorCode) setFailure(new AiProviderError(result.errorCode, result.errorCode, result.detail));
    } catch (error) {
      setTested({ state: "failed" });
      setFailure(error instanceof AiProviderError ? error : new AiProviderError("unknown"));
    } finally { setPending(null); }
  }

  const state = pending === "test" ? "testing" : !row.installed ? "not_installed" : tested.state;
  return (
    <article className="bw-ai-card" data-ai-provider={row.id} data-ai-card-state={state} aria-labelledby={`ai-${row.id}-name`}>
      <header className="bw-ai-card-head"><h4 id={`ai-${row.id}-name`}>{meta.name}</h4><StateBadge state={state} /></header>
      <ul className="bw-ai-facts">
        <li>{row.installed ? x.local.installed : x.local.notInstalled}{row.version && ` · ${fill(x.local.version, { version: row.version })}`}</li>
        {!agent && row.installed && row.running !== undefined && <li>{row.running ? x.local.running : x.local.notRunning}</li>}
        {agent && row.auth && <li data-ai-auth={row.auth}>{x.local.auth[row.auth]}{row.authMethods?.length ? ` (${row.authMethods.join(", ")})` : ""}</li>}
        {row.installed && <li data-ai-execution={row.execution}>{x.local.execution[row.execution]}</li>}
        {row.reason && <li className="bw-caption">{row.reason}</li>}
      </ul>
      {usable && (
        <>
          {!agent && !gateway && (
            <label className="bw-field"><span>{x.local.endpoint}</span>
              <input type="url" value={endpoint} placeholder={row.endpoint} spellCheck={false} disabled={pending !== null} onChange={(event) => { setEndpoint(event.target.value); setTested({ state: "not_connected" }); }} data-ai-endpoint={row.id} />
            </label>
          )}
          <button type="button" className="bw-link-button" disabled={pending !== null} onClick={() => void findModels()}>{x.common.loadModels}</button>
          <ModelPicker id={row.id} models={models} value={model} disabled={pending !== null} onChange={(next) => { setModel(next); setTested({ state: "not_connected" }); }} />
          <button type="button" className="bw-button bw-button-outline bw-button-small" disabled={pending !== null || !model} onClick={() => void test()}>
            {pending === "test" ? x.common.testing : x.common.test}
          </button>
          {tested.state === "connected" && <p className="bw-caption" data-ai-connected>{x.common.testOk}</p>}
          <UseForInsight id={row.id} model={model} tested={tested} endpoint={bound.endpoint} configRevision={bound.configRevision} />
        </>
      )}
      {row.id === "openclaw" && <OpenClawToken api={api} hasToken={row.hasToken} onUpdate={(next) => { setRow(next); setEndpoint(next.endpoint ?? ""); setModels(next.models ?? []); setModel(next.models?.[0]?.id ?? ""); setTested({ state: next.state }); }} />}
      {failure && <ErrorDetail code={failure.code} detail={failure.detail} />}
    </article>
  );
}

/**
 * E. Advanced › OpenClaw Gateway token. Same pattern as the cloud keys: the value is read from the field
 * (never kept in React state), the field is cleared before the native call, and the token goes straight
 * to the Keychain. The gateway is re-detected afterwards; the native layer never returns the token.
 */
function OpenClawToken({ api, hasToken, onUpdate }: { api: Api; hasToken?: boolean; onUpdate: (row: NativeLocalProvider) => void }) {
  const x = useAiDevCopy();
  const field = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(false);
  const [endpoint, setEndpoint] = useState("");
  // Whether a token is saved: reported by detection (hasToken), then by each save or remove.
  const [saved, setSaved] = useState<boolean | null>(hasToken ?? null);
  const [pending, setPending] = useState<"save" | "remove" | null>(null);
  const [failure, setFailure] = useState<AiProviderError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(kind: "save" | "remove", action: () => Promise<NativeLocalProvider>, after: boolean, message: string) {
    setPending(kind); setFailure(null); setNotice(null);
    // A new token or endpoint is a new configuration: consent given for the old one no longer applies.
    try { const next = await action(); clearProviderRoutes("openclaw"); onUpdate(next); setSaved(next.hasToken ?? after); setNotice(message); }
    catch (error) { setFailure(error instanceof AiProviderError ? error : new AiProviderError("unknown")); }
    finally { setPending(null); }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    const input = field.current;
    const secret = input?.value.trim() ?? "";
    if (input) input.value = "";
    setTyped(false);
    if (!secret) return;
    await run("save", () => api.saveToken(secret, endpoint.trim() || undefined), true, x.openclaw.saved);
  }
  const remove = () => run("remove", () => api.removeToken(), false, x.openclaw.removed);

  return (
    <form className="bw-ai-key" data-ai-openclaw-token onSubmit={(event) => void save(event)} autoComplete="off">
      <label className="bw-field"><span>{x.openclaw.endpoint}</span>
        <input type="url" value={endpoint} placeholder="http://127.0.0.1:18789" spellCheck={false} aria-describedby="ai-openclaw-endpoint-help"
          onChange={(event) => setEndpoint(event.target.value)} data-ai-openclaw-endpoint />
        <small id="ai-openclaw-endpoint-help">{x.openclaw.endpointHelp}</small>
      </label>
      <label className="bw-field"><span>{x.openclaw.token}</span>
        <input ref={field} type="password" autoComplete="off" spellCheck={false} aria-describedby="ai-openclaw-token-help" data-ai-openclaw-token-field
          onChange={(event) => setTyped(event.target.value.trim().length > 0)} />
        <small id="ai-openclaw-token-help">{x.openclaw.tokenHelp}</small>
      </label>
      {saved !== null && <p className="bw-caption" data-ai-has-token={saved}>{saved ? x.openclaw.hasToken : x.openclaw.noToken}</p>}
      <div className="bw-db-actions">
        <button type="submit" className="bw-button bw-button-small" disabled={pending !== null || !typed}>{x.openclaw.save}</button>
        <button type="button" className="bw-link-button" disabled={pending !== null || saved === false} onClick={() => void remove()}>{x.openclaw.remove}</button>
      </div>
      {failure && <ErrorDetail code={failure.code} detail={failure.detail} />}
      {notice && <p className="bw-caption" role="status">{notice}</p>}
    </form>
  );
}
