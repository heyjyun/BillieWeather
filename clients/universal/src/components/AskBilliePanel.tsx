import { AsyncButton, StatusIndicator, useInteractionCopy } from "./Interaction";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useAccount } from "../hooks/useAccount";
import { useI18n } from "../i18n";
import { askWebsiteLedger, type ChatAnswer, type ChatMessage } from "../services/aiConversation";
import { fetchAiStatus, type AiStatus } from "../services/aiStatus";
import { openExternal } from "../services/session";
import { DEVELOPER_AI } from "../services/ai/contract";

// Mac Dev App only: a tested, consented device route answers instead of the server. Public builds never
// load this module (DEVELOPER_AI is false at build time), so they always use the server route below.
const DeviceAsk = DEVELOPER_AI ? lazy(() => import("./ai/DeviceAsk")) : null;

type Connection = NonNullable<AiStatus["conversation"]>;

export function AskBilliePanel() {
  const { account, getToken, offline } = useAccount();
  const { m } = useI18n();
  const text = m.modules.assistant.chat;
  const token = offline ? null : getToken?.();
  const server = token ? <Conversation key={account?.ownerId || account?.email} token={token} /> : <p className="bw-caption">{text.offline}</p>;
  return <section className="bw-panel" aria-labelledby="ask-website-ledger">
    <h2 id="ask-website-ledger">{text.title}</h2>
    <p>{text.scope}</p>
    {DeviceAsk
      ? <Suspense fallback={null}><DeviceAsk server={server} /></Suspense>
      : server}
  </section>;
}

function Conversation({token}: {token: string}) {
  const copy = useInteractionCopy();
  const { m, locale } = useI18n();
  const text = m.modules.assistant.chat;
  const [opened, setOpened] = useState(false);
  const [connection, setConnection] = useState<Connection>();
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [consented, setConsented] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<{question: string; result: ChatAnswer}[]>([]);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => {
    setOpened(false); setBusy(false); setConnection(undefined); setConsented(false); setSuggestions([]);
    setDraft(""); setTurns([]); setError("");
    return () => { pending.current?.abort(); pending.current = null; };
  }, [token]);

  async function connect() {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setOpened(true); setBusy(true); setError("");
    try {
      const status = await fetchAiStatus(token, undefined, request.signal);
      if (request.signal.aborted) return;
      setConnection(status?.conversation);
      setSuggestions(status?.suggestions ?? []);
      if (!status?.conversation) setError(text.unavailable);
    } finally {
      if (!request.signal.aborted) setBusy(false);
      if (pending.current === request) pending.current = null;
    }
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    const question = draft.trim();
    if (pending.current || !question || !connection || !consented) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true); setError("");
    try {
      const messages: ChatMessage[] = turns.slice(-5).flatMap(({question, result}) =>
        [{role: "user", content: question}, {role: "assistant", content: result.answer}]);
      messages.push({role: "user", content: question});
      const result = await askWebsiteLedger(token, connection.route_key, messages, request.signal);
      if (!request.signal.aborted) {
        setTurns(previous => [...previous.slice(-5), {question, result}]);
        setDraft("");
      }
    } catch (failure) {
      if (request.signal.aborted) return;
      if (failure instanceof Error && failure.message === "route_changed") {
        setConsented(false); setConnection(undefined); setTurns([]);
      }
      setError(text.retry);
    } finally {
      if (!request.signal.aborted) setBusy(false);
      if (pending.current === request) pending.current = null;
    }
  }

  return <>
    {!connection && <button type="button" className="bw-button bw-button-outline" disabled={busy} onClick={connect}>{text.open}</button>}
    {opened && connection && <form onSubmit={send}>
      <div role="log" aria-live="polite">{turns.map(({question, result}, index) => <div key={index}>
        <p><strong>{question}</strong></p><p>{result.answer}</p>
        {result.monthly && <table className="bw-table"><caption>{result.monthly.currency}</caption><thead><tr>
          {[text.month, text.income, text.expenses].map(label => <th key={label} scope="col">{label}</th>)}
        </tr></thead><tbody>{result.monthly.rows.map(row => <tr key={row.month}><td>{row.month}</td><td>{row.income}</td><td>{row.expenses}</td></tr>)}</tbody></table>}
        {result.notices.map(notice => <p key={notice} className="bw-caption" role="note">{notice}</p>)}
        {result.disclaimer && <p className="bw-caption" role="note">{result.disclaimer}</p>}
        {result.sources.map(url => <button key={url} type="button" className="bw-link-button" onClick={() => openExternal(url)}>{text.source}</button>)}
        <p className="bw-caption">{result.provider}{result.tokens !== undefined && ` · ${text.tokens.replace("{count}", String(result.tokens))}`}
          {result.costMicros !== undefined && ` · ${text.estimate.replace("{amount}", new Intl.NumberFormat(locale, {style: "currency", currency: "USD", minimumFractionDigits: 4}).format(result.costMicros / 1_000_000))}`}</p>
      </div>)}</div>
      {turns.length === 0 && suggestions.length > 0 && <div className="bw-actions" role="group" aria-label={text.question}>
        {suggestions.map(suggestion => <button key={suggestion} type="button" className="bw-button bw-button-outline bw-button-small" disabled={busy} onClick={() => setDraft(suggestion)}>{suggestion}</button>)}
      </div>}
      <label className="bw-field"><span>{text.question}</span><textarea value={draft} maxLength={2000} disabled={busy} onChange={e => setDraft(e.target.value)} /></label>
      <label><input type="checkbox" checked={consented} disabled={busy} onChange={e => setConsented(e.target.checked)} /> {text.consent.replace("{provider}", connection.provider)}</label>
      <div><AsyncButton type="submit" className="bw-button" pending={busy} loadingLabel={copy.analyze} disabled={!consented || !draft.trim()}>{text.send}</AsyncButton></div>
    </form>}
    {busy && !connection && <StatusIndicator>{text.working}</StatusIndicator>}
    {error && <p role="alert">{error}</p>}
  </>;
}
