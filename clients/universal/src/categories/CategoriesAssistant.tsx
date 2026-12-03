// The docked, inline Billie panel for Categories (spec item 2) — same shape as
// src/recurring/RecurringAssistant.tsx, but wired for real: a typed command goes through the actual,
// centralized BillieCommand protocol (billie-command/1.0, docs/architecture/billie-command.md) —
// interpret -> clarify -> confirm -> execute -> audit (automatic server-side) -> undo — the same
// `@billie/commands` client and `/app/command/v1/...` endpoints (Finance::BillieCommandsController)
// the site-wide command bar (billie-command.js) and Ask Billie's own command proposals already use.
// `tag.create`/`tag.apply`/`category.move` (BillieCommand::Registry, commit 95bf5257) reach a person
// through this panel exactly like every other registered command — there is no second, page-specific
// command engine here. Everything a turn can become (a clarifying question, a confirm card, a done
// result, a failure, an undo) is driven by the SAME `reduce`/`INITIAL` state machine the global command
// bar's own panel runs (packages/billie-commands/src/web/CommandPanel.tsx), reused via `@billie/commands`
// rather than reimplemented here. What had to be built new: turning that single-slot state machine into
// a chat-style transcript of turns (this page's own UI shape, which nothing else needed before), and
// folding a failed command that's really a question (ASK_BILLIE_CODES) into this panel's own Q&A
// fallback in place, instead of handing off to a separate widget the way the global bar's "Continue in
// Ask Billie" does (this panel already has its own `ask()`, so there's nowhere else to hand off to).
import { useRef, useState } from "react";
import {
  ASK_BILLIE_CODES, CardView, Clarification, INITIAL, PANEL_STRINGS, conversationId, fillPanelMessage, newRequestId, reduce, sequencer,
  type CommandClient, type CommandEvent, type InterpretBody, type PanelMessages, type PanelState,
} from "@billie/commands";
import type { CategoriesBackend } from "./backend";
import type { PageMessages } from "./categoriesMessages";

type Turn = { role: "user" | "billie"; text: string } | { role: "command"; state: PanelState };

/** This page's own command-page name in BillieCommand::Registry::PAGES ("categories" ->
 * finance_categories) — fixed, because this panel only ever runs on the Categories page itself (unlike
 * the global command bar, which derives it from the current pathname). */
const CURRENT_PAGE = "categories";

export function CategoriesAssistant({ c, backend, locale, onActionCommitted }: {
  c: PageMessages; backend: CategoriesBackend; locale: string; onActionCommitted: () => void;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const p = PANEL_STRINGS[locale] ?? PANEL_STRINGS.en;

  const askBillie = async (input: string) => {
    let acc = "";
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setTurns((t) => [...t, { role: "billie", text: "" }]);
    await backend.ask(input, (chunk) => {
      acc += chunk;
      setTurns((t) => { const copy = t.slice(); copy[copy.length - 1] = { role: "billie", text: acc }; return copy; });
    }, controller.signal);
  };

  /** Applies one command turn's events through the shared `reduce`, in order (sequencer dedupes/
   * reorders exactly like the global command bar does), appending/replacing that turn in the log. */
  const updateCommandTurn = (executionId: string, apply: (state: PanelState) => PanelState) => {
    setTurns((list) => list.map((turn) => (turn.role === "command" && turn.state.executionId === executionId ? { ...turn, state: apply(turn.state) } : turn)));
  };

  /** Runs a brand-new command turn: interpret, recovering once if the stream ended without a terminal
   * event (same recovery the global panel's CommandPanel.tsx run() performs). A failure the person could
   * instead ask about in plain language (ASK_BILLIE_CODES) folds into this panel's own Q&A, in place —
   * never a second attempt at guessing intent client-side. */
  const runCommand = async (client: CommandClient, input: string) => {
    let state: PanelState = INITIAL;
    const body: InterpretBody = {
      request_id: newRequestId(), schema_version: "1.0", input, locale, client: "web",
      context: { current_page: CURRENT_PAGE, conversation_id: conversationId() },
    };
    try {
      const seq = sequencer((event: CommandEvent) => { state = reduce(state, {type: "event", event}); });
      const terminal = await client.interpret(body, seq.push);
      if (!terminal && state.executionId) {
        const recovered = sequencer((event: CommandEvent) => { state = reduce(state, {type: "event", event}); });
        (await client.recover(state.executionId)).forEach(recovered.push);
      }
    } catch {
      setTurns((t) => [...t, { role: "billie", text: c.assistant.actionUnavailable }]);
      return;
    }
    if (state.phase === "failed" && state.code && ASK_BILLIE_CODES.has(state.code)) {
      await askBillie(input);
      return;
    }
    setTurns((t) => [...t, { role: "command", state }]);
  };

  /** Sends a follow-up (clarify/confirm/cancel/undo) for an existing turn, applying the returned events
   * to that same turn instead of starting a new one. */
  const sendToCommand = async (client: CommandClient, executionId: string, work: (client: CommandClient) => Promise<CommandEvent[]>) => {
    setBusy(true);
    try {
      const seq = sequencer((event: CommandEvent) => updateCommandTurn(executionId, (state) => reduce(state, {type: "event", event})));
      (await work(client)).forEach(seq.push);
    } finally {
      setBusy(false);
    }
  };

  const ask = async (input: string) => {
    setTurns((t) => [...t, { role: "user", text: input }]);
    setBusy(true);
    try {
      if (backend.command) await runCommand(backend.command, input);
      else await askBillie(input);
    } finally {
      setBusy(false);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const input = text.trim();
    if (!input || busy) return;
    setText("");
    void ask(input);
  };

  const suggestions: Array<[string, string]> = [
    [c.assistant.suggestions.biggest, "what's my biggest category this month?"],
    [c.assistant.suggestions.uncategorized, "how many transactions need a category?"],
    [c.assistant.suggestions.create, "create a category called Pets"],
    [c.assistant.suggestions.trend, "is groceries higher than usual?"],
  ];

  return (
    <section className="bw-panel cat-assistant" aria-label={c.assistant.title}>
      <h2 className="cat-assistant-title">{c.assistant.title}</h2>
      <div className="cat-assistant-chips">
        {suggestions.map(([label, prompt]) => (
          <button type="button" key={label} className="bw-button bw-button-small bw-button-outline" onClick={() => void ask(prompt)} disabled={busy}>
            {label}
          </button>
        ))}
      </div>
      {turns.length > 0 && (
        <ul className="cat-assistant-log" aria-live="polite">
          {turns.map((turn, i) => {
            if (turn.role === "command") {
              const executionId = turn.state.executionId;
              return (
                <li key={i} className="cat-assistant-preview">
                  <CommandTurnView state={turn.state} p={p} locale={locale} busy={busy}
                    onClarifyContinue={(answers) => executionId && backend.command && void sendToCommand(backend.command, executionId, (client) => client.clarify(executionId, answers))}
                    onConfirm={(acknowledged) => {
                      if (!executionId || !backend.command || !turn.state.confirmation) return;
                      const client = backend.command;
                      void sendToCommand(client, executionId, (c) => c.confirm(executionId, turn.state.confirmation!.token, acknowledged)).then(onActionCommitted);
                    }}
                    onCancel={() => executionId && backend.command && void sendToCommand(backend.command, executionId, (client) => client.cancel(executionId))}
                    onUndo={() => {
                      if (!executionId || !backend.command || !turn.state.undoToken) return;
                      const client = backend.command;
                      void sendToCommand(client, executionId, (c) => c.undo(turn.state.undoToken!)).then(onActionCommitted);
                    }}
                  />
                </li>
              );
            }
            return <li key={i} className={turn.role === "user" ? "cat-assistant-user" : "cat-assistant-billie"}>{turn.text}</li>;
          })}
        </ul>
      )}
      <form onSubmit={submit} className="cat-assistant-form">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={c.assistant.placeholder} disabled={busy} />
        <button type="submit" className="bw-button bw-button-dark bw-button-small" disabled={busy || !text.trim()}>
          {busy ? c.assistant.thinking : c.assistant.send}
        </button>
      </form>
    </section>
  );
}

/** One command turn's own render, by phase — the same cards (CardView) and clarification UI
 * (Clarification) the global command bar's panel renders, reused rather than redrawn. */
function CommandTurnView({ state, p, locale, busy, onClarifyContinue, onConfirm, onCancel, onUndo }: {
  state: PanelState; p: PanelMessages; locale: string; busy: boolean;
  onClarifyContinue: (answers: Record<string, string>) => void;
  onConfirm: (acknowledged: boolean) => void;
  onCancel: () => void;
  onUndo: () => void;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [acknowledged, setAcknowledged] = useState(false);

  if (state.phase === "clarify") {
    return <Clarification state={state} p={p} answers={answers} setAnswers={setAnswers} busy={busy} onContinue={() => onClarifyContinue(answers)} />;
  }
  if (state.phase === "confirm" && state.confirmation) {
    return (
      <div className={`cat-assistant-command nlae-risk-${state.confirmation.risk}`} data-confirm>
        {state.answers.length > 0 && (
          <div className="cat-assistant-command-answers">
            <p className="bw-caption">{p.intelligence.answer}</p>
            {state.answers.map((card, i) => <CardView key={i} card={card} p={p} locale={locale} />)}
          </div>
        )}
        <div className="bwc-cards">{state.cards.map((card, i) => <CardView key={i} card={card} p={p} locale={locale} />)}</div>
        {state.confirmation.risk === "high" && <p className="bwc-danger-text">{p.confirm.high}</p>}
        {state.confirmation.level === "explicit" && (
          <label className="bwc-ack"><input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} /> {p.confirm.acknowledge}</label>
        )}
        <div className="cat-assistant-command-actions">
          <button type="button" className={`bw-button bw-button-small ${state.confirmation.risk === "high" ? "bw-button-danger" : "bw-button-dark"}`}
            disabled={busy || (state.confirmation.level === "explicit" && !acknowledged)} onClick={() => onConfirm(acknowledged)}>
            {busy ? p.confirm.saving : p.confirm.confirm}
          </button>
          <button type="button" className="bw-button bw-button-small bw-button-outline" disabled={busy} onClick={onCancel}>{p.confirm.cancel}</button>
        </div>
      </div>
    );
  }
  if (state.phase === "done") {
    return (
      <div className="cat-assistant-command" data-done>
        {state.cards.map((card, i) => <CardView key={i} card={card} p={p} locale={locale} />)}
        {state.committed && <p className="cat-assistant-ok">{p.done.saved}</p>}
        {state.undoToken && (
          <button type="button" className="bw-button bw-button-small bw-button-outline" disabled={busy} onClick={onUndo}>{p.done.undo}</button>
        )}
      </div>
    );
  }
  if (state.phase === "undone") return <p className="cat-assistant-ok">{p.done.undone}</p>;
  if (state.phase === "cancelled") return <p>{p.done.cancelled}</p>;
  if (state.phase === "failed") {
    const codes = p.failed.codes as Record<string, string>;
    return <p role="alert">{(state.code && codes[state.code]) || fillPanelMessage(p.failed.generic, { code: state.code ?? "?" })}</p>;
  }
  return <p>{p.running}</p>;
}
