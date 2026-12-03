// The website's Billie Command panel: the top-bar input plus an expandable result panel directly below
// it. Everything shown comes from server events (BillieCommand::Gateway): progress rows appear only when
// the stage they name has actually happened, results are the server's typed cards, and nothing is
// written unless the server asks for, and receives, a confirmation. The local parser (@nlae/core) only
// contributes an optional candidate plan (`client_plan`) that the server validates like any other.

import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { CommandMessages } from "../messages";
import {
  CommandTransportError, conversationId, createCommandClient, currentPage, newRequestId, resetConversationId, sameSitePath, sequencer,
  type CommandClient, type CommandEndpoints, type CommandEvent, type InterpretBody,
} from "./commandClient";
import { fill, type PanelMessages } from "./panelMessages";
import { fromMinor, toMinor } from "../intelligence/actionLanguage";

type Card = Record<string, unknown>;
type Field = { field: string; code: string; type?: string; options?: Array<{ value: string; label: string }>; value?: string };
type StageKey = "received" | "understanding" | "checking" | "executing" | "saved" | "completed";
type StageState = "done" | "active" | "waiting" | "failed";
interface Stage { key: StageKey; state: StageState }
type Phase = "idle" | "running" | "clarify" | "confirm" | "done" | "failed" | "cancelled" | "undone";

export interface PanelState {
  open: boolean;
  phase: Phase;
  stages: Stage[];
  route: string | null;
  intent: string | null;
  executionId: string | null;
  cards: Card[];
  /** HYBRID: what the question part already answered (read-only), shown above the proposed change. */
  answers: Card[];
  fields: Field[];
  question: string | null;
  confirmation: { risk: string; level: string; undo: string; token: string } | null;
  stale: boolean;
  undoToken: string | null;
  committed: boolean | null;
  mutated: boolean;
  /** A confirmation was asked for: this command changes data. */
  writes: boolean;
  code: string | null;
}

export const INITIAL: PanelState = {
  open: false, phase: "idle", stages: [], route: null, intent: null, executionId: null, cards: [], answers: [], fields: [], question: null,
  confirmation: null, stale: false, undoToken: null, committed: null, mutated: false, writes: false, code: null,
};

type Action = { type: "start" } | { type: "event"; event: CommandEvent } | { type: "close" } | { type: "transport"; code: string; committed: boolean | null } | { type: "busy" };

const finishActive = (stages: Stage[]): Stage[] => stages.map((s) => (s.state === "active" || s.state === "waiting" ? { ...s, state: "done" } : s));

function setStage(stages: Stage[], key: StageKey, state: StageState): Stage[] {
  const index = stages.findIndex((s) => s.key === key);
  if (index >= 0) return stages.map((s, i) => (i === index ? { ...s, state } : s));
  return [...finishActive(stages), { key, state }];
}

const asCards = (payload: CommandEvent["payload"]): Card[] => {
  const cards = payload?.cards;
  return Array.isArray(cards) ? (cards.filter((c) => c && typeof c === "object") as Card[]) : [];
};

/** Applies one server event to the panel state. Pure, so the mapping is testable on its own. */
export function reduce(state: PanelState, action: Action): PanelState {
  switch (action.type) {
    case "start": return { ...INITIAL, open: true, phase: "running" };
    case "close": return { ...state, open: false };
    case "busy": return state;
    case "transport": return { ...state, open: true, phase: "failed", code: action.code, committed: action.committed, stages: state.stages.map((s) => (s.state === "active" ? { ...s, state: "failed" } : s)) };
    case "event": break;
  }
  const event = action.event;
  const params = event.params ?? {};
  const payload = event.payload ?? {};
  const next: PanelState = { ...state, open: true, executionId: event.execution_id ?? state.executionId };
  switch (event.event) {
    case "command.received":
      return { ...next, stages: setStage(setStage(next.stages, "received", "done"), "understanding", "active") };
    case "intent.resolving":
      return { ...next, route: typeof params.route === "string" ? params.route : next.route, stages: setStage(next.stages, "understanding", "active") };
    case "intent.resolved": {
      const intents = Array.isArray(params.intents) ? params.intents : [];
      return { ...next, intent: typeof intents[0] === "string" ? intents[0] : null, route: typeof params.route === "string" ? params.route : next.route,
        stages: setStage(setStage(next.stages, "understanding", "done"), "checking", "active") };
    }
    case "parameters.resolved": case "entities.resolved": case "command.validating":
      return { ...next, stages: setStage(next.stages, "checking", "active") };
    case "command.clarification_required":
      return { ...next, phase: "clarify", stages: setStage(next.stages, "checking", "waiting"), stale: params.code === "stale_preview",
        fields: Array.isArray(payload.fields) ? (payload.fields as Field[]) : [], question: typeof params.question === "string" ? params.question : null,
        intent: typeof params.intent === "string" ? params.intent : next.intent };
    case "command.confirmation_required":
      return { ...next, phase: "confirm", writes: true, stages: setStage(next.stages, "checking", "waiting"), cards: asCards(payload), answers: asCards({ cards: payload.answers } as CommandEvent["payload"]), stale: params.code === "stale_preview",
        confirmation: { risk: String(payload.risk ?? "low"), level: String(payload.confirmation ?? "confirm"), undo: String(payload.undo ?? "available"), token: String(payload.token ?? "") } };
    case "command.executing":
      return { ...next, stages: setStage(next.stages, "executing", "active") };
    case "command.committed":
      return { ...next, committed: true, stages: setStage(setStage(next.stages, "executing", "done"), "saved", "done") };
    case "command.completed": {
      const committed = payload.committed === true;
      const undo = payload.undo as { token?: unknown } | null | undefined;
      const stages = committed ? setStage(next.stages, "saved", "done") : setStage(next.stages, "completed", "done");
      return { ...next, phase: "done", stages: finishActive(stages), cards: asCards(payload).length ? asCards(payload) : next.cards, committed,
        mutated: committed && payload.replayed !== true, undoToken: typeof undo?.token === "string" ? undo.token : null, confirmation: null };
    }
    case "command.failed":
      return { ...next, phase: "failed", code: typeof params.code === "string" ? params.code : null,
        committed: typeof payload.committed === "boolean" ? payload.committed : null,
        stages: next.stages.map((s) => (s.state === "active" || s.state === "waiting" ? { ...s, state: "failed" } : s)) };
    case "command.cancelled":
      return { ...next, phase: "cancelled", committed: false, confirmation: null, stages: finishActive(next.stages) };
    case "command.undone":
      return { ...next, phase: "undone", undoToken: null, mutated: true };
    case "command.recovered":
      return event.status === "completed" ? { ...next, phase: "done", stages: finishActive(next.stages) }
        : { ...next, phase: "failed", code: typeof params.code === "string" ? params.code : (event.status ?? null), committed: false };
    default:
      return next;
  }
}

/** Failures where a conversation can still help (the command itself could not be understood or run).
 * Exported so another BillieCommand-aware surface with its own Q&A fallback (CategoriesAssistant.tsx)
 * can reuse the same classification instead of inventing its own. */
export const ASK_BILLIE_CODES = new Set(["unsupported", "unsupported_command", "ai_invalid_result", "no_match", "not_found", "module_unavailable"]);
const READ_CARDS = new Set(["query", "list", "forecast"]);

/**
 * "Continue in Ask Billie": opens the page's global Ask Billie panel through its own launcher and puts ONLY the typed
 * text in its question box as an unsent draft (no results, no financial data); the person sends it. Without the panel
 * on the page (feature off), opens AI Insight instead. Never opens anything on its own.
 */
export function continueInAskBillie(text: string, navigate: (url: string) => void, root: ParentNode = document): "widget" | "page" {
  const widget = root.querySelector("[data-ask-billie-widget]");
  const launcher = widget?.querySelector<HTMLButtonElement>("[data-abw-launcher]");
  const box = widget?.querySelector<HTMLTextAreaElement | HTMLInputElement>("[data-abw-input]");
  if (launcher && box && !launcher.hidden) {
    if (launcher.getAttribute("aria-expanded") !== "true") launcher.click();
    if (!box.disabled) {
      box.value = text.slice(0, 500);
      box.dispatchEvent(new Event("input", { bubbles: true }));
      box.focus();
    }
    return "widget";
  }
  navigate("/app/insights");
  return "page";
}

export interface CommandPanelProps {
  locale: string;
  strings: CommandMessages;
  panel: PanelMessages;
  endpoints: CommandEndpoints;
  csrfToken: () => string | null;
  /** The local parser's plan for this text, or null. Only a plan with status "ready" is sent. */
  localPlan?: (text: string) => Promise<unknown>;
  fetch?: typeof fetch;
  navigate?: (url: string) => void;
  reload?: () => void;
  pathname?: string;
  client?: CommandClient;
  /** Replaceable in tests; defaults to continueInAskBillie. */
  askBillie?: (text: string) => void;
}

export function CommandPanel(props: CommandPanelProps) {
  const p = props.panel;
  const [state, dispatch] = useReducer(reduce, INITIAL);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [acknowledged, setAcknowledged] = useState(false);
  /** Preview edits (billie-actions/1): applied by the server to the plan at confirmation, no model call. */
  const [edits, setEdits] = useState<BatchEdit[]>([]);
  useEffect(() => { setEdits([]); }, [state.confirmation?.token]);
  const input = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const executionRef = useRef<string | null>(null);
  const lastInput = useRef("");
  const id = useId();
  const navigate = props.navigate ?? ((url: string) => window.location.assign(url));
  const askBillie = props.askBillie ?? ((value: string) => void continueInAskBillie(value, navigate));

  const [notice, setNotice] = useState<string | null>(null);
  const client = useMemo(() => props.client ?? createCommandClient({ endpoints: props.endpoints, csrfToken: props.csrfToken, fetch: props.fetch }), []); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = useCallback((event: CommandEvent) => {
    if (event.execution_id) executionRef.current = event.execution_id;
    dispatch({ type: "event", event });
    if (event.event === "command.completed") {
      const cards = asCards(event.payload);
      const target = cards.length === 1 && cards[0].type === "navigation" ? sameSitePath(cards[0].url) : null;
      if (target) navigate(target);
    }
  }, [navigate]);

  const failTransport = (error: unknown, committed: boolean | null) => {
    const status = error instanceof CommandTransportError ? error.status : null;
    dispatch({ type: "transport", code: status === 401 ? "unauthenticated" : status === 429 ? "rate_limited" : "network", committed });
  };

  /** Runs a POST that returns {events}; a lost response is recovered from the execution's stored state. */
  const exchange = async (work: () => Promise<CommandEvent[]>, mayCommit: boolean) => {
    setBusy(true);
    const seq = sequencer(apply);
    try {
      (await work()).forEach(seq.push);
    } catch (error) {
      const executionId = executionRef.current;
      if (mayCommit && executionId) {
        try {
          const recovered = sequencer(apply);
          (await client.recover(executionId)).forEach(recovered.push);
          return;
        } catch {
          // fall through: the outcome is unknown
        }
      }
      failTransport(error, mayCommit ? null : false);
    } finally {
      setBusy(false);
    }
  };

  const run = async (raw: string) => {
    const value = raw.trim();
    if (!value || busy) return;
    lastInput.current = value;
    setNotice(null);
    executionRef.current = null;
    setAnswers({});
    setAcknowledged(false);
    dispatch({ type: "start" });
    setBusy(true);
    let plan: unknown = null;
    try {
      plan = props.localPlan ? await props.localPlan(value) : null;
    } catch {
      plan = null;
    }
    const ready = plan && typeof plan === "object" && (plan as { status?: unknown }).status === "ready";
    const seq = sequencer(apply);
    const body: InterpretBody = {
      request_id: newRequestId(), schema_version: "1.0", input: value, locale: props.locale, client: "web",
      context: { current_page: currentPage(props.pathname ?? window.location.pathname), conversation_id: conversationId() }, ...(ready ? { client_plan: plan } : {}),
    };
    try {
      const terminal = await client.interpret(body, seq.push);
      if (!terminal) {
        const executionId = executionRef.current;
        if (executionId) {
          const recovered = sequencer(apply);
          (await client.recover(executionId)).forEach(recovered.push);
        } else {
          // The stream ended before any execution existed: ask again with the SAME request id. The server never
          // interprets a request id twice; it answers with that request's stored state.
          const again = sequencer(apply);
          const settled = await client.interpret(body, again.push).catch(() => false);
          const recoveredId = executionRef.current as string | null;
          if (!settled && recoveredId) (await client.recover(recoveredId)).forEach(sequencer(apply).push);
          // Interpreting never writes: without a confirmation nothing can have been saved.
          else if (!settled) dispatch({ type: "transport", code: "network", committed: false });
        }
      }
    } catch (error) {
      failTransport(error, false);
    } finally {
      setBusy(false);
    }
  };

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    void run(text);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const native = event.nativeEvent as globalThis.KeyboardEvent;
    if (event.key === "Enter") {
      // Never submit while an input method is composing (Chinese, Japanese, Korean...).
      if (composing.current || native.isComposing || native.keyCode === 229) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      submit();
    } else if (event.key === "Escape") {
      dispatch({ type: "close" });
    }
  };

  // ⌘K / Ctrl+K focuses the bar from anywhere; Escape inside the panel closes it.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Focus: the first control of a question or a confirmation; back to the input when finished.
  useEffect(() => {
    if (state.phase === "clarify" || state.phase === "confirm") {
      panelRef.current?.querySelector<HTMLElement>("[data-autofocus], select, input, button.nlae-primary")?.focus();
    } else if (["done", "failed", "cancelled", "undone"].includes(state.phase)) {
      input.current?.focus();
    }
  }, [state.phase, state.executionId]);

  const close = () => {
    dispatch({ type: "close" });
    input.current?.focus();
  };

  const statusText = (() => {
    const last = state.stages[state.stages.length - 1];
    if (state.phase === "failed") return p.failed.title;
    if (state.phase === "done") return state.committed ? p.done.saved : p.done.answered;
    if (!last) return state.phase === "running" ? p.running : "";
    return stageLabel(last, state, p);
  })();

  return (
    <div className="bw-command-inner bwc" onKeyDown={(event) => { if (event.key === "Escape" && state.open) { event.stopPropagation(); close(); } }}>
      <form className="nlae-form bwc-form" role="search" onSubmit={submit}>
        <label className="nlae-visually-hidden" htmlFor={`${id}-input`}>{p.inputLabel}</label>
        <div className="nlae-field">
          <input
            ref={input} id={`${id}-input`} className="nlae-input" type="text" autoComplete="off" spellCheck={false} maxLength={500}
            placeholder={p.placeholder} value={text} aria-controls={`${id}-panel`} aria-expanded={state.open}
            onChange={(event) => setText(event.target.value)} onKeyDown={onKeyDown}
            onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
          />
          <kbd className="nlae-hint" aria-hidden="true">⌘K</kbd>
        </div>
        <button type="submit" className="nlae-button nlae-primary" disabled={busy || !text.trim()}>{p.execute}</button>
      </form>
      <p className="nlae-visually-hidden" role="status" aria-live="polite">{statusText}</p>
      {state.open && (
        <div className="bwc-panel" id={`${id}-panel`} ref={panelRef} role="region" aria-label={p.inputLabel} aria-busy={busy}>
          <div className="bwc-head">
            {state.intent ? <strong>{p.intents[state.intent as keyof PanelMessages["intents"]] ?? state.intent}</strong> : <span>{p.running}</span>}
            <button type="button" className="bwc-close" onClick={close} aria-label={p.close} title={p.close}>×</button>
          </div>
          {state.stages.length > 0 && (
            <ol className="bwc-stages" aria-label={p.running}>
              {state.stages.map((stage) => (
                <li key={stage.key} className={`bwc-stage is-${stage.state}`} data-stage={stage.key} data-state={stage.state}>
                  <span className="bwc-mark" aria-hidden="true">{stage.state === "done" ? "✓" : stage.state === "failed" ? "!" : stage.state === "waiting" ? "…" : "◌"}</span>
                  <span>{stageLabel(stage, state, p)}</span>
                </li>
              ))}
            </ol>
          )}
          {state.phase === "clarify" && (
            <Clarification state={state} p={p} answers={answers} setAnswers={setAnswers} busy={busy}
              onContinue={() => state.executionId && void exchange(() => client.clarify(state.executionId!, answers), false)} />
          )}
          {state.phase === "confirm" && state.confirmation && (
            <div className={`bwc-confirm nlae-risk-${state.confirmation.risk}`} data-confirm>
              <p className="bwc-title">{p.confirm.title}</p>
              {state.stale && <p className="nlae-warning-text" role="alert">{p.confirm.stale}</p>}
              {state.answers.length > 0 && (
                <div className="bwc-answers" data-answers>
                  <p className="bwc-title">{p.intelligence.answer}</p>
                  <Cards cards={state.answers} p={p} locale={props.locale} />
                </div>
              )}
              <div className="bwc-cards">
                {state.cards.map((card, index) => (card.type === "account_batch"
                  ? <AccountBatchEditor key={`${state.confirmation!.token}-${index}`} card={card} p={p} locale={props.locale} onChange={setEdits} />
                  : <CardView key={index} card={card} p={p} locale={props.locale} />))}
              </div>
              {state.confirmation.risk === "high" && <p className="bwc-danger-text">{p.confirm.high}</p>}
              {state.confirmation.undo === "unavailable" && <p className="nlae-muted">{p.confirm.undoUnavailable}</p>}
              {state.confirmation.level === "explicit" && (
                <label className="bwc-ack"><input type="checkbox" data-autofocus checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} /> {p.confirm.acknowledge}</label>
              )}
              <div className="nlae-actions">
                <button type="button" className={`nlae-button ${state.confirmation.risk === "high" ? "nlae-danger" : "nlae-primary"}`}
                  disabled={busy || (state.confirmation.level === "explicit" && !acknowledged)}
                  onClick={() => state.executionId && void exchange(() => client.confirm(state.executionId!, state.confirmation!.token, acknowledged, edits.length ? edits : undefined), true)}>
                  {busy ? p.confirm.saving : p.confirm.confirm}
                </button>
                <button type="button" className="nlae-button" disabled={busy} onClick={() => state.executionId && void exchange(() => client.cancel(state.executionId!), false)}>{p.confirm.cancel}</button>
              </div>
            </div>
          )}
          {state.phase === "done" && (
            <div className="bwc-result" data-result>
              <Cards cards={state.cards} p={p} locale={props.locale} />
              {state.committed && <p className="bwc-ok">{p.done.saved}</p>}
              {!state.committed && lastInput.current && state.cards.some((card) => READ_CARDS.has(String(card.type))) && (
                <div className="nlae-actions">
                  <button type="button" className="nlae-button" data-ask-billie-handoff onClick={() => askBillie(lastInput.current)}>{p.done.askBillie}</button>
                </div>
              )}
              {state.undoToken && (
                <div className="nlae-actions">
                  <button type="button" className="nlae-button" disabled={busy} onClick={() => void exchange(() => client.undo(state.undoToken!), true)}>{p.done.undo}</button>
                </div>
              )}
            </div>
          )}
          {state.phase === "undone" && <p className="bwc-ok" data-undone>{p.done.undone}</p>}
          {["done", "undone", "cancelled", "failed", "clarify"].includes(state.phase) && (
            <div className="nlae-actions">
              <button type="button" className="nlae-button" data-new-conversation disabled={busy} onClick={() => {
                const old = conversationId();
                void client.resetConversation(old).catch(() => false).finally(() => { resetConversationId(); setNotice(p.intelligence.conversationReset); });
              }}>{p.intelligence.newConversation}</button>
              {notice && <span role="status" className="nlae-muted">{notice}</span>}
            </div>
          )}
          {state.phase === "cancelled" && <p data-cancelled>{p.done.cancelled}</p>}
          {state.phase === "failed" && (
            <div className="bwc-failed" role="alert" data-failed={state.code ?? ""}>
              <p className="bwc-title">{p.failed.title}</p>
              <p>{failureText(state.code, p)}</p>
              <p className="bwc-committed" data-committed={String(state.committed)}>
                {state.committed === true ? p.failed.committedYes : state.committed === false ? p.failed.committedNo : p.failed.committedUnknown}
              </p>
              <div className="nlae-actions">
                {state.code === "ai_not_allowed" && <a className="nlae-button" href="/app/settings/privacy">{p.failed.settings}</a>}
                {state.committed !== true && lastInput.current && <button type="button" className="nlae-button" disabled={busy} onClick={() => void run(lastInput.current)}>{p.failed.retry}</button>}
                {state.committed !== true && lastInput.current && ASK_BILLIE_CODES.has(state.code ?? "") && (
                  <button type="button" className="nlae-button" data-ask-billie-handoff onClick={() => askBillie(lastInput.current)}>{p.done.askBillie}</button>
                )}
              </div>
            </div>
          )}
          {state.mutated && (
            <p className="bw-command-refresh" role="status">
              <span>{props.strings.messages.page_outdated}</span>
              <button type="button" className="nlae-button" onClick={() => (props.reload ?? (() => window.location.reload()))()}>{props.strings.messages.refresh}</button>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function stageLabel(stage: Stage, state: PanelState, p: PanelMessages): string {
  switch (stage.key) {
    case "received": return p.stages.received;
    case "understanding": {
      const route = state.route ? p.routes[state.route as keyof PanelMessages["routes"]] : null;
      const base = stage.state === "done" && state.intent ? fill(p.stages.understood, { intent: p.intents[state.intent as keyof PanelMessages["intents"]] ?? state.intent }) : p.stages.understanding;
      return route ? `${base} · ${route}` : base;
    }
    case "checking":
      if (stage.state === "waiting") return state.phase === "confirm" ? p.stages.awaitingConfirmation : p.stages.waiting;
      return p.stages.checking;
    // "Saving" only for confirmed changes; reads are looked up.
    case "executing": return state.writes ? p.stages.executing : p.stages.running;
    case "saved": return p.stages.saved;
    case "completed": return p.stages.completed;
  }
}

function failureText(code: string | null, p: PanelMessages): string {
  const codes = p.failed.codes as Record<string, string>;
  if (code && codes[code]) return codes[code];
  return fill(p.failed.generic, { code: code ?? "?" });
}

function fieldName(field: string, p: PanelMessages): string {
  const base = field.split(".").pop() ?? field;
  return (p.fields as Record<string, string>)[base] ?? base;
}

/** Exported so another BillieCommand-aware surface (CategoriesAssistant.tsx) can render the same
 * clarification question/fields this panel does, instead of a second implementation. */
export function Clarification(props: { state: PanelState; p: PanelMessages; answers: Record<string, string>; setAnswers: (a: Record<string, string>) => void; busy: boolean; onContinue: () => void }) {
  const { state, p, answers } = props;
  if (!state.executionId || state.fields.length === 0) {
    return (
      <div className="bwc-clarify" data-clarify>
        {state.question && <p className="bwc-title">{state.question === "intent_create_or_query" ? p.intelligence.createOrQuery : (p.intelligence.questions as Record<string, string>)[state.question] ?? state.question}</p>}
        <p>{p.clarify.rephrase}</p>
      </div>
    );
  }
  const codes = p.clarify.codes as Record<string, string>;
  const complete = state.fields.every((f) => (answers[f.field] ?? "").trim() !== "");
  return (
    <form className="bwc-clarify" data-clarify onSubmit={(event) => { event.preventDefault(); if (complete && !props.busy) props.onContinue(); }}>
      <p className="bwc-title">{p.clarify.title}</p>
      {state.stale && <p className="nlae-warning-text">{p.confirm.stale}</p>}
      {state.fields.map((field) => {
        const label = fill(codes[field.code] ?? p.clarify.codes.generic, { field: fieldName(field.field, p), value: field.value ?? "" });
        const fieldId = `bwc-${field.field.replace(/\W/g, "-")}`;
        return (
          <div className="bwc-question" key={field.field}>
            <label htmlFor={fieldId}>{label}</label>
            {field.options && field.options.length > 0 ? (
              <select id={fieldId} value={answers[field.field] ?? ""} onChange={(event) => props.setAnswers({ ...answers, [field.field]: event.target.value })}>
                <option value="">{p.card.none}</option>
                {field.options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            ) : (
              <input id={fieldId} type="text" maxLength={200} value={answers[field.field] ?? ""} onChange={(event) => props.setAnswers({ ...answers, [field.field]: event.target.value })} />
            )}
          </div>
        );
      })}
      <div className="nlae-actions">
        <button type="submit" className="nlae-button nlae-primary" disabled={!complete || props.busy}>{p.clarify.continue}</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- cards

const str = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : typeof value === "number" ? String(value) : null);

export function money(amount: unknown, currency: unknown, locale: string): string {
  const value = str(amount);
  if (value === null) return "—";
  const code = str(currency);
  if (!code) return value;
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency: code }).format(Number(value));
  } catch {
    return `${code} ${value}`;
  }
}

function DetailsLink({ card, p }: { card: Card; p: PanelMessages }) {
  const url = sameSitePath(card.url);
  return url ? <a className="bwc-link" href={url}>{p.card.details}</a> : null;
}

function Cards({ cards, p, locale }: { cards: Card[]; p: PanelMessages; locale: string }) {
  if (cards.length === 0) return null;
  return <div className="bwc-cards">{cards.map((card, index) => <CardView key={index} card={card} p={p} locale={locale} />)}</div>;
}

function metricLabel(metric: unknown, p: PanelMessages): string {
  const key = str(metric) ?? "";
  const metrics = p.metrics as Record<string, string>;
  return metrics[key] ?? (key.startsWith("accounts") ? p.metrics.accounts : key);
}

function Row({ label, value }: { label: string; value: string | null }) {
  if (value === null) return null;
  return <div><dt>{label}</dt><dd>{value}</dd></div>;
}

function BudgetBasis({ card, p }: { card: Card; p: PanelMessages }) {
  if (card.entity !== "budget" || !card.basis || typeof card.basis !== "object") return null;
  const basis = card.basis as Card;
  const label = basis.source === "budget" ? p.card.currentBudget
    : basis.source === "spending.query" && basis.period === "last_month" ? p.card.previousMonthSpending : null;
  const currency = basis.currency ?? card.currency;
  if (!label || typeof basis.amount !== "string" || !/^-?\d{1,18}(?:\.\d{1,6})?$/.test(basis.amount)
    || typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return null;
  return <dl className="nlae-args"><Row label={label} value={`${currency} ${basis.amount}`} /></dl>;
}

export function CardView({ card, p, locale }: { card: Card; p: PanelMessages; locale: string }) {
  const type = str(card.type);
  const currency = card.currency;
  if (type === "transaction") {
    const kind = str(card.transaction_type) === "income" ? p.types.income : p.types.expense;
    return (
      <section className="bwc-card" data-card="transaction">
        <div className="bwc-card-head"><span className="bwc-name">{str(card.merchant) ?? str(card.description) ?? kind}</span><strong className="bwc-amount">{money(card.amount, currency, locale)}</strong></div>
        <dl className="nlae-args">
          <Row label={p.card.amount} value={kind} />
          <Row label={p.card.category} value={str(card.category_label) ?? str(card.category)} />
          <Row label={p.card.account} value={str(card.account)} />
          <Row label={p.card.date} value={str(card.date)} />
        </dl>
        {card.assumed_account === true && <p className="nlae-muted">{p.card.assumedAccount}</p>}
        <DetailsLink card={card} p={p} />
      </section>
    );
  }
  if (type === "batch") {
    const items = Array.isArray(card.items) ? (card.items as Card[]) : [];
    const totals = Array.isArray(card.totals) ? (card.totals as Card[]) : [];
    return (
      <section className="bwc-card" data-card="batch">
        <div className="bwc-card-head"><span className="bwc-name">{fill(p.card.entries, { count: str(card.count) ?? items.length })}</span></div>
        <ul className="bwc-list">
          {items.map((item, i) => (
            <li key={i}><span className="bwc-name">{str(item.merchant) ?? str(item.description)}</span><span className="nlae-muted">{[str(item.category_label), str(item.account), str(item.date)].filter(Boolean).join(" · ")}</span><strong className="bwc-amount">{money(item.amount, item.currency, locale)}</strong></li>
          ))}
        </ul>
        {totals.map((total, i) => <p key={i} className="bwc-total"><span>{p.card.total}</span><strong>{money(total.amount, total.currency, locale)}</strong></p>)}
      </section>
    );
  }
  if (type === "transfer") {
    return (
      <section className="bwc-card" data-card="transfer">
        <div className="bwc-card-head"><span className="bwc-name">{str(card.from)} → {str(card.to)}</span><strong className="bwc-amount">{money(card.amount, currency, locale)}</strong></div>
        <dl className="nlae-args"><Row label={p.card.date} value={str(card.date)} /></dl>
        <p className="nlae-muted" data-internal>{p.card.internal}</p>
      </section>
    );
  }
  if (type === "query") {
    const period = card.period as Card | undefined;
    const breakdown = Array.isArray(card.breakdown) ? (card.breakdown as Card[]) : [];
    const missing = Number(card.missing ?? 0);
    const from = period ? str(period.from) : null;
    const to = period ? str(period.to) : null;
    return (
      <section className="bwc-card" data-card="query">
        <div className="bwc-card-head">
          <span className="bwc-name">{[metricLabel(card.metric, p), str(card.category_label), str(card.label), str(card.query)].filter(Boolean).join(" · ")}</span>
        </div>
        <p className="bwc-figure" data-figure>{str(card.amount) !== null ? money(card.amount, currency, locale) : p.card.unknown}</p>
        {str(card.amount) === null && str(card.known_amount) !== null && <p className="nlae-muted">{fill(p.card.knownSoFar, { amount: money(card.known_amount, currency, locale) })}</p>}
        {missing > 0 && <p className="nlae-warning-text">{fill(p.card.incomplete, { count: missing })}</p>}
        {period && <p className="nlae-muted">{from ? `${from} – ${to ?? ""}` : p.card.allTime}{card.count !== undefined ? ` · ${fill(p.card.count, { count: str(card.count) ?? 0 })}` : ""}</p>}
        {!period && card.count !== undefined && <p className="nlae-muted">{fill(p.card.count, { count: str(card.count) ?? 0 })}</p>}
        {breakdown.length > 0 && (
          <ul className="bwc-list">
            {breakdown.map((row, i) => <li key={i}><span className="bwc-name">{metricLabel(row.label ?? row.key, p)}</span><strong className="bwc-amount">{money(row.amount, currency, locale)}</strong></li>)}
          </ul>
        )}
        <DetailsLink card={card} p={p} />
      </section>
    );
  }
  if (type === "account_batch") {
    const items = (Array.isArray(card.items) ? card.items : []) as BatchItem[];
    const chosen = items.filter((item) => item.selected && item.entity !== "payment_instrument");
    return (
      <section className="bwc-card" data-card="account_batch">
        <div className="bwc-card-head"><span className="bwc-name">{p.intelligence.accounts}</span></div>
        <ul className="bwc-list">
          {chosen.map((item) => {
            const f = (name: string) => item.fields[name]?.value ?? null;
            const amount = item.entity === "credit_facility" ? f("outstanding_balance") : f("balance");
            const cards = items.filter((c) => c.selected && c.depends_on?.includes(item.ref)).map((c) => c.fields.label?.value).filter(Boolean);
            return (
              <li key={item.ref}>
                <span className="bwc-name">{f("name")}</span>
                <span className="nlae-muted">{[f("institution"), f("currency"), item.entity === "credit_facility" && f("credit_limit") ? `${p.intelligence.fields.credit_limit} ${money(f("credit_limit"), f("currency"), locale)}` : null, cards.join(", ") || null].filter(Boolean).join(" · ")}</span>
                <strong className="bwc-amount">{amount === null ? p.intelligence.unknown : money(amount, f("currency"), locale)}</strong>
              </li>
            );
          })}
        </ul>
        <DetailsLink card={card} p={p} />
      </section>
    );
  }
  if (type === "list") {
    const items = Array.isArray(card.items) ? (card.items as Card[]) : [];
    const totals = Array.isArray(card.totals) ? (card.totals as Card[]) : [];
    return (
      <section className="bwc-card" data-card="list">
        <div className="bwc-card-head"><span className="bwc-name">{metricLabel(card.metric, p)}</span><span className="nlae-badge">{str(card.count) ?? items.length}</span></div>
        <ul className="bwc-list">
          {items.map((item, i) => (
            <li key={i}>
              <span className="bwc-name">{str(item.label)}</span>
              {str(item.sub) && <span className="nlae-muted">{str(item.sub)}</span>}
              {item.spent !== undefined ? <strong className="bwc-amount">{fill(p.card.spent, { spent: money(item.spent, item.currency, locale), amount: money(item.amount, item.currency, locale) })}</strong>
                : item.amount !== undefined ? <strong className="bwc-amount">{item.amount === null ? p.card.unknown : money(item.amount, item.currency ?? currency, locale)}</strong> : null}
            </li>
          ))}
        </ul>
        {totals.map((total, i) => <p key={i} className="bwc-total"><span>{str(total.key) ? metricLabel(total.key, p) : p.card.total}</span><strong>{money(total.amount, total.currency, locale)}</strong></p>)}
        <DetailsLink card={card} p={p} />
      </section>
    );
  }
  if (type === "change") {
    const changes = Array.isArray(card.changes) ? (card.changes as Card[]) : [];
    return (
      <section className={`bwc-card${card.destructive === true ? " is-destructive" : ""}`} data-card="change">
        <div className="bwc-card-head"><span className="bwc-name">{str(card.label) ?? str(card.query) ?? (changes.length > 1 ? fill(p.card.changes, { count: str(card.count) ?? changes.length }) : "")}</span></div>
        {card.destructive === true && <p className="bwc-danger-text">{p.card.destructive}</p>}
        <ul className="bwc-list bwc-changes">
          {changes.map((change, i) => (
            <li key={i}>
              <span className="bwc-name">{str(change.label) ?? fieldName(str(change.field) ?? "", p)}</span>
              <span><span className="nlae-muted">{str(change.before) ?? p.card.none}</span> → <strong>{str(change.after) ?? p.card.none}</strong></span>
            </li>
          ))}
        </ul>
        <BudgetBasis card={card} p={p} />
        {card.count !== undefined && changes.length > 1 && <p className="nlae-muted">{fill(p.card.changes, { count: str(card.count) ?? changes.length })}</p>}
        <DetailsLink card={card} p={p} />
      </section>
    );
  }
  if (type === "forecast") {
    const lowest = card.lowest as Card | undefined;
    const series = Array.isArray(card.series) ? (card.series as Card[]).map((point) => Number(point.amount)).filter((n) => Number.isFinite(n)) : [];
    const warnings = Array.isArray(card.evidence_warnings) ? card.evidence_warnings.filter((v): v is string => typeof v === "string" && v.length > 0) : [];
    const verdict = card.shortfall === true ? fill(p.forecast.shortfallYes, { date: str(card.shortfall_on) ?? "" })
      : card.shortfall === false ? fill(p.forecast.shortfallNo, { days: str(card.days) ?? "" }) : (warnings.length && card.balance_available ? null : p.forecast.shortfallUnknown);
    return (
      <section className="bwc-card" data-card="forecast">
        <div className="bwc-card-head"><span className="bwc-name">{fill(p.forecast.title, { days: str(card.days) ?? "" })}</span></div>
        {verdict && <p className={card.shortfall === true ? "bwc-danger-text" : ""} data-shortfall={String(card.shortfall ?? "unknown")}>{verdict}</p>}
        {warnings.map((warning) => <p key={warning}>{warning}</p>)}
        {series.length > 1 && <Sparkline values={series} />}
        <dl className="nlae-args">
          <Row label={p.forecast.current} value={str(card.current) ? money(card.current, currency, locale) : null} />
          <Row label={p.forecast.projected} value={str(card.projected) ? money(card.projected, currency, locale) : null} />
          <Row label={p.forecast.lowest} value={lowest ? `${money(lowest.amount, currency, locale)} · ${str(lowest.date) ?? ""}` : null} />
        </dl>
        <DetailsLink card={card} p={p} />
      </section>
    );
  }
  if (type === "navigation") {
    const url = sameSitePath(card.url);
    return <section className="bwc-card" data-card="navigation">{url ? <a className="bwc-link" href={url}>{p.card.open}</a> : null}</section>;
  }
  return null;
}

function Sparkline({ values }: { values: number[] }) {
  const width = 240;
  const height = 40;
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 0);
  const span = max - min || 1;
  const x = (i: number) => (i / (values.length - 1)) * width;
  const y = (v: number) => height - ((v - min) / span) * height;
  const points = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  return (
    <svg className="bwc-spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <line x1="0" x2={width} y1={y(0)} y2={y(0)} className="bwc-spark-zero" />
      <polyline points={points} className="bwc-spark-line" />
    </svg>
  );
}

// ---------------------------------------------------------------- editable account.create_batch preview

export type BatchEdit = { ref: string; field: string; value: string } | { ref: string; selected: boolean };
type BatchField = { value?: string | null; state?: string; editable?: boolean; note?: string };
type BatchItem = { ref: string; entity: string; selected: boolean; depends_on?: string[]; unknown?: string[]; settles?: { currency?: string; mode?: string } | null; fields: Record<string, BatchField> };

const EDITABLE_BY_ENTITY: Record<string, string[]> = {
  account: ["name", "institution", "currency", "balance"],
  credit_facility: ["name", "institution", "currency", "credit_limit", "available_credit", "outstanding_balance"],
  payment_instrument: ["label", "currency"],
};

/**
 * The person's own review of account.create_batch: every proposed record, editable fields, a checkbox per
 * record (a card follows its credit line: turning the line off turns its cards off; turning a card on turns
 * its line on), derived utilized credit and the facts kept unknown. Reports the edits as billie-actions/1
 * edits; the server re-validates the edited plan and executes that, not the original proposal.
 */
export function AccountBatchEditor({ card, p, locale, onChange }: { card: Card; p: PanelMessages; locale: string; onChange(edits: BatchEdit[]): void }) {
  const original = (Array.isArray(card.items) ? card.items : []) as BatchItem[];
  const [selected, setSelected] = useState<Record<string, boolean>>(() => Object.fromEntries(original.map((i) => [i.ref, i.selected])));
  const [values, setValues] = useState<Record<string, Record<string, string>>>({});
  const value = (item: BatchItem, name: string) => values[item.ref]?.[name] ?? item.fields[name]?.value ?? "";
  const i18n = p.intelligence;

  useEffect(() => {
    const deselect: BatchEdit[] = [];
    const select: BatchEdit[] = [];
    for (const item of original) if (selected[item.ref] !== item.selected) (selected[item.ref] ? select : deselect).push({ ref: item.ref, selected: selected[item.ref] });
    const fields: BatchEdit[] = Object.entries(values).flatMap(([ref, map]) => Object.entries(map).map(([field, v]) => ({ ref, field, value: v })));
    onChange([...deselect, ...select, ...fields]);
  }, [selected, values]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (item: BatchItem, on: boolean) => setSelected((old) => {
    const next = { ...old, [item.ref]: on };
    if (!on) for (const other of original) if (other.depends_on?.includes(item.ref)) next[other.ref] = false;
    if (on) for (const dep of item.depends_on ?? []) next[dep] = true;
    return next;
  });
  const edit = (item: BatchItem, name: string, v: string) => setValues((old) => ({ ...old, [item.ref]: { ...(old[item.ref] ?? {}), [name]: v } }));
  const utilized = (item: BatchItem) => {
    const limit = toMinor(value(item, "credit_limit"));
    const available = toMinor(value(item, "available_credit"));
    return limit !== null && available !== null && available >= 0n && available <= limit ? fromMinor(limit - available) : null;
  };
  const top = original.filter((item) => item.entity !== "payment_instrument");
  return (
    <section className="bwc-card" data-card="account_batch">
      <div className="bwc-card-head"><span className="bwc-name">{i18n.accounts}</span></div>
      {top.map((item) => {
        const cards = original.filter((c) => c.entity === "payment_instrument" && c.depends_on?.includes(item.ref));
        const currency = value(item, "currency");
        const unknowns = (item.unknown ?? []).filter((u) => u !== "last4").map((u) => (i18n.facts as Record<string, string>)[u] ?? u);
        return (
          <fieldset key={item.ref} className="bwc-batch-item" data-ref={item.ref} data-entity={item.entity} disabled={false}>
            <legend><label><input type="checkbox" checked={selected[item.ref]} onChange={(e) => toggle(item, e.target.checked)} /> {i18n.include}: <b>{value(item, "name")}</b></label></legend>
            <div className="bwc-batch-grid">
              {EDITABLE_BY_ENTITY[item.entity].map((name) => (
                <label key={name}>{(i18n.fields as Record<string, string>)[name] ?? name}
                  <input value={value(item, name)} placeholder={i18n.unknown} disabled={!selected[item.ref]} inputMode={/balance|credit/.test(name) ? "decimal" : undefined}
                    onChange={(e) => edit(item, name, e.target.value)} />
                </label>
              ))}
              {item.entity === "credit_facility" && (
                <div className="bwc-derived"><span>{i18n.fields.utilized_credit}</span><strong data-utilized>{utilized(item) === null ? i18n.unknown : money(utilized(item), currency, locale)}</strong><small>{i18n.derived}</small></div>
              )}
            </div>
            {cards.length > 0 && (
              <ul className="bwc-list" aria-label={i18n.cardOn}>
                {cards.map((c) => (
                  <li key={c.ref} data-ref={c.ref}>
                    <label><input type="checkbox" checked={selected[c.ref]} onChange={(e) => toggle(c, e.target.checked)} /> {value(c, "label")}</label>
                    {c.settles?.currency && <span className="nlae-muted">{fill(i18n.settles, { mode: c.settles.mode === "partial" ? i18n.partly : i18n.fully, currency: c.settles.currency })}</span>}
                  </li>
                ))}
              </ul>
            )}
            {cards.length > 0 && <p className="nlae-muted">{i18n.needsLine}</p>}
            {unknowns.length > 0 && <p className="nlae-muted" data-unknown>{fill(i18n.keptUnknown, { fields: unknowns.join(", ") })}</p>}
          </fieldset>
        );
      })}
    </section>
  );
}
