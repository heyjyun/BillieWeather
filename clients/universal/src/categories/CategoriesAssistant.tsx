// The docked, inline Billie panel for Categories (spec item 2) — same shape as
// src/recurring/RecurringAssistant.tsx. DECISION (see implementation report): BillieCommand::Registry
// already has category.create/category.rename/category.query committed, and category.move/tag.* are in
// progress on another session's branch (claude-cat-nlcmd, uncommitted as of this pass). Wiring the full
// interpret -> clarify -> confirm event protocol (BillieCommand::Gateway/Protocol) into this generic
// {executionId, card, requiresConfirmation} contract safely, with tests, was not completed this pass —
// too much surface (multi-event streams, clarification turns, confirmation tokens) for the remaining
// budget. So CategoriesBackend#command stays undefined here and this panel runs Q&A only
// (category.query via Ask Billie), exactly mirroring Recurring's own precedent. Once a future pass wires
// `command`, this component lights up with zero further UI changes (same as Recurring's comment says).
import { useRef, useState } from "react";
import type { CommandPreview, CategoriesBackend } from "./backend";
import type { PageMessages } from "./categoriesMessages";

type Turn = { role: "user" | "billie"; text: string } | { role: "preview"; preview: CommandPreview };

export function CategoriesAssistant({ c, backend, onActionCommitted }: {
  c: PageMessages; backend: CategoriesBackend; onActionCommitted: () => void;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const looksLikeAction = (input: string) => /\b(create|add|rename|move|merge|delete|remove|tag)\b/i.test(input);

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
            if (turn.role === "preview") {
              const card = turn.preview.card;
              return (
                <li key={i} className="cat-assistant-preview">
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
