// AI Insight's device route on BillieWeather Mac Dev App (loaded dynamically behind DEVELOPER_AI from
// AskBilliePanel). With a valid device route (tested provider + consent to its destination), the answer
// streams from that provider with a Stop button. Without one, the server conversation is shown as before.
// A failure is reported with its classified error; switching to BillieWeather AI is the person's choice.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AiProviderError, type AiMessage } from "../../services/ai/contract";
import { PROVIDER_INFO } from "../../services/ai/registry";
import { askDevice, selectPolicy, developerAiOn, conversationTasks, FEATURES, resolveFeature, subscribeRoute, type ConversationFeature, type StoredRoute } from "../../services/ai/router";
import { useI18n } from "../../i18n";
import { fill, useAiDevCopy } from "../../i18n/aiDev";
import { ErrorDetail, errorText, SummaryPreview, useDeviceRoute, useFinancialSummary, useRouteAccount } from "./shared";
import { useAccount } from "../../hooks/useAccount";
import { useDeveloperAiLedgerSwitch } from "./devSwitch";

/** AI Insight 2.0 §6: the device conversation hands the ledger summary to a device provider, so it is
 * Developer AI Ledger Access. It is shown only while the account looks like an operator with the ledger
 * switch on (a UI hint from the cached account); the authorization itself happens at the execution
 * boundary (services/ai/router.ts#execute → ledgerAccess.ts), which re-verifies with the server. */
export default function DeviceAsk({ server }: { server: ReactNode }) {
  const x = useAiDevCopy();
  const accountId = useRouteAccount();
  const { account, offline } = useAccount();
  const [ledgerOn] = useDeveloperAiLedgerSwitch(Boolean(account?.developmentOperator && !offline), accountId);
  const [feature, setFeature] = useState<ConversationFeature>("insight");
  const route = useDeviceRoute(accountId, feature);
  const [, redraw] = useState(0);
  useEffect(() => subscribeRoute(() => redraw(v => v + 1)), []);
  const choice = resolveFeature(accountId, feature);
  const selector = developerAiOn() && accountId && <label className="bw-field">Task <select value={feature}
    onChange={event => setFeature(event.target.value as ConversationFeature)}>
    {conversationTasks.map(id => <option key={id} value={id}>{FEATURES[id]}</option>)}</select></label>;
  const [useServer, setUseServer] = useState(false);
  useEffect(() => { setUseServer(false); }, [accountId, feature, route?.provider, route?.model]);
  if (choice === "disabled") return <>{selector}<p>Optional AI is disabled for this task.</p></>;
  if (!route || !ledgerOn) return <>{selector}{server}</>;
  if (useServer) {
    return (
      <>
        {selector}{server}
        <button type="button" className="bw-link-button" data-ai-back-to-device onClick={() => setUseServer(false)}>{fill(x.ask.backToDevice, { provider: PROVIDER_INFO[route.provider].name })}</button>
      </>
    );
  }
  return <>{selector}<DeviceConversation key={JSON.stringify([accountId, feature, route])} owner={accountId!} feature={feature} route={route}
    onUseServer={() => setUseServer(true)} onStale={() => { if (accountId) selectPolicy(accountId, feature, "managed"); }} /></>;
}

function DeviceConversation({ route, owner, feature, onUseServer, onStale }: {
  owner: string; feature: ConversationFeature; route: StoredRoute; onUseServer: () => void; onStale: () => void;
}) {
  const x = useAiDevCopy();
  const { m, locale } = useI18n();
  const text = m.modules.assistant.chat;
  const summary = useFinancialSummary(feature);
  const provider = PROVIDER_INFO[route.provider].name;
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<{ question: string; answer: string }[]>([]);
  const [streaming, setStreaming] = useState<{ question: string; answer: string } | null>(null);
  const [failure, setFailure] = useState<AiProviderError | null>(null);
  const [stopped, setStopped] = useState(false);
  const pending = useRef<AbortController | null>(null);
  // Set when the provider's saved configuration changed since consent; the route is dropped once the
  // refusal has been shown, and AI Insight returns to BillieWeather AI until the person consents again.
  const staleRoute = useRef(false);
  useEffect(() => () => pending.current?.abort(), []);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const question = draft.trim();
    if (pending.current || !question) return;
    const controller = new AbortController();
    pending.current = controller;
    setFailure(null); setStopped(false); setStreaming({ question, answer: "" });
    const history: AiMessage[] = turns.slice(-5).flatMap((turn) => [{ role: "user" as const, content: turn.question }, { role: "assistant" as const, content: turn.answer }]);
    try {
      const result = await askDevice({
        owner, feature, route, question, history, summary, locale, signal: controller.signal,
        onDelta: (delta) => setStreaming((current) => (current ? { ...current, answer: current.answer + delta } : current)),
      }, { onStaleRoute: () => staleRoute.current = true });
      setTurns((previous) => [...previous.slice(-5), { question, answer: result.text }]);
      setDraft("");
    } catch (error) {
      const classified = error instanceof AiProviderError ? error : new AiProviderError("unknown");
      if (classified.code === "cancelled" || controller.signal.aborted) setStopped(true);
      else setFailure(classified);
    } finally {
      setStreaming(null);
      if (pending.current === controller) pending.current = null;
    }
  }

  return (
    <form onSubmit={(event) => void send(event)} data-ai-device-route={route.provider}>
      <p className="bw-caption" data-ai-via>{fill(x.ask.via, { provider, model: route.model })}</p>
      <SummaryPreview text={summary} />
      <div role="log" aria-live="polite">
        {turns.map((turn, index) => <div key={index}><p><strong>{turn.question}</strong></p><p>{turn.answer}</p></div>)}
        {streaming && <div data-ai-streaming><p><strong>{streaming.question}</strong></p><p>{streaming.answer || x.ask.sending}</p></div>}
      </div>
      <label className="bw-field"><span>{text.question}</span><textarea value={draft} maxLength={2000} disabled={streaming !== null} onChange={(event) => setDraft(event.target.value)} /></label>
      <div className="bw-db-actions">
        {streaming
          ? <button type="button" className="bw-button bw-button-outline" onClick={() => pending.current?.abort()}>{x.ask.stop}</button>
          : <button type="submit" className="bw-button" disabled={!draft.trim()}>{text.send}</button>}
      </div>
      {stopped && <p className="bw-caption" role="status">{x.ask.stopped}</p>}
      {failure && (
        <div data-ai-device-failure={failure.code}>
          {failure.detail === "sensitive_content" || failure.detail === "config_changed"
            ? <p role="alert" data-ai-refusal={failure.detail}>{errorText(x, failure)}</p>
            : <><p role="alert">{fill(x.ask.failed, { provider, error: errorText(x, failure) })}</p><ErrorDetail code={failure.code} detail={failure.detail} /></>}
          {failure.detail !== "sensitive_content" && (
            <button type="button" className="bw-button bw-button-outline bw-button-small" onClick={() => (staleRoute.current ? onStale() : onUseServer())}>{x.ask.useServer}</button>
          )}
        </div>
      )}
    </form>
  );
}
