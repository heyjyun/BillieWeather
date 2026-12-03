// The compact review bar's "Review" action: an inline panel of uncategorized transactions with
// per-row Apply/Dismiss/Later/Reject (model spec item 3 + the four-outcome review-queue persistence
// pass). No AI call here — `suggestedCategory`, when present, is a live, deterministic re-run of the
// same rules/knowledge the importer used (Finance::Categorizer), never an invented guess; see
// SuggestionsPanel.tsx for the separate, AI-driven, preview-before-apply "AI Suggestions" flow. For a
// P2P-style row (Venmo/Zelle text in the description), this shows exactly what the transaction has —
// if that is only "Uncategorized", noDetail says so instead of inventing a counterparty or assuming a
// transfer. All four outcomes are durable (server-backed, Finance::AssistantFeedback) and survive a
// reload or a different device/session for the same person — `dismissed` below is only this panel's
// own optimistic, same-visit hiding so a row disappears the instant its button is clicked, not a
// second source of truth (the parent's own `rows` is what persists across reloads).
import { useState } from "react";
import type { ReviewRow } from "./model";
import type { CategoryNode } from "./model";
import { fill, type PageMessages } from "./categoriesMessages";

function flatten(nodes: CategoryNode[]): CategoryNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

export function ReviewPanel({ rows, tree, c, money, busy, onAccept, onDismiss, onLater, onReject, onClose }: {
  rows: ReviewRow[] | null; tree: CategoryNode[]; c: PageMessages; money: (amount: string, currency: string | null) => string;
  busy: boolean;
  /** Apply: accept the person's own choice, or an agreed-with `suggestedCategory` — the only outcome
   * that changes the transaction's category, and the only one with a positive learning signal
   * (already true server-side). */
  onAccept: (id: string, category: string) => void;
  /** Dismiss: "I saw this, don't ask again for this one." No learning signal. */
  onDismiss: (id: string) => void;
  /** Later: hidden from today's queue, resurfaces on its own. Not a permanent dismissal, and not a
   * learning signal either. */
  onLater: (id: string) => void;
  /** Reject: "that suggestedCategory is wrong" — a real negative signal. Only shown when there is a
   * suggestion to reject; never offered as a stand-in for Dismiss. */
  onReject: (id: string) => void;
  onClose: () => void;
}) {
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [choice, setChoice] = useState<Record<string, string>>({});
  const names = flatten(tree);
  const visible = (rows ?? []).filter((row) => !dismissed.has(row.id));

  const hide = (id: string) => setDismissed((set) => new Set(set).add(id));
  const dismiss = (id: string) => { hide(id); onDismiss(id); };
  const later = (id: string) => { hide(id); onLater(id); };
  const reject = (id: string) => { hide(id); onReject(id); };

  return (
    <section className="bw-panel cat-review-panel" aria-label={c.review.title}>
      <div className="bw-panel-heading">
        <h2>{c.review.title}</h2>
        <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={onClose}>{c.review.close}</button>
      </div>
      {rows === null ? null : visible.length === 0 ? <p>{c.review.empty}</p> : (
        <ul className="cat-review-list">
          {visible.map((row) => (
            <li key={row.id} className="cat-review-row">
              <div className="cat-review-main">
                <strong>{row.description}</strong>
                <small>
                  {row.bookedOn} · {money(row.amount, row.currency)} · {row.direction === "in" ? c.review.direction.in : c.review.direction.out}
                  {row.accountName ? ` · ${row.accountName}` : ""}
                </small>
                {row.note ? <small className="cat-review-note">{row.note}</small> : <small className="cat-review-note cat-review-none">{c.review.noDetail}</small>}
                {row.suggestedCategory && (
                  <p className="cat-review-suggestion">
                    {fill(c.review.suggested, { category: row.suggestedCategory })}
                    <button type="button" className="bw-button bw-button-small bw-button-dark" disabled={busy} onClick={() => onAccept(row.id, row.suggestedCategory!)}>
                      {c.review.useSuggestion}
                    </button>
                    <button type="button" className="bw-button bw-button-small bw-button-outline" disabled={busy} onClick={() => reject(row.id)}>
                      {c.review.rejectSuggestion}
                    </button>
                  </p>
                )}
              </div>
              <div className="cat-review-actions">
                <select aria-label={c.review.chooseCategory} value={choice[row.id] ?? ""} onChange={(e) => setChoice((m) => ({ ...m, [row.id]: e.target.value }))}>
                  <option value="">{c.review.chooseCategory}</option>
                  {names.filter((n) => !n.hidden).map((n) => <option key={n.name} value={n.name}>{"— ".repeat(n.depth)}{n.name}</option>)}
                </select>
                <button type="button" className="bw-button bw-button-small bw-button-dark" disabled={busy || !choice[row.id]} onClick={() => onAccept(row.id, choice[row.id])}>
                  {c.review.accept}
                </button>
                <button type="button" className="bw-button bw-button-small bw-button-outline" disabled={busy} onClick={() => later(row.id)}>{c.review.later}</button>
                <button type="button" className="bw-button bw-button-small bw-button-outline" disabled={busy} onClick={() => dismiss(row.id)}>{c.review.dismiss}</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
