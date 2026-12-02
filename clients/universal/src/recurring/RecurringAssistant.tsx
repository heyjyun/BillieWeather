// The docked, inline Billie panel for Recurring & Bills — same category as AccountAssistant.tsx on
// Accounts, but intentionally leaner: it renders the server's action preview generically instead of
// hand-building bespoke per-command UI, because recurring.create/update/pause/skip/confirm are not
// registered in BillieCommand::Registry yet (see docs/architecture/recurring-bills-redesign.md). Until
// they land, `backend.command` is undefined and the panel runs Q&A only (recurring.query + Ask Billie);
// once registered, `backend.command.preview/confirm` light up with zero further UI changes needed.
import { useRef, useState } from "react";
import type { CommandPreview, RecurringBackend } from "./backend";
import type { PageMessages } from "./recurringMessages";

type Turn = { role: "user" | "billie"; text: string } | { role: "preview"; preview: CommandPreview };

export function RecurringAssistant({ c, backend, onActionCommitted }: {
  c: PageMessages; backend: RecurringBackend; onActionCommitted: () => void;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const looksLikeAction = (input: string) => /\b(add|pause|resume|skip|cancel|change|schedule|transfer|set)\b/i.test(input);

  const ask = async (input: string) => {
    setTurns((t) => [...t, { role: "user", text: input }]);
    setBusy(true);
    try {
      if (looksLikeAction(input) && backend.command) {
        const preview = await backend.command.preview(input);
        setTurns((t) => [...t, { role: "preview", preview }]);
        return;
      }
      if (looksLikeAction(input) && !backend.command) {
        setTurns((t) => [...t, { role: "billie", text: c.assistant.actionUnavailable }]);
        return;
      }
      let acc = "";
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setTurns((t) => [...t, { role: "billie", text: "" }]);
      await backend.ask(input, (chunk) => {
        acc += chunk;
        setTurns((t) => { const copy = t.slice(); copy[copy.length - 1] = { role: "billie", text: acc }; return copy; });
      }, controller.signal);
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (preview: CommandPreview) => {
    if (!backend.command) return;
    setBusy(true);
    try {
      await backend.command.confirm(preview.executionId);
      onActionCommitted();
      setTurns((t) => t.filter((turn) => !(turn.role === "preview" && turn.preview.executionId === preview.executionId)));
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
    [c.assistant.suggestions.addIncome, "add recurring income"],
    [c.assistant.suggestions.addExpense, "add recurring expense"],
    [c.assistant.suggestions.scheduleTransfer, "schedule a transfer"],
    [c.assistant.suggestions.detect, "detect recurring transactions"],
    [c.assistant.suggestions.review, "review upcoming bills"],
  ];

  return (
    <section className="bw-panel rb-assistant" aria-label={c.assistant.title}>
      <h2 className="rb-assistant-title">{c.assistant.title}</h2>
      <div className="rb-assistant-chips">
        {suggestions.map(([label, prompt]) => (
          <button type="button" key={label} className="bw-button bw-button-small bw-button-outline" onClick={() => void ask(prompt)} disabled={busy}>
            {label}
          </button>
        ))}
      </div>
      {turns.length > 0 && (
        <ul className="rb-assistant-log" aria-live="polite">
          {turns.map((turn, i) => {
            if (turn.role === "preview") {
              const card = turn.preview.card;
              return (
                <li key={i} className="rb-assistant-preview">
                  <strong>{card?.label ?? c.assistant.title}</strong>
                  {card?.changes?.length ? (
                    <ul>
                      {card.changes.map((ch, j) => <li key={j}>{ch.field}: {String(ch.before ?? "—")} → {String(ch.after ?? "—")}</li>)}
                    </ul>
                  ) : null}
                  {turn.preview.requiresConfirmation && (
                    <button type="button" className="bw-button bw-button-small bw-button-dark" onClick={() => void confirm(turn.preview)} disabled={busy}>
                      {c.assistant.confirm}
                    </button>
                  )}
                </li>
              );
            }
            return <li key={i} className={turn.role === "user" ? "rb-assistant-user" : "rb-assistant-billie"}>{turn.text}</li>;
          })}
        </ul>
      )}
      <form onSubmit={submit} className="rb-assistant-form">
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={c.assistant.placeholder} disabled={busy} />
        <button type="submit" className="bw-button bw-button-dark bw-button-small" disabled={busy || !text.trim()}>
          {busy ? c.assistant.thinking : c.assistant.send}
        </button>
      </form>
    </section>
  );
}
