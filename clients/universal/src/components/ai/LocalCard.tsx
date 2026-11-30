// B. Local Agents (Claude Code, Codex), C. Local Models (Ollama, Apple MLX, LM Studio) and
// E. Advanced Connections (OpenClaw) on BillieWeather Mac Dev App. What is shown comes from
// local_ai_detect: installed, version, sign-in and whether BillieWeather may run it, per provider terms.
import { useState } from "react";
import { AiProviderError, type AiModel, type NativeLocalProvider } from "../../services/ai/contract";
import { localAi, PROVIDER_INFO } from "../../services/ai/registry";
import { fill, useAiDevCopy } from "../../i18n/aiDev";
import { ErrorDetail, ModelPicker, StateBadge, UseForInsight, type Tested } from "./shared";

type Api = typeof localAi;

export function LocalCard({ row, api = localAi }: { row: NativeLocalProvider; api?: Api }) {
  const x = useAiDevCopy();
  const meta = PROVIDER_INFO[row.id];
  const agent = meta.kind === "local_cli";
  const [endpoint, setEndpoint] = useState(row.endpoint ?? "");
  const [models, setModels] = useState<AiModel[]>(row.models ?? []);
  const [model, setModel] = useState(row.models?.[0]?.id ?? "");
  const [tested, setTested] = useState<Tested>({ state: row.state });
  const [failure, setFailure] = useState<AiProviderError | null>(null);
  const [pending, setPending] = useState<"models" | "test" | null>(null);
  const usable = row.installed && row.execution === "available";
  const custom = endpoint.trim() && endpoint.trim() !== row.endpoint ? endpoint.trim() : undefined;

  async function findModels() {
    setPending("models"); setFailure(null);
    try {
      const list = await api.listModels(row.id, custom ?? row.endpoint);
      setModels(list);
      if (!list.some((item) => item.id === model)) setModel(list[0]?.id ?? "");
    } catch (error) { setFailure(error instanceof AiProviderError ? error : new AiProviderError("unknown")); } finally { setPending(null); }
  }
  async function test() {
    if (!model) return;
    setPending("test"); setFailure(null); setTested({ state: "testing" });
    try {
      const result = await api.test(row.id, model, custom ?? row.endpoint);
      // Connected only with the time of the successful real inference (local.ts records it).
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
          {!agent && (
            <label className="bw-field"><span>{x.local.endpoint}</span>
              <input type="url" value={endpoint} placeholder={row.endpoint} spellCheck={false} onChange={(event) => setEndpoint(event.target.value)} data-ai-endpoint={row.id} />
            </label>
          )}
          <button type="button" className="bw-link-button" disabled={pending !== null} onClick={() => void findModels()}>{x.common.loadModels}</button>
          <ModelPicker id={row.id} models={models} value={model} disabled={pending !== null} onChange={(next) => { setModel(next); setTested({ state: "not_connected" }); }} />
          <button type="button" className="bw-button bw-button-outline bw-button-small" disabled={pending !== null || !model} onClick={() => void test()}>
            {pending === "test" ? x.common.testing : x.common.test}
          </button>
          {tested.state === "connected" && <p className="bw-caption" data-ai-connected>{x.common.testOk}</p>}
          <UseForInsight id={row.id} model={model} tested={tested} endpoint={custom ?? row.endpoint} />
        </>
      )}
      {failure && <ErrorDetail code={failure.code} detail={failure.detail} />}
    </article>
  );
}
