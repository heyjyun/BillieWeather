import { useEffect, useReducer, useRef, useState } from "react";
import { assignment, executionHistory, FEATURES, resolveFeature, restoreManaged, selectPolicy, subscribeRoute, researchTasks, type ResearchFeature, type Scope } from "../../services/ai/router";
import { destination, evaluateFixture, evaluateStatistics, forecastHoldout } from "../../services/ai/featureTasks";
import { useAccount } from "../../hooks/useAccount";
import { useRouteAccount } from "./shared";

const scopes: Scope[] = ["global", ...Object.keys(FEATURES) as Array<keyof typeof FEATURES>];
export function FeatureRouting() {
  const owner = useRouteAccount();
  const { getToken } = useAccount();
  const [, refresh] = useReducer(n => n + 1, 0);
  const [feature, setFeature] = useState<ResearchFeature>("evaluation");
  const [evaluation, setEvaluation] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => subscribeRoute(refresh), []);
  useEffect(() => {
    setEvaluation("");
    return () => { request.current?.abort(); request.current = null; };
  }, [owner, feature]);
  if (!owner) return null;
  const events = executionHistory(owner);
  const target = resolveFeature(owner, feature);
  async function run() {
    if (!owner || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setEvaluation("Running synthetic evaluation…");
    try {
      const revision = JSON.stringify(target);
      let verdict: string;
      if (feature === "statistics") {
        const result = await evaluateStatistics(owner, revision, getToken(), controller.signal);
        verdict = `Provider signal: ${result.signal}. Observed net error: ${result.observed}. ${result.matched ? "Matched" : "Did not match"}. Proposed method: ${result.method}.`;
      } else {
        const result = await evaluateFixture(owner, revision, getToken(), controller.signal, feature);
        verdict = `${result.correct} of ${result.total} synthetic labels matched.${result.proposal ? ` ${target === "managed" ? "Rule review from the deterministic fixture scorer" : "Provider-proposed review"}: ${result.proposal}.` : ""}`;
      }
      if (!controller.signal.aborted) setEvaluation(verdict);
    } catch { if (!controller.signal.aborted) setEvaluation("Evaluation failed or the assignment changed."); }
    finally { if (request.current === controller) request.current = null; }
  }
  return <details className="bw-panel"><summary>Feature routing and permissions</summary>
    <p>Assign a tested provider and model from its connection card. These settings apply to this account on this Mac.</p>
    {scopes.map(scope => {
      const choice = assignment(owner, scope);
      return <label className="bw-field" key={scope}>{scope === "global" ? "Global developer default" : FEATURES[scope]}
        <select value={typeof choice === "object" && choice ? "device" : choice ?? "inherit"}
          onChange={e => selectPolicy(owner, scope, e.target.value as "inherit" | "managed" | "disabled")}>
          <option value="inherit">{scope === "global" ? "Default (BillieWeather-managed AI)" : "Inherit global default"}</option>
          {scope !== "global" && <option value="managed">BillieWeather-managed AI</option>}
          <option value="disabled">Disable optional AI</option>
          {choice && typeof choice === "object" && <option value="device">{destination(choice)}</option>}
        </select></label>;
    })}
    <button type="button" className="bw-link-button" onClick={() => restoreManaged(owner)}>Restore managed AI defaults</button>
    <section><h3>Synthetic research</h3>
      <label className="bw-field">Research task
        <select value={feature} onChange={event => setFeature(event.target.value as ResearchFeature)}>
          {researchTasks.map(id => <option value={id} key={id}>{FEATURES[id]}</option>)}
        </select></label>
      {feature === "statistics" && <p>Fixed synthetic holdout · {forecastHoldout.dataset}. Each monthly baseline uses the previous observation. Deterministic reference across {forecastHoldout.observations} one-step forecasts
        ({forecastHoldout.unit}): mean absolute error {forecastHoldout.mae_minor}, signed bias {forecastHoldout.bias_minor}.</p>}
      {target === "disabled" ? <p>Optional AI is disabled for this research task.</p> : <>
        <p>{feature === "statistics" ? "Review the fixed holdout" : "Score three built-in merchant cases"} with {destination(target)}.</p>
        <button type="button" className="bw-button" disabled={!!request.current} onClick={() => void run()}>Evaluate synthetic cases</button>
      </>}
      <p role="status">{evaluation}</p></section>
    <details onToggle={e => { if (e.currentTarget.open) refresh(); }}><summary>Device execution history (this session)</summary>
      {events.length ? <ul>{events.map((e, index) => <li key={index}>{e.at} · {FEATURES[e.feature]} · {e.provider} / {e.model} · {e.status} · {e.durationMs} ms
        {e.inputTokens !== undefined && ` · ${e.inputTokens} input tokens`}{e.outputTokens !== undefined && ` · ${e.outputTokens} output tokens`}</li>)}</ul> :
        <p>No device executions recorded.</p>}</details>
  </details>;
}
