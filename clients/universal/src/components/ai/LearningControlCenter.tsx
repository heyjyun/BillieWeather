import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccountError } from "../../services/account";
import { destination, evaluateFixture } from "../../services/ai/featureTasks";
import { evaluateCandidates, learningRequest, type InsightPattern, type LearningCommand, type LearningScope, type LearningState, type RunId } from "../../services/ai/learningControl";
import { useDeviceRoute, useRouteAccount } from "./shared";

const date = (stamp: string | null) => stamp ? new Date(stamp).toLocaleString() : "—";
const number = (value: number | null) => value == null ? "Unavailable" : value.toLocaleString();
const dollars = new Intl.NumberFormat("en", { style: "currency", currency: "USD", maximumFractionDigits: 6 });
const cost = (micros: number | null) => micros == null ? "Unavailable" : dollars.format(micros / 1_000_000);

function Configuration({ state, busy, submit }: { state: LearningState; busy: boolean; submit: (command: LearningCommand) => void }) {
  const [seconds, setSeconds] = useState(String(state.learning_interval_seconds));
  const [fallback, setFallback] = useState(state.cloud_fallback_enabled);
  return <form onSubmit={event => {
    event.preventDefault();
    submit({ action: "configure", learning_interval_seconds: Number(seconds), cloud_fallback_enabled: fallback });
  }}><fieldset disabled={busy}><legend>Cloud schedule</legend>
    <label className="bw-field">Rolling interval in seconds <input type="number" min={3600} max={7776000} step={1} required
      value={seconds} onChange={e => setSeconds(e.target.value)} /></label>
    <label><input type="checkbox" checked={fallback} onChange={e => setFallback(e.target.checked)} /> Enable cloud fallback</label>
    <button className="bw-button">Save schedule</button>
  </fieldset></form>;
}

function RunHistory({ state }: { state: LearningState }) {
  return <details><summary>Run history ({state.history.length})</summary>
    {state.history.length ? <table><thead><tr>{["Run", "Source", "Status", "Started", "Completed", "Knowledge version", "Cost"].map(head => <th scope="col" key={head}>{head}</th>)}</tr></thead>
      <tbody>{state.history.map(run => <tr key={run.id}><th scope="row">{run.id}</th><td>{run.source}</td><td>{run.status}{run.replay_of && ` (retry of ${run.replay_of})`}{run.restored_through != null && ` (through version ${run.restored_through})`}</td>
        <td>{date(run.started_at)}</td><td>{date(run.completed_at)}</td><td>{run.knowledge_version ?? "—"}</td><td>{cost(run.cost_micros)}</td></tr>)}</tbody></table>
      : <p>No runs recorded.</p>}
  </details>;
}

function statusMessage(error: unknown) {
  if (!(error instanceof AccountError)) return "The learning service returned an invalid response.";
  if (error.code === "unauthorized") return "Sign in with the Development operator account.";
  if (error.status === 409) return "The learning state changed or this run has no pending evidence. Refresh to check the lease.";
  if (error.status === 422) return "The server declined the proposed versions or settings. Review the current evidence and limits.";
  if (error.code === "rate_limited") return "The request limit was reached. Retry later.";
  if (["offline", "timeout", "unreachable", "local_server_down"].includes(error.code)) return "Connection interrupted. Refresh to check the server’s run status.";
  return "The server rejected this learning request. Refresh to check the lease, schedule and current version.";
}

function ScopePanel({ token, scope }: { token: string; scope: LearningScope }) {
  const owner = useRouteAccount();
  const device = useDeviceRoute(owner, "learning");
  const [state, setState] = useState<LearningState | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<{ id: RunId; evaluation: ReturnType<typeof evaluateCandidates> } | null>(null);
  const [rollback, setRollback] = useState("");
  const [confirmVersion, setConfirmVersion] = useState<number | null>(null);
  const [pattern, setPattern] = useState<InsightPattern | "">("");
  const [unmetered, setUnmetered] = useState(false);
  const [review, setReview] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const mounted = useRef(false);
  const pending = useRef(false);
  const startRequest = useRef<{id: string; replayOf?: string} | null>(null);
  const agent = useRef<AbortController | null>(null);
  const refresh = useCallback(async (command?: LearningCommand, resume = false) => {
    if (pending.current || !mounted.current) return;
    pending.current = true; setBusy(true);
    try {
      const next = await learningRequest(token, scope, command);
      if (!mounted.current) return;
      setState(next);
      setLocal(previous => previous?.id === next.active_learning_run_id ? previous : null);
      if (command?.action === "start" || resume) {
        startRequest.current = null;
        const expectedRun = command?.action === "start" ? next.request_run_id : command?.action === "heartbeat" ? command.run_id : null;
        if (expectedRun == null || next.active_learning_run_id !== expectedRun || next.active_learning_source !== "local" ||
          (command?.action === "start" && next.request_run_status !== "running")) {
          setNotice("The requested local run is no longer active. Refresh to check its history."); return;
        }
        setLocal({ id: next.active_learning_run_id, evaluation: evaluateCandidates(next.candidates) });
        setPattern(""); setUnmetered(resume); setReview("");
      }
      if (command?.action === "rollback") { setConfirmVersion(null); setRollback(""); }
      setNotice(command ? { start: "Local evaluation ready for review.", heartbeat: "Local lease renewed.", complete: "Server validation completed.",
        configure: "Learning schedule saved.", rollback: "Rollback recorded.", cancel: "Run canceled." }[command.action] : "");
      return next;
    } catch (error) {
      if (mounted.current) setNotice(statusMessage(error));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [scope, token]);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => { mounted.current = false; agent.current?.abort(); };
  }, [refresh]);
  const runId = state?.active_learning_run_id;
  useEffect(() => {
    if (runId == null) return;
    const tick = window.setInterval(() => {
      if (agent.current && local?.id === runId) void refresh({ action: "heartbeat", run_id: runId });
      else void refresh();
    }, 30000);
    return () => window.clearInterval(tick);
  }, [runId, local?.id, refresh]);
  useLayoutEffect(() => () => { agent.current?.abort(); }, [device?.provider, device?.configRevision, local?.id]);
  async function reviewFixture() {
    if (!owner || !device || !local || agent.current) return;
    const controller = new AbortController();
    agent.current = controller; setAnalyzing(true); setReview("");
    try {
      const confirmation = await refresh({ action: "heartbeat", run_id: local.id, accounting: "personal_unmetered" });
      if (controller.signal.aborted) return;
      if (confirmation?.active_learning_run_id !== local.id || confirmation.active_learning_source !== "local") {
        setReview("Could not record unmetered accounting. Refresh the lease to retry."); return;
      }
      setUnmetered(true);
      const result = await evaluateFixture(owner, JSON.stringify(device), null, controller.signal, "learning");
      if (!controller.signal.aborted) setReview(`Synthetic review: ${result.correct}/${result.total} labels matched · ${result.proposal ?? "no proposal"}.`);
    } catch { if (!controller.signal.aborted) setReview("Personal fixture evaluation failed or the connection changed."); }
    finally { if (agent.current === controller) agent.current = null; if (mounted.current) setAnalyzing(false); }
  }
  const submit = (command: LearningCommand) => { void refresh(command); };
  const start = (replayOf?: string) => {
    if (!startRequest.current || startRequest.current.replayOf !== replayOf) {
      startRequest.current = {id: crypto.randomUUID(), replayOf};
    }
    submit({action: "start", request_id: startRequest.current.id, ...(replayOf && {replay_of: replayOf})});
  };
  const fields = state && [
    ["Mode", state.mode], ["Last successful local run", date(state.last_successful_local_learning_at)],
    ["Last successful cloud run", date(state.last_successful_cloud_learning_at)], ["Last successful run", date(state.last_successful_learning_at)],
    ["Next cloud run due", date(state.next_cloud_learning_due_at)],
    ...(state.cloud_retry_held ? [["Cloud retry", "Awaiting local review"]] : []),
    ...(state.cloud_retry_after ? [["Cloud retry after", date(state.cloud_retry_after)]] : []),
    ["Active run", state.active_learning_run_id ?? "—"],
    ["Active source", state.active_learning_source ?? "—"], ["Lease expires", date(state.learning_lease_expires_at)],
    ["Knowledge version", state.knowledge_version], ["Processed evidence cursor", state.last_processed_evidence_cursor],
    ["Pending evidence", state.pending_evidence], ["S0 coverage change (percentage points)", number(state.metrics.s0_coverage_delta == null ? null : 100 * state.metrics.s0_coverage_delta)],
    ["Reduction in external classification attempts per S0 input", number(state.metrics.external_inference_reduction)],
    ["Local cost", cost(state.metrics.local_cost_micros)], ["Cloud cost", cost(state.metrics.cloud_cost_micros)],
  ];
  return <>
    <button type="button" className="bw-link-button" disabled={busy} onClick={() => void refresh()}>Refresh status</button>
    <p role="status">{notice || (busy ? "Updating…" : "")}</p>
    {state && <>
      <dl>{fields?.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <details><summary>Evidence and candidates ({state.candidates.length})</summary>
        <dl>{Object.entries(state.evidence ?? {}).filter(([, value]) => Number.isSafeInteger(value)).map(([name, value]) =>
          <div key={name}><dt>{name.replaceAll("_", " ")}</dt><dd>{value}</dd></div>)}</dl>
        {state.candidates.length ? <table><thead><tr><th scope="col">Version</th>{scope === "global" && <><th scope="col">Public merchant</th><th scope="col">Category key</th></>}{scope === "tenant" && <th scope="col">Rule and source</th>}<th scope="col">State</th><th scope="col">Evidence count</th></tr></thead>
          <tbody>{state.candidates.map(c => <tr key={c.version}><th scope="row">{c.version}</th>
            {scope === "global" && <><td>{c.public_merchant ?? "—"}</td><td>{c.category_key ?? "—"}</td></>}{scope === "tenant" && <td>{[c.rule_kind, c.origin].filter(Boolean).join(" · ") || "—"}</td>}<td>{c.state}</td><td>{c.evidence_count}</td></tr>)}</tbody></table>
          : <p>No pending candidate versions.</p>}
      </details>
      {runId == null && <button className="bw-button" type="button" disabled={busy || state.pending_evidence <= 0} onClick={() => start()}>Start local learning</button>}
      {runId == null && state.replayable_cloud_run_id && <button className="bw-button" type="button" disabled={busy}
        onClick={() => start(state.replayable_cloud_run_id!)}>Review failed cloud run locally</button>}
      {runId != null && state.active_learning_source === "local" && !local &&
        <button type="button" className="bw-button" disabled={busy} onClick={() => void refresh({ action: "heartbeat", run_id: runId }, true)}>Resume local review</button>}
      {local && local.id === runId && <>
        <h3>Local candidate review</h3>
        <p>{local.evaluation.versions.length} version(s) in the claimed snapshot · {local.evaluation.observations} evidence observations · mean observations per version {number(local.evaluation.mean)}.</p>
        <p>The server independently validates the submitted versions against current evidence.</p>
        {scope === "tenant" && <label className="bw-field">Observation to nominate <select value={pattern}
          onChange={e => setPattern(e.target.value as InsightPattern | "")}>
          <option value="">None</option><option value="pattern/net_outflow">Net outflow</option><option value="pattern/spending_growth">Spending growth</option>
        </select></label>}
        <p>{unmetered ? "Personal or resumed run · cost unavailable." : "Deterministic local evaluation · no provider cost."}</p>
        <button type="button" className="bw-button" disabled={busy || analyzing} onClick={() =>
          submit({ action: "complete", run_id: local.id, accounting: unmetered ? "personal_unmetered" : "deterministic",
            proposal: { action: "validate_candidates", versions: local.evaluation.versions, ...(scope === "tenant" && pattern ? { pattern } : {}) } })}>Submit for validation</button>
        <button type="button" className="bw-link-button" disabled={busy} onClick={() => submit({ action: "heartbeat", run_id: local.id })}>Renew local lease</button>
        {device && <div><p>The optional personal review sends the three built-in synthetic examples to {destination(device)}.</p>
          <button type="button" disabled={analyzing || busy} className="bw-button" onClick={() => void reviewFixture()}>Review synthetic cases with this connection</button>
          <p role="status">{analyzing ? "Reviewing synthetic cases…" : review}</p></div>}
      </>}
      {runId != null && <button type="button" className="bw-link-button" disabled={busy} onClick={() => {
        agent.current?.abort(); submit({ action: "cancel", run_id: runId });
      }}>Cancel active run</button>}
      <Configuration key={`${state.learning_interval_seconds}:${state.cloud_fallback_enabled}`} state={state} busy={busy} submit={submit} />
      <RunHistory state={state} />
      <form onSubmit={event => { event.preventDefault(); setConfirmVersion(Number(rollback)); }}>
        <fieldset disabled={busy || runId != null}><legend>Rollback</legend>
          <label className="bw-field">Restore knowledge version <input type="number" min="0" step="1" required value={rollback}
            onChange={e => { setRollback(e.target.value); setConfirmVersion(null); }} /></label>
          {confirmVersion == null ? <button className="bw-link-button">Review rollback</button> :
            <button className="bw-button" type="button" onClick={() => submit({ action: "rollback", version: confirmVersion })}>Confirm rollback of version {confirmVersion}</button>}
        </fieldset>
      </form>
    </>}
  </>;
}

export function LearningControlCenter({ token }: { token: string }) {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<LearningScope>("tenant");
  return <details className="bw-panel" onToggle={event => {
    if (event.target === event.currentTarget) setOpen(event.currentTarget.open);
  }}><summary>Learning Control Center</summary>
    {open && <><label className="bw-field">Learning scope <select value={scope} onChange={e => setScope(e.target.value as LearningScope)}>
      <option value="tenant">My tenant</option><option value="global">Global reviewed knowledge</option>
    </select></label><ScopePanel key={scope} scope={scope} token={token} /></>}
  </details>;
}
