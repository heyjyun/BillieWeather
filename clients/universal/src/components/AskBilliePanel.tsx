import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { readEvents, monthlyLabels, renderMonthly, renderNarrative, renderResponse, responseBlocks, type BlockAction } from "../../../../public/billie-response.mjs";
import { useAccount } from "../hooks/useAccount";
import { useI18n } from "../i18n";
import { useAskBillieCopy, type AskBillieCopy } from "../i18n/askBillie";
import { askWebsiteLedger, type ChatAnswer, type ChatMessage } from "../services/aiConversation";
import { fetchAiStatus, writeAskBilliePermission, type AiStatus, type AskBillieState } from "../services/aiStatus";
import { openExternal } from "../services/session";
import { API_ORIGIN } from "../services/account";
import { DEVELOPER_AI } from "../services/ai/contract";
import { BrandMark } from "./BrandMark";
import { VoiceInputButton } from "./VoiceInputButton";

// Ask Billie in the apps (macOS and Windows): the same yellow floating assistant as the website
// (public/ask-billie-widget.{js,css}), on every signed-in page. It uses only the server's BillieWeather AI
// (through services/aiStatus and services/aiConversation), never a personal AI Connection. Whether Billie may read the person's
// financial records is the account's permission (asked once, then Settings › Privacy & Permissions ›
// Ask Billie); the server decides the mode of every answer.
//
// Mac Dev App only: the Assistant page can also route a question through a tested, consented device
// provider. Public builds never load that module (DEVELOPER_AI is false at build time).
const DeviceAsk = DEVELOPER_AI ? lazy(() => import("./ai/DeviceAsk")) : null;

const OPEN_EVENT = "billie:ask-billie-open";
/** Opens the floating assistant from anywhere in the app (e.g. the Assistant page). */
export function openAskBillie() { window.dispatchEvent(new Event(OPEN_EVENT)); }

const PLACEHOLDER_EVENT = "billie:ask-billie-placeholder";
/** AI Insight 2.0 §7: shows `text` as the floating panel's compose-box placeholder (gray hint text —
 * never the actual value, so it is always editable and never overwrites anything typed) for as long as
 * the calling page stays mounted; pass `undefined` (or let the component unmount) to go back to the
 * default placeholder. Deliberately separate from `openAskBillie()`: a page may want to refresh the
 * suggestion once it finishes loading without re-opening a panel the person already dismissed this
 * visit. */
export function setAskBilliePlaceholder(text: string | undefined) {
  window.dispatchEvent(new CustomEvent<string | undefined>(PLACEHOLDER_EVENT, { detail: text }));
}

/** The Assistant page's Ask Billie card: opens the floating assistant (and, in the Dev app, the device route). */
function Narrative({ answer, monthly, layout }: Pick<ChatAnswer, "answer" | "monthly" | "layout">) {
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    renderNarrative(node, answer);
    const labels = monthlyLabels(layout);
    if (labels && monthly) renderMonthly(node, labels, monthly.currency, monthly.rows);
  }, [answer, monthly, layout]);
  return <div className="abw-bubble" ref={ref} />;
}

/** One assistant turn rendered from billie-response/1 blocks with the website's component registry
 * (public/billie-response.mjs): the same stored payload renders the same components on both. Blocks render
 * only for a final answer (final=false while streaming); restored turns (historical) have inert options. */
export function ResponseView({ answer, response, final, historical, onAction }: { answer: string; response?: unknown; final: boolean; historical?: boolean; onAction?: (action: BlockAction) => void }) {
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (node) renderResponse(node, answer, response, { final, historical: historical === true, onAction });
  }, [answer, response, final, historical, onAction]);
  return <div className="abw-bubble" ref={ref} />;
}

/** Whether a result carries structured blocks this client renders (otherwise the legacy fields are shown). */
export function hasBlocks(result: Pick<ChatAnswer, "response">) {
  return responseBlocks(result.response).length > 0;
}

export function AskBilliePanel() {
  const { offline, getToken } = useAccount();
  const { m } = useI18n();
  const text = m.modules.assistant.chat;
  const t = useAskBillieCopy();
  const online = !offline && Boolean(getToken?.());
  const server = online
    ? <button type="button" className="bw-button bw-button-outline" onClick={openAskBillie}>{t.launcher}</button>
    : <p className="bw-caption">{t.offline}</p>;
  return <section className="bw-panel" aria-labelledby="ask-website-ledger">
    <h2 id="ask-website-ledger">{text.title}</h2>
    <p>{text.scope}</p>
    {DeviceAsk ? <Suspense fallback={null}><DeviceAsk server={server} /></Suspense> : server}
  </section>;
}

/** The floating launcher and panel, mounted once by the signed-in shell. */
export function AskBillieFloating({ openSettings }: { openSettings?: () => void }) {
  const { account, getToken, offline } = useAccount();
  const baseCopy = useAskBillieCopy();
  const [placeholderOverride, setPlaceholderOverride] = useState<string | undefined>(undefined);
  const t = placeholderOverride ? { ...baseCopy, placeholder: placeholderOverride } : baseCopy;
  const [open, setOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const launcher = useRef<HTMLButtonElement>(null);
  const token = offline ? null : getToken?.() ?? null;
  useEffect(() => {
    const show = () => setOpen(true);
    const setPlaceholder = (event: Event) => setPlaceholderOverride((event as CustomEvent<string | undefined>).detail);
    window.addEventListener(OPEN_EVENT, show);
    window.addEventListener(PLACEHOLDER_EVENT, setPlaceholder);
    return () => { window.removeEventListener(OPEN_EVENT, show); window.removeEventListener(PLACEHOLDER_EVENT, setPlaceholder); };
  }, []);
  const close = () => { setOpen(false); launcher.current?.focus({ preventScroll: true }); };
  return (
    <div className={`abw${open && maximized ? " abw-maximized" : ""}`} id="ask-billie-widget" data-ask-billie-widget>
      <button ref={launcher} type="button" className="abw-launcher" aria-controls="ask-billie-panel" aria-expanded={open} title={t.launcher} onClick={() => (open ? close() : setOpen(true))}>
        <BrandMark /><span className="bw-sr-only">{t.launcher}</span>
      </button>
      <section className="abw-panel" id="ask-billie-panel" role="dialog" aria-modal="false" aria-labelledby="abw-panel-title" aria-hidden={!open} inert={!open}
        onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); close(); } }}>
        <header className="abw-head">
          <span className="abw-mark"><BrandMark /></span>
          <div className="abw-head-text"><h2 id="abw-panel-title">{t.title}</h2><small>{t.subtitle}</small></div>
          <div className="abw-head-actions">
            <button type="button" className="abw-icon" aria-pressed={maximized} aria-label={maximized ? t.restore : t.expand} title={maximized ? t.restore : t.expand} onClick={() => setMaximized((was) => !was)}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></svg>
            </button>
            <button type="button" className="abw-icon" aria-label={t.minimize} title={t.minimize} onClick={close}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M5 12h14" /></svg>
            </button>
          </div>
        </header>
        <div className="abw-body">
          {token
            ? <Conversation key={account?.ownerId || account?.email} token={token} active={open} t={t} openSettings={openSettings && (() => { setOpen(false); openSettings(); })} />
            : <p className="abw-status" role="status">{t.offline}</p>}
        </div>
      </section>
    </div>
  );
}

type Turn = { question: string; result: ChatAnswer };

/** The real conversation logic (status, permission consent, sending, suggestions, history), shared by
 * the floating widget above and the inline "Plan with Billie" panel (components/PlanWithBillie.tsx) —
 * one assistant architecture, two places to show it (spec §3.2: "do not introduce a second independent
 * assistant architecture"). */
export function Conversation({ token, active, t, openSettings, suggestions: suggestionsOverride, seed, onSeedUsed }: {
  token: string; active: boolean; t: AskBillieCopy; openSettings?: () => void; suggestions?: readonly string[];
  /** Pre-fills the compose box from elsewhere on the page (e.g. a template's "Ask Billie" action) and
   * focuses it; never sent automatically, so a person always reviews it first. */
  seed?: string | null; onSeedUsed?: () => void;
}) {
  const { locale } = useI18n();
  const [status, setStatus] = useState<AiStatus | null | undefined>(undefined);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [partial, setPartial] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  const [error, setError] = useState("");
  const pending = useRef<AbortController | null>(null);
  const loaded = useRef(false);
  const log = useRef<HTMLDivElement>(null);
  // What was typed before voice input started, restored if it ends without a result (denied,
  // failed, or cancelled) so a person's half-written question is never silently lost.
  const stashedDraft = useRef<string | null>(null);
  const sendRef = useRef<((question: string) => Promise<void>) | null>(null);
  const questionInput = useRef<HTMLTextAreaElement>(null);

  const load = useCallback(async () => {
    const request = new AbortController();
    const result = await fetchAiStatus(token, undefined, request.signal);
    setStatus(result);
  }, [token]);
  useEffect(() => { if (active && !loaded.current) { loaded.current = true; void load(); } }, [active, load]);
  useEffect(() => () => { pending.current?.abort(); pending.current = null; }, []);
  useEffect(() => { log.current?.scrollTo?.({ top: log.current.scrollHeight }); }, [turns, busy]);

  const ask: AskBillieState | undefined = status?.askBillie;
  const decided = Boolean(ask && ask.permission !== "not_configured");
  const canSend = Boolean(ask?.available && decided && status?.conversation);
  const showPrompt = Boolean(ask && ask.permission === "not_configured" && ask.reason !== "ai_disabled");
  const unavailable = status === null ? t.reasons.unavailable
    : ask && !ask.available && ask.reason !== "permission_required" ? t.reasons[ask.reason ?? "unavailable"]
    : status && !ask ? t.reasons.unavailable : "";

  useEffect(() => {
    // Waits for the compose box to actually be usable (status loaded, permission decided) before
    // consuming the seed -- focusing a disabled textarea is a silent no-op, and consuming it earlier
    // would drop the text with no way to recover it once the box opens up.
    if (seed === null || seed === undefined || !canSend) return;
    setDraft(seed);
    questionInput.current?.focus({ preventScroll: true });
    onSeedUsed?.();
  }, [seed, canSend]); // eslint-disable-line react-hooks/exhaustive-deps

  async function decide(state: "allowed" | "denied") {
    if (busy) return;
    setBusy(true); setError("");
    const saved = await writeAskBilliePermission(token, state);
    if (!saved) setError(t.prompt.error);
    // The route can change with the permission (tool-capable vs. general), so read the whole status again.
    await load();
    setBusy(false);
  }

  async function send(question: string) {
    question = question.trim();
    if (pending.current || !question || !canSend || !status?.conversation) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true); setError(""); setAsking(question); setPartial(""); setDraft("");
    try {
      // Earlier answers that used financial data are never sent again once access is off.
      const history = turns.filter(({ result }) => ask?.financialAccess || !result.financial).slice(-5);
      const messages: ChatMessage[] = history.flatMap(({ question, result }) => [{ role: "user", content: question }, { role: "assistant", content: result.answer, turnToken: result.turnToken }]);
      messages.push({ role: "user", content: question });
      const result = await askWebsiteLedger(token, status.conversation.route_key, messages, request.signal, async response => {
        let done: unknown;
        await readEvents(response, (event, payload) => {
          if (request.signal.aborted) return;
          if (event === "error") throw new Error("unavailable");
          if (event === "done") done = payload;
          if (event === "delta" && typeof payload.text === "string") {
            const delta = payload.text;
            setPartial(previous => (previous + delta).slice(0, 8000));
          }
        });
        return done;
      });
      if (!request.signal.aborted) { setTurns((previous) => [...previous.slice(-11), { question, result }]); setDraft(""); }
    } catch (failure) {
      if (request.signal.aborted) return;
      setDraft(question);
      setError(t.error);
      // The permission, route or service changed elsewhere (Settings, the website, another device).
      if (failure instanceof Error && (failure.message === "route_changed" || failure.message === "permission_required")) void load();
    } finally {
      if (!request.signal.aborted) { setBusy(false); setAsking(null); }
      if (pending.current === request) pending.current = null;
    }
  }

  // Block actions (public/billie-response.mjs ACTIONS): ask a clarification option, open a same-site source.
  const onAction = useCallback((action: BlockAction) => {
    if (action.type === "ask") void sendRef.current?.(action.text);
    else if (action.type === "open_source") openExternal(new URL(action.url, API_ORIGIN).href);
  }, []);
  sendRef.current = send;

  const money = (micros: number) => new Intl.NumberFormat(locale, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(micros / 1_000_000);
  return <>
    {decided && ask && <p className={`abw-perm${ask.financialAccess ? " is-on" : ""}`} role="status">{t.status[ask.permission]}</p>}
    <div className="abw-scroll" ref={log}>
      {showPrompt && <div className="abw-consent" role="group" aria-labelledby="abw-consent-title">
        <h3 id="abw-consent-title">{t.prompt.title}</h3>
        <p>{t.prompt.body.replace("{service}", status?.conversation?.provider ?? "BillieWeather AI")}</p>
        <p className="abw-hint">{t.prompt.note}</p>
        <div className="abw-consent-actions">
          <button type="button" className="abw-consent-allow" disabled={busy} onClick={() => decide("allowed")}>{t.prompt.allow}</button>
          <button type="button" className="abw-consent-deny" disabled={busy} onClick={() => decide("denied")}>{t.prompt.deny}</button>
        </div>
      </div>}
      <div className="abw-log" role="log" aria-live="polite" aria-label={t.title}>
        {turns.length === 0 && asking === null && !showPrompt && <p className="abw-empty">{t.empty}</p>}
        {turns.map(({ question, result }, index) => <div key={index} className="abw-turn">
          <div className="abw-message abw-message-user"><span className="abw-author">{t.you}</span><div className="abw-bubble">{question}</div></div>
          <div className="abw-message abw-message-assistant">
            <span className="abw-author">{t.billie}{result.financial && <span className="abw-badge">{t.financialOn}</span>}</span>
            {hasBlocks(result)
              ? <ResponseView answer={result.answer} response={result.response} final historical={index < turns.length - 1} onAction={onAction} />
              : <>
                <Narrative answer={result.answer} monthly={result.monthly} layout={result.layout} />
                {result.monthly && result.layout === undefined && <table className="bw-table"><caption>{result.monthly.currency}</caption><tbody>
                  {result.monthly.rows.map((row) => <tr key={row.month}><td>{row.month}</td><td>{row.income}</td><td>{row.expenses}</td></tr>)}
                </tbody></table>}
                {result.notices.map((notice) => <p key={notice} className="abw-notice" role="note">{notice}</p>)}
                {result.sources.map((url) => <button key={url} type="button" className="bw-link-button" onClick={() => openExternal(url)}>↗</button>)}
              </>}
            {result.disclaimer && <p className="abw-disclaimer" role="note">{result.disclaimer}</p>}
            <p className="abw-notice">{result.provider}{result.tokens !== undefined && ` · ${result.tokens} tokens`}{result.costMicros !== undefined && ` · ${result.costKind === "actual" ? t.reportedCost : t.estimatedCost} ${money(result.costMicros)}`}</p>
          </div>
        </div>)}
        {asking !== null && <div className="abw-turn abw-pending">
          <div className="abw-message abw-message-user"><span className="abw-author">{t.you}</span><div className="abw-bubble">{asking}</div></div>
          <div className="abw-message abw-message-assistant"><span className="abw-author">{t.billie}</span>{partial ? <ResponseView answer={partial} final={false} /> : <div className="abw-bubble"><span className="abw-typing" role="status" aria-label={t.thinking}><i /><i /><i /></span></div>}</div>
        </div>}
      </div>
      {turns.length === 0 && canSend && (suggestionsOverride ?? status?.suggestions ?? []).length > 0 && <div className="abw-suggestions">
        {(suggestionsOverride ?? status!.suggestions!).map((suggestion) => <button key={suggestion} type="button" disabled={busy} onClick={() => send(suggestion)}>{suggestion}</button>)}
      </div>}
    </div>
    <form className="abw-form" onSubmit={(event) => { event.preventDefault(); void send(draft); }}>
      <label className="bw-sr-only" htmlFor="abw-question">{t.placeholder}</label>
      <textarea id="abw-question" ref={questionInput} rows={2} maxLength={2000} value={draft} placeholder={t.placeholder} disabled={!canSend || busy}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(draft); } }} />
      <VoiceInputButton className="abw-voice" disabled={!canSend || busy}
        onInterim={(text) => { if (stashedDraft.current === null) stashedDraft.current = draft; setDraft(text); }}
        onResult={(text) => { stashedDraft.current = null; void send(text); }}
        onStateChange={(state) => {
          if ((state === "idle" || state === "denied" || state === "error") && stashedDraft.current !== null) {
            setDraft(stashedDraft.current); stashedDraft.current = null;
          }
        }} />
      {asking !== null ? <button type="button" className="abw-send" onClick={() => {
        pending.current?.abort();
        pending.current = null;
        setDraft(asking);
        setAsking(null);
        setPartial("");
        setBusy(false);
      }}>{t.cancel}</button> : <button type="submit" className="abw-send" disabled={!canSend || busy || !draft.trim()}>{t.send}</button>}
    </form>
    {(error || unavailable) && <p className="abw-status" role="alert">{error || unavailable}</p>}
    <footer className="abw-foot">
      {openSettings ? <button type="button" className="abw-settings-link" onClick={openSettings}>{t.privacySettings}</button> : <span />}
      <button type="button" className="abw-clear" disabled={busy || turns.length === 0} onClick={() => setTurns([])}>{t.clear}</button>
    </footer>
  </>;
}
