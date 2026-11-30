// A. AI Accounts › ChatGPT (Mac Dev App only). Sign in with ChatGPT runs in the native layer
// (src-tauri/src/chatgpt); this card shows its states and never sees a token.
// Flow: Continue with ChatGPT → connecting → waiting_for_authorization (Cancel; a second sign-in is
// refused) → signed-in account → model from chatgpt_list_models → Test connection (real inference) →
// Connected → Use for AI Insight (consent). ChatGPT is "connected" only after that test succeeded.
import { useCallback, useEffect, useRef, useState } from "react";
import { AiProviderError, type AiConnectionState, type AiModel, type NativeChatgptStatus } from "../../services/ai/contract";
import { chatgpt } from "../../services/ai/registry";
import { openExternal } from "../../services/session";
import { fill, useAiDevCopy } from "../../i18n/aiDev";
import { ErrorDetail, ModelPicker, StateBadge, UseForInsight } from "./shared";

export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";
type Api = typeof chatgpt;

export function ChatgptCard({ api = chatgpt }: { api?: Api }) {
  const x = useAiDevCopy();
  const [status, setStatus] = useState<NativeChatgptStatus | null>(null);
  const [failure, setFailure] = useState<AiProviderError | null>(null);
  const [pending, setPending] = useState<"login" | "cancel" | "test" | "switch" | "disconnect" | null>(null);
  const [models, setModels] = useState<AiModel[] | null>(null);
  const [model, setModel] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const loginInFlight = useRef(false);

  const apply = useCallback((next: NativeChatgptStatus) => {
    setStatus(next);
    if (next.selectedModel) setModel((current) => current || next.selectedModel!);
  }, []);
  const fail = (error: unknown) => setFailure(error instanceof AiProviderError ? error : new AiProviderError("unknown"));

  useEffect(() => {
    let live = true;
    let unlisten: (() => void) | undefined;
    api.status().then((next) => { if (live) apply(next); }, (error) => { if (live) fail(error); });
    void api.onStatus((next) => { if (live) apply(next); }).then((stop) => { if (live) unlisten = stop; else stop(); });
    return () => { live = false; unlisten?.(); };
  }, [api, apply]);

  const accountKey = status?.account?.key;
  const state: AiConnectionState = pending === "login" ? "connecting" : pending === "test" ? "testing"
    : !status ? (failure ? "unavailable_here" : "not_connected") : status.supported === false ? "unavailable_here" : status.state;
  const signedIn = Boolean(status?.account) && ["authenticated_no_inference", "testing", "connected", "failed", "usage_limit_reached"].includes(state);

  // The model list comes from the account's own catalog (chatgpt_list_models), loaded once per account.
  useEffect(() => {
    if (!signedIn || !accountKey) { setModels(null); return; }
    let live = true;
    setModels(null);
    api.listModels().then((list) => { if (live) setModels(list); }, (error) => { if (live) { setModels([]); fail(error); } });
    return () => { live = false; };
  }, [api, signedIn, accountKey]);

  async function run<T>(kind: NonNullable<typeof pending>, action: () => Promise<T>): Promise<T | undefined> {
    setFailure(null); setNotice(null); setPending(kind);
    try { return await action(); } catch (error) { fail(error); return undefined; } finally { setPending(null); }
  }

  async function login(key?: string) {
    // One sign-in at a time: a second click (or a second account) while one is open is ignored here,
    // and the native layer refuses it too (login_in_progress).
    if (loginInFlight.current || state === "connecting" || state === "waiting_for_authorization") return;
    loginInFlight.current = true;
    try { const next = await run("login", () => api.beginLogin(key)); if (next) apply(next); } finally { loginInFlight.current = false; }
  }
  const cancel = async () => { const next = await run("cancel", () => api.cancelLogin()); if (next) apply(next); };
  const choose = async (next: string) => { setModel(next); const updated = await run("switch", () => api.selectModel(next)); if (updated) apply(updated); };
  const test = async () => { if (!model) return; const next = await run("test", () => api.test(model)); if (next) apply(next); };
  const switchTo = async (key: string) => { if (key === accountKey) return; setModel(""); const next = await run("switch", () => api.switchAccount(key)); if (next) apply(next); };
  async function disconnect() {
    const result = await run("disconnect", () => api.disconnect(accountKey));
    if (!result) return;
    apply(result.status);
    setModel("");
    setNotice(result.remoteRevoked ? x.chatgpt.revoked : x.chatgpt.notRevoked);
  }

  const busy = pending !== null;
  const loginLocked = busy || state === "connecting" || state === "waiting_for_authorization";
  const connected = state === "connected" && Boolean(status?.verifiedAt);
  return (
    <article className="bw-ai-card" data-ai-provider="chatgpt" data-ai-card-state={state} aria-labelledby="ai-chatgpt-name">
      <header className="bw-ai-card-head"><h4 id="ai-chatgpt-name">{x.chatgpt.name}</h4><StateBadge state={state} /></header>

      {state === "unavailable_here" && <p className="bw-caption">{x.chatgpt.unavailable}</p>}
      {state === "provider_approval_required" && <p className="bw-caption" data-ai-approval>{x.chatgpt.approval}</p>}

      {(state === "not_connected" || state === "connecting" || (state === "failed" && !status?.account)) && (
        <button type="button" className="bw-button bw-button-dark" disabled={loginLocked} aria-busy={state === "connecting"} onClick={() => void login()}>
          {state === "connecting" ? x.chatgpt.connecting : x.chatgpt.continue}
        </button>
      )}
      {state === "waiting_for_authorization" && (
        <div className="bw-db-actions" data-ai-waiting>
          <p className="bw-caption" role="status">{x.chatgpt.waiting}</p>
          <button type="button" className="bw-button bw-button-dark" disabled>{x.chatgpt.continue}</button>
          <button type="button" className="bw-button bw-button-outline" disabled={pending === "cancel"} onClick={() => void cancel()}>{x.chatgpt.cancel}</button>
        </div>
      )}
      {state === "reauthorization_required" && (
        <div data-ai-reauth>
          <p className="bw-caption">{x.chatgpt.reauth}</p>
          <button type="button" className="bw-button bw-button-dark" disabled={loginLocked} onClick={() => void login(accountKey)}>{x.chatgpt.reconnect}</button>
        </div>
      )}
      {state === "usage_limit_reached" && (
        <p className="bw-caption" data-ai-usage-limit>{x.chatgpt.usageLimit}{" "}
          <a href={CHATGPT_USAGE_URL} onClick={(event) => { event.preventDefault(); void openExternal(CHATGPT_USAGE_URL); }}>{x.chatgpt.usageLink} <span aria-hidden="true">↗</span></a>
        </p>
      )}

      {status?.account && state !== "unavailable_here" && (
        <div className="bw-ai-account" data-ai-account={status.account.key}>
          <p><strong>{fill(x.chatgpt.signedInAs, { account: status.account.label })}</strong></p>
          {(status.accounts?.length ?? 0) > 1 && (
            <label className="bw-field"><span>{x.chatgpt.accounts}</span>
              <select value={status.account.key} disabled={busy} aria-label={x.chatgpt.switchAccount} onChange={(event) => void switchTo(event.target.value)}>
                {status.accounts!.map((account) => <option key={account.key} value={account.key}>{account.label}</option>)}
              </select>
            </label>
          )}
          {!status.planUsageGranted && state === "authenticated_no_inference" && <p className="bw-caption" data-ai-plan-usage>{x.chatgpt.planUsage}</p>}
          {signedIn && (
            <>
              {state === "authenticated_no_inference" && <p className="bw-caption">{x.chatgpt.testFirst}</p>}
              {models === null ? <p className="bw-caption">{x.common.loading}</p>
                : <ModelPicker id="chatgpt" models={models} value={model} disabled={busy} onChange={(next) => void choose(next)} />}
              <button type="button" className="bw-button bw-button-outline bw-button-small" disabled={busy || !model} aria-busy={pending === "test"} onClick={() => void test()}>
                {pending === "test" ? x.common.testing : x.common.test}
              </button>
            </>
          )}
          {connected && status.verifiedAt && <p className="bw-caption" data-ai-connected>{x.common.testOk} {fill(x.common.verified, { time: new Date(status.verifiedAt).toLocaleString() })}</p>}
          {connected && <UseForInsight configRevision={status.account && status.selectedModel && status.verifiedAt && status.selectedModel === model ? [status.account.key, status.selectedModel, status.verifiedAt].join("|") : undefined} id="chatgpt" model={model || status.selectedModel || ""} tested={{ state: "connected", verifiedAt: status.verifiedAt }} />}
          <div className="bw-db-actions">
            <button type="button" className="bw-link-button" disabled={loginLocked} onClick={() => void login()}>{x.chatgpt.addAccount}</button>
            <button type="button" className="bw-link-button" disabled={busy} onClick={() => void disconnect()}>{x.chatgpt.disconnect}</button>
          </div>
        </div>
      )}

      {state === "failed" && <ErrorDetail code={status?.errorCode ?? failure?.code} detail={status?.detail ?? failure?.detail} />}
      {state !== "failed" && failure && <ErrorDetail code={failure.code} detail={failure.detail} />}
      {notice && <p className="bw-caption" role="status" data-ai-disconnect>{notice}</p>}
    </article>
  );
}
